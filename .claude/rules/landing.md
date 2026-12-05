---
paths:
  - "js/auth.js"
  - "js/i18n.js"
  - "index.html"
  - "privacy.html"
  - "css/styles.css"
  - "scripts/validate-responsive.js"
---

<!-- Moved verbatim from CLAUDE.md on 2026-12-05 to keep CLAUDE.md under the 150k-char limit. Loaded automatically by Claude Code when working on the paths above. -->

## Landing pública (2026-07-25)

Rediseño de la pantalla de acceso sin sesión — de un formulario centrado a una landing
completa (header, hero con la tarjeta de acceso, banda "por qué certificarse", roadmap del
syllabus y CTA final). Handoff de diseño (high-fidelity, no code) en
`design_handoff_landing_istqb/design-reference/` (`landing-desktop.png` 1195px,
`landing-mobile.png` 390px) — local al puesto de Jorge, no versionado en el repo. Spec/plan:
`docs/superpowers/specs/2026-07-25-landing-redesign-design.md` y
`docs/superpowers/plans/2026-07-25-landing-redesign.md`. Implementado en 5 tasks
(subagent-driven-development) + este Task 6 de verificación/documentación.

- **Enfoque A: `#auth-screen` transformado, no una página nueva.** El div `#auth-screen`
  existente pasa de ser un formulario centrado a la landing entera
  (`header.lp-header` → `section.lp-hero` con `.auth-card#acceso` dentro → `section.lp-why` →
  `section.lp-roadmap` → `section.lp-cta` → `footer.lp-footer`). La tarjeta de acceso
  **conserva todos sus ids** (`authForm`, `authEmail`, `authPassword`, `authSubmit`,
  `authGoogle`, `authForgot`, `authMessage`, `tabLogin`/`tabRegister`, `fieldName`) — `auth.js`
  no tuvo que aprender ids nuevos, solo comportamiento nuevo (ver más abajo). Los tabs se
  invirtieron en el DOM (Registrarse primero) para que el orden visual siga el handoff;
  `auth.js` depende solo de los ids, no del orden del DOM. El logo y el switcher ES/EN que
  antes vivían dentro de la tarjeta se movieron al header (`#authBtnES`/`#authBtnEN`, mismos
  ids) — no se duplican.
- **Tokens `--lp-*` scoped a `#auth-screen`, dark-only.** No van a `:root` — son fijos
  (`--lp-bg:#0B0B12`, `--lp-surface:#15151F`, `--lp-accent:#6C4EF6`, etc.), independientes de
  `data-theme`, para igualar el handoff sin que el tema claro los toque.
  `scripts/validate-contrast.js` solo parsea `:root`/`[data-theme="light"]`, así que no
  interfiere con este bloque (documentado como decisión, no como agujero de cobertura).
- **Fluida sin media queries** (`clamp()`, `flex-wrap`, `auto-fit/minmax`) de 320 a 1920px —
  decisión de arquitectura explícita del Task 3, no un descuido: por eso `.lp-signin-link`
  del header sigue visible a 390px aunque el mockup móvil del handoff no lo muestre (ver
  desviaciones más abajo). El bloque de auth se reescribió en el sitio donde ya vivía
  (~1564–1760 de `css/styles.css`); los overrides móviles de auth de los tiers ≤768/≤480 se
  eliminaron enteros — nada de este rediseño se añadió al tail del archivo, así que la cadena
  `≤480 → pointer:coarse → .bmc-fab → reduced-motion → :focus-visible` sigue intacta.
- **Fuentes Space Grotesk/Manrope, solo-landing.** El `<link>` de Google Fonts ya existente se
  amplió con `Space+Grotesk:wght@500;700` y `Manrope:wght@400;500;600;700` (comparte
  `display=swap` con la carga existente — no es una segunda petición). `#auth-screen` declara
  `font-family: 'Manrope', …` como base; títulos, wordmark y números de paso (`.lp-h1`,
  `.lp-why h3`, `.lp-roadmap-intro h2`, `.lp-step-num`, `.lp-timeline h3`) usan Space Grotesk.
  El resto de la app (dashboard, lecciones, etc.) sigue en Inter — estas dos fuentes no se
  aplican fuera de `#auth-screen`.
- **Tab por defecto: Registrarse, no Iniciar sesión.** `Auth._mode` arranca en `'register'`
  (antes `'login'`) — la landing recibe visitantes nuevos, no gente que vuelve. `authForgot`
  mantiene su comportamiento previo (oculto en modo registro; la fila inferior de la tarjeta
  muestra solo el link de privacidad en ese tab) — **no es un bug nuevo del rediseño**, ya
  documentado como decisión en el spec.
- **`navigator.language` en la primera visita.** `i18n.restore()` ahora consulta
  `navigator.language` cuando no hay preferencia guardada en localStorage (antes caía siempre
  a `'es'`); una preferencia guardada sigue mandando sobre el idioma del navegador, y la
  ausencia de `navigator` (o de `navigator.language`) cae a `'es'` por defecto. Cambio de
  comportamiento global deliberado — hoy cualquier visitante nuevo con navegador en inglés
  arranca en EN en vez de en ES.
- **CTAs con scroll + foco, no solo cambio de tab.** `#lpSigninLink` (header) y `#lpCtaBtn`
  (banda final) llaman a `Auth._goToAuthCard(mode)`: cambia de tab (`_switchMode`), hace
  `card.scrollIntoView({ block: 'center' })` sobre `#acceso` y pone el foco en `#authEmail`
  (`{ preventScroll: true }`, para no pelear con el scroll recién hecho). Verificado con
  Playwright real: click en `#lpSigninLink` → tab login activo + email enfocado + tarjeta en
  viewport; click en `#lpCtaBtn` → tab registro activo + email enfocado + campo Nombre visible.
