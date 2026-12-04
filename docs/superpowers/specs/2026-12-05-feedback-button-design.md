# Botón de feedback con antibot (spec, 2026-12-05)

## Objetivo
Un botón flotante **«Deja tu feedback» / «Leave feedback»** encima del de «Invítame un café» que
abre una ventana para valorar el producto con **1–5 estrellas**, elegir un **tipo** (Opinión / Bug /
Sugerencia) y dejar un **comentario opcional**. Visible **sin sesión (landing) y con sesión (app)**.
Tras un envío correcto el botón queda **deshabilitado 10 minutos**. Protegido contra bots de forma
real (comprobación en servidor), no solo en el navegador.

## Decisiones de Jorge
- Antibot: **Supabase Edge Function** que verifica Turnstile en servidor y limita envíos.
- Aviso: **solo en Supabase** (tabla `feedback`, consultada desde el panel). Sin email.
- Landing: **solo el botón de feedback**; el de café sigue solo en la app (hoy ya es así).
- Campos: **estrellas (obligatorias) + tipo + comentario opcional (≤1000)**. Con sesión se guarda
  el `user_id`; sin sesión es anónimo. Sin email.

## Por qué Edge Function (el agujero que cierra)
La anon key es pública. Con una tabla de inserción directa, cualquiera puede hacer `POST
/rest/v1/feedback` sin pasar por la web: el captcha del navegador no protege nada. Por eso **la
tabla no tiene ninguna política RLS** (nadie con anon/authenticated puede leer ni escribir) y la
única puerta de entrada es la función, que usa la service role solo después de validar.

## 1. Base de datos (SQL de dashboard, tarea de Jorge)
```sql
create table public.feedback (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  user_id     uuid references auth.users(id) on delete set null,
  rating      smallint not null check (rating between 1 and 5),
  kind        text not null check (kind in ('opinion','bug','suggestion')),
  comment     text check (char_length(comment) <= 1000),
  lang        text check (lang in ('es','en')),
  page        text check (char_length(page) <= 30),   -- 'landing' o la vista de la app
  ip_hash     text not null                           -- sha256(ip + sal secreta), nunca la IP
);
alter table public.feedback enable row level security;   -- y SIN políticas: default-deny
create index feedback_ip_recent   on public.feedback (ip_hash, created_at desc);
create index feedback_user_recent on public.feedback (user_id, created_at desc);
```
Verificación igual que las anteriores: listar `pg_policies` de `feedback` → 0 filas.

## 2. Edge Function `submit-feedback` (código en el repo, `supabase/functions/submit-feedback/`)
- **Entrada:** `POST` JSON `{rating, kind, comment, lang, page, captchaToken, hp, elapsedMs}`.
  `verify_jwt` activado (por defecto): exige la anon key o el token de sesión, ambos JWT.
- **CORS:** solo `https://mycampusistqb.vercel.app` y `http://localhost:8000`.
- **Capas antibot, en este orden:**
  1. **Validación estricta** del cuerpo (tipos, rangos, longitudes, ≤4 KB) → 400.
  2. **Trampas baratas:** campo oculto `hp` relleno o `elapsedMs < 3000` (envío más rápido que un
     humano) → **200 falso** sin guardar nada (el bot no aprende que lo han detectado).
  3. **Turnstile en servidor:** `siteverify` con la secret key; exige `success`, `hostname`
     permitido y `action === 'feedback'` → 403 si falla. Token de un solo uso.
  4. **Límites:** por `ip_hash` 1 envío/10 min y 10/día; por `user_id` (con sesión) 1/10 min →
     **429** con `retryAfter`. **Cortacircuitos global:** >200 envíos en la última hora → 503
     (frena un ataque distribuido con muchas IPs).
  5. Inserción con la service role (disponible en el entorno de la función, nunca en el cliente).
- **Usuario:** si el `Authorization` trae un token de sesión, `auth.getUser()` da el `user_id`; con
  la anon key queda `null`. El cliente nunca envía el `user_id` (no se puede suplantar).
- **IP:** de `x-forwarded-for`; se guarda solo `sha256(ip + IP_HASH_SALT)`.
- **Secretos de la función** (panel de Supabase, nunca en el repo): `TURNSTILE_SECRET` (la misma
  secret key del widget ya configurada en Auth) e `IP_HASH_SALT` (aleatorio).
- La lógica pura (validar, decidir trampas, decidir límites) va en un módulo aparte
  (`logic.js`, JS sin dependencias de Deno) para poder probarla desde Node.
- **Despliegue:** la CLI de Supabase no está instalada. Opción A: `npx supabase functions deploy
  submit-feedback` (requiere `supabase login`, la hace Jorge). Opción B: pegar el código en el
  editor de funciones del panel. Se decide al ejecutar; el código es el mismo.
- `.vercelignore` añade `supabase/` (no se sirve al navegador).

