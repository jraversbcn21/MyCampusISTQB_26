# Plan: botón de feedback con antibot (2026-12-05)

Spec aprobada: `docs/superpowers/specs/2026-12-05-feedback-button-design.md`. Ejecución:
subagent-driven-development, una tarea por subagente, revisión tras cada tarea y una revisión
final de toda la rama. Commits directos a `master` (práctica del repo), uno por tarea.

## Hechos del código que condicionan el plan (verificados)
- `#toastContainer`, `#avatar-modal` y `#pwreset-modal` viven **dentro de `#app-container`**
  (`index.html`, cierra en `</div><!-- end #app-container -->`). En la landing ese contenedor está
  en `display:none`: **los toasts no se ven sin sesión**. Por eso el feedback informa del
  resultado **dentro de su propia ventana** (estado «¡Gracias!»), no con toasts. Desviación
  deliberada de la spec (que decía toast).
- El keydown delegado (Enter/Space sobre `[role=button]`, Escape) se registra en `App.init()`,
  que **no corre en la landing**. El módulo de feedback registra sus propios listeners.
- `Auth.init()` corre siempre (con y sin sesión) → es quien llama a `Feedback.init()`.
- Turnstile: `Auth._loadCaptcha()`/`_renderCaptcha()` (`js/auth.js` ~167–235) están atados a
  `#authCaptcha`. El feedback necesita su propio render en `#fbCaptcha`; el script de Cloudflare
  no debe inyectarse dos veces (si ya hay un `<script src*="challenges.cloudflare.com/turnstile">`,
  esperar a su `load` o usar `window.turnstile`).
- Anon key en formato JWT → la función puede dejar `verify_jwt` activado.
- CSP (`vercel.json`): `connect-src` ya incluye `https://<proyecto>.supabase.co` (donde vive
  `/functions/v1/`); Turnstile ya está en `script-src`/`frame-src`. **No se toca la CSP.**
- Cadena de scripts: 13 `defer`; el gate `N30 P1` compara contra `ORDER` de
  `scripts/verify-runtime.js` (dinámico en número).
- El botón del café: `.bmc-fab` (`css/styles.css` ~2994), override móvil en un bloque `≤768px`
  posterior (~3037, **antes** de reduced-motion y `:focus-visible`, que deben seguir siendo el
  tail). Su `bottom` es `24px`; alto 44px (pill) o 48px (círculo ≤768).
- `.toast-container` está a `bottom: calc(80px + safe-area)`.

## Tarea 1 — Backend: SQL + Edge Function + gate Node
Ficheros nuevos:
- `supabase/sql/2026-12-05-feedback.sql`: el SQL de la spec (tabla, RLS sin políticas, índices)
  más una consulta de verificación `select * from pg_policies where tablename = 'feedback';`.
- `supabase/functions/submit-feedback/logic.mjs`: **JS puro, sin APIs de Deno ni de Node**,
  exporta:
  - `validatePayload(body)` → `{ ok: true, data }` | `{ ok: false, error }`. Reglas: `rating`
    entero 1–5; `kind` ∈ `opinion|bug|suggestion`; `comment` string opcional ≤1000 (trim; vacío →
    `null`); `lang` ∈ `es|en`; `page` string ≤30 `[a-z-]`; `captchaToken` string no vacío ≤2048;
    `hp` string; `elapsedMs` número ≥0. Rechaza campos desconocidos? No: los ignora.
  - `isTrap(data)` → `true` si `hp` no vacío o `elapsedMs < 3000`.
  - `rateDecision({ ipLast10m, ipLast24h, userLast10m, globalLastHour })` →
    `{ allow: true }` | `{ allow: false, status: 429, retryAfterSec }` | `{ allow: false, status: 503 }`.
    Límites como constantes exportadas: 1/10 min por IP, 10/24 h por IP, 1/10 min por usuario,
    200/h global (503). `retryAfterSec` = 600 para los de 10 min, 3600 para el diario.
  - `turnstileOk(result, expectedAction, allowedHostnames)` sobre la respuesta de `siteverify`.
  - `corsHeaders(origin, allowedOrigins)`.