- **Gap de `authSubmit` en `init()` arreglado.** `authSubmit` no lleva `data-i18n` (su texto
  depende del modo login/registro, no solo del idioma), así que restaurar un idioma no-ES en
  `Auth.init()` dejaba el botón en español hasta el primer cambio de tab. `init()` ahora
  fija `authSubmit.textContent` explícitamente según `this._mode` justo después de
  `i18n.restore()`.
- **`.auth-privacy-link` reubicada, no duplicada.** La regla vieja (vivía suelta cerca del
  tail del archivo, ~2377–2386 antes del rediseño) se borró entera; la única regla para esa
  clase ahora vive dentro de la sección CSS de la landing (hoy ~línea 1868), junto al resto de
  `.lp-auth-foot`/`.auth-forgot`.
- **Desviación deliberada — inputs a 16px.** El handoff pide 14px; los `<input>` de la
  tarjeta van a `font-size: 1rem` (16px) porque el gate `N13` y el auto-zoom de iOS lo exigen
  (mismo criterio que el resto de la app, ver UI/UX Remediation). Apenas perceptible al ojo.
- **Desviación deliberada — campo Nombre visible en Registrarse.** El handoff no lo muestra
  en su mockup de alta fidelidad, pero el campo ya existía en la tarjeta original y sigue
  siendo necesario para el registro real (`auth.js` lo usa) — se mantiene visible solo en modo
  registro (`display:none` en login), como ya funcionaba antes del rediseño.
- **Verificación visual (Task 6):** capturas Playwright reales a 1195px y 390px comparadas
  sección por sección contra el handoff (header, hero, tarjeta, banda "por qué", roadmap/
  timeline, CTA, footer) — tipografías, colores, radios y espaciados coinciden al pixel salvo
  las dos desviaciones deliberadas de arriba. No se necesitó ningún ajuste de CSS. Un tercer
  punto se observó y se documenta pero **no se trata como bug**: `.lp-signin-link` es visible
  en el header a 390px (el mockup móvil del handoff no lo muestra), consecuencia directa de la
  decisión "fluida sin media queries" del Task 3 — ocultarlo requeriría introducir un media
  query que esa decisión de arquitectura excluye explícitamente.
- **Oleada de fixes del review final de la rama (commit `4be8fba`)** — hallazgos que solo se
  veían mirando el conjunto, todos aplicados y re-revisados:
  - **Contraste AA de los tokens `--lp-*` (desviación adicional del handoff):**
    `--lp-text-faint` subió de `#6E6E88` a **`#8B8BA6`** y `--lp-text-dim` de `#7B7B96` a
    **`#8E8EA8`**. Motivo: al pasar los labels a `.sr-only`, el placeholder quedó como única
    etiqueta visible de los inputs y estaba a 3.40:1; el footer a 3.97:1. Ratios nuevos
    verificados a mano (cálculo WCAG): 5.08–6.07, todo AA. **`validate-contrast.js` NO ve los
    tokens `--lp-*`** (solo parsea `:root`/`[data-theme="light"]`) — cualquier color nuevo en
    la landing debe verificarse a mano; este es el agujero que dejó pasar los tres pares.
  - **`_showAuthScreen()` hace `window.scrollTo(0, 0)`** (con typeof-guard): sin él, un
    logout/expiración con la app scrolleada dejaba la landing a mitad de página con la
    tarjeta fuera del viewport.
  - **`autocomplete` del password por modo:** el markup declara `new-password` (default =
    registro) y `_switchMode` lo alterna a `current-password` en login — antes declaraba
    siempre `current-password` con el default nuevo en registro (gestores de contraseñas no
    ofrecían generar una).
  - **`html { scroll-behavior: smooth }` es global** (necesario para los CTAs de la landing):
    para que no convirtiera en animado el salto al inicio de `advanceLesson()` en la app,
    ese `scrollTo` usa ahora `{ top: 0, behavior: 'auto' }` explícito. Cualquier `scrollTo`
    futuro de la app que quiera ser instantáneo debe fijar `behavior: 'auto'`.
  - **`privacy.html` replica el fallback a `navigator.language`** en su init de idioma
    (self-contained, sin importar i18n.js) — sin esto un visitante EN veía landing EN y
    privacidad ES.
  - **Semántica:** `role="list"` en `ol.lp-timeline` (el `list-style:none` pierde la
    semántica en Safari/VoiceOver) y un `<main>` envolviendo hero/why/roadmap/cta. Hay dos
    `<main>` en el documento (landing y app) — mutuamente excluyentes vía `display:none`, el
    oculto queda fuera del árbol de accesibilidad; no es un bug.
  - **`validate-responsive.js` fija `locale: 'es-ES'`** en sus contextos: `restore()` sigue
    ahora `navigator.language` y el headless es en-US, así que sin el locale el gate nunca
    medía el idioma con las cadenas más largas (ES).
- Gate: familia **N24** en `verify-runtime.js` (claves i18n `lp_*` definidas, markup de la
  tarjeta con `id="acceso"`, `restore()` respetando `navigator.language` en sus tres casos) +
  checks de landing en `scripts/validate-responsive.js` (sin scroll horizontal a
  320/375/414/600/1195px, targets ≥44px en signin/lang/tab/submit/cta, timeline con los 6
  pasos renderizados).
