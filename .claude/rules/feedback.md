---
paths:
  - "js/feedback.js"
  - "supabase/**"
  - "scripts/verify-feedback-fn.js"
  - "privacy.html"
  - "js/auth.js"
  - "css/styles.css"
  - "index.html"
---

<!-- Moved verbatim from CLAUDE.md on 2026-12-05 to keep CLAUDE.md under the 150k-char limit. Loaded automatically by Claude Code when working on the paths above. -->

## Botón de feedback con antibot (2026-12-05)

Botón flotante «Deja tu feedback» / «Leave feedback» con una ventana de valoración (1-5 estrellas
obligatorias), tipo (opinión/bug/sugerencia) y comentario opcional (≤1000). Visible en la landing
y en la app. Spec: `docs/superpowers/specs/2026-12-05-feedback-button-design.md`; plan:
`docs/superpowers/plans/2026-12-05-feedback-button.md`. Commits `79b0f86` (backend), `595c73c`
(IP), `f8ff209` (cliente), `41fc09b` (CSS), más el de esta documentación.

**Estado en producción (2026-12-05): ACTIVO.** Puesta en marcha en el orden de abajo:
- Jorge creó la tabla (`pg_policies` → 0 filas; privilegios solo `postgres`/`service_role`) y los
  secretos `TURNSTILE_SECRET` e `IP_HASH_SALT`.
- Función desplegada con `npx supabase@3.5.0 functions deploy submit-feedback
  --remote=lksgfimyijkrvqxainuj --use-api --yes` (la CLI exige `--yes` en modo agente; el login lo
  hizo Jorge en un PowerShell interactivo, porque `supabase login` no funciona sin TTY).
- Comprobado con `curl`: preflight 204 con CORS correcto; `x-sb-edge-region: eu-west-3`; token
  falso → 403 `captcha` (prueba de que `TURNSTILE_SECRET` está y se llama a siteverify); token
  vacío → 400; honeypot → 200 falso; sin JWT → 401 del gateway; `SELECT`/`INSERT` directos a
  `/rest/v1/feedback` con la anon key → `42501 permission denied`.
- Después se desplegó el cliente.
- **Smoke humano OK (2026-12-05):** envío desde la landing (escritorio) → fila con `user_id` NULL;
  envío con sesión (web móvil, otra cuenta, misma conexión) → fila con su `user_id`. Las dos filas
  tienen `ip_hash` distinto aunque compartían la conexión: esperado (IPv6 por dispositivo y/o el
  escritorio saliendo por la VPN/proxy corporativo), no un fallo del límite. Para comparar hashes
  sin mostrarlos: `select count(*), count(distinct ip_hash) from public.feedback;`.
- **Límite por IP verificado contra cabeceras falsas (2026-12-05).** Tokens reales resueltos por
  Jorge en su Chrome y enviados con `curl` desde el mismo equipo:
  - envío limpio → 200;
  - envío con `X-Forwarded-For` + `X-Real-IP` falsos, dentro de los 10 min → **429**
    (`retryAfterSec` 600).
  - **`CF-Connecting-IP` enviado por el cliente lo corta Cloudflare en el borde** (403
    `text/plain`, `error code: 1000`, sin `x-sb-edge-region`): la petición nunca llega a la
    función. Por eso esa cabecera es fiable.
  - **Ojo al diagnosticar:** un 403 sin `x-sb-edge-region` ni JSON es ese corte de Cloudflare, no
    un captcha rechazado (este devuelve `{"error":"captcha"}`).

  Un token resuelto en Chrome vale enviado desde `curl` (el envío limpio dio 200). Patrón para
  repetir la prueba: en consola,
  `copy(document.querySelector('#fbCaptcha [name="cf-turnstile-response"]').value)` con la ventana
  abierta y sin enviar. Filas de prueba: `delete from public.feedback where comment like 'TEST 429%';`.
- **Aviso de Cloudflare pendiente de mirar:** el aviso amarillo de
  Cloudflare «Siteverify isn't being called» seguía tras los dos envíos (estadística con retraso;
  la función SÍ llama a siteverify: sin eso no habría filas). No usar «Fix with Spin»: es un
  prompt para integrar Turnstile desde cero.