- `supabase/functions/submit-feedback/index.ts`: `Deno.serve`; OPTIONS → CORS; solo POST; cuerpo
  ≤4096 bytes; usa `logic.mjs`; trampa → 200 `{ ok: true }` sin guardar; `siteverify`
  (`https://challenges.cloudflare.com/turnstile/v0/siteverify`, form `secret`, `response`,
  `remoteip`) → 403 `{ error: 'captcha' }`; `ip` de `x-forwarded-for` (primer valor) →
  `ip_hash = sha256(ip + IP_HASH_SALT)` hex con `crypto.subtle`; `user_id` vía
  `createClient(url, serviceKey).auth.getUser(jwt)` solo si el bearer **no** es la anon key;
  cuatro `count` con `head: true` (`gte('created_at', …)`); inserta con la service role; respuestas
  JSON con CORS. Secretos: `TURNSTILE_SECRET`, `IP_HASH_SALT`; opcional `ALLOWED_ORIGINS` (por
  defecto `https://mycampusistqb.vercel.app,http://localhost:8000`) y `ALLOWED_HOSTNAMES` (por
  defecto `mycampusistqb.vercel.app`). Import de supabase-js con versión fijada
  (`jsr:@supabase/supabase-js@2.110.0` o `npm:` equivalente). `action` esperada: `feedback`.
- `scripts/verify-feedback-fn.js`: importa `logic.mjs` con `import()` + `pathToFileURL` y prueba
  todos los bordes (rating 0/1/5/6/2.5, kind inválido, comment 1000/1001, page con mayúsculas,
  token vacío, trampa por `hp` y por `elapsedMs` 2999/3000, cada rama de `rateDecision` incluida
  la prioridad del 503, `turnstileOk` con success false / hostname ajeno / action ajena, CORS con
  origen permitido y ajeno). Salida con el mismo estilo ✅/❌ y exit 1 si falla.
- Cableado: `.vercelignore` añade `supabase/`; `.githooks/pre-commit` ejecuta el nuevo script si se
  stagea algo bajo `supabase/functions/` o el propio script; `.github/workflows/gates.yml` añade
  `- run: node scripts/verify-feedback-fn.js`.
- Prueba negativa: romper a propósito una regla de `logic.mjs` y ver fallar el script (y revertir).

## Tarea 2 — Cliente: módulo, markup, i18n, cableado
- **`js/feedback.js`** (global `Feedback`, patrón de módulo del repo), cargado con `defer` **entre
  `sync.js` y `auth.js`**; añadir `'feedback.js'` a `ORDER` del arnés y exponer `Feedback` en el
  `return` de `loadApp()`.
  - `init()` (idempotente): enlaza botón, ventana, estrellas, tipo, contador, envío, Escape, clic
    en el fondo; aplica el enfriamiento guardado.
  - Enfriamiento: clave `mycampus_feedback_until` (ms epoch) con try/catch;
    `_cooldownLeftMs(now)`; `_applyCooldown()` pone/quita `aria-disabled="true"` y la clase
    `fb-cooling` en el botón y programa un `setTimeout` que lo reactiva. Botón **nunca** con
    `disabled` real (el clic debe seguir llegando).
  - `open()`: si está en enfriamiento abre la ventana en estado «espera» (mensaje `fb_cooldown`
    con los minutos restantes redondeados hacia arriba) sin formulario ni captcha; si no, en estado
    formulario: resetea campos, guarda `_openedAt = Date.now()`, carga/pinta Turnstile en
    `#fbCaptcha` (`action: 'feedback'`, `theme` = `dark` en la landing, si no el `data-theme` del
    `<body>`, `size` compacto si el formulario mide <300px, `language` = `i18n.lang`). Foco al
    primer radio de estrellas. Guarda el elemento que tenía el foco para devolverlo al cerrar.
  - Estrellas: `role="radiogroup"` + 5 `button role="radio" aria-checked` con roving tabindex,
    flechas izquierda/derecha (y arriba/abajo), Home/End, Space/Enter seleccionan; nombre accesible
    `fb_star_aria` («{n} de 5 estrellas»). Tipo: 3 `button role="radio"` en otro radiogroup.
  - Envío (`submit`): estrellas obligatorias (mensaje inline `fb_need_rating`); si el captcha está
    pintado y sin resolver → `fb_need_captcha`; sin `supabaseClient`/`SUPABASE_URL` → `fb_error`.
    `fetch(SUPABASE_URL + '/functions/v1/submit-feedback', { method: 'POST', headers: {
    'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' +
    (accessToken || SUPABASE_ANON_KEY) }, body })` con `{ rating, kind, comment, lang, page,
    captchaToken, hp, elapsedMs }`. `accessToken` de `supabaseClient.auth.getSession()` (con
    try/catch). `page` = `'landing'` si `body.auth-visible`, si no `App.currentView`.
    **Nunca** se envía `user_id`. Botón en `fb_sending` y deshabilitado mientras dura.
    - 200 → estado «¡Gracias!» (`fb_thanks`) + enfriamiento 10 min.
    - 429 → estado espera con `retryAfterSec` + enfriamiento con ese tiempo.
    - 403 → `fb_captcha_failed` inline y `turnstile.reset`.
    - Otro / red → `fb_error` inline; el formulario conserva lo escrito.
    - En todos los casos el token se resetea (un solo uso).
  - Los textos de estado se escriben con `textContent`, nunca `innerHTML` con datos del usuario.
