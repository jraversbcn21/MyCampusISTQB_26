# Auditoría de seguridad y rendimiento — 2026-11-16

Revisión de `master` @ `3a32d95`, hecha solo leyendo código (`js/auth.js`, `js/sync.js`,
`js/app.js`, `js/avatar.js`, `js/monitoring.js`, `js/config.js`, `index.html`, `.vercelignore`,
`.github/workflows/gates.yml`). No se sondeó producción, Supabase ni Sentry. Lo que depende del
dashboard está marcado como **por validar**. Los arreglos se hicieron el mismo día y quedan
gateados por la familia **N30** de `scripts/verify-runtime.js`.

## Lo que ya estaba bien (sin acción)

- Todo `innerHTML` alimentado con `App.state` o con datos del ranking pasa por `escapeHtml`; el
  avatar se construye por DOM.
- Sentry y supabase-js están fijados por versión y con SRI.
- No hay secretos en el repo: la anon key y el DSN son públicos por diseño.
- `.vercelignore` protege PDFs, `docs/`, `scripts/` y `CLAUDE.md`.
- RLS en `user_progress` y `leaderboard` (verificado en auditorías anteriores).
- Sentry limpia la PII (`sendDefaultPii: false` + scrub de emails).

## Seguridad e integridad

| Id | Severidad | Hallazgo | Estado |
|----|-----------|----------|--------|
| S1 | Media | Cambio de cuenta sin recargar: la frescura salía del `App.state` de la cuenta anterior, y una copia local vieja del usuario entrante podía subirse encima de su nube; durante la ventana de red veía (y podía guardar) el estado ajeno; el avatar y el nombre quedaban apuntando a la cuenta anterior | ✅ Arreglado |
| S2 | Media-baja | Backup malicioso (`examHistory: [null]`) aceptado por validar solo el primer nivel; reventaba el render en cada arranque, antes de los listeners (app inutilizable, sin vía de reimportar) | ✅ Arreglado |
| S3 | Media (funcional) | El reset de contraseña no permitía fijar una nueva (sin `PASSWORD_RECOVERY` ni `updateUser`) | ✅ Arreglado |
| S4 | Baja | `_pushKeepalive` marcaba guardado sin mirar el código de respuesta | ✅ Arreglado |
| S5 | Baja | Temporizador de examen por ticks: ocultar la pestaña regalaba tiempo | ✅ Arreglado |
| S6 | Informativa | El ranking expone el UUID de cada participante a los usuarios autenticados (`select user_id`); RLS impide abusar de él, pero es el mismo pseudónimo que va a Sentry | Abierto, opcional (vista/RPC con `is_me`) |
| S7 | Informativa | Tras logout, el progreso y el nombre quedan en `localStorage` (relevante en equipos compartidos) | Mitigado en parte: `SIGNED_OUT` suelta la sesión en memoria; los datos locales se mantienen a propósito (sincronización offline-first) |

Detalles de los arreglos y restricciones de edición: sección "Auditoría de seguridad y rendimiento
(2026-11-16)" de `CLAUDE.md`.

## Por validar / pendiente del dueño

- **V1. Captcha y protección de contraseñas filtradas apagados**, con el lanzamiento ya público
  (enlace compartido en Reddit). **Cliente hecho el 2026-11-16** (commit `9a1c885` más la site key):
  widget Turnstile, `captchaToken` en los tres flujos de email, CSP y `privacy.html`. Detalle en
  `CLAUDE.md`, sección "Captcha Cloudflare Turnstile".
  - ✅ **Captcha activo en producción** (2026-11-16). Se desplegó primero el cliente y después se
    activó en Supabase. Comprobado: un login sin token responde `400 captcha_failed`.
  - ❌ **Contraseñas filtradas:** no disponible, es solo del plan Pro y el proyecto está en el
    gratuito. Alternativa gratuita pendiente de decidir: longitud mínima y tipos de caracteres
    en Supabase → Auth → Email.