- En el Table Editor de Supabase hay un botón «Add RLS policy»: **nunca** en esta tabla.
- **Claves heredadas:** el panel marca `SUPABASE_ANON_KEY`/`SUPABASE_SERVICE_ROLE_KEY` como
  *deprecated* (Supabase migra a claves publishable/secret). Hoy funcionan; el día que se migre
  hay que adaptar a la vez esta función (`index.ts` lee esas dos variables y depende de
  `verify_jwt` con JWT) y `js/config.js`.
- La CLI deja `supabase/.temp/` (estado local del proyecto enlazado): está en `.gitignore`.

**Arquitectura:**

```
#fbFab → #feedback-modal (js/feedback.js) → POST {SUPABASE_URL}/functions/v1/submit-feedback?forceFunctionRegion=eu-west-3
   → Edge Function (supabase/functions/submit-feedback/index.ts + logic.mjs, service role)
   → public.feedback (RLS activado y SIN políticas)
```

- **SQL:** `supabase/sql/2026-12-05-feedback.sql` (lo ejecuta Jorge en el SQL Editor). Columnas:
  `id`, `created_at`, `user_id` (`references auth.users on delete set null`), `rating` 1-5,
  `kind` (`opinion|bug|suggestion`), `comment` ≤1000, `lang` (`es|en`), `page` ≤30, `ip_hash`.
  Nunca la IP.
- **La tabla tiene RLS y NINGUNA política, a propósito (default-deny).** Ni `anon` ni
  `authenticated` pueden leer ni escribir vía REST; la Edge Function, con la service role, es la
  **única** que escribe. **Nunca añadir una política de `insert`** (ni de `select`): cualquier
  cliente podría escribir directamente con la anon key y saltarse captcha, trampas y límites. La
  verificación es la misma que en `user_progress`/`leaderboard`: `select * from pg_policies where
  tablename = 'feedback';` → **0 filas**. **Defensa en profundidad:** el SQL hace además
  `revoke all on public.feedback from anon, authenticated;`, así que una política añadida por
  error tampoco daría acceso (una política filtra filas, no concede privilegios). Verificación:
  `information_schema.role_table_grants` para `feedback` → **ninguna fila de `anon` ni de
  `authenticated`** (la consulta va al final del fichero SQL).
- **Capas antibot de la función, en este orden** (lógica pura en `logic.mjs`, constantes
  exportadas):
  1. **Tamaño + validación estricta** → 400. Cuerpo ≤8192 bytes (`MAX_BODY_BYTES`, leído con
     tope, sin cargarlo entero; subió de 4 KB en el review final porque 1000 caracteres UTF-8 +
     un token de 2048 podían rozar los 4 KB; el contenido lo acotan los validadores de campo). `rating` entero 1-5, `kind` de la lista, `comment` opcional ≤1000 tras `trim`
     (vacío → `null`), `lang` `es|en`, `page` `^[a-z-]{1,30}$`, `captchaToken` 1-2048 chars, `hp`
     string, `elapsedMs` número ≥0. Los campos desconocidos se ignoran (solo se copian los
     conocidos).
  2. **Trampas** → **200 falso sin guardar** (el bot no aprende que lo han cazado): honeypot `hp`
     no vacío, o `elapsedMs < 3000` (`MIN_ELAPSED_MS`, ms desde que se abrió la ventana).
  3. **Turnstile en servidor** → 403 `{error:'captcha'}`: `siteverify` con `TURNSTILE_SECRET` y
     `remoteip`; exige `success`, `hostname` en `ALLOWED_HOSTNAMES` y `action === 'feedback'` (un
     token del formulario de acceso no vale aquí). Timeout de 8 s; Cloudflare caído = captcha no
     superado.
  4. **Límites** (cuatro `count` con `head: true`; un fallo de consulta → 500, *fail closed*):
     cortacircuitos global **≥200 envíos/hora → 503** (va primero, gana a cualquier 429); por
     `ip_hash` **10/24 h → 429 con `retryAfterSec` 3600** y **1/10 min → 429 con 600**; por
     `user_id` (solo con sesión) **1/10 min → 429 con 600**. El 429 lleva también la cabecera
     `Retry-After`. Nota: el tope diario devuelve 1 h de espera, no lo que queda de las 24 h; el
     servidor vuelve a decir 429 si se reintenta antes.
  5. **Inserción** con la service role.