- **`js/auth.js`**: `_showAuthScreen`/`_hideAuthScreen` hacen
  `document.body.classList.toggle('auth-visible', …)`; `init()` llama
  `if (typeof Feedback !== 'undefined') Feedback.init();` tras `_bindEvents()`. La ruta de fallo
  de carga (`_showLoadFailure`) deja la landing visible: marcar también `auth-visible` ahí.
  `Feedback` **no** entra en la lista de globals obligatorios de `_onAuthSuccess` (si falta, la app
  funciona sin botón).
- **`index.html`**:
  - Sprite: `<symbol id="i-message">` (icono de bocadillo estilo Lucide, `message-square`).
  - Botón **a nivel de `<body>`**, justo **después** de `</div><!-- end #app-container -->`:
    `<button type="button" class="fb-fab" id="fbFab" data-i18n-aria="fb_label" aria-haspopup="dialog">`
    con el icono y `<span data-i18n="fb_label">Deja tu feedback</span>`.
  - Ventana `#feedback-modal` también a nivel de `<body>`: `role="dialog" aria-modal="true"
    aria-labelledby="fbTitle"`, `style="display:none"`; dentro un `<form id="fbForm" novalidate>`
    con título, subtítulo, radiogroup de estrellas (`#fbStars`), radiogroup de tipo (`#fbKind`,
    Opinión seleccionada), `<label for="fbComment">` + `<textarea id="fbComment" maxlength="1000">`
    + contador `#fbCount` (`aria-live="polite"`), honeypot `<input id="fbHp" name="website"
    tabindex="-1" autocomplete="off" aria-hidden="true">` dentro de un contenedor fuera de
    pantalla, `#fbCaptcha`, `#fbMsg` (`role="alert"`), botones Cancelar/Enviar. Un bloque de estado
    `#fbDone` (oculto) para «gracias»/«espera» con botón Cerrar.
  - `<script defer src="js/feedback.js"></script>` entre sync.js y auth.js.
- **`js/i18n.js`**: claves `fb_*` ES/EN: `fb_label` (Deja tu feedback / Leave feedback),
  `fb_title`, `fb_sub`, `fb_rating_label`, `fb_star_aria` (con `{n}`), `fb_kind_label`,
  `fb_kind_opinion`, `fb_kind_bug`, `fb_kind_suggestion`, `fb_comment_label`,
  `fb_comment_placeholder`, `fb_send`, `fb_sending`, `fb_need_rating`, `fb_need_captcha`,
  `fb_captcha_failed`, `fb_error`, `fb_thanks_title`, `fb_thanks`, `fb_cooldown` (con `{min}`),
  `fb_close`. Contador de CLAUDE.md actualizado en la Tarea 4.
- **Arnés — familia N34** (comportamental con `loadApp()`, mock de `fetch` ya existente, añadir
  `turnstile` falso a `window` cuando haga falta): i18n pareada; markup (botón y ventana fuera de
  `#app-container` y de `#auth-screen`, `role="dialog"`, honeypot oculto y `tabindex=-1`,
  `#i-message` en el sprite, script entre sync y auth); envío sin estrellas → no llama a `fetch`;
  payload sin `user_id` y con `captchaToken`/`hp`/`elapsedMs`; 200 → enfriamiento guardado y botón
  `aria-disabled`; enfriamiento sobrevive a «recarga» (nuevo `loadApp` con el mismo localStorage)
  y caduca; 429 → enfriamiento con `retryAfterSec`; 403 → sin enfriamiento; estados con
  `textContent`; `auth-visible` puesto/quitado por `_showAuthScreen`/`_hideAuthScreen`.

## Tarea 3 — CSS + gate responsive
- Sección nueva `/* ===== FEEDBACK (2026-12-05) ===== */` **justo después del bloque móvil de
  `.bmc-fab`** y antes de reduced-motion (el tail sigue siendo reduced-motion → `:focus-visible`).
  Reglas del modal con prefijo `#feedback-modal` (especificidad de id, misma lección que
  avatar/celebration/ranking).