- **V2. Sin tope de tamaño visible para `user_progress.data`.** ✅ **Resuelto el 2026-12-05**:
  medido max 7.319 bytes / media 1.238, y aplicado
  `check (octet_length(data::text) < 262144)` como `user_progress_data_size`. Se usó
  `octet_length(data::text)` y no el `pg_column_size` propuesto abajo, porque este mide el tamaño
  comprimido y un blob enorme pero repetitivo se colaría. Texto original: Cualquier cuenta puede hacer
  `upsert` vía REST con un blob arbitrario (RLS limita *a quién* se escribe, no *cuánto*). En el
  SQL editor:
  ```sql
  -- 1) Medir lo que hay (un estado real ronda pocos KB):
  select max(pg_column_size(data)) from public.user_progress;
  -- 2) Si todo está muy por debajo, fijar el tope (256 KB):
  alter table public.user_progress
    add constraint user_progress_data_size check (pg_column_size(data) < 262144);
  ```
- **V3. Cabeceras de seguridad:** ✅ hecho en `vercel.json`:
  - CSP con orígenes exactos, que permiten supabase-js y Sentry solo en su versión fijada.
  - `frame-ancestors 'none'` y `X-Frame-Options: DENY`.
  - `nosniff`, `Referrer-Policy` y `Permissions-Policy`.

  Verificado en Chromium real, con red real, sobre la landing, la app con el login saltado, los
  modales y `privacy.html`: cero violaciones. La prueba negativa (quitar el host de Supabase)
  dispara la violación.
- **V4. CI sin `permissions:`:** ✅ hecho (`contents: read`). Las acciones siguen fijadas por tag,
  no por SHA. Es un riesgo aceptado, porque el workflow no tiene secretos ni permisos de escritura.
- **V5. Blobs de PDFs en GitHub:** ✅ resuelto. El ticket a Support se envió el 2026-08-16, y el
  2026-11-16 `scripts/verify-prod.sh` confirmó que los tres blobs devuelven 404 en la API de
  GitHub.

## Rendimiento

| Id | Impacto | Hallazgo | Estado |
|----|---------|----------|--------|
| P1 | Medio | ~620 KB de JS síncrono (más supabase-js UMD sin minificar en `<head>`) bloqueaban el primer render, también el de la landing anónima | ✅ `defer` en los 13 scripts (el orden se conserva) |
| P2 | Medio-bajo | Sin política de caché propia: los estáticos revalidan en cada visita | Decidido no tocar: sin build no hay versionado de assets y una caché larga mezclaría versiones tras un deploy; la revalidación por ETag (304) es barata |
| P3 | Bajo | Google Fonts: faltaba el preconnect a `fonts.gstatic.com` y se cargaba Inter 300 sin uso | ✅ Hecho |
| P4 | Bajo | `completeLesson`/`addXP` encadenan 4 o 5 `saveState()` completos por acción | Abierto: imperceptible con el estado actual |
| P5 | Bajo | El ranking pide `count: 'exact'` sin caché en cada entrada a la vista | Abierto: cachear 30-60 s si la tabla crece |
| P6 | Bajo | El glosario y el buscador re-renderizan en cada pulsación, sin debounce | Abierto: 107 términos, imperceptible |
| P7 | Bajo | `content.js` + `questions.js` (~430 KB) se cargan también para el visitante anónimo de la landing | Abierto: carga diferida tras el login, si se quiere seguir recortando |

## Verificación

- `verify-runtime.js`: todos los checks pasan, incluida la familia N30 nueva (S1–S5 y P1). La
  prueba negativa de S1 (con el `auth.js` anterior) falla, como se espera.
- `validate-questions`, `validate-content` y `validate-contrast`: verdes.
- `validate-responsive.js` (Chromium real a 320/375/414/600): verde.
- El modal de contraseña nueva se revisó con capturas a 320 px (oscuro) y 1200 px (claro): sin
  overflow, targets ≥44 px y foco en el campo.