- **IP del cliente: `cf-connecting-ip` primero**, luego `x-real-ip`, y el primer valor de
  `x-forwarded-for` solo como último respaldo (fix `595c73c`). **El primer valor de XFF lo escribe
  el propio cliente:** un bot podía rotar IPs falsas y esquivar el límite por IP.
  `cf-connecting-ip` lo pone Cloudflare, que va delante de Supabase, y no es falsificable. No
  "simplificar" volviendo a XFF. Se guarda solo `sha256(ip + IP_HASH_SALT)` en hex.
  **Contrapartida aceptada de los límites por IP:** detrás de un CGNAT o una IP compartida
  (operadoras móviles, redes de empresa o universidad) muchas personas comparten IP, y el tope
  1/10 min y 10/24 h es para todas ellas juntas. Se asume: el feedback es voluntario y el 429 se
  explica en la ventana.
- **`user_id` solo del token de sesión, nunca del cuerpo.** La función hace `auth.getUser(bearer)`
  si el bearer no es la anon key; con la anon key el envío es anónimo. El cliente nunca manda
  `user_id`, y si lo mandara se ignoraría (validación de la capa 1). `verify_jwt` queda activado
  (por defecto): la anon key y el token de sesión son JWT. **Depende de la anon key JWT
  heredada:** si el proyecto pasa a las claves nuevas `sb_publishable_…` (no son JWT), la
  pasarela rechazaría los envíos anónimos y habría que desplegar con `--no-verify-jwt` (la
  función ya distingue anon/sesión por su cuenta).
