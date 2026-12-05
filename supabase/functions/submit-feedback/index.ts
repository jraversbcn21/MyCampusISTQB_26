/* Edge Function submit-feedback (2026-12-05) — única puerta de entrada a la
   tabla public.feedback (que no tiene políticas RLS: default-deny).
   Spec: docs/superpowers/specs/2026-12-05-feedback-button-design.md
   Plan: docs/superpowers/plans/2026-12-05-feedback-button.md (Tarea 1)

   Capas, en orden: tamaño + validación (400) → trampas (200 falso, sin
   guardar) → Turnstile en servidor (403) → límites (429/503) → inserción con
   la service role. La lógica pura vive en logic.mjs (probada desde Node por
   scripts/verify-feedback-fn.js).

   Secretos (panel de Supabase, nunca en el repo): TURNSTILE_SECRET,
   IP_HASH_SALT. Opcionales: ALLOWED_ORIGINS, ALLOWED_HOSTNAMES (listas
   separadas por comas). SUPABASE_URL, SUPABASE_ANON_KEY y
   SUPABASE_SERVICE_ROLE_KEY los inyecta Supabase. */
import { createClient } from 'npm:@supabase/supabase-js@2.110.0';
import { corsHeaders, isTrap, rateDecision, turnstileOk, validatePayload } from './logic.mjs';

/* Tope del cuerpo en bytes: 8 KB. Un comentario de 1000 caracteres en UTF-8
   (emojis, acentos) más un token de Turnstile de hasta 2048 y el JSON puede
   acercarse a 4 KB; 8 KB deja margen sin rechazar a nadie legítimo. El tope
   real del contenido lo ponen los validadores de cada campo (logic.mjs). */
const MAX_BODY_BYTES = 8192;
const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const EXPECTED_ACTION = 'feedback';

function envList(name: string, fallback: string): string[] {
  return (Deno.env.get(name) || fallback)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

const ALLOWED_ORIGINS = envList('ALLOWED_ORIGINS', 'https://mycampusistqb.vercel.app,http://localhost:8000');
const ALLOWED_HOSTNAMES = envList('ALLOWED_HOSTNAMES', 'mycampusistqb.vercel.app');

type Headers_ = Record<string, string>;

function json(status: number, payload: unknown, cors: Headers_, extra: Headers_ = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json', ...extra },
  });
}

/* Lee el cuerpo con tope de bytes sin cargarlo entero en memoria primero.
   Devuelve null si supera el tope. */
async function readBodyCapped(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(buf);
}

/* sha256(ip + sal) en hex: nunca se guarda la IP. */
async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyTurnstile(secret: string, token: string, ip: string): Promise<boolean> {
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  if (ip) form.append('remoteip', ip);
  try {
    const res = await fetch(SITEVERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return false;
    const result = await res.json();
    return turnstileOk(result, EXPECTED_ACTION, ALLOWED_HOSTNAMES);
  } catch {
    // Cloudflare caído o timeout: se trata como captcha no superado.
    return false;
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  const cors = corsHeaders(req.headers.get('origin'), ALLOWED_ORIGINS);

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'method' }, cors, { Allow: 'POST, OPTIONS' });

  try {
    const turnstileSecret = Deno.env.get('TURNSTILE_SECRET');
    const ipSalt = Deno.env.get('IP_HASH_SALT');
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
    if (!turnstileSecret || !ipSalt || !supabaseUrl || !serviceKey) {
      // Solo el nombre del problema, nunca valores.
      console.error('submit-feedback: falta configuracion de la funcion');
      return json(500, { error: 'server' }, cors);
    }

    /* Capa 1: tamaño + validación estricta. */
    const raw = await readBodyCapped(req, MAX_BODY_BYTES);
    if (raw === null) return json(400, { error: 'invalid' }, cors);   // >8 KB: la spec pide 400
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return json(400, { error: 'invalid' }, cors);
    }
    const v = validatePayload(body);
    if (!v.ok) return json(400, { error: 'invalid', field: v.error }, cors);
    const data = v.data;

    /* Capa 2: trampas → 200 falso, sin guardar (el bot no aprende nada). */
    if (isTrap(data)) return json(200, { ok: true }, cors);

    /* Capa 3: Turnstile en servidor (token de un solo uso). */
    /* IP del cliente: el PRIMER valor de x-forwarded-for lo puede escribir el
       propio cliente (un bot rotaría IPs falsas y esquivaría el límite por
       IP). cf-connecting-ip lo pone Cloudflare, que va delante de Supabase, y
       no es falsificable; x-real-ip y x-forwarded-for quedan como respaldo. */
    const ip = (req.headers.get('cf-connecting-ip')
      || req.headers.get('x-real-ip')
      || (req.headers.get('x-forwarded-for') || '').split(',')[0]).trim();
    if (!(await verifyTurnstile(turnstileSecret, data.captchaToken, ip))) {
      return json(403, { error: 'captcha' }, cors);
    }

    const ipHash = await sha256Hex((ip || 'unknown') + ipSalt);
    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    /* Usuario: solo de un token de sesión real. El cuerpo nunca aporta
       user_id, y con la anon key como bearer se queda anónimo. */
    let userId: string | null = null;
    const authz = req.headers.get('authorization') || '';
    const bearer = authz.toLowerCase().startsWith('bearer ') ? authz.slice(7).trim() : '';
    if (bearer && bearer !== anonKey) {
      const { data: u, error } = await admin.auth.getUser(bearer);
      if (!error && u && u.user) userId = u.user.id;
    }

    /* Capa 4: límites. Fallo de consulta → 500 (fail closed, no inserta). */
    const now = Date.now();
    const since10m = new Date(now - 10 * 60 * 1000).toISOString();
    const since1h = new Date(now - 60 * 60 * 1000).toISOString();
    const since24h = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const countQ = () => admin.from('feedback').select('id', { count: 'exact', head: true });

    const [ip10, ip24, user10, global1h] = await Promise.all([
      countQ().eq('ip_hash', ipHash).gte('created_at', since10m),
      countQ().eq('ip_hash', ipHash).gte('created_at', since24h),
      userId ? countQ().eq('user_id', userId).gte('created_at', since10m) : Promise.resolve({ count: 0, error: null }),
      countQ().gte('created_at', since1h),
    ]);
    if (ip10.error || ip24.error || user10.error || global1h.error) {
      console.error('submit-feedback: fallo al contar envios');
      return json(500, { error: 'server' }, cors);
    }

    const decision = rateDecision({
      ipLast10m: ip10.count,
      ipLast24h: ip24.count,
      userLast10m: user10.count,
      globalLastHour: global1h.count,
    });
    if (!decision.allow) {
      if (decision.status === 503) return json(503, { error: 'busy' }, cors);
      return json(429, { error: 'rate', retryAfterSec: decision.retryAfterSec }, cors,
        { 'Retry-After': String(decision.retryAfterSec) });
    }

    /* Capa 5: inserción con la service role. */
    const { error: insErr } = await admin.from('feedback').insert({
      user_id: userId,
      rating: data.rating,
      kind: data.kind,
      comment: data.comment,
      lang: data.lang,
      page: data.page,
      ip_hash: ipHash,
    });
    if (insErr) {
      console.error('submit-feedback: fallo al insertar');
      return json(500, { error: 'server' }, cors);
    }

    return json(200, { ok: true }, cors);
  } catch {
    // Sin detalles internos ni en la respuesta ni en el log.
    console.error('submit-feedback: error inesperado');
    return json(500, { error: 'server' }, cors);
  }
});