- `.fb-fab`: mismo aspecto que `.bmc-fab` (`--primary-dark`, `#fff`, pill, sombra, ≥44px),
  `position: fixed`, `right: calc(24px + safe-area)`, `z-index: 900`,
  `bottom: calc(80px + safe-area)` (24 + 44 del café + 12). `body.auth-visible .fb-fab`
  → `bottom: calc(24px + safe-area)` (en la landing no hay café). `body.exam-active .fb-fab` →
  oculto. `.fb-fab.fb-cooling` → atenuado (`opacity: .55`, `cursor: not-allowed`), sin cambiar el
  fondo (contraste del texto: el atenuado aplica a todo el botón; documentarlo, no es texto
  informativo que haya que leer en ese estado — el estado se anuncia por `aria-disabled`).
- En `≤768px`: círculo de 48px solo icono (`.fb-fab span { display:none }`), `bottom:
  calc(84px + safe-area)` en la app (24 + 48 + 12) y `24px` en la landing.
- `.toast-container` sube a `bottom: calc(136px + safe-area)` (por encima de los dos botones
  apilados en desktop; en ≤768 `calc(144px + safe-area)`), para que los toasts no queden debajo.
- `.lesson-actions` en ≤768 ya reserva 72px para el café: subir a `calc(132px + safe-area)` para
  que el segundo botón tampoco tape los botones de la lección.
- Modal: fondo semitransparente, tarjeta `max-width: 440px`, `max-height: 90dvh` con scroll
  interno, todo con tokens del tema (`--surface`, `--text`, `--border`…); estrellas de 44×44 con
  la estrella llena en `--warning` y vacía en `--text3` (decorativas, el estado lo da
  `aria-checked`); textarea 16px; botones ≥44px; colores de mensajes con `--danger-text` /
  `--success-text`. Sobre la landing (`body.auth-visible`) el modal usa el tema guardado; no se
  fuerza dark.
- **Gate responsive** (`validate-responsive.js`): en la landing y en la app, a 320/375/414 y 1195:
  `#fbFab` visible, ≥44px, sin solaparse con `.bmc-fab` (rectángulos disjuntos) ni salirse del
  viewport; abrir la ventana: cabe a 320px sin scroll horizontal, estrellas ≥44px; en examen el
  botón no se ve. Los checks CSS de N34 anclados a regla real (`/\.fb-fab \{/`), nunca `includes()`.
- `validate-contrast.js`: sin cambios (el botón usa el par `--primary-dark`/blanco ya fijado por
  N19); si se añade algún par de color de texto nuevo, añadirlo al validador.

## Tarea 4 — Privacidad y documentación
- `privacy.html` ES/EN: sección «Feedback voluntario» (qué se guarda: valoración, tipo, comentario,
  identificador de usuario si hay sesión, hash con sal de la IP solo para frenar abusos; que es
  voluntario; que Turnstile también protege este formulario; dónde se guarda: Supabase UE) y fecha
  de «última actualización» al 2026-12-05.
- CLAUDE.md: sección nueva (arquitectura, capas antibot, por qué la tabla no tiene políticas, por
  qué el estado va en la ventana y no en toasts, orden de puesta en marcha, cómo desplegar la
  función, cómo consultar el feedback), script nuevo en «Script Load Order» y en la tabla de
  módulos, contador i18n, el gate nuevo en «No Tests, No Linter», y `supabase/` en `.vercelignore`.

## Revisión final de rama (subagente)
Revisa los 4 commits juntos contra la spec y este plan: seguridad (XSS, que el cliente no pueda
mandar `user_id`, que la tabla no tenga políticas, que la función no filtre la service role),
cascada CSS, a11y del modal en la landing (sin el keydown delegado de App), y los gates.

## Puesta en marcha (orquestador + Jorge, después de la rama)
1. Jorge: ejecutar `supabase/sql/2026-12-05-feedback.sql` y comprobar `pg_policies` → 0 filas.
2. Jorge: crear los secretos `TURNSTILE_SECRET` e `IP_HASH_SALT` de la función.
3. Desplegar la función (`npx supabase functions deploy submit-feedback` tras `supabase login`, o
   editor del panel).
4. Pruebas en real con `curl`: sin captcha → 403; `POST /rest/v1/feedback` con la anon key →
   rechazado; trampa → 200 sin fila nueva.
5. Desplegar el cliente (`deploy.sh`), `verify-prod.sh`, Chromium contra producción.
6. Jorge: un envío real desde la landing y otro con sesión; mirar la tabla.