- **Región fijada en París (`eu-west-3`).** El cliente llama a
  `…/functions/v1/submit-feedback?forceFunctionRegion=eu-west-3` (constante `FEEDBACK_FN_REGION`
  en `js/feedback.js`; https://supabase.com/docs/guides/functions/regional-invocation). Por
  defecto Supabase ejecuta la función en la región más cercana al usuario, y `privacy.html`
  promete que el feedback se **procesa** en la UE. Parámetro de consulta y no la cabecera
  `x-region`, para no tocar CORS. Contrapartida aceptada: sin conmutación a otra región si París
  cae (el envío da `fb_error`). No hay comprobación *fail-closed* de región en `index.ts`, a
  propósito. Gate: `N34 región`.
- **Secretos, solo en Supabase** (Edge Functions → Secrets, nunca en el repo): `TURNSTILE_SECRET`
  (la misma secret key del widget que ya usa Auth) e `IP_HASH_SALT` (aleatorio). Opcionales:
  `ALLOWED_ORIGINS` (por defecto `https://mycampusistqb.vercel.app,http://localhost:8000`) y
  `ALLOWED_HOSTNAMES` (por defecto `mycampusistqb.vercel.app`), listas separadas por comas.
  `SUPABASE_URL`/`SUPABASE_ANON_KEY`/`SUPABASE_SERVICE_ROLE_KEY` los inyecta Supabase. Si falta
  alguno obligatorio, la función responde 500 y solo registra el nombre del problema, nunca
  valores. CORS solo refleja orígenes de la lista.
- **Cliente (`js/feedback.js`, global `Feedback`):** botón `#fbFab` y ventana `#feedback-modal`
  **a nivel de `<body>`, justo después de `#app-container`** (fuera de `#auth-screen` y de
  `#app-container`, para existir en los dos). Lo arranca `Auth.init()` (que corre siempre, con y
  sin sesión) con `if (typeof Feedback !== 'undefined') Feedback.init()`; `init()` es idempotente.
  Icono `#i-message` en el sprite. Honeypot `#fbHp` (`name="website"`, `tabindex="-1"`,
  `aria-hidden`, fuera de pantalla). Turnstile propio en `#fbCaptcha` (`action: 'feedback'`, tema
  `dark` en la landing o el `data-theme` del `<body>` en la app, `compact` si el formulario mide
  <300px), cargado **solo al abrir la ventana**; si la tarjeta de acceso ya inyectó el script de
  Cloudflare, lo reutiliza: **nunca se inyecta dos veces**. Desde el review final vale también al
  revés: `Auth._loadCaptcha` reutiliza la etiqueta que ya inyectó Feedback (espera a su `load`).
  Un fallo de carga retira la etiqueta en los dos cargadores, así que el estado `failed` de
  Feedback se recupera en la siguiente apertura (sin etiqueta → reintenta; con
  `window.turnstile` → pinta). `Auth._captchaState === 'failed'` solo bloquea a Feedback si la
  etiqueta fallida sigue ahí y no hay `window.turnstile`. Si al abrir cambió el tema (login/
  logout, tema claro) o `i18n.lang` respecto al pintado, `turnstile.remove()` + re-pintado; si
  no, `reset`. Token de un solo uso: se resetea tras
  cada envío, salga como salga. El CSP no cambió (Supabase y Turnstile ya estaban permitidos).
- **Espera de 3 s en el cliente.** El servidor descarta en silencio (200 falso) los envíos con
  `elapsedMs < 3000`. Una persona rápida (estrella + captcha resuelto al instante) perdería su
  feedback sin saberlo, así que `submit()` espera lo que falte (+100 ms) en estado «enviando»
  antes del `fetch`, con `setTimeout` (`_sleep`; `_now` y `_sleep` son inyectables para el
  arnés). El `elapsedMs` real enviado es ≥3000. Gate: `N34 humano rápido`.
- **Escape no cierra la ventana con el foco dentro del iframe de Turnstile.** Las teclas
  pulsadas dentro de un iframe de otro origen no llegan al `keydown` de la ventana. Límite de la
  plataforma, aceptado: basta con un Tab fuera del widget, o el botón Cancelar.
- **El resultado se muestra DENTRO de la ventana, nunca con toasts.** `#toastContainer` vive
  dentro de `#app-container`, que está en `display:none` en la landing: un toast ahí no lo vería
  nadie. Por eso existen el estado `#fbDone` («¡Gracias!» / «espera N min») y el mensaje inline
  `#fbMsg` (`role="alert"`). 200 → gracias + enfriamiento de 10 min; 429 → espera con
  `retryAfterSec` (o `Retry-After`) + enfriamiento de ese tiempo; 403 → `fb_captcha_failed`;
  400/500/503/red → `fb_error` y el formulario conserva lo escrito. Los textos van por
  `textContent`, nunca `innerHTML`.
- **`Feedback` registra su propio keydown** en la ventana (Escape con `stopPropagation`, trampa de
  Tab) y en los dos radiogroups (estrellas y tipo: flechas, Home/End, Espacio/Enter, roving
  tabindex). El keydown delegado de `App` se registra en `App.init()`, que **no corre en la
  landing**: depender de él dejaría la ventana sin teclado sin sesión. El `stopPropagation` evita
  que, en la app, ese handler delegado cierre también el drawer.
- **`body.auth-visible`**: la ponen `Auth._showAuthScreen()` y la ruta de fallo de carga
  (`_showLoadFailure`), la quita `_hideAuthScreen()`. Feedback la usa para saber si está en la
  landing (`page: 'landing'`, si no `App.currentView`) y el CSS para bajar el botón a 24px (en la
  landing no hay café, que vive dentro de `#app-container`).
- **Enfriamiento local: clave `mycampus_feedback_until`** (ms epoch, con try/catch). Es **solo
  experiencia de usuario** (botón con `aria-disabled="true"` + clase `fb-cooling`, atenuado; nunca
  `disabled` real, para que el clic siga llegando y explique la espera). Se borra con limpiar el
  navegador: **el límite real es el del servidor.** No mover límites al cliente. **Tope de 1 h
  (`MAX_COOLDOWN_MS`)**, el máximo que pide el servidor: un valor guardado más lejano (manipulado)
  se **recorta** a ahora + 1 h y se reescribe (recortar solo al leer haría que nunca caducara), y
  ningún `setTimeout` de reactivación pasa de 2^31-1 ms (`_cooldownDelay`). Gate: `N34 tope`.
- **Posiciones (CSS):** apilado abajo-derecha en la app: café `24px` (44 de alto; círculo de 48 en
  ≤768) → feedback `80px` (24 + 44 + 12 de aire; `84px` en ≤768 = 24 + 48 + 12) → toasts. Por eso
  `.toast-container` subió de 80px a **136px** (**144px** en ≤768) y el colchón de
  `.lesson-actions` en ≤768 de 72px a **132px** (84 + 48), para que ni los toasts ni los botones de
  la lección queden bajo los dos círculos. En la landing (`body.auth-visible .fb-fab`) baja a
  `24px`. Oculto en examen (`body.exam-active .fb-fab`) y, en ≤768, con el drawer abierto
  (`body.drawer-open .fb-fab`, la clase de `App._setDrawerOpen`, dentro del bloque ≤768). Fondo `--primary-dark` + blanco (5.83:1,
  mismo par que `.bmc-fab`). Toda nueva pieza fija abajo-derecha debe re-sumar esta pila.
- **Sección CSS `/* ===== FEEDBACK (2026-12-05) ===== */`** va **justo después del bloque móvil de
  `.bmc-fab`** y antes de reduced-motion → `:focus-visible`, que siguen siendo el tail. El override
  ≤768 de `.fb-fab` y del `.toast-container` vive dentro de esa sección, *después* de sus reglas
  base (misma especificidad: gana por orden, lección `.bmc-fab`). Las reglas de la ventana llevan
  prefijo `#feedback-modal` (especificidad de id, lección avatar/celebration/ranking).
  `validate-contrast.js` ganó dos pares (`text2` y `text3` sobre `surface2`: tipo no marcado y
  placeholder).
- **Orden de puesta en marcha — no invertir:**
  1. Jorge: ejecutar el SQL y comprobar `pg_policies` → 0 filas; crear los secretos
     `TURNSTILE_SECRET` e `IP_HASH_SALT`.
  2. Desplegar la función y probarla con `curl`: sin captcha → 403; `POST /rest/v1/feedback` con
     la anon key → rechazado (RLS); trampa → 200 sin fila nueva. Llamar con
     `?forceFunctionRegion=eu-west-3` y **confirmar la cabecera de respuesta
     `x-sb-edge-region: eu-west-3`** (si no, el feedback no se procesa en París).
     **Comprobar que `cf-connecting-ip` llega a la función:** dos envíos válidos (captcha real)
     en menos de 10 min con distinto `X-Forwarded-For` falsificado → el segundo **debe** dar 429.
     Si da 200, la IP sale de XFF (falsificable) y el límite por IP no sirve. (✅ Hecho el
     2026-12-05: dio 429. Ver «Límite por IP verificado» arriba.)
  3. Desplegar el cliente (Vercel), `verify-prod.sh`, y un envío real en la landing y otro con
     sesión.

  Al revés (cliente antes que función/tabla/secretos) el botón se ve y **falla en cada envío**.
  Para apagarlo en una emergencia basta con que la función responda error (o borrarla): el cliente
  muestra `fb_error` y la app sigue funcionando.
- **Desplegar la función:** la CLI de Supabase no está instalada. `npx supabase login` y después
  `npx supabase functions deploy submit-feedback` desde la raíz del repo, o el editor de funciones
  del panel (hay que subir **los dos** ficheros, `index.ts` y `logic.mjs`: `index.ts` importa el
  segundo). supabase-js fijado a `npm:@supabase/supabase-js@2.110.0`, la misma versión que el
  cliente. `supabase/` está en `.vercelignore`: nunca se sirve desde Vercel.
- **Leer el feedback:** solo desde el panel de Supabase (Table Editor → `feedback`, o SQL Editor,
  p. ej. `select created_at, rating, kind, comment, lang, page, user_id from feedback order by
  created_at desc;`). No hay aviso por email ni vista en la app, por diseño.
- **Privacidad:** `privacy.html` ES/EN tiene la sección «Feedback voluntario» / «Voluntary
  feedback» (ver Privacy Policy arriba).
- **Gates:** familia **N34** en `verify-runtime.js` (i18n `fb_*` pareadas; markup fuera de
  `#app-container`/`#auth-screen`, dialog, honeypot, `#i-message`, script entre sync y auth;
  comportamentales con `loadApp()` y `opts.fetchImpl`: sin estrellas no hay `fetch`, payload sin
  `user_id` y con `captchaToken`/`hp`/`elapsedMs`, 200/429/403, enfriamiento que sobrevive a una
  recarga y caduca, `textContent`, `auth-visible`; CSS anclado a reglas reales) + **N30 P1** con
  `ORDER.length + 2` + **`scripts/verify-feedback-fn.js`** (lógica de `logic.mjs`, en pre-commit y
  CI) + los checks de feedback en `validate-responsive.js` (manual). `index.ts` (Deno) no tiene
  gate local: se verifica con los `curl` del paso 2.
