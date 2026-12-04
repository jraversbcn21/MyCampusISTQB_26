/* Lógica pura de la Edge Function submit-feedback (2026-12-05).
   JS sin dependencias de Deno ni de Node: la importa index.ts (Deno) y la
   prueba scripts/verify-feedback-fn.js (Node) sin red ni base de datos.
   Spec: docs/superpowers/specs/2026-12-05-feedback-button-design.md */

/* ===== Límites (antibot, capa 4) ===== */
export const LIMIT_IP_10M = 1;        // envíos por ip_hash en 10 minutos
export const LIMIT_IP_24H = 10;       // envíos por ip_hash en 24 horas
export const LIMIT_USER_10M = 1;      // envíos por user_id (con sesión) en 10 minutos
export const LIMIT_GLOBAL_1H = 200;   // cortacircuitos global por hora → 503
export const RETRY_10M_SEC = 600;
export const RETRY_24H_SEC = 3600;

/* Un envío más rápido que esto (ms desde que se abrió la ventana) no es humano. */
export const MIN_ELAPSED_MS = 3000;

const KINDS = ['opinion', 'bug', 'suggestion'];
const LANGS = ['es', 'en'];
const PAGE_RE = /^[a-z-]{1,30}$/;
const MAX_COMMENT = 1000;
const MAX_TOKEN = 2048;

/* Tipos en JSDoc para que `deno check` de index.ts estreche la unión por `ok`. */
/**
 * @typedef {{ rating: number, kind: string, comment: string | null, lang: string, page: string,
 *   captchaToken: string, hp: string, elapsedMs: number }} FeedbackData
 * @typedef {{ ok: true, data: FeedbackData } | { ok: false, error: string }} ValidationResult
 */

/** @param {string} error @returns {{ ok: false, error: string }} */
function fail(error) { return { ok: false, error }; }

/* Validación estricta del cuerpo (capa 1). Los campos desconocidos se ignoran:
   solo se copian a `data` los conocidos, así que un `user_id` enviado por el
   cliente nunca llega a la inserción. */
/** @param {unknown} body @returns {ValidationResult} */
export function validatePayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('body');

  const { rating, kind, comment, lang, page, captchaToken, hp, elapsedMs } = body;

  if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    return fail('rating');
  }
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return fail('kind');

  let cleanComment = null;
  if (comment !== undefined && comment !== null) {
    if (typeof comment !== 'string') return fail('comment');
    const trimmed = comment.trim();
    // .length cuenta unidades UTF-16 (≥ code points): más estricto que el
    // char_length del CHECK de la tabla, nunca más laxo.
    if (trimmed.length > MAX_COMMENT) return fail('comment');
    cleanComment = trimmed === '' ? null : trimmed;
  }

  if (typeof lang !== 'string' || !LANGS.includes(lang)) return fail('lang');
  if (typeof page !== 'string' || !PAGE_RE.test(page)) return fail('page');
  if (typeof captchaToken !== 'string' || captchaToken.length === 0 || captchaToken.length > MAX_TOKEN) {
    return fail('captchaToken');
  }
  if (typeof hp !== 'string') return fail('hp');
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
    return fail('elapsedMs');
  }

  return {
    ok: true,
    data: { rating, kind, comment: cleanComment, lang, page, captchaToken, hp, elapsedMs },
  };
}

/* Trampas baratas (capa 2): honeypot relleno o envío demasiado rápido. El
   llamador responde un 200 falso sin guardar nada. */
export function isTrap(data) {
  return data.hp !== '' || data.elapsedMs < MIN_ELAPSED_MS;
}

function n(x) { return Number(x) || 0; }

/* Decisión de límites (capa 4). El cortacircuitos global va primero (503 tiene
   prioridad sobre cualquier 429); entre los 429 gana la espera más larga. */
export function rateDecision({ ipLast10m, ipLast24h, userLast10m, globalLastHour }) {
  if (n(globalLastHour) >= LIMIT_GLOBAL_1H) return { allow: false, status: 503 };
  if (n(ipLast24h) >= LIMIT_IP_24H) return { allow: false, status: 429, retryAfterSec: RETRY_24H_SEC };
  if (n(ipLast10m) >= LIMIT_IP_10M) return { allow: false, status: 429, retryAfterSec: RETRY_10M_SEC };
  if (n(userLast10m) >= LIMIT_USER_10M) return { allow: false, status: 429, retryAfterSec: RETRY_10M_SEC };
  return { allow: true };
}

/* Respuesta de siteverify (capa 3): éxito, hostname permitido y la action del
   widget de feedback (un token del formulario de login no vale aquí). */
export function turnstileOk(result, expectedAction, allowedHostnames) {
  return !!result
    && result.success === true
    && typeof result.hostname === 'string'
    && Array.isArray(allowedHostnames)
    && allowedHostnames.includes(result.hostname)
    && result.action === expectedAction;
}

/* Cabeceras CORS. Solo se refleja el origen si está en la lista; para uno ajeno
   no se emite Access-Control-Allow-Origin y el navegador bloquea la respuesta. */
export function corsHeaders(origin, allowedOrigins) {
  const headers = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
  if (typeof origin === 'string' && Array.isArray(allowedOrigins) && allowedOrigins.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}
