/* ===================================================
   MyCampus ISTQB — Feedback (2026-12-05)
   Botón flotante «Deja tu feedback» + ventana con estrellas, tipo y
   comentario. Visible en la landing y en la app (vive a nivel de <body>).
   El envío va a la Edge Function submit-feedback, que valida, aplica las
   trampas antibot, verifica Turnstile en servidor y limita envíos. El
   cliente NUNCA manda user_id (lo deduce la función del token de sesión).
   El resultado se informa DENTRO de la ventana (no con toasts: en la
   landing #toastContainer está oculto dentro de #app-container).
   =================================================== */

/* Región fija de la Edge Function: París (eu-west-3).
   https://supabase.com/docs/guides/functions/regional-invocation
   Por defecto Supabase ejecuta la función en la región más cercana al
   usuario; privacy.html promete que el feedback se TRATA en la UE, así que
   se fija con el parámetro de consulta forceFunctionRegion (no con la
   cabecera x-region: un parámetro no añade cabeceras y no toca CORS).
   Contrapartida aceptada: con región fija no hay conmutación a otra región
   si París cae (el envío fallaría con fb_error, la app sigue funcionando). */
const FEEDBACK_FN_REGION = 'eu-west-3';

const Feedback = {
  COOLDOWN_KEY: 'mycampus_feedback_until',
  COOLDOWN_MS: 10 * 60 * 1000,
  // El servidor nunca pide más de 1 h de espera (retryAfterSec máximo 3600).
  // Un valor guardado más lejano es una manipulación o un error: se recorta.
  MAX_COOLDOWN_MS: 60 * 60 * 1000,
  // Tope de setTimeout en los navegadores (2^31-1 ms): por encima dispara ya.
  MAX_TIMER_MS: 2147483647,
  // Mismo umbral que MIN_ELAPSED_MS en logic.mjs (trampa de tiempo).
  MIN_ELAPSED_MS: 3000,
  MAX_COMMENT: 1000,
  KINDS: ['opinion', 'bug', 'suggestion'],
  _KIND_IDS: { opinion: 'fbKindOpinion', bug: 'fbKindBug', suggestion: 'fbKindSuggestion' },

  _bound: false,
  _rating: 0,
  _kind: 'opinion',
  _openedAt: 0,
  _sending: false,
  _returnFocusEl: null,
  _cooldownTimer: null,
  // Turnstile propio (#fbCaptcha), independiente del de la tarjeta de acceso.
  // Estados: 'off' → 'loading' → 'ready' | 'failed'.
  _captchaState: 'off',
  _captchaToken: null,
  _captchaWidgetId: null,
  // Tema e idioma con los que se pintó el widget (para re-pintarlo si cambian).
  _captchaRenderedTheme: null,
  _captchaRenderedLang: null,

  _el(id) { return document.getElementById(id); },
  // Reloj y espera inyectables: el arnés (N34) los sustituye por un reloj
  // virtual para probar la espera de la trampa de tiempo sin dormir 3 s.
  _now() { return Date.now(); },
  _sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); },
  _endpoint() {
    return SUPABASE_URL + '/functions/v1/submit-feedback?forceFunctionRegion=' + FEEDBACK_FN_REGION;
  },
  _t(key) { return typeof i18n !== 'undefined' ? i18n.t(key) : key; },
  // Sustitución de parámetros sin regex (ni patrones $ de replace): el
  // resultado solo va a textContent/aria-label, nunca a innerHTML.
  _fmt(key, params) {
    let s = this._t(key);
    Object.keys(params || {}).forEach(k => { s = s.split('{' + k + '}').join(String(params[k])); });
    return s;
  },
  _siteKey() {
    return (typeof TURNSTILE_SITE_KEY !== 'undefined' && TURNSTILE_SITE_KEY) ? TURNSTILE_SITE_KEY : '';
  },

  /* ===== INIT (idempotente) ===== */
  init() {
    if (this._bound) { this._applyCooldown(); return; }
    const fab = this._el('fbFab');
    const modal = this._el('feedback-modal');
    if (!fab || !modal) return; // markup ausente: la app funciona sin botón
    this._bound = true;

    fab.addEventListener('click', () => this.open());

    // Escape y trampa de Tab dentro de la ventana. stopPropagation en Escape:
    // el keydown delegado de App (en document) cerraría también el drawer.
    modal.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
        this.close();
      } else if (e.key === 'Tab') {
        this._trapTab(e);
      }
    });
    modal.addEventListener('click', (e) => { if (e.target === modal) this.close(); });

    // Estrellas: radiogroup con roving tabindex.
    for (let n = 1; n <= 5; n++) {
      const b = this._el('fbStar' + n);
      if (!b) continue;
      b.addEventListener('click', () => this._setRating(n));
      b.addEventListener('keydown', (e) => this._radioKey(e, n - 1, 5, (i) => this._setRating(i + 1, true)));
    }
    // Tipo: otro radiogroup.
    this.KINDS.forEach((k, idx) => {
      const b = this._el(this._KIND_IDS[k]);
      if (!b) return;
      b.addEventListener('click', () => this._setKind(k));
      b.addEventListener('keydown', (e) => this._radioKey(e, idx, this.KINDS.length, (i) => this._setKind(this.KINDS[i], true)));
    });

    const comment = this._el('fbComment');
    if (comment) comment.addEventListener('input', () => this._updateCount());

    const form = this._el('fbForm');
    if (form) form.addEventListener('submit', (e) => { if (e && e.preventDefault) e.preventDefault(); this.submit(); });
    const cancel = this._el('fbCancel');
    if (cancel) cancel.addEventListener('click', () => this.close());
    const doneClose = this._el('fbDoneClose');
    if (doneClose) doneClose.addEventListener('click', () => this.close());

    this._applyCooldown();
  },

  /* ===== ENFRIAMIENTO (experiencia de usuario; el límite real es del servidor) ===== */
  // Un valor más allá de ahora + 1 h (MAX_COOLDOWN_MS) no lo ha puesto este
  // cliente (el servidor nunca pide más): se RECORTA a ahora + 1 h y se
  // reescribe. Recortar (y no borrar) respeta una espera legítima sin dejar
  // que un valor manipulado bloquee el botón 30 días. Reescribirlo es
  // necesario: si solo se recortara al leer, «ahora + 1 h» se movería con el
  // reloj y el enfriamiento no caducaría nunca.
  _cooldownUntil() {
    try {
      let v = Number(localStorage.getItem(this.COOLDOWN_KEY));
      if (!Number.isFinite(v)) return 0;
      const max = Date.now() + this.MAX_COOLDOWN_MS;
      if (v > max) {
        v = max;
        try { localStorage.setItem(this.COOLDOWN_KEY, String(v)); } catch (e) {}
      }
      return v;
    } catch (e) { return 0; }
  },

  // Retardo del temporizador de reactivación, nunca por encima de 2^31-1 ms.
  _cooldownDelay(left) { return Math.min(left + 50, this.MAX_TIMER_MS); },

  _cooldownLeftMs(now) {
    const left = this._cooldownUntil() - (typeof now === 'number' ? now : Date.now());
    return left > 0 ? left : 0;
  },

  _setCooldown(ms) {
    const capped = Math.min(Math.max(0, ms), this.MAX_COOLDOWN_MS);
    try { localStorage.setItem(this.COOLDOWN_KEY, String(Date.now() + capped)); } catch (e) {}
    this._applyCooldown();
  },

  // Nunca `disabled` real: el clic debe seguir llegando para explicar la espera.
  _applyCooldown() {
    const fab = this._el('fbFab');
    if (this._cooldownTimer) { clearTimeout(this._cooldownTimer); this._cooldownTimer = null; }
    const left = this._cooldownLeftMs();
    if (fab) {
      if (left > 0) fab.setAttribute('aria-disabled', 'true');
      else fab.removeAttribute('aria-disabled');
      fab.classList.toggle('fb-cooling', left > 0);
    }
    if (left > 0) this._cooldownTimer = setTimeout(() => this._applyCooldown(), this._cooldownDelay(left));
  },

  _minutesLeft(ms) { return Math.max(1, Math.ceil(ms / 60000)); },

  /* ===== VENTANA ===== */
  _isLanding() {
    return !!(document.body && document.body.classList && document.body.classList.contains('auth-visible'));
  },

  open() {
    const modal = this._el('feedback-modal');
    if (!modal) return;
    this._returnFocusEl = (document.activeElement && typeof document.activeElement === 'object')
      ? document.activeElement : null;
    modal.style.display = 'flex';

    const left = this._cooldownLeftMs();
    if (left > 0) {
      this._showDone(this._t('fb_label'), this._fmt('fb_cooldown', { min: this._minutesLeft(left) }));
      return;
    }

    this._showForm();
    this._resetForm();
    this._openedAt = this._now();
    this._loadCaptcha();
    const first = this._el('fbStar1');
    if (first && typeof first.focus === 'function') first.focus();
  },

  close() {
    const modal = this._el('feedback-modal');
    if (modal) modal.style.display = 'none';
    const fab = this._el('fbFab');
    const el = this._returnFocusEl || fab;
    this._returnFocusEl = null;
    if (el && typeof el.focus === 'function') el.focus();
  },

  _showForm() {
    const form = this._el('fbForm'), done = this._el('fbDone'), modal = this._el('feedback-modal');
    if (form) form.style.display = '';
    if (done) done.style.display = 'none';
    if (modal) modal.setAttribute('aria-labelledby', 'fbTitle');
  },

  // Estado final («¡Gracias!» o «espera»): sin formulario ni captcha.
  _showDone(title, text) {
    const form = this._el('fbForm'), done = this._el('fbDone'), modal = this._el('feedback-modal');
    if (form) form.style.display = 'none';
    if (done) done.style.display = '';
    if (modal) modal.setAttribute('aria-labelledby', 'fbDoneTitle');
    const t = this._el('fbDoneTitle'); if (t) t.textContent = title;
    const p = this._el('fbDoneText'); if (p) p.textContent = text;
    const btn = this._el('fbDoneClose');
    if (btn && typeof btn.focus === 'function') btn.focus();
  },

  _resetForm() {
    this._setRating(0);
    this._setKind('opinion');
    const c = this._el('fbComment'); if (c) c.value = '';
    const hp = this._el('fbHp'); if (hp) hp.value = '';
    this._updateCount();
    this._message('');
    this._setSending(false);
    // Etiquetas accesibles de las estrellas en el idioma vigente.
    for (let n = 1; n <= 5; n++) {
      const b = this._el('fbStar' + n);
      if (b) b.setAttribute('aria-label', this._fmt('fb_star_aria', { n }));
    }
  },

  _message(text, type) {
    const el = this._el('fbMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'fb-msg' + (type ? ' fb-msg--' + type : '');
    el.style.display = text ? 'block' : 'none';
  },

  _updateCount() {
    const c = this._el('fbComment'), out = this._el('fbCount');
    if (!out) return;
    const len = c && typeof c.value === 'string' ? c.value.length : 0;
    out.textContent = len + '/' + this.MAX_COMMENT;
  },

  _setSending(on) {
    this._sending = on;
    const btn = this._el('fbSubmit');
    if (!btn) return;
    btn.disabled = on;
    btn.textContent = this._t(on ? 'fb_sending' : 'fb_send');
  },

  /* ===== RADIOGROUPS (teclado propio: en la landing no corre el keydown de App) ===== */
  _setRating(n, focus) {
    this._rating = n;
    for (let i = 1; i <= 5; i++) {
      const b = this._el('fbStar' + i);
      if (!b) continue;
      b.setAttribute('aria-checked', String(i === n));
      // Roving: tabulable la marcada, o la primera si no hay ninguna.
      b.setAttribute('tabindex', (i === n || (n === 0 && i === 1)) ? '0' : '-1');
      b.classList.toggle('fb-star--on', i <= n);
    }
    if (focus) { const b = this._el('fbStar' + n); if (b && typeof b.focus === 'function') b.focus(); }
  },

  _setKind(kind, focus) {
    if (this.KINDS.indexOf(kind) === -1) return;
    this._kind = kind;
    this.KINDS.forEach(k => {
      const b = this._el(this._KIND_IDS[k]);
      if (!b) return;
      b.setAttribute('aria-checked', String(k === kind));
      b.setAttribute('tabindex', k === kind ? '0' : '-1');
    });
    if (focus) { const b = this._el(this._KIND_IDS[kind]); if (b && typeof b.focus === 'function') b.focus(); }
  },

  // Patrón ARIA radiogroup: flechas mueven y seleccionan (con vuelta), Home/End
  // a los extremos, Espacio/Enter seleccionan el actual (preventDefault: ni
  // scroll ni doble disparo del clic nativo).
  _radioKey(e, idx, count, select) {
    let next = null;
    switch (e.key) {
      case 'ArrowRight': case 'ArrowDown': next = (idx + 1) % count; break;
      case 'ArrowLeft': case 'ArrowUp': next = (idx - 1 + count) % count; break;
      case 'Home': next = 0; break;
      case 'End': next = count - 1; break;
      case ' ': case 'Spacebar': case 'Enter': next = idx; break;
      default: return;
    }
    if (e.preventDefault) e.preventDefault();
    select(next);
  },

  // Trampa de foco: Tab no sale de la ventana mientras está abierta.
  _trapTab(e) {
    const modal = this._el('feedback-modal');
    if (!modal || typeof modal.querySelectorAll !== 'function') return;
    const sel = 'button:not([disabled]), textarea, input:not([tabindex="-1"]), iframe, [tabindex="0"]';
    const items = Array.prototype.filter.call(modal.querySelectorAll(sel),
      el => el.offsetParent !== null && el.getAttribute('tabindex') !== '-1');
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  },

  /* ===== CAPTCHA (Turnstile en #fbCaptcha, action 'feedback') =====
     Se carga solo al abrir la ventana. Si la tarjeta de acceso ya inyectó el
     script de Cloudflare, se reutiliza (window.turnstile o su evento load):
     nunca se inyecta dos veces. */
  _findScript() {
    try { return document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]'); } catch (e) { return null; }
  },

  _captchaTheme() {
    const bodyTheme = document.body && document.body.getAttribute ? document.body.getAttribute('data-theme') : null;
    return this._isLanding() ? 'dark' : (bodyTheme === 'light' ? 'light' : 'dark');
  },
  _captchaLang() { return (typeof i18n !== 'undefined' && i18n.lang) || 'auto'; },

  _loadCaptcha() {
    if (!this._siteKey()) { this._captchaState = 'failed'; return; }
    const hasTs = typeof window !== 'undefined' && !!window.turnstile;
    // Recuperación de 'failed': un fallo de carga quita su <script> (ver el
    // listener de error), así que sin etiqueta se puede reintentar; y si
    // window.turnstile ya existe (la cargó otro), basta con pintar.
    if (this._captchaState === 'failed') {
      if (hasTs || !this._findScript()) this._captchaState = 'off';
      else return;
    }
    if (this._captchaState === 'ready') {
      // Widget pintado con otro tema (login/logout, cambio de tema) u otro
      // idioma: Turnstile no los cambia en caliente → quitar y re-pintar.
      if (this._captchaRenderedTheme !== this._captchaTheme() || this._captchaRenderedLang !== this._captchaLang()) {
        this._removeCaptcha();
        this._renderCaptcha();
      } else {
        this._resetCaptcha();
      }
      return;
    }
    if (this._captchaState === 'loading') return;
    this._captchaState = 'loading';
    if (hasTs) { this._renderCaptcha(); return; }
    let s = this._findScript();
    // El script de la tarjeta de acceso falló y su etiqueta sigue ahí: su
    // evento load no llegará nunca. Solo cuenta si NO hay window.turnstile
    // (ya comprobado arriba).
    if (s && typeof Auth !== 'undefined' && Auth._captchaState === 'failed') { this._captchaState = 'failed'; return; }
    if (!s) {
      s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      (document.head || document.body).appendChild(s);
    }
    const tag = s;
    tag.addEventListener('load', () => this._renderCaptcha());
    tag.addEventListener('error', () => {
      this._captchaState = 'failed';
      // Sin la etiqueta fallida, la próxima apertura puede reintentar.
      try { if (typeof tag.remove === 'function') tag.remove(); } catch (e) {}
    });
  },

  _removeCaptcha() {
    if (this._captchaWidgetId !== null && window.turnstile && typeof window.turnstile.remove === 'function') {
      try { window.turnstile.remove(this._captchaWidgetId); } catch (e) {}
    }
    this._captchaWidgetId = null;
    this._captchaToken = null;
  },

  _renderCaptcha() {
    const el = this._el('fbCaptcha');
    if (!window.turnstile || !el) { this._captchaState = 'failed'; return; }
    try {
      const form = this._el('fbForm');
      const w = form && form.clientWidth;
      const narrow = typeof w === 'number' && w > 0 && w < 300;
      const theme = this._captchaTheme(), language = this._captchaLang();
      this._captchaWidgetId = window.turnstile.render(el, {
        sitekey: this._siteKey(),
        action: 'feedback',
        theme,
        size: narrow ? 'compact' : 'normal',
        language,
        callback: (token) => { this._captchaToken = token; },
        'expired-callback': () => { this._captchaToken = null; },
        'error-callback': () => { this._captchaToken = null; },
      });
      this._captchaRenderedTheme = theme;
      this._captchaRenderedLang = language;
      this._captchaState = 'ready';
    } catch (e) {
      this._captchaState = 'failed';
    }
  },

  _resetCaptcha() {
    this._captchaToken = null;
    if (this._captchaWidgetId !== null && window.turnstile && typeof window.turnstile.reset === 'function') {
      try { window.turnstile.reset(this._captchaWidgetId); } catch (e) {}
    }
  },

  /* ===== ENVÍO ===== */
  _page() {
    if (this._isLanding()) return 'landing';
    const v = (typeof App !== 'undefined' && App && typeof App.currentView === 'string') ? App.currentView : '';
    return /^[a-z-]{1,30}$/.test(v) ? v : 'app';
  },

  _buildPayload(token) {
    const c = this._el('fbComment'), hp = this._el('fbHp');
    const comment = (c && typeof c.value === 'string' ? c.value : '').slice(0, this.MAX_COMMENT);
    const lang = (typeof i18n !== 'undefined' && (i18n.lang === 'en' || i18n.lang === 'es')) ? i18n.lang : 'es';
    return {
      rating: this._rating,
      kind: this._kind,
      comment,
      lang,
      page: this._page(),
      captchaToken: token,
      hp: hp && typeof hp.value === 'string' ? hp.value : '',
      elapsedMs: Math.max(0, this._now() - (this._openedAt || this._now())),
    };
  },

  async _accessToken() {
    try {
      const { data } = await supabaseClient.auth.getSession();
      return (data && data.session && data.session.access_token) || null;
    } catch (e) { return null; }
  },

  async submit() {
    if (this._sending) return;
    if (!(this._rating >= 1 && this._rating <= 5)) { this._message(this._t('fb_need_rating'), 'error'); return; }
    const token = this._captchaToken;
    if (!token) {
      // Widget cargando o pintado sin resolver: pedir la verificación. Sin
      // site key o con Cloudflare bloqueado no hay forma de obtener token y el
      // servidor lo rechazaría siempre: error genérico, sin enviar.
      const pending = this._captchaState === 'ready' || this._captchaState === 'loading';
      this._message(this._t(pending ? 'fb_need_captcha' : 'fb_error'), 'error');
      return;
    }
    if (typeof supabaseClient === 'undefined' || !supabaseClient
        || typeof SUPABASE_URL === 'undefined' || typeof SUPABASE_ANON_KEY === 'undefined') {
      this._message(this._t('fb_error'), 'error');
      return;
    }

    this._message('');
    this._setSending(true);
    let status = 0, data = null, res = null;
    try {
      // Trampa de tiempo: el servidor descarta EN SILENCIO (200 falso) los
      // envíos con elapsedMs < 3000. Una persona rápida (estrella + captcha
      // resuelto al instante) perdería su feedback sin saberlo, así que el
      // cliente espera lo que falte (+100 ms de margen) en estado «enviando»
      // antes de mandar. Espera con setTimeout (nunca transitionend).
      const waitMs = this.MIN_ELAPSED_MS - (this._now() - (this._openedAt || 0));
      if (this._openedAt && waitMs > 0) await this._sleep(waitMs + 100);
      const payload = this._buildPayload(token);
      const accessToken = await this._accessToken();
      res = await fetch(this._endpoint(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: 'Bearer ' + (accessToken || SUPABASE_ANON_KEY),
        },
        body: JSON.stringify(payload),
      });
      status = (res && res.status) || 0;
      try { data = res && typeof res.json === 'function' ? await res.json() : null; } catch (e) { data = null; }
    } catch (e) {
      status = 0; // red caída
    } finally {
      this._resetCaptcha(); // token de un solo uso, pase lo que pase
      this._setSending(false);
    }

    if (status === 200) {
      this._setCooldown(this.COOLDOWN_MS);
      this._showDone(this._t('fb_thanks_title'), this._t('fb_thanks'));
    } else if (status === 429) {
      let sec = Number(data && data.retryAfterSec);
      if (!(sec > 0) && res && res.headers && typeof res.headers.get === 'function') {
        sec = Number(res.headers.get('Retry-After'));
      }
      if (!(sec > 0)) sec = this.COOLDOWN_MS / 1000;
      const waitMs = Math.min(sec * 1000, this.MAX_COOLDOWN_MS);
      this._setCooldown(waitMs);
      this._showDone(this._t('fb_label'), this._fmt('fb_cooldown', { min: this._minutesLeft(waitMs) }));
    } else if (status === 403) {
      this._message(this._t('fb_captcha_failed'), 'error');
    } else {
      // 400/500/503/red: error temporal; el formulario conserva lo escrito.
      this._message(this._t('fb_error'), 'error');
    }
  },
};