## 3. Cliente
- **Botón `.fb-fab`** a nivel de `<body>` (fuera de `#auth-screen` y `#app-container`, para estar
  en los dos), icono nuevo `#i-message` en el sprite + texto `fb_label`; en ≤768px círculo de 48px
  solo icono (nombre accesible vía `data-i18n-aria` en el `<a>`/`<button>`, mismo patrón que el
  café). Color `--primary-dark` (AA, como el café).
  - **Posición:** en la app, encima del café (`bottom` = 24 + alto del café + 12). En la landing,
    donde no hay café, ocupa su sitio (`bottom: 24px`). Lo decide una clase `body.auth-visible` que
    ponen `_showAuthScreen`/`_hideAuthScreen`. Insets `env(safe-area-inset-*)` como todo lo fijo.
  - **Oculto durante el examen** (`body.exam-active`), como el café.
  - Los toasts (`bottom: 80px`) se suben para no quedar bajo los dos botones apilados.
- **Ventana `#feedback-modal`** (patrón avatar-modal/pwreset: `role="dialog" aria-modal`, Escape,
  clic en el fondo, foco al primer control y de vuelta al botón al cerrar):
  - Estrellas: `role="radiogroup"` con 5 `role="radio"` (flechas para moverse, 44px de toque,
    etiqueta «3 de 5 estrellas»). Obligatorias.
  - Tipo: 3 opciones como grupo de radios (Opinión por defecto).
  - Comentario: `<textarea>` 16px (sin zoom en iOS), `maxlength=1000` y contador.
  - Captcha: widget Turnstile en `#fbCaptcha`, `action: 'feedback'`, tema según el de la app. El
    script se carga **solo al abrir la ventana** (reutiliza el cargador de `Auth._loadCaptcha`).
  - Campo trampa oculto `hp` (fuera de pantalla, `tabindex=-1`, `aria-hidden`, `autocomplete=off`).
  - Enviar: `fetch` a `${SUPABASE_URL}/functions/v1/submit-feedback` con `apikey` y `Authorization`
    (token de sesión si hay, si no la anon key). Botón en «Enviando…» mientras tanto.
- **Enfriamiento de 10 min:** tras un 200 (o un 429 del servidor) se guarda
  `mycampus_feedback_until` en localStorage; el botón queda `aria-disabled="true"` y atenuado
  (no `disabled`, para que el clic muestre un toast «Podrás enviar otro en N min»), con un
  `setTimeout` que lo reactiva y la comprobación al cargar la página. El límite real es el del
  servidor; esto es la experiencia de usuario.
- **Errores:** sin red o sin Supabase → toast de error; 403 de captcha → aviso y reinicio del
  widget; 429 → toast con los minutos restantes.
- **XSS:** el comentario nunca se pinta de vuelta en la página.
- Claves i18n nuevas `fb_*` (ES/EN).

## 4. Privacidad y CSP
- `privacy.html` (ES/EN, mismo commit): sección «Feedback»: qué se guarda (valoración, tipo,
  comentario, `user_id` si hay sesión, hash de la IP con sal solo para frenar abusos), que es
  voluntario, que Turnstile también protege este formulario, y fecha actualizada.
- CSP: **sin cambios**. `functions/v1` vive en el host de Supabase ya permitido en `connect-src` y
  Turnstile ya está en `script-src`/`frame-src`.

## 5. Gates
- **N34** en `verify-runtime.js`: i18n `fb_*`; markup (botón fuera de los dos contenedores, modal
  con `role="dialog"`, honeypot oculto, `#i-message` en el sprite); enfriamiento (envío OK → botón
  bloqueado 10 min, sobrevive a una recarga, se reactiva al caducar, el 429 también bloquea);
  estrellas obligatorias; payload correcto (sin `user_id`, con `captchaToken`, `hp`, `elapsedMs`);
  ocultación en examen; reglas CSS ancladas a regla real.
- **`scripts/verify-feedback-fn.js`** (nuevo, Node): prueba `logic.js` (validación, trampas,
  decisiones de límite y cortacircuitos) sin Deno ni red. Se añade al pre-commit y al CI.
- **`validate-responsive.js`:** botón visible en landing y app, sin solaparse con el café, ≥44px,
  ventana completa a 320px sin overflow.
- **En real tras desplegar:** `POST` sin captcha → 403; segundo envío desde la misma IP → 429;
  `POST /rest/v1/feedback` directo con la anon key → rechazado por RLS. Y el envío feliz lo hace
  Jorge a mano (Chromium automatizado recibe el reto de Cloudflare).

## Orden de puesta en marcha (no invertir)
1. Jorge crea la tabla (SQL de arriba) y los dos secretos de la función.
2. Se despliega la función y se prueba con `curl` (403 sin captcha).
3. Se despliega el cliente.
Al revés, el botón estaría visible y fallaría en cada envío.

## Fuera de alcance
Email de aviso, panel de administración propio, respuesta al usuario, adjuntar capturas.
