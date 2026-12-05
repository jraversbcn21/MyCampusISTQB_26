/* ===================================================
   MyCampus ISTQB — Authentication (Supabase)
   =================================================== */

// Si el CDN de supabase-js no llegó a cargar (bloqueado, offline en la
// primera visita, fallo de SRI), no reventamos aquí — Auth.init() lo detecta
// y muestra un mensaje en vez de dejar la app entera sin arrancar. El typeof
// de SUPABASE_URL cubre el caso hermano: config.js ausente o fallido, que
// antes mataba este archivo entero en el parseo (ReferenceError) y dejaba
// la pantalla de login muerta sin mensaje.
// Enlace de recuperación de contraseña (auditoría 2026-11-16, S3): supabase-js
// consume el hash (#access_token=…&type=recovery) en su init asíncrono y puede
// emitir PASSWORD_RECOVERY ANTES de que Auth.init() se suscriba. Se detecta
// aquí, antes de createClient, para no perder la señal.
const _RECOVERY_FROM_URL = /(^#|&)type=recovery(&|$)/.test((window.location && window.location.hash) || '');

let supabaseClient = null;
if (window.supabase && typeof SUPABASE_URL !== 'undefined' && typeof SUPABASE_ANON_KEY !== 'undefined') {
  const { createClient } = window.supabase;
  supabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
}

const Auth = {
  user: null,
  _mode: 'register', // 'login' | 'register' — la landing abre en registro (visitante nuevo)
  _authInProgress: false,
  // Marcada por App._applyBackup tras un import (2026-08-16): un import explícito
  // durante la ventana de reconciliación de login no debe ser pisado por la nube.
  _importedInWindow: false,
  // Entrada vía enlace de recuperación: al terminar el login se pide la nueva
  // contraseña (S3). La activa el hash de la URL o el evento PASSWORD_RECOVERY.
  _recoveryPending: _RECOVERY_FROM_URL,
  // Captcha Cloudflare Turnstile (2026-11-16). Sin site key no se carga nada.
  // Estados: 'off' (sin cargar) → 'loading' → 'ready' (widget pintado) | 'failed'.
  _captchaSiteKey: (typeof TURNSTILE_SITE_KEY !== 'undefined' && TURNSTILE_SITE_KEY) ? TURNSTILE_SITE_KEY : '',
  _captchaState: 'off',
  _captchaToken: null,
  _captchaWidgetId: null,

  /* ===== INIT ===== */
  async init() {
    // Restaurar idioma ANTES de mostrar nada: la pantalla de login no vive
    // dentro de App, así que no puede esperar a App.init() para traducirse.
    // Guardado tras el typeof: si i18n.js no llegó a cargar, seguimos con la
    // pantalla de login en su español hardcodeado en vez de romper aquí.
    if (typeof i18n !== 'undefined') {
      i18n.restore();
      document.getElementById('authBtnES').classList.toggle('active', i18n.lang === 'es');
      document.getElementById('authBtnEN').classList.toggle('active', i18n.lang === 'en');
      // authSubmit no lleva data-i18n (su texto depende del modo) — sin esto,
      // un idioma restaurado distinto de ES lo dejaba en español al arrancar.
      document.getElementById('authSubmit').textContent =
        i18n.t(this._mode === 'login' ? 'auth_login_tab' : 'auth_submit_register');
      document.getElementById('authBtnES').setAttribute('aria-pressed', String(i18n.lang === 'es'));
      document.getElementById('authBtnEN').setAttribute('aria-pressed', String(i18n.lang === 'en'));
    }

    // Listeners ANTES del early-return de fallo de carga: los handlers ya
    // comprueban !supabaseClient por su cuenta, y sin esto la ruta de fallo
    // dejaba el switcher de idioma muerto y el <form> sin el preventDefault
    // del handler de submit (una submission nativa haría GET con name=email/
    // password en la URL — hoy lo frena el botón deshabilitado, pero no debe
    // depender de eso).
    this._bindEvents();
    // Botón de feedback (2026-12-05): vive en landing y app, así que lo arranca
    // Auth (corre siempre). Opcional: sin feedback.js la app sigue sin botón.
    if (typeof Feedback !== 'undefined') Feedback.init();
    // Temporada navideña ANTES de decidir landing o app: el arranque con
    // sesión nunca pasa por _showAuthScreen y la app también se decora.
    this._applySeason();

    if (!supabaseClient) {
      this._showLoadFailure();
      return;
    }

    supabaseClient.auth.onAuthStateChange(async (event, session) => {
      if (event === 'SIGNED_IN' && session) {
        // supabase-js puede re-emitir SIGNED_IN para el mismo usuario al
        // recuperar el foco de la pestaña (refresh de token). Si ya está
        // inicializada la app para este usuario, ignorarlo: si no, el
        // else-branch de _onAuthSuccess pisa App.state con la copia de la
        // nube (pudiendo perder XP no sincronizado aún) y re-navega la vista
        // actual, cortando un examen en curso.
        const sameUserAlreadyLoaded = App._initialized && this.user && this.user.id === session.user.id;
        this.user = session.user;
        if (sameUserAlreadyLoaded) return;
        await this._onAuthSuccess(session.user);
      } else if (event === 'PASSWORD_RECOVERY') {
        // El enlace del email de recuperación (S3, auditoría 2026-11-16). Si
        // la app ya está montada, pedir la nueva contraseña ahora; si no, la
        // marca hace que _onAuthSuccess la pida al terminar de entrar.
        this._recoveryPending = true;
        if (App._initialized) this._openPasswordReset();
      } else if (event === 'SIGNED_OUT') {
        this.user = null;
        this._authInProgress = false;
        // Auditoría 2026-11-16, S1/S7: soltar la cuenta saliente. Sin esto un
        // guardado pendiente o el examen en curso seguían escribiendo bajo su
        // id, y el listener de visibilitychange podía empujar su estado.
        window.CAMPUS_USER_ID = null;
        this._importedInWindow = false;
        if (typeof Sync !== 'undefined') {
          clearTimeout(Sync._saveTimer);
          Sync._dirty = false;
          Sync._reconciled = false;
        }
        if (typeof App !== 'undefined' && App.examTimer) {
          clearInterval(App.examTimer);
          App.examTimer = null;
        }
        if (typeof Monitoring !== 'undefined') Monitoring.clearUser();
        this._clearSavedView();
        this._showAuthScreen();
      }
    });

    const { data: { session } } = await supabaseClient.auth.getSession();
    if (session) {
      this.user = session.user;
      await this._onAuthSuccess(session.user);
    } else {
      this._clearSavedView();
      this._showAuthScreen();
    }
  },

  /* ===== AUTH ACTIONS ===== */
  async signInEmail(email, password) {
    const { error } = await supabaseClient.auth.signInWithPassword(
      { email, password, options: this._captchaOptions() });
    if (error) throw error;
  },

  async signUpEmail(email, password, name) {
    const options = Object.assign(name ? { data: { full_name: name } } : {}, this._captchaOptions());
    const { data, error } = await supabaseClient.auth.signUp({ email, password, options });
    if (error) throw error;
    if (data.user && !data.session) return 'confirm';
    return 'ok';
  },

  async signInGoogle() {
    const cleanUrl = window.location.origin + window.location.pathname;
    const { error } = await supabaseClient.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: cleanUrl }
    });
    if (error) throw error;
  },

  async signOut() {
    const { error } = await supabaseClient.auth.signOut();
    if (error) throw error;
  },

  /* ===== UI ===== */
  // Al quedarse sin sesión (logout, expiración, boot sin token) la vista
  // guardada se descarta: el siguiente login debe aterrizar SIEMPRE en el
  // dashboard (decisión 2026-07-26). La recarga CON sesión no pasa por aquí,
  // así que View Persistence sigue funcionando para F5 a mitad de estudio.
  // NO llamar desde _showAuthScreen: la ruta de fallo de CDN la muestra sin
  // saber si hay sesión y no debe borrar la vista de un usuario logueado.
  _clearSavedView() {
    try {
      localStorage.removeItem('mycampus_current_view');
    } catch (e) {}
  },

  /* ===== CAPTCHA (Cloudflare Turnstile, 2026-11-16) =====
     El script se inyecta SOLO al mostrar la pantalla de acceso y solo si hay
     site key: un usuario con sesión nunca descarga nada de Cloudflare. Render
     explícito; el token es de un solo uso → se resetea tras cada intento.
     Google OAuth no pasa por aquí (Google aplica su propio anti-abuso). */
  _loadCaptcha() {
    if (!this._captchaSiteKey || this._captchaState !== 'off') return;
    this._captchaState = 'loading';
    if (window.turnstile) { this._renderCaptcha(); return; }
    // Si la ventana de feedback (js/feedback.js) ya inyectó el script de
    // Cloudflare, se reutiliza esperando su load: nunca dos etiquetas (dos
    // cargas de api.js se pisan). Mismo cargador que Feedback._loadCaptcha.
    let s = null;
    try { s = document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]'); } catch (e) {}
    const injected = !s;
    if (injected) {
      s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
    }
    const tag = s;
    // load solo dispara tras ejecutar el script → window.turnstile ya existe.
    tag.addEventListener('load', () => this._renderCaptcha());
    tag.addEventListener('error', () => {
      // Sin la etiqueta fallida, la ventana de feedback puede reintentar.
      try { if (typeof tag.remove === 'function') tag.remove(); } catch (e) {}
      this._captchaFailed();
    });
    if (injected) (document.head || document.body).appendChild(tag);
  },

  _renderCaptcha() {
    const el = document.getElementById('authCaptcha');
    if (!window.turnstile || !el) { this._captchaFailed(); return; }
    try {
      // 'normal' mide 300px fijos; en tarjetas más estrechas (móvil de 320px)
      // 'compact' (150px) evita desbordar. Se mide el FORMULARIO, no el
      // contenedor: vacío está en display:none y su ancho es 0.
      const host = el.parentElement || el;
      const w = host.clientWidth;
      const narrow = typeof w === 'number' && w > 0 && w < 300;
      this._captchaWidgetId = window.turnstile.render(el, {
        sitekey: this._captchaSiteKey,
        theme: 'dark', // la landing es dark-only (tokens --lp-*)
        size: narrow ? 'compact' : 'normal',
        language: (typeof i18n !== 'undefined' && i18n.lang) || 'auto',
        callback: (token) => { this._captchaToken = token; },
        'expired-callback': () => { this._captchaToken = null; },
        'error-callback': () => { this._captchaToken = null; },
      });
      this._captchaState = 'ready';
    } catch (e) {
      this._captchaFailed();
    }
  },

  // Sin el widget no se bloquea el envío en cliente: si el captcha está activo
  // en Supabase, el servidor rechazará y _getErrorMessage lo explica; si aún no
  // lo está, el login sigue funcionando. El aviso dice cómo salir (Google).
  _captchaFailed() {
    this._captchaState = 'failed';
    const msg = typeof i18n !== 'undefined'
      ? i18n.t('auth_captcha_load_failed')
      : 'No se pudo cargar la verificación anti-bots. Desactiva el bloqueador o usa Google.';
    this._showMessage(msg, 'error');
  },

  _captchaOptions() {
    return this._captchaToken ? { captchaToken: this._captchaToken } : {};
  },

  // Widget pintado pero sin resolver: el servidor lo rechazaría seguro.
  _captchaMissing() {
    return this._captchaState === 'ready' && !this._captchaToken;
  },

  _resetCaptcha() {
    this._captchaToken = null;
    if (this._captchaWidgetId !== null && window.turnstile && typeof window.turnstile.reset === 'function') {
      try { window.turnstile.reset(this._captchaWidgetId); } catch (e) {}
    }
  },

  _showAuthScreen() {
    document.getElementById('auth-screen').style.display = 'block';
    document.getElementById('app-container').style.display = 'none';
    document.body.classList.toggle('auth-visible', true); // feedback (2026-12-05)
    this._loadCaptcha();
    this._applySeason();
    // F1 (review final 2026-07-25): tras logout/expiración el scroll queda a
    // media página (heredado de la vista anterior) y la tarjeta de acceso
    // fuera de vista. Mismo patrón de guard que advanceLesson en js/app.js.
    if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  },

  /* ===== DECORACIÓN NAVIDEÑA DE LA LANDING (2026-12-04) =====
     Interruptor único: la clase `xmas` en #auth-screen. Todo el adorno vive
     oculto en index.html/styles.css salvo bajo `#auth-screen.xmas`, así que
     fuera de fechas (o sin JS) no se ve nada. Ventana: 1–25 de diciembre en
     hora local del visitante, cada año; el 26 se apaga sola. Gate: N33. */
  _isXmasSeason(date = new Date()) {
    return date.getMonth() === 11 && date.getDate() <= 25;
  },

  _applySeason(date) {
    const on = this._isXmasSeason(date);
    // App con sesión (2026-12-05): gorro en el logo del sidebar + luces en el
    // topbar, mismo interruptor y misma ventana. Sin nieve dentro de la app.
    const app = document.getElementById('app-container');
    if (app) app.classList.toggle('xmas', on);
    const screen = document.getElementById('auth-screen');
    if (!screen) return;
    screen.classList.toggle('xmas', on);
    const snow = document.getElementById('lpSnow');
    if (!snow) return;
    if (!on) { snow.innerHTML = ''; return; }
    if (snow.innerHTML) return; // ya nevando: reabrir la landing no duplica copos
    // Reduced motion: ni un copo (mismo criterio que el confetti del diploma).
    const reduce = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;
    let html = '';
    for (let i = 0; i < 28; i++) {
      const size = (3 + Math.random() * 5).toFixed(1);
      const left = (Math.random() * 100).toFixed(2);
      const dur = (9 + Math.random() * 9).toFixed(1);
      const delay = (-Math.random() * 18).toFixed(1); // negativo: la pantalla ya arranca con nieve
      const drift = Math.round(-40 + Math.random() * 80);
      const op = (0.35 + Math.random() * 0.5).toFixed(2);
      html += `<span class="lp-flake" style="left:${left}%;width:${size}px;height:${size}px;`
        + `animation-duration:${dur}s;animation-delay:${delay}s;opacity:${op};--drift:${drift}px"></span>`;
    }
    snow.innerHTML = html;
  },

  // body.auth-visible (2026-12-05): en la landing el botón de feedback ocupa
  // el sitio del café; la ponen _showAuthScreen y la ruta de fallo de carga.
  _hideAuthScreen() {
    document.getElementById('auth-screen').style.display = 'none';
    document.getElementById('app-container').style.display = 'block';
    document.body.classList.toggle('auth-visible', false);
  },

  async _onAuthSuccess(user) {
    if (this._authInProgress) return;
    this._authInProgress = true;

    // Si algún <script> de index.html falló al cargar (reordenado, bloqueado,
    // 404), mejor avisar aquí con un mensaje claro que dejar que App.init()
    // reviente más adelante con un error críptico a mitad de un render.
    // Sync incluido: no se usa dentro de App.init(), pero este mismo método
    // lo llama unas líneas más abajo — sin él aquí, un sync.js caído pasaba
    // la guarda, reventaba con ReferenceError y dejaba _authInProgress
    // atascado en true (logins posteriores retornaban en silencio).
    const required = { App: typeof App, i18n: typeof i18n, CHAPTERS: typeof CHAPTERS,
      QUESTIONS: typeof QUESTIONS, Gamification: typeof Gamification,
      AvatarSelector: typeof AvatarSelector, Onboarding: typeof Onboarding,
      Sync: typeof Sync };
    const missing = Object.keys(required).filter(k => required[k] === 'undefined');
    if (missing.length) {
      console.error('[Auth] Módulos requeridos no cargados (¿se reordenó o falló algún <script> de index.html?):', missing.join(', '));
      const msg = typeof i18n !== 'undefined'
        ? i18n.t('auth_missing_modules_msg')
        : 'Error al cargar la aplicación. Recarga la página; si el problema persiste, contacta soporte.';
      this._showMessage(msg, 'error');
      this._authInProgress = false;
      return;
    }

    this._hideAuthScreen();
    this._updateUserUI(user);
    window.CAMPUS_USER_ID = user.id;
    if (typeof Monitoring !== 'undefined') Monitoring.identify(user.id);

    // Limpiar tokens OAuth del URL para no contaminar futuros logins
    if (window.location.hash) {
      history.replaceState(null, '', window.location.pathname);
    }

    if (!App._initialized) {
      // Iniciar la app inmediatamente con estado local para que los clicks funcionen
      const localState = App.loadState();
      // Frescura pre-init (2026-07-22): capturar el sello ANTES de que App.init
      // escriba. En un arranque limpio (tras "Clear site data") el estado local
      // real era vacío/sin sello → ts 0. Sin esto, init() reescribe localStorage
      // con un sello fresco y loadState creería que el vacío es más nuevo que la
      // nube, subiéndolo encima del progreso real. Es un número, no la referencia:
      // App.init muta localState.
      const preInitLocalTs = (localState && localState._updatedAt) || 0;
      App.init(localState);
      AvatarSelector.init(user.id);
      setTimeout(() => Onboarding.start(user.id), 600);

      // Sello de App.state justo DESPUÉS de init: incluye el que init() estampó al
      // calcular la racha de bienvenida. Sirve para distinguir ese sello de arranque
      // de un cambio real que el usuario haga MIENTRAS resuelve el fetch de la nube.
      const postInitTs = (App.state && App.state._updatedAt) || 0;
      // Gate anti-pérdida: no empujar nada a la nube hasta terminar de reconciliar.
      Sync._reconciled = false;

      // Sincronizar con Supabase en segundo plano sin bloquear la UI.
      // loadState decide qué copia gana usando preInitLocalTs (no lo que init haya
      // reescrito). _shouldApplyCloud decide si volcar la copia ganadora sobre
      // App.state: en un arranque SIN base local (escenario "Clear site data") la
      // nube manda aunque init hubiera sellado el vacío; con base local real se
      // respetan los cambios in-window. No re-navegar si hay un examen en marcha.
      Sync.loadState(user.id, preInitLocalTs).then(cloudState => {
        if (this._shouldApplyCloud(cloudState, preInitLocalTs > 0,
              (App.state && App.state._updatedAt) || 0, postInitTs)) {
          App.state = cloudState;
          // Racha (2026-12-04): el cálculo de App.init se hizo sobre la copia
          // local y acaba de pisarlo la nube (que aún trae la fecha de estudio
          // anterior) — recalcular sobre el estado aplicado o el día de hoy
          // no cuenta y al día siguiente la racha vuelve a 1. Gate: N32.
          App.updateStreakAndDate();
          App.updateSidebar();
          const examEl = document.getElementById('examMode');
          const examRunning = examEl && examEl.style.display === 'block';
          if (!examRunning) App.navigate(App.currentView || 'dashboard');
        }
      }).catch(e => {
        console.warn('[Auth] Sync en segundo plano falló:', e.message);
      }).finally(() => {
        // Reconciliación terminada (éxito o error): reabrir el push a la nube y
        // volcar el estado ya reconciliado + cualquier cambio hecho en la ventana.
        Sync._reconciled = true;
        App.saveState();
        this._authInProgress = false;
      });
    } else {
      // Re-login sin recarga (logout → login, quizá con OTRA cuenta). Auditoría
      // 2026-11-16, S1: antes la frescura se tomaba de App.state, que aún era el
      // de la cuenta anterior — su sello reciente hacía que loadState creyera
      // "más nueva" una copia local vieja del usuario entrante y la subiera
      // encima de su progreso real de la nube; y durante la ventana de red el
      // usuario nuevo veía (y podía guardar bajo su clave) el estado ajeno.
      // Base = la copia local DEL USUARIO QUE ENTRA (CAMPUS_USER_ID ya apunta a
      // él), con el mismo sello pre-init que la rama de arranque.
      const localState = App.loadState();
      const preInitLocalTs = (localState && localState._updatedAt) || 0;
      App.state = localState;
      App.updateSidebar();
      if (typeof AvatarSelector.setUser === 'function') AvatarSelector.setUser(user.id);
      Sync._reconciled = false;
      Sync.loadState(user.id, preInitLocalTs).then(cloudState => {
        if (this._importedInWindow) return; // import explícito en la ventana: gana
        App.state = cloudState || App.loadState();
        App.updateStreakAndDate(); // ver rama de arranque (N32)
        App.updateSidebar();
        App.navigate(App.currentView || 'dashboard');
      }).catch(() => {
        App.state = App.loadState();
        App.updateStreakAndDate();
        App.updateSidebar();
        App.navigate(App.currentView || 'dashboard');
      }).finally(() => {
        Sync._reconciled = true;
        App.saveState();
        this._authInProgress = false;
      });
    }

    // Entrada por el enlace de recuperación (S3): la sesión ya es válida, falta
    // fijar la contraseña nueva — antes el enlace solo iniciaba sesión y la
    // contraseña olvidada nunca llegaba a cambiarse.
    if (this._recoveryPending) this._openPasswordReset();
  },

  /* ===== RECUPERACIÓN DE CONTRASEÑA (auditoría 2026-11-16, S3) ===== */
  _openPasswordReset() {
    const modal = document.getElementById('pwreset-modal');
    if (!modal) return;
    const input = document.getElementById('pwresetInput');
    if (input) input.value = '';
    this._pwresetMessage('');
    this._pwresetReturnFocusEl = (typeof document.activeElement === 'object') ? document.activeElement : null;
    modal.style.display = 'flex';
    if (input && typeof input.focus === 'function') input.focus();
  },

  _closePasswordReset() {
    const modal = document.getElementById('pwreset-modal');
    if (modal) modal.style.display = 'none';
    this._recoveryPending = false;
    const el = this._pwresetReturnFocusEl;
    if (el && typeof el.focus === 'function') el.focus();
    this._pwresetReturnFocusEl = null;
  },

  _pwresetMessage(text) {
    const el = document.getElementById('pwresetMessage');
    if (!el) return;
    el.textContent = text;
    el.style.display = text ? 'block' : 'none';
  },

  async _submitPasswordReset() {
    const input = document.getElementById('pwresetInput');
    const password = input ? input.value : '';
    if (!password) return;
    if (!supabaseClient) { this._pwresetMessage(i18n.t('auth_err_generic')); return; }
    const btn = document.getElementById('pwresetSubmit');
    if (btn) btn.disabled = true;
    try {
      const { error } = await supabaseClient.auth.updateUser({ password });
      if (error) throw error;
      this._closePasswordReset();
      if (typeof App !== 'undefined' && App.showToast) App.showToast(i18n.t('pw_reset_ok'), 'success');
    } catch (err) {
      this._pwresetMessage(this._getErrorMessage(err && err.message));
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  // ¿Volcar la copia ganadora de la nube sobre App.state tras reconciliar? (2026-07-22)
  // Puro y testeable (el arnés no puede correr App.init). cloudState es la copia que
  // loadState eligió como ganadora (nube, o local re-subida). Reglas:
  //   - Sin cloudState (usuario nuevo, sin fila en la nube): no aplicar, conservar local.
  //   - Sin base local (arranque tras "Clear site data", preInitLocalTs === 0): aplicar
  //     SIEMPRE la nube — cualquier acción hecha en la ventana se hizo sobre un estado
  //     vacío incompleto y no debe pisar el progreso real de la nube.
  //   - Con base local real: aplicar la nube salvo que el usuario haya hecho un cambio
  //     genuino en la ventana (su sello supera al de justo-después-de-init).
  _shouldApplyCloud(cloudState, hadLocalBase, appStateTs, postInitTs) {
    if (this._importedInWindow) return false;
    if (!cloudState) return false;
    if (!hadLocalBase) return true;
    const changedInWindow = (appStateTs || 0) > (postInitTs || 0);
    return !changedInWindow;
  },

  _updateUserUI(user) {
    const meta = user.user_metadata || {};
    const savedName = localStorage.getItem(`mycampus_displayname_${user.id}`);
    // i18n está garantizado aquí: _updateUserUI solo se llama después de que
    // _onAuthSuccess pase la guarda de módulos requeridos.
    const name = savedName || meta.full_name || meta.name || user.email?.split('@')[0] || i18n.t('student_fallback');
    const avatar = meta.avatar_url || meta.picture || null;

    const nameEl = document.getElementById('userName');
    if (nameEl) nameEl.textContent = name;

    const avatarEl = document.getElementById('userAvatar');
    if (avatarEl) {
      if (avatar) {
        // avatar_url viene de user_metadata, que el propio usuario puede
        // editar (updateUser) — construir el <img> vía DOM en vez de
        // interpolarlo en innerHTML evita que un valor malicioso se
        // interprete como marcado.
        avatarEl.textContent = '';
        const img = document.createElement('img');
        img.src = avatar;
        img.alt = 'avatar';
        img.style.width = '100%';
        img.style.height = '100%';
        img.style.borderRadius = '50%';
        img.style.objectFit = 'cover';
        avatarEl.appendChild(img);
      } else {
        avatarEl.textContent = name.charAt(0).toUpperCase();
      }
    }
  },

  _showMessage(text, type) {
    const el = document.getElementById('authMessage');
    el.textContent = text;
    el.className = `auth-message auth-message--${type}`;
    el.style.display = 'block';
  },

  _hideMessage() {
    document.getElementById('authMessage').style.display = 'none';
  },

  _showLoadFailure() {
    const msg = typeof i18n !== 'undefined'
      ? i18n.t('auth_load_failure_msg')
      : 'No se pudo cargar el servicio de autenticación. Comprueba tu conexión a internet y recarga la página.';
    this._showMessage(msg, 'error');
    document.getElementById('authSubmit').disabled = true;
    document.getElementById('authGoogle').disabled = true;
    // La landing sigue visible en esta ruta (no pasa por _showAuthScreen).
    document.body.classList.toggle('auth-visible', true);
    this._applySeason();
  },

  _setLoading(loading) {
    document.getElementById('authSubmit').disabled = loading;
    document.getElementById('authGoogle').disabled = loading;
    document.getElementById('authSubmit').classList.toggle('loading', loading);
  },

  _setAuthLang(lang) {
    i18n.setLang(lang);
    document.getElementById('authBtnES').classList.toggle('active', lang === 'es');
    document.getElementById('authBtnEN').classList.toggle('active', lang === 'en');
    document.getElementById('authBtnES').setAttribute('aria-pressed', String(lang === 'es'));
    document.getElementById('authBtnEN').setAttribute('aria-pressed', String(lang === 'en'));
    // authSubmit depende del modo (login/registro), no solo del idioma —
    // data-i18n lo pisaría con el texto de login siempre. Se refresca aquí.
    document.getElementById('authSubmit').textContent = this._mode === 'login' ? i18n.t('auth_login_tab') : i18n.t('auth_submit_register');
  },

  _switchMode(mode) {
    this._mode = mode;
    this._hideMessage();
    document.getElementById('tabLogin').classList.toggle('active', mode === 'login');
    document.getElementById('tabRegister').classList.toggle('active', mode === 'register');
    document.getElementById('authSubmit').textContent = mode === 'login' ? i18n.t('auth_login_tab') : i18n.t('auth_submit_register');
    document.getElementById('authForgot').style.display = mode === 'login' ? 'block' : 'none';
    document.getElementById('fieldName').style.display = mode === 'register' ? 'flex' : 'none';
    // F4 (review final 2026-07-25): el input ya no es siempre "current-password"
    // ahora que el modo por defecto es Registrarse.
    document.getElementById('authPassword').setAttribute('autocomplete', mode === 'login' ? 'current-password' : 'new-password');
  },

  // CTAs de la landing: llevan a la tarjeta en el modo pedido y enfocan el
  // email. El scroll suave lo da el CSS (scroll-behavior con guard de
  // reduced-motion); typeof-guards para el DOM mockeado del harness.
  _goToAuthCard(mode) {
    this._switchMode(mode);
    const card = document.getElementById('acceso');
    if (card && typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ block: 'center' });
    }
    const email = document.getElementById('authEmail');
    if (email && typeof email.focus === 'function') {
      email.focus({ preventScroll: true });
    }
  },

  /* ===== EVENT BINDING ===== */
  _bindEvents() {
    document.getElementById('tabLogin').addEventListener('click', () => this._switchMode('login'));
    document.getElementById('tabRegister').addEventListener('click', () => this._switchMode('register'));

    // Landing: header "Iniciar sesión" y CTA final "Crear cuenta gratis".
    // preventDefault: el href="#acceso" queda como fallback sin JS.
    const signinLink = document.getElementById('lpSigninLink');
    if (signinLink) signinLink.addEventListener('click', (e) => { e.preventDefault(); this._goToAuthCard('login'); });
    const ctaBtn = document.getElementById('lpCtaBtn');
    if (ctaBtn) ctaBtn.addEventListener('click', (e) => { e.preventDefault(); this._goToAuthCard('register'); });

    document.getElementById('authBtnES').addEventListener('click', () => this._setAuthLang('es'));
    document.getElementById('authBtnEN').addEventListener('click', () => this._setAuthLang('en'));

    document.getElementById('authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!supabaseClient) { this._showLoadFailure(); return; }
      const email = document.getElementById('authEmail').value.trim();
      const password = document.getElementById('authPassword').value;
      const name = document.getElementById('authName').value.trim();
      if (!email || !password) return;
      if (this._captchaMissing()) {
        this._showMessage(i18n.t('auth_captcha_required'), 'error');
        return;
      }

      this._hideMessage();
      this._setLoading(true);

      try {
        if (this._mode === 'login') {
          await this.signInEmail(email, password);
        } else {
          const result = await this.signUpEmail(email, password, name);
          if (result === 'confirm') {
            this._showMessage(i18n.t('auth_confirm_email_msg'), 'success');
            this._setLoading(false);
            return;
          }
        }
      } catch (err) {
        this._showMessage(this._getErrorMessage(err.message), 'error');
        this._setLoading(false);
      } finally {
        this._resetCaptcha(); // token de un solo uso (éxito o fallo)
      }
    });

    document.getElementById('authGoogle').addEventListener('click', async () => {
      if (!supabaseClient) { this._showLoadFailure(); return; }
      this._hideMessage();
      this._setLoading(true);
      try {
        await this.signInGoogle();
      } catch (err) {
        this._showMessage(this._getErrorMessage(err.message), 'error');
        this._setLoading(false);
      }
    });

    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        try {
          if (window.CAMPUS_USER_ID && App.state) {
            await Sync.flushNow(window.CAMPUS_USER_ID, App.state);
          }
        } catch (e) {
          console.warn('Error al guardar estado antes de logout:', e);
        }
        await this.signOut();
      });
    }

    // Modal de nueva contraseña (S3). Escape/Cancelar cierran sin cambiarla:
    // la sesión ya es válida y el usuario puede volver a pedir el enlace.
    const pwForm = document.getElementById('pwresetForm');
    if (pwForm) {
      pwForm.addEventListener('submit', (e) => { e.preventDefault(); this._submitPasswordReset(); });
      document.getElementById('pwresetCancel').addEventListener('click', () => this._closePasswordReset());
      document.getElementById('pwreset-modal').addEventListener('keydown', (e) => {
        if (e.key === 'Escape') this._closePasswordReset();
      });
    }

    document.getElementById('authForgot').addEventListener('click', async (e) => {
      e.preventDefault();
      if (!supabaseClient) { this._showLoadFailure(); return; }
      const email = document.getElementById('authEmail').value.trim();
      if (!email) {
        this._showMessage(i18n.t('auth_enter_email_first'), 'error');
        return;
      }
      if (this._captchaMissing()) {
        this._showMessage(i18n.t('auth_captcha_required'), 'error');
        return;
      }
      // URL limpia (sin hash/query), igual que el redirect de Google OAuth.
      const { error } = await supabaseClient.auth.resetPasswordForEmail(email, Object.assign({
        redirectTo: window.location.origin + window.location.pathname
      }, this._captchaOptions()));
      this._resetCaptcha();
      if (error) {
        this._showMessage(this._getErrorMessage(error.message), 'error');
      } else {
        this._showMessage(i18n.t('auth_reset_sent_msg'), 'success');
      }
    });
  },

  _getErrorMessage(msg) {
    if (!msg) return i18n.t('auth_err_generic');
    if (msg.includes('Invalid login credentials')) return i18n.t('auth_err_invalid_credentials');
    if (msg.includes('Email not confirmed')) return i18n.t('auth_err_email_not_confirmed');
    if (msg.includes('User already registered')) return i18n.t('auth_err_already_registered');
    if (msg.includes('Password should be at least')) return i18n.t('auth_err_password_length');
    if (msg.includes('Unable to validate email')) return i18n.t('auth_err_invalid_email');
    if (msg.includes('rate limit')) return i18n.t('auth_err_rate_limit');
    if (msg.includes('should be different from the old password')) return i18n.t('auth_err_same_password');
    // Protección de contraseñas filtradas (HaveIBeenPwned) activada en Supabase.
    if (/known to be weak|easy to guess|pwned/i.test(msg)) return i18n.t('auth_err_weak_password');
    if (/captcha/i.test(msg)) return i18n.t('auth_err_captcha');
    return msg;
  }
};
