/* Arnés de verificación de runtime — dev-only, nunca servido al navegador.
   Carga los módulos reales de js/ en un DOM mínimo mockeado (sin navegador,
   sin npm install) y ejercita los comportamientos corregidos en la pasada de
   remediación 2026-07-04 y su re-auditoría. Hermano de validate-*.js: se
   ejecuta con `node scripts/verify-runtime.js` y sale con código 1 si algo
   falla. Si añades un fix de comportamiento en js/, añade aquí su chequeo. */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ORDER = ['config.js', 'monitoring.js', 'i18n.js', 'content.js', 'questions.js', 'gamification.js',
  'app.js', 'onboarding.js', 'avatar.js', 'sync.js', 'feedback.js', 'auth.js'];

/* ===== Mock DOM mínimo ===== */
function makeEl(id) {
  const el = {
    id, tagName: 'DIV', style: {}, dataset: {}, _attrs: {}, _listeners: {}, _children: [],
    innerHTML: '', textContent: '', value: '', placeholder: '', title: '', disabled: false,
    offsetHeight: 0,
    classList: {
      _s: new Set(),
      add(...c) { c.forEach(x => this._s.add(x)); },
      remove(...c) { c.forEach(x => this._s.delete(x)); },
      contains(c) { return this._s.has(c); },
      toggle(c, force) {
        const on = force === undefined ? !this._s.has(c) : !!force;
        on ? this._s.add(c) : this._s.delete(c);
        return on;
      },
    },
    addEventListener(t, fn) { (el._listeners[t] = el._listeners[t] || []).push(fn); },
    appendChild(c) { el._children.push(c); return c; },
    removeChild() {}, remove() { el._removed = true; }, focus() {}, select() {}, blur() {},
    setAttribute(k, v) { el._attrs[k] = v; },
    getAttribute(k) { return k in el._attrs ? el._attrs[k] : null; },
    removeAttribute(k) { delete el._attrs[k]; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    insertAdjacentHTML() {}, insertAdjacentElement() {}, replaceWith() {},
    getBoundingClientRect() { return { top: 0, left: 0, right: 100, bottom: 40, width: 100, height: 40 }; },
  };
  return el;
}

function makeDocument() {
  const doc = {
    _els: new Map(), _qs: new Map(), _listeners: {}, visibilityState: 'visible',
    getElementById(id) {
      if (!this._els.has(id)) this._els.set(id, makeEl(id));
      return this._els.get(id);
    },
    querySelector(sel) {
      // script[src*="…"] (cargadores de Turnstile, N31/N34): como un DOM real,
      // solo devuelve un <script> inyectado (y no retirado) cuyo src contenga
      // el fragmento; si no hay ninguno, null.
      const scriptSel = /^script\[src\*="([^"]+)"\]$/.exec(sel);
      if (scriptSel) {
        return this.body._children.find(c => c.tagName === 'SCRIPT' && !c._removed
          && typeof c.src === 'string' && c.src.includes(scriptSel[1])) || null;
      }
      if (!this._qs.has(sel)) this._qs.set(sel, makeEl('qs:' + sel));
      return this._qs.get(sel);
    },
    querySelectorAll() { return []; },
    addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
    createElement(tag) { const e = makeEl(''); e.tagName = tag.toUpperCase(); return e; },
    body: makeEl('body'),
    documentElement: makeEl('html'),
  };
  return doc;
}

function makeLocalStorage() {
  const store = new Map();
  return {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
  };
}

function makeSupabaseMock(opts = {}) {
  const calls = { upserts: [], deletes: [] };
  const client = {
    _calls: calls,
    auth: {
      onAuthStateChange(cb) { calls.authStateCb = cb; return { data: { subscription: {} } }; },
      getSession: async () => ({ data: { session: 'session' in opts ? opts.session : { access_token: 'tok-mock' } } }),
      signOut: async () => ({ error: null }),
      signInWithPassword: async (creds) => { calls.signIn = creds; return { error: null }; },
      signUp: async (creds) => { calls.signUp = creds; return { data: { user: {}, session: null }, error: null }; },
      resetPasswordForEmail: async (email, o) => { calls.resetPw = { email, o }; return { error: null }; },
      updateUser: async (attrs) => {
        calls.updateUser = attrs;
        return { error: opts.updateUserError || null };
      },
    },
    from(table) {
      const chain = {
        select() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        gt() { return chain; },
        eq() { return chain; },
        single: async () => opts.singleResult || { data: null, error: { code: 'PGRST116' } },
        upsert: async (row) => { calls.upserts.push({ table, ...row }); return { error: null }; },
        delete() { calls.deletes.push({ table }); return { eq: async () => ({ error: null }) }; },
        // Los selects de lista/count se esperan directamente (thenable): consumen
        // opts.selectQueue en orden, o un resultado vacío por defecto.
        then(resolve) {
          resolve((opts.selectQueue && opts.selectQueue.length)
            ? opts.selectQueue.shift()
            : { data: [], count: 0, error: null });
        },
      };
      return chain;
    },
  };
  return client;
}

function makeSentryMock(opts = {}) {
  const calls = { inits: [], setUsers: [] };
  const client = {
    _calls: calls,
    init(initOpts) {
      calls.inits.push(initOpts);
      if (opts.throwOnInit) throw new Error('sdk-init-boom');
    },
    setUser(u) { calls.setUsers.push(u); },
  };
  return client;
}

/* ===== Carga de módulos con scope compartido (emula <script> secuenciales) ===== */
function loadApp(opts = {}) {
  const exclude = opts.exclude || [];
  const files = ORDER.filter(f => !exclude.includes(f));
  const src = files.map(f => fs.readFileSync(path.join(ROOT, 'js', f), 'utf8')).join('\n;\n');

  const doc = makeDocument();
  const ls = opts.localStorage || makeLocalStorage();
  const sb = 'supabase' in opts ? opts.supabase : makeSupabaseMock();
  const sentry = 'sentry' in opts ? opts.sentry : undefined;
  const calls = { fetches: [] };

  const win = {
    supabase: sb ? { createClient: () => sb } : undefined,
    Sentry: sentry,
    location: { origin: 'http://localhost', pathname: '/', hash: opts.hash || '', href: 'http://localhost/' },
    speechSynthesis: { cancel() {}, speak() {}, getVoices() { return []; }, speaking: false },
    innerWidth: 1280, innerHeight: 800,
    addEventListener() {},
  };
  const nav = opts.navigator || {};
  const fetchMock = (url, init) => {
    calls.fetches.push({ url, init });
    // opts.fetchImpl (N34): respuesta a medida (status/json/headers o rechazo).
    if (opts.fetchImpl) return opts.fetchImpl(url, init);
    return Promise.resolve({ ok: opts.fetchOk !== false });
  };
  const ret = `return {
    App: typeof App !== 'undefined' ? App : undefined,
    Auth: typeof Auth !== 'undefined' ? Auth : undefined,
    Sync: typeof Sync !== 'undefined' ? Sync : undefined,
    AvatarSelector: typeof AvatarSelector !== 'undefined' ? AvatarSelector : undefined,
    Onboarding: typeof Onboarding !== 'undefined' ? Onboarding : undefined,
    Monitoring: typeof Monitoring !== 'undefined' ? Monitoring : undefined,
    Feedback: typeof Feedback !== 'undefined' ? Feedback : undefined,
    i18n: typeof i18n !== 'undefined' ? i18n : undefined,
    TRANSLATIONS: typeof TRANSLATIONS !== 'undefined' ? TRANSLATIONS : undefined,
    CHAPTERS: typeof CHAPTERS !== 'undefined' ? CHAPTERS : undefined,
    GLOSSARY: typeof GLOSSARY !== 'undefined' ? GLOSSARY : undefined
  };`;
  const fn = new Function('window', 'document', 'localStorage', 'history', 'fetch', 'confirm', 'navigator',
    `${src}\n;${ret}`);
  const globals = fn(win, doc, ls, { replaceState() {} }, fetchMock, opts.confirm || (() => true), nav);
  return { ...globals, document: doc, localStorage: ls, window: win, supabase: sb, calls };
}

/* ===== Reporte ===== */
let failures = 0;
function check(name, ok) {
  console.log(`${ok ? '✅' : '❌'} ${name}`);
  if (!ok) failures++;
}
const fireEl = (el, type, ev) => (el._listeners[type] || []).forEach(fn => fn(ev));

const SAMPLE_Q = {
  id: 9999, chapter: 0, correct: 0,
  q: { es: 'p', en: 'q' },
  options: { es: ['a', 'b', 'c', 'd'], en: ['a', 'b', 'c', 'd'] },
  explanation: { es: 'e', en: 'e' },
};

(async () => {
  /* ---- N1: frescura local vs nube en Sync.loadState ---- */
  {
    const ls = makeLocalStorage();
    ls.setItem('mycampus_istqb_v1_u1', JSON.stringify({ xp: 500, _updatedAt: 2000 }));
    const sb = makeSupabaseMock({ singleResult: { data: { data: { xp: 100, _updatedAt: 1000 } }, error: null } });
    const ctx = loadApp({ supabase: sb, localStorage: ls });
    const res = await ctx.Sync.loadState('u1');
    check('N1 sync: la copia local más nueva gana sobre la nube obsoleta', !!res && res.xp === 500);
    check('N1 sync: la caché localStorage no se machaca con la copia vieja',
      JSON.parse(ls.getItem('mycampus_istqb_v1_u1')).xp === 500);
    check('N1 sync: la copia local ganadora se re-sube a la nube',
      sb._calls.upserts.some(u => u.data && u.data.xp === 500));
  }

  /* ---- N1: la nube más nueva sigue ganando (no romper el caso multi-dispositivo) ---- */
  {
    const ls = makeLocalStorage();
    ls.setItem('mycampus_istqb_v1_u1', JSON.stringify({ xp: 500, _updatedAt: 1000 }));
    const sb = makeSupabaseMock({ singleResult: { data: { data: { xp: 900, _updatedAt: 2000 } }, error: null } });
    const ctx = loadApp({ supabase: sb, localStorage: ls });
    const res = await ctx.Sync.loadState('u1');
    check('N1 sync: la nube más nueva sigue ganando (multi-dispositivo intacto)', !!res && res.xp === 900);
  }

  /* ---- N2: flush del debounce al ocultarse la pestaña ---- */
  {
    const ctx = loadApp();
    ctx.window.CAMPUS_USER_ID = 'u1';
    ctx.Sync._reconciled = true; // flujo normal: ya reconciliado con la nube
    ctx.App.state = { xp: 42 };
    ctx.Sync.saveState('u1', ctx.App.state); // deja un push pendiente (debounce 4s)
    ctx.document.visibilityState = 'hidden';
    (ctx.document._listeners['visibilitychange'] || []).forEach(fn => fn());
    await new Promise(r => setTimeout(r, 20));
    const pushed = ctx.calls.fetches.length > 0 || ctx.supabase._calls.upserts.length > 0;
    check('N2 flush: ocultar la pestaña con guardado pendiente dispara el push', pushed);
  }

  /* ---- N3: sync.js ausente no revienta _onAuthSuccess ni atasca _authInProgress ---- */
  {
    const ctx = loadApp({ exclude: ['sync.js'] });
    let threw = false;
    try {
      await ctx.Auth._onAuthSuccess({ id: 'u1', email: 'a@b.c', user_metadata: {} });
    } catch (e) { threw = true; }
    check('N3 guarda: Sync ausente → mensaje limpio, sin excepción', !threw);
    check('N3 guarda: _authInProgress queda liberado (el login no se atasca)', ctx.Auth._authInProgress === false);
    check('N3 guarda: se muestra el mensaje de error al usuario',
      (ctx.document.getElementById('authMessage').textContent || '').length > 0);
  }

  /* ---- N7: fallo del CDN deja la pantalla de auth operativa (switcher + preventDefault) ---- */
  {
    const ctx = loadApp({ supabase: null });
    await ctx.Auth.init();
    const form = ctx.document.getElementById('authForm');
    check('N7 cdn-fail: el handler de submit queda registrado (preventDefault activo)',
      (form._listeners['submit'] || []).length === 1);
    check('N7 cdn-fail: el switcher de idioma sigue vivo',
      (ctx.document.getElementById('authBtnES')._listeners['click'] || []).length === 1);
    check('N7 cdn-fail: el botón de submit queda deshabilitado',
      ctx.document.getElementById('authSubmit').disabled === true);
  }

  /* ---- N4: estado restaurado (nube/localStorage) no se interpola como HTML ---- */
  {
    const ctx = loadApp();
    ctx.App.state = ctx.App.loadState();
    ctx.App.state.activityLog = [{ text: '<img src=x onerror=alert(1)>', xp: 5, time: '<b>t</b>' }];
    ctx.App.state.examHistory = [{ score: '<i>99</i>', date: '<u>01/01</u>', questions: 40, type: 'full', correct: 1, time: 0 }];
    ctx.App.renderProgress();
    ctx.App.renderSimulatorMenu();
    const act = ctx.document.getElementById('activityLog').innerHTML;
    const hist = ctx.document.getElementById('examHistory').innerHTML;
    check('N4 escape: activityLog no interpola HTML del estado', !act.includes('<img src=x') && !act.includes('<b>t</b>'));
    check('N4 escape: historial de exámenes no interpola HTML del estado', !hist.includes('<u>01/01</u>') && !hist.includes('<i>99</i>'));
  }

  /* ---- N8c: finishExam sobrevive a un estado antiguo sin chapterQuizPassed ---- */
  {
    const ctx = loadApp();
    ctx.App._initialized = true;
    ctx.App.state = ctx.App.loadState();
    delete ctx.App.state.chapterQuizPassed;
    ctx.App.examType = 'chapter'; ctx.App.examChapterId = 0;
    ctx.App.examQuestions = [SAMPLE_Q]; ctx.App.examAnswers = { 0: 0 };
    ctx.App.examCurrentQ = 0; ctx.App.examReviewing = false;
    ctx.App.examTimeLeft = 0; ctx.App.examTimer = null;
    let threw = false;
    try { ctx.App.finishExam(); } catch (e) { threw = true; }
    check('N8c finishExam: no revienta con estado antiguo sin chapterQuizPassed', !threw);
  }

  /* ---- N8a: la respuesta correcta del reto diario no viaja en el DOM ---- */
  {
    const ctx = loadApp();
    ctx.App.state = ctx.App.loadState();
    ctx.App.renderDailyChallenge();
    const html = ctx.document.getElementById('dailyChallenge').innerHTML;
    check('N8a reto diario: el índice correcto no está incrustado en onclick',
      html.length > 0 && !/answerDailyChallenge\(\s*\d+\s*,/.test(html));
  }

  /* ---- N8b: examen agotado por tiempo registra el tiempo real, no 0 ---- */
  {
    const ctx = loadApp();
    ctx.App._initialized = true;
    ctx.App.state = ctx.App.loadState();
    ctx.App.examQuestions = [SAMPLE_Q]; ctx.App.examAnswers = {};
    ctx.App.examType = 'quick'; ctx.App.examCurrentQ = 0; ctx.App.examReviewing = false;
    ctx.App.examTimeLeft = 1800;
    ctx.App.launchExam('t');
    ctx.App.examTimeLeft = 0; // simular agotamiento del temporizador
    ctx.App.finishExam();
    const last = ctx.App.state.examHistory[ctx.App.state.examHistory.length - 1];
    check('N8b timeUsed: agotar el tiempo registra 1800s, no 0', last && last.time === 1800);
  }

  /* ---- N8d: una búsqueda de glosario cuenta una vez, no una por pulsación ---- */
  {
    const ctx = loadApp();
    ctx.App.init(null);
    const search = ctx.document.getElementById('glossarySearch');
    const before = ctx.App.state.glossarySearches;
    for (const v of ['tes', 'test', 'testi', 'testin']) {
      search.value = v;
      fireEl(search, 'input', { target: search });
    }
    check('N8d glosario: 4 pulsaciones de una misma búsqueda cuentan 1, no 4',
      ctx.App.state.glossarySearches - before === 1);
  }

  /* ---- N9: Monitoring (Sentry) nunca puede tumbar la app ni filtrar PII ---- */
  {
    const ctx = loadApp({ sentry: undefined });
    let threw = false;
    try { ctx.App.init(null); } catch (e) { threw = true; }
    check('N9 monitoring: sin window.Sentry, la app carga sin excepción y App inicializa',
      !threw && ctx.App._initialized === true);
    check('N9 monitoring: Monitoring queda deshabilitado sin window.Sentry',
      !!ctx.Monitoring && ctx.Monitoring._enabled === false);
  }
  {
    // Sentry.init() puede reventar (SDK con bug, opción inesperada tras un
    // bump de versión) — no debe tumbar la carga de la app.
    const sentry = makeSentryMock({ throwOnInit: true });
    let threw = false;
    const ctx = loadApp({ sentry });
    try { ctx.App.init(null); } catch (e) { threw = true; }
    check('N9 monitoring: si Sentry.init() lanza excepción, la app carga igual',
      !threw && ctx.App._initialized === true);
    check('N9 monitoring: Monitoring queda deshabilitado si Sentry.init() lanza excepción',
      ctx.Monitoring._enabled === false);
  }
  {
    const sentry = makeSentryMock();
    const ctx = loadApp({ sentry });
    const init = sentry._calls.inits[0];
    check('N9 monitoring: con window.Sentry presente, init() llama a Sentry.init con el DSN y sin PII por defecto',
      sentry._calls.inits.length === 1 && typeof init.dsn === 'string' && init.dsn.length > 0 &&
      init.sendDefaultPii === false && typeof init.beforeSend === 'function');
    const event = {
      user: { id: 'u1', email: 'real-user@example.com', username: 'realuser' },
      message: 'Fallo al procesar contacto: real-user@example.com',
      extra: {
        note: 'contactar a otro-user@example.com por favor',
        // Cadena real que aparecería en un stack frame de nuestra propia
        // dependencia CDN: no debe confundirse con un email (regresión real,
        // encontrada en code review).
        stackUrl: 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.110.0/dist/umd/supabase.js:12:34',
      },
    };
    // A través de init.beforeSend, no de Monitoring._scrub directamente: así
    // el chequeo falla si Sentry.init() se llega a conectar a un scrubber
    // distinto del que _scrub implementa.
    const scrubbed = init.beforeSend(event);
    check('N9 monitoring: beforeSend elimina el email/username del evento de usuario',
      !scrubbed.user.email && !scrubbed.user.username);
    check('N9 monitoring: beforeSend redacta emails incrustados en mensaje/contexto',
      !scrubbed.message.includes('real-user@example.com') &&
      !scrubbed.extra.note.includes('otro-user@example.com'));
    check('N9 monitoring: beforeSend NO corrompe una URL de CDN versionada (falso positivo real)',
      scrubbed.extra.stackUrl === 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.110.0/dist/umd/supabase.js:12:34');
  }
  {
    // A diferencia del bloque N3 (que excluye sync.js a propósito para
    // probar la guarda de módulos faltantes), este recorre el camino feliz
    // completo de auth.js para comprobar que identify()/clearUser() se
    // conectan de verdad — antes de este chequeo, ningún test llegaba a
    // ejecutar esas dos líneas de auth.js.
    const sentry = makeSentryMock();
    // session: null → Auth.init() toma la rama _showAuthScreen() (sin
    // autologin), dejando solo registrado el listener de onAuthStateChange
    // que necesitamos para disparar SIGNED_OUT manualmente más abajo.
    const sb = makeSupabaseMock({ session: null });
    const ctx = loadApp({ sentry, supabase: sb });
    await ctx.Auth.init();

    // App ya "inicializada": toma la rama corta de _onAuthSuccess y evita
    // recorrer todo App.init() (fuera de alcance de este chequeo — el mock
    // de DOM mínimo no modela cada elemento que ese render toca).
    ctx.App._initialized = true;
    const user = { id: 'uuid-1234', email: 'test@example.com', user_metadata: {} };
    await ctx.Auth._onAuthSuccess(user);
    check('N9 monitoring: identify() se llama con el UUID de Supabase tras un login correcto',
      sentry._calls.setUsers.some(u => u && u.id === 'uuid-1234' && !u.email));

    sb._calls.authStateCb('SIGNED_OUT', null);
    check('N9 monitoring: clearUser() se llama al cerrar sesión (SIGNED_OUT)',
      sentry._calls.setUsers[sentry._calls.setUsers.length - 1] === null);
  }

  /* ---- N10: carrusel de flashcards (slide direccional en next/prev) ---- */
  const FC = (n) => ({
    id: 9000 + n, chapter: 0,
    q: { es: `pregunta ${n}`, en: `question ${n}` },
    a: { es: `respuesta ${n}`, en: `answer ${n}` },
    chapterTag: { es: `Cap. ${n}`, en: `Ch. ${n}` },
  });
  {
    const ctx = loadApp();
    ctx.App.initFlashcards();
    check('N10 init: _fcAnimating arranca en false tras initFlashcards()',
      ctx.App._fcAnimating === false);
  }
  {
    const ctx = loadApp();
    ctx.App.fcCards = [FC(1), FC(2), FC(3)];
    ctx.App.fcIndex = 0;
    ctx.App.fcStats = { hard: 0, ok: 0, easy: 0 };
    ctx.App._fcAnimating = false;
    const card = ctx.document.getElementById('flashcard');

    ctx.App.nextFlashcard();
    check('N10 next: activa el guard y desplaza la card actual hacia la izquierda',
      ctx.App._fcAnimating === true && card.style.transform === 'translateX(-50px)' && card.style.opacity === '0');
    check('N10 next: el índice no avanza hasta que termina la salida', ctx.App.fcIndex === 0);

    await new Promise(r => setTimeout(r, 260));
    check('N10 next: tras la salida, el índice avanza', ctx.App.fcIndex === 1);
    check('N10 next: la nueva card entra desde la derecha hacia el centro',
      card.style.transform === 'translateX(0)' && card.style.opacity === '1');
    check('N10 next: el guard sigue activo mientras entra', ctx.App._fcAnimating === true);

    await new Promise(r => setTimeout(r, 260));
    check('N10 next: al terminar de entrar, el guard se libera', ctx.App._fcAnimating === false);
  }
  {
    const ctx = loadApp();
    ctx.App.fcCards = [FC(1), FC(2), FC(3)];
    ctx.App.fcIndex = 2;
    ctx.App.fcStats = { hard: 0, ok: 0, easy: 0 };
    ctx.App._fcAnimating = false;
    const card = ctx.document.getElementById('flashcard');

    ctx.App.prevFlashcard();
    check('N10 prev: desplaza la card actual hacia la derecha (espejo de next)',
      card.style.transform === 'translateX(50px)' && card.style.opacity === '0');

    await new Promise(r => setTimeout(r, 260));
    check('N10 prev: el índice retrocede', ctx.App.fcIndex === 1);
    await new Promise(r => setTimeout(r, 260));
    check('N10 prev: el guard se libera al terminar', ctx.App._fcAnimating === false);
  }
  {
    const ctx = loadApp();
    ctx.App.fcCards = [FC(1), FC(2), FC(3)];
    ctx.App.fcIndex = 0;
    ctx.App.fcStats = { hard: 0, ok: 0, easy: 0 };
    ctx.App._fcAnimating = false;

    ctx.App.nextFlashcard(); // arranca animación, guard activo
    ctx.App.nextFlashcard(); // debe ignorarse por el guard
    check('N10 guard: un segundo clic mientras anima no avanza el índice dos veces',
      ctx.App.fcIndex === 0);
    await new Promise(r => setTimeout(r, 520)); // deja terminar el ciclo completo
    check('N10 guard: tras el ciclo completo, solo avanzó una vez', ctx.App.fcIndex === 1);
  }
  {
    const ctx = loadApp();
    ctx.App.fcCards = [FC(1), FC(2)];
    ctx.App.fcIndex = ctx.App.fcCards.length - 1;
    ctx.App._fcAnimating = false;
    ctx.App.nextFlashcard(); // última card: no debe iniciar animación
    check('N10 límite: flecha siguiente en la última card no activa el guard ni mueve el índice',
      ctx.App._fcAnimating === false && ctx.App.fcIndex === 1);
  }
  {
    const ctx = loadApp();
    ctx.App.fcCards = [FC(1), FC(2)];
    ctx.App.fcIndex = 0;
    ctx.App._fcAnimating = false;
    ctx.App.prevFlashcard(); // primera card: no debe iniciar animación
    check('N10 límite: flecha anterior en la primera card no activa el guard ni mueve el índice',
      ctx.App._fcAnimating === false && ctx.App.fcIndex === 0);
  }
  {
    // rateFlashcard() llama internamente a nextFlashcard() — debe heredar la misma
    // animación, y el aviso de "mazo completado" debe esperar a que el índice avance
    // de verdad, no evaluarse antes de que la animación lo mueva (el bug real que
    // Step 5b corrige: hoy ese chequeo es síncrono justo después de la llamada).
    const ctx = loadApp();
    ctx.App.fcCards = [FC(1), FC(2)]; // 2 cards: calificar la 1ª debe llegar a la última
    ctx.App.fcIndex = 0;
    ctx.App.fcStats = { hard: 0, ok: 0, easy: 0 };
    ctx.App.fcReviewed = new Set();
    ctx.App._fcAnimating = false;
    ctx.App.state = { flashcardsReviewed: 0 };
    ctx.App.saveState = () => {};
    ctx.App.checkAchievements = () => {};
    const toasts = [];
    ctx.App.showToast = (msg, kind) => toasts.push({ msg, kind });
    const card = ctx.document.getElementById('flashcard');

    ctx.App.rateFlashcard('easy');
    check('N10 rateFlashcard: hereda la animación de nextFlashcard()',
      ctx.App._fcAnimating === true && card.style.transform === 'translateX(-50px)');
    check('N10 rateFlashcard: el aviso de mazo completado NO se dispara antes de que el índice avance',
      toasts.length === 0);

    await new Promise(r => setTimeout(r, 260));
    check('N10 rateFlashcard: al llegar a la última card, se dispara el aviso de mazo completado',
      ctx.App.fcIndex === 1 && toasts.length === 1);

    await new Promise(r => setTimeout(r, 260));
  }

  /* ---- N11: buscador global — dropdown sin navegación forzada ---- */
  {
    // Teclear >2 chars con match de glosario: abre el panel, NO navega, NO toca #glossarySearch
    const ctx = loadApp();
    ctx.App.init(null);
    ctx.App.currentView = 'dashboard';
    const input = ctx.document.getElementById('globalSearch');
    const panel = ctx.document.getElementById('globalSearchResults');
    input.value = ctx.GLOSSARY[0].term.es.toLowerCase();
    fireEl(input, 'input', { target: input });
    check('N11 dropdown: teclear >2 chars con match abre el panel',
      panel.style.display === 'block' && panel.innerHTML.length > 0);
    check('N11 dropdown: el panel lista el término del glosario que coincide',
      ctx.App._gsGlossary.length > 0 && panel.innerHTML.includes(ctx.GLOSSARY[0].term.es));
    check('N11 dropdown: teclear NO cambia de vista (antes navegaba a glosario)',
      ctx.App.currentView === 'dashboard');
    check('N11 dropdown: teclear NO escribe en #glossarySearch',
      ctx.document.getElementById('glossarySearch').value === '');

    // Bajar a ≤2 chars cierra el panel
    input.value = 'pr';
    fireEl(input, 'input', { target: input });
    check('N11 dropdown: bajar a ≤2 chars cierra el panel',
      panel.style.display === 'none' && panel.innerHTML === '');
  }
  {
    // Match de curriculum: la sección Contenido lista el topic (con lección) correcto
    const ctx = loadApp();
    ctx.App.init(null);
    ctx.App.currentView = 'flashcards';
    const topic = ctx.CHAPTERS[3].topics[0];
    const input = ctx.document.getElementById('globalSearch');
    input.value = topic.title.es.toLowerCase();
    fireEl(input, 'input', { target: input });
    check('N11 contenido: un título de topic aparece en la sección Contenido',
      ctx.App._gsContent.some(c => c.topicId === topic.id && c.chapterId === ctx.CHAPTERS[3].id));
    check('N11 contenido: tampoco navega (antes saltaba a curriculum)',
      ctx.App.currentView === 'flashcards');
  }
  {
    // Sin matches: mensaje "sin resultados"; la consulta del usuario NUNCA acaba en innerHTML
    const ctx = loadApp();
    ctx.App.init(null);
    const input = ctx.document.getElementById('globalSearch');
    const panel = ctx.document.getElementById('globalSearchResults');
    input.value = '<img src=x onerror=alert(1)>zzz';
    fireEl(input, 'input', { target: input });
    check('N11 vacío: sin matches muestra el mensaje de sin resultados',
      panel.innerHTML.includes(ctx.i18n.t('gs_no_results')));
    check('N11 xss: la consulta del usuario no se interpola en el innerHTML del panel',
      !panel.innerHTML.includes('<img src=x'));
  }
  {
    // Expandir/colapsar un término dentro del panel
    const ctx = loadApp();
    ctx.App.init(null);
    const input = ctx.document.getElementById('globalSearch');
    const panel = ctx.document.getElementById('globalSearchResults');
    input.value = ctx.GLOSSARY[0].term.es.toLowerCase();
    fireEl(input, 'input', { target: input });

    ctx.App._gsToggleTerm(0);
    check('N11 expandir: el clic marca el resultado como expandido y muestra el enlace al glosario',
      ctx.App._gsExpanded === 0 &&
      panel.innerHTML.includes('search-result expanded') &&
      panel.innerHTML.includes(ctx.i18n.t('gs_view_in_glossary')));

    ctx.App._gsToggleTerm(0);
    check('N11 expandir: un segundo clic colapsa el término',
      ctx.App._gsExpanded === null && !panel.innerHTML.includes('search-result expanded'));
  }
  {
    // «Ver en glosario»: navega, aplica el filtro y limpia el buscador global
    const ctx = loadApp();
    ctx.App.init(null);
    ctx.App.currentView = 'dashboard';
    const input = ctx.document.getElementById('globalSearch');
    const panel = ctx.document.getElementById('globalSearchResults');
    input.value = ctx.GLOSSARY[0].term.es.toLowerCase();
    fireEl(input, 'input', { target: input });

    ctx.App._gsGoGlossary();
    check('N11 ver-en-glosario: navega a la vista de glosario', ctx.App.currentView === 'glossary');
    check('N11 ver-en-glosario: aplica el filtro en #glossarySearch',
      ctx.document.getElementById('glossarySearch').value === ctx.GLOSSARY[0].term.es.toLowerCase());
    check('N11 ver-en-glosario: cierra el panel y limpia el buscador global',
      panel.style.display === 'none' && input.value === '');
  }
  {
    // Clic en un resultado de Contenido: va directo a la lección
    const ctx = loadApp();
    ctx.App.init(null);
    const panel = ctx.document.getElementById('globalSearchResults');
    let navArgs = null;
    ctx.App.navigateToLesson = (c, t) => { navArgs = [c, t]; };
    const topic = ctx.CHAPTERS[3].topics[0];
    ctx.App._gsGoLesson(ctx.CHAPTERS[3].id, topic.id);
    check('N11 lección: el clic llama a navigateToLesson con chapterId/topicId correctos',
      navArgs !== null && navArgs[0] === ctx.CHAPTERS[3].id && navArgs[1] === topic.id);
    check('N11 lección: cierra el panel', panel.style.display === 'none');
  }
  {
    // Ciclo de vida del flag _examActive
    const ctx = loadApp();
    ctx.App._initialized = true;
    ctx.App.state = ctx.App.loadState();
    ctx.App.examQuestions = [SAMPLE_Q]; ctx.App.examAnswers = { 0: 0 };
    ctx.App.examType = 'chapter'; ctx.App.examChapterId = null;
    ctx.App.examCurrentQ = 0; ctx.App.examReviewing = false;
    ctx.App.examTimeLeft = 0; ctx.App.examTimer = null;
    check('N11 examen: _examActive arranca en false', ctx.App._examActive === false);
    ctx.App.launchExam('t');
    check('N11 examen: launchExam activa _examActive', ctx.App._examActive === true);
    ctx.App.finishExam();
    check('N11 examen: finishExam desactiva _examActive', ctx.App._examActive === false);
    ctx.App._examActive = true;
    ctx.App.renderSimulatorMenu();
    check('N11 examen: volver al menú del simulador desactiva _examActive (sin bloqueo permanente)',
      ctx.App._examActive === false);
    ctx.App._examActive = true;
    ctx.App.navigate('progress');
    check('N11 examen: navegar a otra vista desactiva _examActive (no quedar bloqueado permanente)',
      ctx.App._examActive === false);
  }
  {
    // Con examen activo, las acciones que navegan quedan bloqueadas con toast
    const ctx = loadApp();
    ctx.App.init(null);
    ctx.App.currentView = 'simulator';
    const input = ctx.document.getElementById('globalSearch');
    input.value = ctx.GLOSSARY[0].term.es.toLowerCase();
    fireEl(input, 'input', { target: input });

    ctx.App._examActive = true;
    const toasts = [];
    ctx.App.showToast = (msg, kind) => toasts.push({ msg, kind });
    let navCalled = false;
    ctx.App.navigateToLesson = () => { navCalled = true; };

    ctx.App._gsGoGlossary();
    check('N11 guard: con examen activo, «Ver en glosario» no navega y avisa con toast',
      ctx.App.currentView === 'simulator' && toasts.length === 1 &&
      toasts[0].msg === ctx.i18n.t('gs_exam_block_toast'));

    ctx.App._gsGoLesson(0, ctx.CHAPTERS[0].topics[0].id);
    check('N11 guard: con examen activo, un resultado de lección tampoco navega',
      navCalled === false && toasts.length === 2);

    check('N11 guard: consultar el dropdown durante el examen sigue funcionando (no navega, no bloquea)',
      ctx.document.getElementById('globalSearchResults').innerHTML.length > 0);
  }
  {
    // Fix 2026-07-08 encontrado en verificación manual con navegador real
    // (no reproducible en el DOM mockeado de este arnés, que no linka
    // padres/hijos ni soporta bubbling real): el listener de "clic fuera"
    // del buscador global usaba e.target.closest('.search-box'), pero el
    // onclick inline de un resultado (_gsToggleTerm) reemplaza el innerHTML
    // de #globalSearchResults *durante la fase de target*, antes de que
    // este listener (fase bubble, en document) llegue a ejecutarse. Eso
    // deja e.target — el nodo ya sustituido — desconectado del árbol para
    // cuando el bubble llega a document, así que closest() daba false y el
    // propio clic para expandir un término cerraba el panel al instante.
    // composedPath() se captura antes del dispatch, así que no le afecta
    // esa mutación. Chequeo estático porque el runtime no es reproducible aquí.
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    check('N11 fix: el listener "clic fuera" del buscador global usa composedPath(), no e.target.closest()',
      /composedPath/.test(appSrc) && !/e\.target\.closest\('\.search-box'\)/.test(appSrc));
  }

  /* ---- N12: contraste — texto inline en app.js no usa tokens raw success/warning/danger ---- */
  {
    // scripts/validate-contrast.js sólo ve los pares de tokens de css/styles.css;
    // no ve el color de texto inline que ponen las plantillas de app.js (style="color:...").
    // Este chequeo estático es su complemento: guarda que ningún span/div de texto en
    // app.js vuelva a usar var(--success)/var(--warning)/var(--danger) —que sólo cumplen
    // AA en dark— como color de TEXTO; debe usarse el token *-text (o su clase .text-*).
    // Desde la ronda 2 (2026-07-15) cubre también var(--secondary); los acentos de
    // capítulo como texto (continue-list %, cpring %) se migraron a var(--text2) y
    // los guarda el check N18 de abajo. Tres excepciones restantes, deliberadas y
    // preexistentes (registradas en AGENTS.md → "UI/UX remediation ronda 2"):
    // (Anclas grep-ables, no números de línea: la ronda móvil de 2026-07-21 desplazó
    //  app.js ~55 líneas y dejó obsoletas las citas literales que había aquí.)
    //   1. .chapter-number (en renderCurriculum) — texto grande/bold sobre tinte, umbral
    //      AA de texto grande (3:1), no 4.5:1.
    //   2. .lesson-chapter-tag (en renderLesson) — color:${color} hex de acento de
    //      capítulo sobre su propio tinte rgba 0.15 (hex literal: este regex de
    //      tokens var() no lo ve).
    //   3. .lesson-content code (en css/styles.css) — color: var(--secondary) en
    //      CSS, fuera del alcance de este check (solo mira app.js) y sin par en
    //      validate-contrast.js.
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    check('N12 contraste: app.js no usa color:var(--success|warning|danger|secondary) crudo como texto inline',
      !/color:\s*var\(--(success|warning|danger|secondary)\)/.test(appSrc));
  }

  /* ---- N13: accesibilidad — live region, nombres accesibles (I6+I5, revisión UI 2026-07-14) ---- */
  {
    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const i18nSrc = fs.readFileSync(path.join(ROOT, 'js', 'i18n.js'), 'utf8');

    // I6: el toast del guard de examen es el ÚNICO feedback cuando se bloquea la
    // navegación — sin live region, un lector de pantalla no se entera de nada.
    check('N13 a11y: #toastContainer es live region (aria-live="polite")',
      /id="toastContainer"[^>]*aria-live="polite"|aria-live="polite"[^>]*id="toastContainer"/.test(htmlSrc));
    // El popup de XP es decorativo (su información llega también por toasts/contadores);
    // sin aria-hidden duplicaría anuncios o metería ruido en el lector.
    check('N13 a11y: #xpPopup está oculto para lectores (aria-hidden="true")',
      /id="xpPopup"[^>]*aria-hidden="true"|aria-hidden="true"[^>]*id="xpPopup"/.test(htmlSrc));
    // I5: mecanismo data-i18n-aria — cuarto bloque del applier, espejo de data-i18n-title.
    check('N13 a11y: i18n.apply() aplica data-i18n-aria como aria-label',
      /data-i18n-aria/.test(i18nSrc) && /setAttribute\('aria-label'/.test(i18nSrc));
    // I5: los cinco controles icon-only llevan nombre accesible i18n.
    for (const [id, key] of [
      ['mobileMenuBtn', 'mobile_menu_aria'],
      ['fcPrev', 'fc_prev_aria'],
      ['fcNext', 'fc_next_aria'],
      ['avatarModalClose', 'close_label'],
      ['sidebarToggle', 'collapse_menu_title'],
    ]) {
      const re = new RegExp(`id="${id}"[^>]*data-i18n-aria="${key}"|data-i18n-aria="${key}"[^>]*id="${id}"`);
      check(`N13 a11y: #${id} lleva data-i18n-aria="${key}"`, re.test(htmlSrc));
    }

    // I4: inputs <16px provocan auto-zoom en iOS al enfocar. 1rem = 16px (html base).
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    for (const sel of ['.search-input {', '.select-input {', '.search-input-full {', '.auth-field input {']) {
      const i = cssSrc.indexOf(sel);
      const block = i >= 0 ? cssSrc.slice(i, cssSrc.indexOf('}', i)) : '';
      check(`N13 a11y: ${sel.replace(' {', '')} usa font-size: 1rem (sin auto-zoom iOS)`,
        /font-size:\s*1rem/.test(block));
    }
  }

  /* ---- N14: teclado (C1, revisión UI 2026-07-14) — chequeos estáticos ---- */
  {
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    // Un único listener delegado en document cubre todos los divs role="button"
    // de las plantillas innerHTML (que se regeneran constantemente).
    check('N14 teclado: handler delegado Enter/Espacio→click sobre [role="button"] en app.js',
      /e\.key === 'Enter'/.test(appSrc) && /getAttribute\('role'\) === 'button'/.test(appSrc));
    check('N14 teclado: las opciones del examen llevan role/tabindex/aria-pressed cuando son interactivas',
      /onclick="App\.selectAnswer\(\$\{i\}\)" role="button" tabindex="0" aria-pressed="\$\{i === selected\}"/.test(appSrc));
    check('N14 teclado: los dots del examen llevan role, tabindex rotativo y aria-label i18n',
      /onclick="App\.goToQuestion\(\$\{i\}\)" role="button" tabindex="\$\{i === this\.examCurrentQ \? 0 : -1\}"/.test(appSrc)
      && /aria-label="\$\{i18n\.t\('goto_question_aria'\)\} \$\{i \+ 1\}"/.test(appSrc));
    check('N14 teclado: selectAnswer restaura el foco tras regenerar el innerHTML',
      /getElementById\('opt' \+ optIndex\)/.test(appSrc));
    check('N14 teclado: styles.css define :focus-visible con outline visible',
      /:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--primary\)/.test(cssSrc));
    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    check('N14 teclado: las opciones del desafío diario llevan role/tabindex',
      /id="dcOpt\$\{i\}" role="button" tabindex="0"/.test(appSrc));
    check('N14 teclado: los topics del curriculum llevan role/tabindex SOLO cuando tienen lección',
      /navigateToLesson\(\$\{ch\.id\}, '\$\{t\.id\}'\)" role="button" tabindex="0"/.test(appSrc));
    check('N14 teclado: las cabeceras de capítulo llevan role/tabindex',
      /toggleChapter\(\$\{i\}\)" role="button" tabindex="0"/.test(appSrc));
    check('N14 teclado: las 4 stat-cards del dashboard llevan role/tabindex',
      (htmlSrc.match(/class="stat-card" onclick="App\.navigate\('[a-z]+'\)" role="button" tabindex="0"/g) || []).length === 4);
    check('N14 teclado: #themeToggle es un <button> real, no un div',
      /<button[^>]*id="themeToggle"/.test(htmlSrc) && !/<div[^>]*id="themeToggle"/.test(htmlSrc));
    check('N14 teclado: la flashcard es volteable por teclado (role/tabindex/aria en #flashcard)',
      /id="flashcard"[^>]*role="button" tabindex="0" data-i18n-aria="click_to_flip"|role="button" tabindex="0" data-i18n-aria="click_to_flip"[^>]*id="flashcard"/.test(htmlSrc));
  }

  /* ---- N15: prefers-reduced-motion (I2, revisión UI 2026-07-14) ---- */
  {
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    // Bloque global "blunt": neutraliza toda animación/transición actual Y futura
    // (el !important gana incluso a los estilos inline del carrusel).
    check('N15 motion: styles.css define el bloque global prefers-reduced-motion',
      /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,400}animation-duration:\s*0\.01ms !important[\s\S]{0,400}transition-duration:\s*0\.01ms !important/.test(cssSrc));
    // El CSS mata el movimiento pero no los setTimeout: sin esto el carrusel
    // metía ~500ms de retardo muerto con reduced-motion activo.
    check('N15 motion: el carrusel de flashcards colapsa su duración con prefers-reduced-motion',
      /matchMedia\('\(prefers-reduced-motion: reduce\)'\)/.test(appSrc));
  }

  /* ---- N16: objetivos táctiles (I3) + búsqueda móvil (I7) — ronda 2, 2026-07-15 ---- */
  {
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    const coarseStart = cssSrc.indexOf('@media (pointer: coarse)');
    const motionStart = cssSrc.indexOf('@media (prefers-reduced-motion: reduce)');
    check('N16 táctil: existe el bloque @media (pointer: coarse)', coarseStart >= 0);
    // Orden de la cola del fichero: coarse ANTES de reduced-motion (y :focus-visible sigue último).
    check('N16 táctil: el bloque coarse va antes del bloque reduced-motion',
      coarseStart >= 0 && motionStart > coarseStart);
    const coarse = coarseStart >= 0 ? cssSrc.slice(coarseStart, motionStart) : '';
    check('N16 táctil: .lang-btn crece a ≥44px en táctil',
      /\.lang-btn\s*\{[^}]*min-height:\s*44px/.test(coarse) && /\.lang-btn\s*\{[^}]*min-width:\s*44px/.test(coarse));
    check('N16 táctil: .exam-dot crece a 44px en táctil',
      /\.exam-dot\s*\{[^}]*width:\s*44px/.test(coarse) && /\.exam-dot\s*\{[^}]*height:\s*44px/.test(coarse));
    check('N16 táctil: separación ≥8px entre targets (lang-switcher y exam-question-dots)',
      /\.lang-switcher\s*\{[^}]*gap:\s*8px/.test(coarse) && /\.exam-question-dots\s*\{[^}]*gap:\s*8px/.test(coarse));
    check('N16 táctil: .name-edit-btn siempre visible en táctil',
      /\.name-edit-btn\s*\{[^}]*opacity:\s*0\.7/.test(coarse));
    check('N16 táctil: .name-edit-btn visible con foco de teclado (en cualquier dispositivo)',
      /\.user-card:focus-within \.name-edit-btn/.test(cssSrc) && /\.name-edit-btn:focus-visible/.test(cssSrc));
    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    check('N16 móvil: #mobileSearchBtn existe con nombre accesible i18n y aria-expanded',
      /id="mobileSearchBtn"[^>]*data-i18n-aria="mobile_search_aria"|data-i18n-aria="mobile_search_aria"[^>]*id="mobileSearchBtn"/.test(htmlSrc)
      && /id="mobileSearchBtn"[^>]*aria-expanded="false"|aria-expanded="false"[^>]*id="mobileSearchBtn"/.test(htmlSrc));
    check('N16 móvil: #searchCloseBtn existe con nombre accesible i18n',
      /id="searchCloseBtn"[^>]*data-i18n-aria="close_search_aria"|data-i18n-aria="close_search_aria"[^>]*id="searchCloseBtn"/.test(htmlSrc));
    check('N16 móvil: #globalSearch tiene nombre accesible real (no solo placeholder)',
      /id="globalSearch"[^>]*data-i18n-aria="global_search_aria"|data-i18n-aria="global_search_aria"[^>]*id="globalSearch"/.test(htmlSrc));
    check('N16 móvil: .search-box tiene modo móvil (.mobile-open) en vez de display:none a secas',
      /\.search-box\.mobile-open\s*\{\s*display:\s*flex/.test(cssSrc));
    check('N16 móvil: App._closeMobileSearch existe y devuelve el foco al botón',
      /_closeMobileSearch\(returnFocus = true\)/.test(appSrc) && /_closeMobileSearch/.test(appSrc.slice(appSrc.indexOf("key === 'Escape'"))));
    check('N16 combobox: #globalSearch declara role/aria-controls/aria-expanded',
      /id="globalSearch"[^>]*role="combobox"|role="combobox"[^>]*id="globalSearch"/.test(htmlSrc)
      && /aria-controls="globalSearchResults"/.test(htmlSrc));
    check('N16 combobox: el panel de resultados es role="listbox"',
      /id="globalSearchResults"[^>]*role="listbox"|role="listbox"[^>]*id="globalSearchResults"/.test(htmlSrc));
    check('N16 combobox: los resultados llevan id estable y role="option"',
      /id="gs-opt-\$\{/.test(appSrc) && /role="option"/.test(appSrc));
    check('N16 combobox: flechas/Enter/aria-activedescendant implementados',
      /_gsMove/.test(appSrc) && /_gsActivate/.test(appSrc) && /ArrowDown/.test(appSrc) && /aria-activedescendant/.test(appSrc));
    check('N16 combobox: estilo visible del resultado activo',
      /\.search-result\.gs-active/.test(cssSrc));
  }

  /* ---- N16b: combobox behavioral — flechas mueven el activo, Enter expande ---- */
  {
    const ctx = loadApp();
    ctx.App.state = ctx.App.loadState();
    const input = ctx.document.getElementById('globalSearch');
    const term = ctx.GLOSSARY[0].term.es.slice(0, 4).toLowerCase();
    input.value = term;
    ctx.App._onGlobalSearchInput({ target: input });
    const noop = () => {};
    ctx.App._gsKeydown({ key: 'ArrowDown', preventDefault: noop });
    check('N16b combobox: ArrowDown activa el primer resultado y actualiza aria-activedescendant',
      ctx.App._gsActive === 0 && input._attrs['aria-activedescendant'] === 'gs-opt-0');
    ctx.App._gsKeydown({ key: 'Enter', preventDefault: noop });
    check('N16b combobox: Enter sobre un término lo expande in place',
      ctx.App._gsExpanded === 0);
  }

  /* ---- N17: iconos SVG estructurales (I8) — sprite inline, sin emojis de UI ---- */
  {
    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    const SYMBOLS = ['graduation-cap', 'home', 'book', 'layers', 'file-text', 'book-open',
      'bar-chart', 'trophy', 'menu', 'search', 'x', 'power', 'arrow-left', 'arrow-right',
      'star', 'pencil', 'check', 'check-circle', 'alert-triangle', 'x-circle', 'info',
      'lock', 'play', 'chevron-right', 'sun', 'moon'];
    check('N17 iconos: sprite inline presente con los 26 símbolos',
      SYMBOLS.every(s => htmlSrc.includes(`id="i-${s}"`)));
    check('N17 iconos: el sprite está oculto y fuera del árbol de accesibilidad',
      /<svg[^>]*style="display:none"[^>]*aria-hidden="true"|<svg[^>]*aria-hidden="true"[^>]*style="display:none"/.test(htmlSrc));
    check('N17 iconos: App._icon definido con aria-hidden',
      /_icon\(name\)/.test(appSrc) && /class="icon" aria-hidden="true"><use href="#i-\$\{name\}"/.test(appSrc));
    check('N17 iconos: clase .icon definida (currentColor, 1em)',
      /\.icon\s*\{[^}]*stroke:\s*currentColor/.test(cssSrc) && /\.icon\s*\{[^}]*width:\s*1em/.test(cssSrc));
    check('N17 iconos: la nav del sidebar usa el sprite (8 nav-icons)',
      (htmlSrc.match(/class="nav-icon"><svg class="icon" aria-hidden="true"><use href="#i-/g) || []).length === 8);
    check('N17 iconos: los 4 stat-icons usan el sprite',
      (htmlSrc.match(/class="stat-icon"><svg class="icon" aria-hidden="true"><use href="#i-/g) || []).length === 4);
    check('N17 iconos: logo, toggles, logout, búsqueda y flechas usan el sprite',
      ['lp-brand-icon', 'logo-icon'].every(c => new RegExp(`class="${c}"><svg class="icon"`).test(htmlSrc))
      && !/id="sidebarToggle"[^>]*>&#9776;|id="mobileMenuBtn"[^>]*>&#9776;/.test(htmlSrc)
      && /id="mobileSearchBtn"[^>]*><svg class="icon"/.test(htmlSrc)
      && /class="logout-icon"><svg class="icon"/.test(htmlSrc)
      && !/id="fcPrev"[^>]*>&#8592;|id="fcNext"[^>]*>&#8594;/.test(htmlSrc)
      && !/id="avatarModalClose"[^>]*>✕|id="searchCloseBtn"[^>]*>✕/.test(htmlSrc));
    check('N17 iconos: los emojis decorativos que se quedan llevan aria-hidden',
      /class="welcome-emoji" aria-hidden="true"/.test(htmlSrc)
      && /id="resultsEmoji" aria-hidden="true"|aria-hidden="true"[^>]*id="resultsEmoji"/.test(htmlSrc)
      && /class="streak-fire" aria-hidden="true"/.test(htmlSrc));
    const avSrc = fs.readFileSync(path.join(ROOT, 'js', 'avatar.js'), 'utf8');
    check('N17 iconos: showToast usa _icon para el icono de tipo',
      /success: this\._icon\('check-circle'\)/.test(appSrc) && /warning: this\._icon\('alert-triangle'\)/.test(appSrc)
      && !/success: '✅'/.test(appSrc));
    check('N17 iconos: estados del curriculum (check/play/lock) vía _icon',
      /this\._icon\('check'\)/.test(appSrc) && /this\._icon\('play'\)/.test(appSrc) && /this\._icon\('lock'\)/.test(appSrc));
    check('N17 iconos: chevron de capítulo vía _icon',
      /class="chapter-chevron">\$\{this\._icon\('chevron-right'\)\}/.test(appSrc));
    check('N17 iconos: toggle de tema vía _icon (sun/moon), sin emojis',
      /this\._icon\(.{0,40}'sun'.{0,20}'moon'\)/.test(appSrc) && !/'☀️'/.test(appSrc) && !/'🌙'/.test(appSrc));
    check('N17 iconos: el lápiz de editar nombre usa App._icon',
      /App\._icon\('pencil'\)/.test(avSrc) && !/'✏️'/.test(avSrc));
    check('N17 iconos: .theme-btn y .name-edit-btn declaran color (los SVG currentColor no heredan negro UA)',
      /\.theme-btn\s*\{[^}]*color:\s*var\(--text\)/.test(cssSrc) && /\.name-edit-btn\s*\{[^}]*color:\s*var\(--text2\)/.test(cssSrc));
  }

  /* ---- N18: follow-ups menores (ronda 2, 2026-07-15) ---- */
  {
    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    const avSrc = fs.readFileSync(path.join(ROOT, 'js', 'avatar.js'), 'utf8');
    // Avatar: apertura por teclado + dialog + Escape + foco de vuelta.
    check('N18 avatar: #userAvatar es operable por teclado con nombre i18n',
      /id="userAvatar"[^>]*role="button" tabindex="0"|role="button" tabindex="0"[^>]*id="userAvatar"/.test(htmlSrc)
      && /id="userAvatar"[^>]*data-i18n-aria="change_avatar_title"|data-i18n-aria="change_avatar_title"[^>]*id="userAvatar"/.test(htmlSrc));
    check('N18 avatar: el modal declara role="dialog" aria-modal',
      /id="avatar-modal"[^>]*role="dialog" aria-modal="true"|role="dialog" aria-modal="true"[^>]*id="avatar-modal"/.test(htmlSrc)
      && /aria-labelledby="avatarModalTitle"/.test(htmlSrc));
    check('N18 avatar: las av-card llevan role/tabindex (el handler delegado las cubre)',
      /class="av-card[^"]*" role="button" tabindex="0"/.test(avSrc));
    check('N18 avatar: Escape cierra y el foco vuelve al lanzador',
      /key === 'Escape'/.test(avSrc) && /_returnFocusEl/.test(avSrc));
    check('N18 expanded: las cabeceras de capítulo llevan aria-expanded desde el Set',
      /toggleChapter\(\$\{i\}\)" role="button" tabindex="0" aria-expanded="\$\{/.test(appSrc));
    check('N18 expanded: toggleChapter sincroniza aria-expanded (no re-renderiza)',
      /setAttribute\('aria-expanded', String\(isOpen\)\)/.test(appSrc));
    // Recableado 2026-07-21 (N20): la sincronización de aria-expanded vive
    // ahora dentro de _setDrawerOpen (único punto de verdad del drawer), no
    // en cada listener — mismo comportamiento, un solo sitio.
    check('N18 expanded: #mobileMenuBtn refleja el estado del drawer',
      /id="mobileMenuBtn"[^>]*aria-expanded="false"|aria-expanded="false"[^>]*id="mobileMenuBtn"/.test(htmlSrc)
      && /menuBtn\.setAttribute\('aria-expanded', String\(open\)\)/.test(appSrc));
    check('N18 teclado: los continue-item del dashboard llevan role/tabindex',
      /class="continue-item" onclick="App\.navigate\('curriculum'\)" role="button" tabindex="0"/.test(appSrc));
    // Recableado 2026-07-21 (N20): navigate() cierra vía _setDrawerOpen(false),
    // que sincroniza aria-expanded por dentro (antes lo hacía a mano en línea).
    check('N18 expanded: navigate() cierra el drawer sincronizando aria-expanded',
      (() => {
        const nav = appSrc.slice(appSrc.indexOf('navigate(view, extra)'), appSrc.indexOf('navigateToLesson'));
        return /_setDrawerOpen\(false\)/.test(nav);
      })());
    check('N18 dots: el dot actual lleva aria-current',
      /aria-current="true"/.test(appSrc));
    check('N18 dots: flechas Izq/Der navegan entre preguntas desde un dot',
      /classList\.contains\('exam-dot'\)/.test(appSrc) && /ArrowRight/.test(appSrc) && /ArrowLeft/.test(appSrc));
    check('N18 dots: goToQuestion restaura el foco tras el re-render',
      /goToQuestion\(i\)\s*\{[\s\S]{0,400}focus\(\)/.test(appSrc));
    check('N18 toasts: warning/error se anuncian asertivos (role="alert" en el nodo)',
      /type === 'warning' \|\| type === 'error'/.test(appSrc) && /setAttribute\('role', 'alert'\)/.test(appSrc));
    check('N18 contraste: los porcentajes de continue-list/cpring ya no usan el acento como texto',
      !/style="color:\$\{colors\[i\]\}/.test(appSrc));
  }

  /* ---- N19: botón flotante Buy Me a Coffee (2026-07-15) ---- */
  {
    const ctx = loadApp();
    check('N19 i18n: bmc_label definido en ES y EN',
      typeof ctx.TRANSLATIONS.es.bmc_label === 'string' && ctx.TRANSLATIONS.es.bmc_label.length > 0
      && typeof ctx.TRANSLATIONS.en.bmc_label === 'string' && ctx.TRANSLATIONS.en.bmc_label.length > 0);
    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    check('N19 icono: símbolo #i-coffee presente en el sprite',
      htmlSrc.includes('id="i-coffee"'));
    check('N19 markup: .bmc-fab enlaza a buymeacoffee con rel/target seguros',
      /<a class="bmc-fab"[^>]*href="https:\/\/buymeacoffee\.com\/jorgeborn3m"/.test(htmlSrc)
      && /class="bmc-fab"[^>]*target="_blank"/.test(htmlSrc)
      && /class="bmc-fab"[^>]*rel="noopener noreferrer"/.test(htmlSrc));
    check('N19 markup: .bmc-fab usa el sprite #i-coffee y la clave i18n en un span (no en el <a>, si no i18n.apply borra el icono; sin emoji)',
      /<a class="bmc-fab"[\s\S]*?<use href="#i-coffee"\/>[\s\S]*?<\/a>/.test(htmlSrc)
      && /<span data-i18n="bmc_label">/.test(htmlSrc)
      && !/<a class="bmc-fab"[^>]*\sdata-i18n=/.test(htmlSrc)
      && !/<a class="bmc-fab"[^>]*>[\s\S]*?☕/.test(htmlSrc));
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    check('N19 css: .bmc-fab es fixed y usa --primary-dark (AA: blanco sobre él = 5.83:1)',
      /\.bmc-fab\s*\{[^}]*position:\s*fixed/.test(cssSrc)
      && /\.bmc-fab\s*\{[^}]*background:\s*var\(--primary-dark\)/.test(cssSrc)
      && /\.bmc-fab\s*\{[^}]*color:\s*#fff/.test(cssSrc));
    check('N19 css: los toasts se apilan por encima del pill (no en bottom:24px a secas)',
      // Base 80px, hoy dentro de calc(... + env(safe-area-inset-bottom))
      // (safe areas N20, Task 3). Desde el feedback (2026-12-05, N34) la base
      // es 136px (café + botón de feedback apilados); el valor exacto lo fija
      // N34 — aquí basta con que siga por encima del pill.
      /\.toast-container\s*\{[^}]*bottom:\s*(?:80px|calc\((?:80|136)px\s*\+\s*env\(safe-area-inset-bottom)/.test(cssSrc));
    check('N19 css: el pill se oculta durante el examen',
      /body\.exam-active\s+\.bmc-fab\s*\{[^}]*display:\s*none/.test(cssSrc));
    check('N19 css: las reglas del pill van antes del bloque reduced-motion',
      // Ancla a una regla real (/\.bmc-fab \{/), no a cualquier mención del
      // selector: la primera aparición literal de ".bmc-fab" en el fichero
      // es un COMENTARIO (línea ~101, muy anterior a reduced-motion), así
      // que un includes()/indexOf() sobre el texto plano pasaba siempre —
      // incluso si se borrasen todas las reglas .bmc-fab reales. Mismo
      // patrón de ancla que usa el check de cascada N21.
      // '@media (prefers-reduced-motion: reduce)' (no el genérico "...motion"
      // a secas) porque la landing (Task 3, 2026-07-25) añadió un segundo
      // media query de motion — '@media (prefers-reduced-motion: no-preference)'
      // — antes en el fichero, que un indexOf genérico encontraría primero.
      /\.bmc-fab \{/.test(cssSrc)
      && cssSrc.indexOf('.bmc-fab {') < cssSrc.indexOf('@media (prefers-reduced-motion: reduce)'));
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    check('N19 examen: _setExamActive setea el flag y togglea la clase del body',
      /_setExamActive\(active\)\s*\{[\s\S]{0,160}this\._examActive = active[\s\S]{0,160}document\.body\.classList\.toggle\('exam-active', active\)/.test(appSrc));
    check('N19 examen: launchExam/finishExam/navigate/renderSimulatorMenu usan el helper',
      (appSrc.match(/this\._setExamActive\((true|false)\)/g) || []).length >= 4
      && !/this\._examActive = true/.test(appSrc));
    const privacySrc = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
    check('N19 privacidad: privacy.html menciona Buy Me a Coffee (ES y EN)',
      (privacySrc.match(/Buy Me a Coffee/g) || []).length >= 2);
  }

  /* ---- N20: adaptabilidad móvil (2026-07-21) — tier 480 + invariantes ---- */
  {
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    const tier480 = cssSrc.indexOf('@media (max-width: 480px)');
    const coarseStart = cssSrc.indexOf('@media (pointer: coarse)');
    check('N20 tier: existe @media (max-width: 480px) y va antes del bloque coarse',
      tier480 >= 0 && coarseStart > tier480);
    check('N20 tier: el bloque de 500px fue fusionado (ya no existe)',
      // Con { al final: el tier lo menciona en un comentario (eso está bien),
      // lo prohibido es que exista como bloque @media real.
      !/@media \(max-width: 500px\)\s*\{/.test(cssSrc));
    // El tier acaba donde empieza la sección UTILITY que lo sigue — así el
    // slice no arrastra CSS ajeno y los checks afirman "dentro del tier".
    const tierEnd = cssSrc.indexOf('/* ===== UTILITY', tier480 >= 0 ? tier480 : 0);
    const t480 = tier480 >= 0 && tierEnd > tier480 ? cssSrc.slice(tier480, tierEnd) : '';
    // Con prefijo #avatar-modal obligatorio: la base .avatar-grid { 1fr 1fr }
    // vive DESPUÉS del tier en el fichero y a igual especificidad ganaba la
    // cascada (regresión real cazada por el usuario el 2026-07-21: dos
    // columnas de 155px en un teléfono de 412px).
    check('N20 tier: avatar-grid a 1 columna en el tier 480, con id que gana la cascada',
      /#avatar-modal \.avatar-grid\s*\{\s*grid-template-columns:\s*1fr/.test(t480));
    check('N20 tier: stats-grid y results-stats colapsan a 1 columna',
      /\.stats-grid\s*\{[^}]*grid-template-columns:\s*1fr\s*[;}]/.test(t480)
      && /\.results-stats\s*\{[^}]*grid-template-columns:\s*1fr\s*[;}]/.test(t480));
    check('N20 tier: filas flex envuelven (rating/results-actions/lesson-actions/exam-topbar/flashcard-stats)',
      ['.rating-btns', '.results-actions', '.lesson-actions', '.exam-topbar', '.flashcard-stats-row']
        .every(s => new RegExp(s.replace('.', '\\.') + '[^{]*\\{[^}]*flex-wrap:\\s*wrap').test(t480)));
    check('N20 tier: paddings reducidos (.view/.topbar/.exam-body)',
      // .topbar usa longhand padding-left/right con base 12px (safe areas,
      // Task 3): padding(?:-left)? acepta shorthand o longhand, 12px la base.
      // .auth-card ya no tiene override en el tier (landing, Task 3 2026-07-25).
      /\.view\s*\{[^}]*padding:\s*12px/.test(t480) && /\.topbar\s*\{[^}]*padding(?:-left)?:[^};]*12px/.test(t480)
      && /\.exam-body\s*\{[^}]*padding:/.test(t480));
    check('N20 tier: prohibido overflow-x:hidden como mitigación en body/main/views-container',
      !/(?:^|[\s,])(?:body|html|\.main|\.views-container)[^{]*\{[^}]*overflow-x:\s*hidden/m.test(cssSrc));
    /* --- Task 2: red de seguridad de texto + dvh + topbar (reglas base, fuera de media queries) --- */
    check('N20 texto: overflow-wrap en los 9 contenedores de contenido',
      ['.lesson-content', '.glossary-def', '.search-result-def', '.exam-q-text', '.exam-option',
       '.fc-question', '.fc-answer', '.review-item-q', '.activity-text']
        .every(s => new RegExp(s.replace('.', '\\.') + '[^{]*\\{[^}]*overflow-wrap:\\s*break-word').test(cssSrc)));
    check('N20 texto: .page-title trunca y los flex-items estrechables llevan min-width: 0',
      /\.page-title\s*\{[^}]*white-space:\s*nowrap/.test(cssSrc)
      && /\.page-title\s*\{[^}]*text-overflow:\s*ellipsis/.test(cssSrc)
      && ['.topbar-left', '.chapter-info', '.glossary-def', '.activity-text']
        .every(s => new RegExp(s.replace('.', '\\.') + '[^{]*\\{[^}]*min-width:\\s*0\\s*[;}]').test(cssSrc)));
    // Cada declaración vh de altura completa (100vh/88vh) debe ir seguida de su
    // gemela dvh dentro de la misma regla (patrón fallback: vh para navegadores
    // sin dvh, dvh moderna que descuenta el chrome del navegador móvil).
    const vhDecls = [...cssSrc.matchAll(/(min-height|max-height|height):\s*(100|88)vh\b/g)];
    check('N20 dvh: cada vh lleva su pareja dvh inmediata (body/sidebar/main/app-container/modal)',
      vhDecls.length >= 5 && vhDecls.every(m =>
        new RegExp(m[1] + ':\\s*' + m[2] + 'dvh').test(
          cssSrc.slice(m.index + m[0].length, m.index + m[0].length + 140))));
    check('N20 dvh: el modal de avatar usa dvh con fallback',
      /max-height:\s*88vh;[^}]{0,80}max-height:\s*88dvh/.test(cssSrc));
    /* --- Task 3: safe areas (viewport-fit=cover + env() en los fijos de borde) --- */
    const htmlSrc20 = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    check('N20 safearea: viewport-fit=cover en el meta viewport',
      /name="viewport"[^>]*viewport-fit=cover/.test(htmlSrc20));
    check('N20 safearea: .bmc-fab y .toast-container respetan el inset inferior',
      /\.bmc-fab\s*\{[^}]*env\(safe-area-inset-bottom/.test(cssSrc)
      && /\.toast-container\s*\{[^}]*env\(safe-area-inset-bottom/.test(cssSrc));
    // Anclado con \s*\{: ".sidebar-footer {" no debe casar como ".sidebar {",
    // y el inset inferior se exige en la regla del footer (no en cualquier
    // regla posterior del fichero, que daría falso verde con .bmc-fab).
    check('N20 safearea: el sidebar reserva insets superior (.sidebar) e inferior (.sidebar-footer)',
      /\.sidebar\s*\{[^}]*env\(safe-area-inset-top/.test(cssSrc)
      && /\.sidebar-footer\s*\{[^}]*env\(safe-area-inset-bottom/.test(cssSrc));
    /* --- Task 4: drawer real (_setDrawerOpen, scrim, Escape, inert, z-index) --- */
    const appSrc20 = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    // Único punto de verdad (regla paralela a _setExamActive): fuera del cuerpo
    // de _setDrawerOpen, las únicas mutaciones de 'mobile-open' permitidas son
    // las de la barra de búsqueda móvil (I7, receptor `box.`) — el drawer del
    // sidebar solo muta dentro. El cuerpo usa acceso computado
    // classList[open ? 'add' : 'remove'], de ahí la alternativa en el regex.
    const dsStart = appSrc20.indexOf('_setDrawerOpen(open)');
    const dsEnd = dsStart >= 0 ? appSrc20.indexOf('\n  },', dsStart) : -1;
    const dsBody = dsStart >= 0 && dsEnd > dsStart ? appSrc20.slice(dsStart, dsEnd) : '';
    const outsideDs = dsStart >= 0 ? appSrc20.slice(0, dsStart) + appSrc20.slice(dsEnd) : appSrc20;
    const mobMutRe = /^.*classList(?:\[[^\]]*\]|\.(?:add|remove|toggle))\('mobile-open'\).*$/gm;
    check('N20 drawer: _setDrawerOpen existe y es el único que muta mobile-open en el sidebar',
      dsBody !== ''
      && (dsBody.match(mobMutRe) || []).length >= 1
      && (outsideDs.match(mobMutRe) || []).every(line => /\bbox\.classList\./.test(line)));
    check('N20 drawer: el scrim existe en el HTML y deja de ser CSS muerto',
      (/id="sidebarScrim"[^>]*class="sidebar-overlay"|class="sidebar-overlay"[^>]*id="sidebarScrim"/.test(htmlSrc20))
      && /sidebarScrim/.test(appSrc20));
    check('N20 drawer: scroll-lock del body y visibilidad del scrim por clase drawer-open',
      /body\.drawer-open\s*\{[^}]*overflow:\s*hidden/.test(cssSrc)
      && /body\.drawer-open\s+\.sidebar-overlay\s*\{[^}]*display:\s*block/.test(cssSrc));
    check('N20 drawer: Escape cierra el drawer (rama en el keydown delegado)',
      /Escape[\s\S]{0,400}_setDrawerOpen\(false\)/.test(appSrc20));
    check('N20 drawer: inert al cerrar en móvil (y retirada al abrir / cruzar a desktop)',
      /setAttribute\('inert'/.test(appSrc20) && /removeAttribute\('inert'/.test(appSrc20));
    // El colapso a rail de 64px es affordance de desktop; dentro del drawer
    // móvil solo confunde — el botón se oculta en el tier 768.
    const m768 = cssSrc.slice(cssSrc.indexOf('@media (max-width: 768px)'), tier480 >= 0 ? tier480 : cssSrc.length);
    check('N20 drawer: #sidebarToggle oculto en el tier móvil',
      /#sidebarToggle\s*\{[^}]*display:\s*none/.test(m768));
    check('N20 drawer: el topbar queda por encima del drawer (hamburguesa alcanzable)',
      (() => { const m = cssSrc.match(/\.topbar\s*\{[^}]*z-index:\s*(\d+)/); return !!m && Number(m[1]) > 100; })());
    check('N20 glosario: apilado en el tier 480 sin min-width fijos',
      /\.glossary-item\s*\{[^}]*flex-direction:\s*column/.test(t480)
      && /\.glossary-term\s*\{[^}]*min-width:\s*0/.test(t480)
      && /\.glossary-chapter\s*\{[^}]*white-space:\s*normal/.test(t480)
      && /\.glossary-chapter\s*\{[^}]*min-width:\s*0/.test(t480));
    check('N20 tablas: renderLesson envuelve las tablas en .table-scroll',
      /_wrapLessonTables/.test(appSrc20) && /table-scroll/.test(appSrc20));
    check('N20 tablas: la regla .table-scroll existe con overflow-x auto',
      /\.table-scroll\s*\{[^}]*overflow-x:\s*auto/.test(cssSrc));
    /* --- Task 7: flashcards — flechas sanas, altura que crece (grid-stack), columna móvil --- */
    check('N20 flashcards: .fc-arrow no se aplasta (flex-shrink: 0, todos los anchos)',
      /\.fc-arrow\s*\{[^}]*flex-shrink:\s*0/.test(cssSrc));
    check('N20 flashcards: la tarjeta usa min-height, no height fija',
      /\.flashcard\s*\{[^}]*min-height:\s*280px/.test(cssSrc)
      && !/\.flashcard\s*\{[^}]*[^-]height:\s*280px/.test(cssSrc));
    // Grid-stack del flip: el rotador real es .flashcard-inner (no .flashcard,
    // que es el contenedor de perspectiva y el que traslada el carrusel N10).
    // Las caras dejan el position:absolute (que fijaba la altura) y se apilan
    // en la misma celda; el mecanismo 3D (preserve-3d, backface-visibility,
    // rotateY de la cara trasera) debe sobrevivir intacto.
    check('N20 flashcards: caras apiladas por grid conservando el flip 3D',
      /\.flashcard-inner\s*\{[^}]*display:\s*grid/.test(cssSrc)
      && /\.flashcard-inner\s*\{[^}]*transform-style:\s*preserve-3d/.test(cssSrc)
      && /\.flashcard-front,\s*\.flashcard-back\s*\{[^}]*grid-area:\s*1\s*\/\s*1/.test(cssSrc)
      && /\.flashcard-front,\s*\.flashcard-back\s*\{[^}]*backface-visibility:\s*hidden/.test(cssSrc)
      && !/\.flashcard-front,\s*\.flashcard-back\s*\{[^}]*position:\s*absolute/.test(cssSrc)
      && /\.flashcard-back\s*\{[^}]*transform:\s*rotateY\(180deg\)/.test(cssSrc));
    // Las flechas son hijos directos de la arena flanqueando la tarjeta (sin
    // contenedor propio): flex-direction:column las apilaría en vertical una
    // por línea — el apilado real es wrap + tarjeta a ancho completo (fuerza
    // el salto de línea) + order para bajar las flechas, sin mover nodos.
    check('N20 flashcards: tarjeta a ancho completo y flechas en fila debajo en el tier 480 (wrap + order)',
      /\.flashcard-arena\s*\{[^}]*flex-wrap:\s*wrap/.test(t480)
      && /\.flashcard\s*\{[^}]*width:\s*100%/.test(t480)
      && /\.flashcard\s*\{[^}]*order:\s*1/.test(t480)
      && /\.fc-prev\s*\{[^}]*order:\s*2/.test(t480)
      && /\.fc-next\s*\{[^}]*order:\s*3/.test(t480));
    /* --- Task 8: dots del examen — tira horizontal ≤480 + auto-centrado --- */
    check('N20 dots: tira horizontal en el tier 480 (nowrap + scroll local)',
      /\.exam-question-dots\s*\{[^}]*flex-wrap:\s*nowrap/.test(t480)
      && /\.exam-question-dots\s*\{[^}]*overflow-x:\s*auto/.test(t480));
    // Tres afirmaciones en un check: (a) _centerExamDot existe (el indexOf busca
    // la DEFINICIÓN '  _centerExamDot() {' — una llamada sería 'this._…' y no
    // casa); (b) centra con scrollTo del PROPIO contenedor —no scrollIntoView,
    // que arrastraba el scroll vertical de la página en desktop (hallazgo I2
    // de la revisión final)— y condiciona behavior al matchMedia de
    // prefers-reduced-motion; (c) lo llama renderExamDots o goToQuestion —
    // renderExamDots es el punto único real: los cuatro flujos que mueven el
    // dot actual (Siguiente/Anterior, responder, click/teclado en un dot)
    // pasan por él.
    const cedStart = appSrc20.indexOf('  _centerExamDot() {');
    const cedBody = cedStart >= 0
      ? appSrc20.slice(cedStart, appSrc20.indexOf('\n  },', cedStart)) : '';
    const methodBody = (name) => {
      const s = appSrc20.indexOf(name);
      return s >= 0 ? appSrc20.slice(s, appSrc20.indexOf('\n  },', s)) : '';
    };
    check('N20 dots: _centerExamDot centra el contenedor propio (no scrollIntoView) con guard reduced-motion',
      cedBody !== ''
      && !/scrollIntoView/.test(cedBody)
      && /strip\.scrollTo\(\{/.test(cedBody)
      && /matchMedia\('\(prefers-reduced-motion: reduce\)'\)/.test(cedBody)
      && /behavior:\s*reduced\s*\?\s*'auto'\s*:\s*'smooth'/.test(cedBody)
      && (/this\._centerExamDot\(\)/.test(methodBody('renderExamDots() {'))
          || /this\._centerExamDot\(\)/.test(methodBody('goToQuestion(i) {'))));
    /* --- Task 9: onboarding móvil — drawer, clamp real del tooltip, resize --- */
    const obSrc = fs.readFileSync(path.join(ROOT, 'js', 'onboarding.js'), 'utf8');
    // (a) Los pasos del sidebar abren el drawer en móvil y el tour lo cierra al
    // salir — siempre vía App._setDrawerOpen con el guard de existencia (regla
    // N20 drawer: nadie toca 'mobile-open' por classList fuera de app.js).
    check('N20 onboarding: abre el drawer en pasos del sidebar (móvil) y lo cierra al salir, vía _setDrawerOpen guardado',
      /App\._setDrawerOpen\(true\)/.test(obSrc)
      && /App\._setDrawerOpen\(false\)/.test(obSrc)
      && /typeof App !== 'undefined' && App\._setDrawerOpen/.test(obSrc)
      && !/classList\.(add|remove|toggle)\('mobile-open'\)/.test(obSrc));
    // (b) Sin geometría hardcodeada sin clamp: los anchos 340/300 pasan por
    // Math.min contra el viewport, y el clamp vertical usa el offsetHeight
    // real del tooltip (medido tras asignar contenido), no el 220 mágico.
    check('N20 onboarding: anchos clampados (Math.min 340/300) y alto vertical por offsetHeight real, no 220 fijo',
      !/tw = 340;/.test(obSrc) && !/tw = 300;/.test(obSrc)
      && !/innerHeight - 220/.test(obSrc)
      && /Math\.min\(340,/.test(obSrc) && /Math\.min\(300,/.test(obSrc)
      && /offsetHeight/.test(obSrc.slice(obSrc.indexOf('_positionOnTarget'))));
    // (c) Reposicionado en vivo: listeners de resize/orientationchange añadidos
    // en start() y retirados en el punto único de salida (_done) — 1/1 por
    // evento, simétricos, solo vivos durante el tour.
    check('N20 onboarding: listeners resize/orientationchange añadidos y retirados simétricamente (1/1 por evento)',
      (obSrc.match(/addEventListener\('resize'/g) || []).length === 1
      && (obSrc.match(/removeEventListener\('resize'/g) || []).length === 1
      && (obSrc.match(/addEventListener\('orientationchange'/g) || []).length === 1
      && (obSrc.match(/removeEventListener\('orientationchange'/g) || []).length === 1);
    /* --- Task 10: gate con navegador real — existe y degrada no-op --- */
    const respPath = path.join(ROOT, 'scripts', 'validate-responsive.js');
    check('N20 gate: validate-responsive.js existe y degrada no-op sin Playwright',
      fs.existsSync(respPath)
      && /SKIP: Playwright no disponible/.test(fs.readFileSync(respPath, 'utf8')));
  }

  /* ---- N20b: drawer behavioral — abrir/cerrar solo vía _setDrawerOpen ---- */
  {
    // matchMedia global simulando móvil: dentro de new Function, el `matchMedia`
    // bare de los módulos resuelve al global de Node — así la rama isMobile
    // (inert al cerrar) se ejercita de verdad. Se retira en finally para no
    // contaminar el resto de bloques.
    global.matchMedia = () => ({ matches: true, addEventListener() {} });
    try {
      const ctx = loadApp();
      ctx.App.state = ctx.App.loadState();
      const sb = ctx.document.getElementById('sidebar');
      const body = ctx.document.body;
      const menuBtn = ctx.document.getElementById('mobileMenuBtn');
      const has = typeof ctx.App._setDrawerOpen === 'function';
      if (has) ctx.App._setDrawerOpen(true);
      check('N20b drawer: abrir pone mobile-open + drawer-open + aria-expanded=true (sin inert)',
        has && sb.classList.contains('mobile-open') && body.classList.contains('drawer-open')
        && menuBtn._attrs['aria-expanded'] === 'true' && !('inert' in sb._attrs));
      if (has) ctx.App._setDrawerOpen(false);
      check('N20b drawer: cerrar lo revierte, aria-expanded=false y aplica inert (móvil)',
        has && !sb.classList.contains('mobile-open') && !body.classList.contains('drawer-open')
        && menuBtn._attrs['aria-expanded'] === 'false' && 'inert' in sb._attrs);
    } finally {
      delete global.matchMedia;
    }
  }

  /* ---- N20c: tablas de lección behavioral — _wrapLessonTables envuelve por DOM ---- */
  {
    // El innerHTML del mock es una string inerte (asignarlo no crea nodos), así
    // que la envoltura real NO es observable vía renderLesson + inspección del
    // string del contenedor — un check por string sería un check falso. En su
    // lugar: (a) se espía el cableado renderLesson → _wrapLessonTables, y (b) se
    // siembra el mock cacheado de '.lesson-content' con una <table> artesanal
    // (parentNode que graba insertBefore) y se ejercita el método de producción
    // de verdad: crea el div.table-scroll, lo inserta ante la tabla, la adopta,
    // y no re-envuelve si el padre ya es .table-scroll.
    const ctx = loadApp();
    ctx.App.state = ctx.App.loadState();
    const has = typeof ctx.App._wrapLessonTables === 'function';

    let wrapCalled = false;
    if (has) {
      const orig = ctx.App._wrapLessonTables;
      ctx.App._wrapLessonTables = function () { wrapCalled = true; return orig.apply(this); };
      ctx.App.renderLesson(0, ctx.CHAPTERS[0].topics[0].id);
      ctx.App._wrapLessonTables = orig;
    }
    check('N20c tablas: renderLesson invoca _wrapLessonTables tras inyectar la lección',
      has && wrapCalled);

    const inserted = [];
    const table = {
      tagName: 'TABLE', parentElement: null,
      parentNode: { insertBefore(w, ref) { inserted.push({ w, ref }); } },
    };
    const lc = ctx.document.querySelector('.lesson-content'); // mock cacheado en _qs…
    lc.querySelectorAll = sel => (sel === 'table' ? [table] : []); // …enriquecido aquí
    if (has) ctx.App._wrapLessonTables();
    const wrap = inserted.length === 1 ? inserted[0].w : null;
    check('N20c tablas: la tabla queda envuelta en un div.table-scroll insertado en su lugar',
      has && wrap !== null && wrap.tagName === 'DIV' && wrap.className === 'table-scroll'
      && inserted[0].ref === table && wrap._children.includes(table));

    // Idempotencia: padre ya .table-scroll (className en el mock no alimenta
    // classList, así que se simula el contains de un DOM real).
    table.parentElement = { classList: { contains: c => c === 'table-scroll' } };
    if (has) ctx.App._wrapLessonTables();
    check('N20c tablas: no re-envuelve una tabla ya envuelta (idempotente)',
      has && inserted.length === 1);
  }

  /* ---- N21: botón "siguiente lección" + FAB del café en móvil (2026-07-21) ---- */
  {
    const ctx = loadApp();
    check('N21 i18n: lesson_next y lesson_finish_chapter definidas en ES y EN',
      ['lesson_next', 'lesson_finish_chapter'].every(k =>
        typeof ctx.TRANSLATIONS.es[k] === 'string' && ctx.TRANSLATIONS.es[k].length > 0
        && typeof ctx.TRANSLATIONS.en[k] === 'string' && ctx.TRANSLATIONS.en[k].length > 0));

    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');

    // Acotado al template de renderLesson, NO a app.js entero: advanceLesson
    // llama legítimamente a navigate('curriculum') al cerrar capítulo, y un check
    // global lo confundiría con el botón duplicado que se eliminó.
    const actionsBlock = (appSrc.match(/<div class="lesson-actions">[\s\S]*?<\/div>`/) || [''])[0];
    check('N21 lección: la barra inferior ya no duplica el "Volver al curriculum"',
      actionsBlock.length > 0 && !/App\.navigate\('curriculum'\)/.test(actionsBlock));
    check('N21 lección: la barra inferior cablea el primario a App.advanceLesson',
      /App\.advanceLesson\(/.test(actionsBlock));
    check('N21 lección: el primario emite locked/aria-disabled cuando la lección no está completada',
      /lesson-next-btn \$\{isCompleted \? '' : 'locked'\}/.test(appSrc)
      && /\$\{isCompleted \? '' : 'aria-disabled="true"'\}/.test(appSrc)
      && /id="nextLessonBtn"/.test(appSrc));
    check('N21 lección: advanceLesson NO completa — guard + toast warning + return, sin completeLesson',
      /advanceLesson\(topicId, chapterId, nextTopicId\)\s*\{[\s\S]{0,200}completedLessons\.includes\(topicId\)[\s\S]{0,160}showToast\(i18n\.t\('lesson_next_locked_toast'\), 'warning'\)[\s\S]{0,60}return;/.test(appSrc)
      && !/advanceLesson\(topicId, chapterId, nextTopicId\)\s*\{[\s\S]{0,700}this\.completeLesson\(/.test(appSrc)
      && /advanceLesson[\s\S]{0,700}this\.navigateToLesson\(chapterId, nextTopicId\)/.test(appSrc)
      && /advanceLesson[\s\S]{0,700}this\.navigate\('curriculum'\)/.test(appSrc));
    check('N21 lección: completeLesson desbloquea #nextLessonBtn in place',
      /completeLesson\(topicId, chapterId, xp\)\s*\{[\s\S]{0,900}getElementById\('nextLessonBtn'\)[\s\S]{0,220}classList\.remove\('locked'\)[\s\S]{0,140}removeAttribute\('aria-disabled'\)/.test(appSrc));
    check('N21 i18n: lesson_next_locked_toast definida en ES y EN',
      typeof ctx.TRANSLATIONS.es.lesson_next_locked_toast === 'string' && ctx.TRANSLATIONS.es.lesson_next_locked_toast.length > 0
      && typeof ctx.TRANSLATIONS.en.lesson_next_locked_toast === 'string' && ctx.TRANSLATIONS.en.lesson_next_locked_toast.length > 0);

    // Comportamental (no grep): monkeypatch de navegación/toast sobre el App
    // cargado y llamada real a advanceLesson en ambos estados.
    {
      const ctx2 = loadApp();
      ctx2.App.state = ctx2.App.loadState();
      ctx2.App.state.completedLessons = [];
      let navigated = false, toasted = false;
      ctx2.App.navigateToLesson = () => { navigated = true; };
      ctx2.App.showToast = () => { toasted = true; };
      ctx2.App.advanceLesson('1.1', 0, '1.2');
      check('N21 comportamiento: sin completar, avanzar no navega y muestra el aviso',
        !navigated && toasted);
      ctx2.App.state.completedLessons = ['1.1'];
      ctx2.App.advanceLesson('1.1', 0, '1.2');
      check('N21 comportamiento: con la lección completada, avanzar navega', navigated);
    }

    /* --- Task 3: estilo del botón primario --- */
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    check('N21 css: .lesson-next-btn usa --primary-dark (AA: blanco sobre él 5.83:1; sobre --primary sería 4.32:1)',
      /\.lesson-next-btn\s*\{[^}]*background:\s*var\(--primary-dark\)/.test(cssSrc)
      && /\.lesson-next-btn\s*\{[^}]*color:\s*#fff/.test(cssSrc));
    check('N21 css: estado locked — atenuado, not-allowed, SIN pointer-events none (mataría el toast)',
      /\.lesson-next-btn\.locked\s*\{[^}]*opacity:\s*0?\.\d+/.test(cssSrc)
      && /\.lesson-next-btn\.locked\s*\{[^}]*cursor:\s*not-allowed/.test(cssSrc)
      && !/\.lesson-next-btn\.locked\s*\{[^}]*pointer-events:\s*none/.test(cssSrc));
    check('N21 css: el título del siguiente tema se oculta en el tier 480',
      /@media \(max-width: 480px\)[\s\S]*?\.next-topic-title\s*\{[^}]*display:\s*none/.test(cssSrc));
    check('N21 css: las reglas nuevas van antes del bloque reduced-motion',
      // '...motion: reduce)' específico, no el genérico "...motion" a secas: la
      // landing (Task 3, 2026-07-25) añadió antes en el fichero un segundo media
      // query de motion — '@media (prefers-reduced-motion: no-preference)' —
      // que un indexOf genérico encontraría primero (mismo ajuste que N19/N21-fab).
      cssSrc.includes('.lesson-next-btn')
      && cssSrc.indexOf('.lesson-next-btn') < cssSrc.indexOf('@media (prefers-reduced-motion: reduce)'));

    /* --- Task 4: FAB del café solo-icono en móvil + colchón --- */
    // El tier 768 se aísla por su cierre a columna 0: las reglas anidadas
    // cierran con "\n  }" (indentado) y no matchean "\n}".
    // Hallazgo revisión final (2026-07-21): el override de .bmc-fab vivía
    // dentro de ESTE primer bloque 768, con la misma especificidad (0,1,0)
    // que la regla base .bmc-fab (~800 líneas después) — como los media
    // queries no aportan especificidad, ganaba el orden de aparición y la
    // base (más tardía) lo machacaba en silencio. El fix lo mueve a un
    // SEGUNDO bloque "@media (max-width: 768px)" propio, situado DESPUÉS de
    // la base .bmc-fab (para ganar la cascada de verdad) y ANTES de
    // reduced-motion. Por eso este check ya no puede mirar solo el primer
    // bloque 768 — recoge TODOS los bloques 768 del fichero.
    const tier768Blocks = cssSrc.match(/@media \(max-width: 768px\) \{[\s\S]*?\n\}/g) || [];
    const tier768 = tier768Blocks.join('\n');
    check('N21 css: en ≤768px el pill del café se reduce a círculo de 48px solo-icono',
      /\.bmc-fab\s*\{[^}]*width:\s*48px/.test(tier768)
      && /\.bmc-fab\s*\{[^}]*height:\s*48px/.test(tier768)
      && /\.bmc-fab\s*\{[^}]*border-radius:\s*50%/.test(tier768)
      && /\.bmc-fab span\s*\{[^}]*display:\s*none/.test(tier768));
    // 72px (solo el café) → 132px desde el feedback (2026-12-05, N34): los dos
    // círculos apilados (84 de offset del de feedback + 48 de alto).
    check('N21 css: .lesson-actions gana colchón inferior en ≤768px (safe-area incluida, café + feedback)',
      /\.lesson-actions\s*\{[^}]*padding-bottom:\s*calc\(132px\s*\+\s*env\(safe-area-inset-bottom/.test(tier768));
    // Prueba directa de la cascada (no solo de que el texto exista, que es
    // justo lo que el N21 original no distinguía): el override 48px/50% debe
    // aparecer DESPUÉS de la base .bmc-fab { ... } y ANTES de reduced-motion,
    // para que su orden de aparición gane de verdad.
    const idxBaseFabMatch = /\.bmc-fab \{\r?\n\s*position: fixed;/.exec(cssSrc);
    const idxBaseFab = idxBaseFabMatch ? idxBaseFabMatch.index : -1;
    const idxOverrideFab = cssSrc.indexOf('.bmc-fab { padding: 0; width: 48px;');
    // '...motion: reduce)' específico, no el genérico "...motion" a secas: la
    // landing (Task 3, 2026-07-25) añadió antes en el fichero un segundo media
    // query de motion — '@media (prefers-reduced-motion: no-preference)' —
    // que un indexOf genérico encontraría primero (mismo ajuste que N19).
    const idxReducedMotion = cssSrc.indexOf('@media (prefers-reduced-motion: reduce)');
    check('N21 css: el override móvil de .bmc-fab va DESPUÉS de la base y ANTES de reduced-motion (gana la cascada)',
      idxBaseFab >= 0 && idxOverrideFab > idxBaseFab && idxOverrideFab < idxReducedMotion);

    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    check('N21 a11y: el <a> del café lleva data-i18n-aria (al ocultar el span perdería su nombre accesible)',
      /<a class="bmc-fab"[^>]*data-i18n-aria="bmc_label"/.test(htmlSrc));
  }

  /* ---- N22: el estado vacío de un arranque limpio no pisa la nube (2026-07-22) ----
     Bug: al re-loguearse tras "Clear site data", init() sella un estado vacío con
     _updatedAt fresco ANTES de reconciliar; loadState lo veía "más nuevo" que la nube
     y lo subía encima del progreso real. Fix: (1) loadState acepta un override de
     localTs (el snapshot pre-init, 0 en arranque limpio); (2) gate _reconciled que
     difiere el push a la nube hasta terminar la reconciliación. */
  {
    // (1) Repro: local vacío sellado fresco + nube con progreso real. Con override
    // ts=0 (arranque limpio) la nube debe ganar y el vacío NO debe subirse.
    const ls = makeLocalStorage();
    ls.setItem('mycampus_istqb_v1_u1', JSON.stringify({ xp: 0, completedLessons: [], _updatedAt: 9999 }));
    const sb = makeSupabaseMock({ singleResult: { data: { data: { xp: 750, _updatedAt: 1000 } }, error: null } });
    const ctx = loadApp({ supabase: sb, localStorage: ls });
    const res = await ctx.Sync.loadState('u1', 0);
    check('N22 sync: con override ts=0 la nube gana pese al vacío recién sellado', !!res && res.xp === 750);
    check('N22 sync: el estado vacío NO se sube por encima de la nube',
      !sb._calls.upserts.some(u => u.data && u.data.xp === 0));
    check('N22 sync: la caché localStorage se corrige con la copia de la nube',
      JSON.parse(ls.getItem('mycampus_istqb_v1_u1')).xp === 750);
  }
  {
    // (3) Multi-dispositivo con el nuevo parámetro: local genuinamente más nuevo
    // (su override refleja progreso real) sigue ganando y re-subiéndose.
    const ls = makeLocalStorage();
    ls.setItem('mycampus_istqb_v1_u1', JSON.stringify({ xp: 500, _updatedAt: 2000 }));
    const sb = makeSupabaseMock({ singleResult: { data: { data: { xp: 100, _updatedAt: 1000 } }, error: null } });
    const ctx = loadApp({ supabase: sb, localStorage: ls });
    const res = await ctx.Sync.loadState('u1', 2000);
    check('N22 sync: con override, local realmente más nuevo sigue ganando (multi-dispositivo)',
      !!res && res.xp === 500 && sb._calls.upserts.some(u => u.data && u.data.xp === 500));
  }
  {
    // (2) Gate de push: con _reconciled=false, saveState persiste en localStorage
    // pero NO deja push pendiente ni empuja keepalive al ocultar la pestaña.
    const ctx = loadApp();
    ctx.window.CAMPUS_USER_ID = 'u1';
    ctx.Sync._reconciled = false;
    ctx.Sync._saveTimer = null;
    ctx.Sync.saveState('u1', { xp: 10 });
    check('N22 gate: con _reconciled=false, saveState no deja push pendiente', ctx.Sync._saveTimer == null);
    check('N22 gate: con _reconciled=false, saveState sí persiste en localStorage',
      JSON.parse(ctx.localStorage.getItem('mycampus_istqb_v1_u1')).xp === 10);
    ctx.App.state = { xp: 10 };
    ctx.document.visibilityState = 'hidden';
    (ctx.document._listeners['visibilitychange'] || []).forEach(fn => fn());
    await new Promise(r => setTimeout(r, 20));
    check('N22 gate: con _reconciled=false, ocultar la pestaña no empuja keepalive',
      ctx.calls.fetches.length === 0);
    // Reconciliado: sí vuelve a programar push.
    ctx.Sync._reconciled = true;
    ctx.Sync.saveState('u1', { xp: 20 });
    check('N22 gate: con _reconciled=true, saveState vuelve a programar push', ctx.Sync._saveTimer != null);
    clearTimeout(ctx.Sync._saveTimer);
  }
  {
    // Decisión de aplicar la nube tras reconciliar (Auth._shouldApplyCloud). Puro:
    // cubre la ruta .then/finally de _onAuthSuccess que el arnés no puede correr
    // entera (App.init necesita un DOM real). El bug del guard viejo estaba aquí:
    // el sello fresco que init estampa sobre el vacío hacía la nube "más vieja".
    const ctx = loadApp();
    const cloud = { xp: 750, _updatedAt: 1000 };
    // Arranque limpio: sin base local (preInitTs 0), init selló el vacío fresco
    // (appStateTs 5000 = postInitTs 5000). El guard viejo NO aplicaba la nube; el
    // nuevo sí, porque no había base local.
    check('N22 apply: arranque sin base local → se aplica la nube (aunque init selló el vacío)',
      ctx.Auth._shouldApplyCloud(cloud, false, 5000, 5000) === true);
    // Con base local real y sin cambio in-window (appStateTs === postInitTs): aplicar.
    check('N22 apply: base local real sin cambio in-window → se aplica la copia ganadora',
      ctx.Auth._shouldApplyCloud(cloud, true, 5000, 5000) === true);
    // Con base local real y cambio in-window genuino (appStateTs > postInitTs): conservar local.
    check('N22 apply: base local real con cambio in-window → se conserva el estado local',
      ctx.Auth._shouldApplyCloud(cloud, true, 6000, 5000) === false);
    // Usuario nuevo sin fila en la nube: conservar local.
    check('N22 apply: sin copia en la nube (usuario nuevo) → se conserva el estado local',
      ctx.Auth._shouldApplyCloud(null, false, 5000, 5000) === false);
  }
  {
    // (4) Estáticos: la firma y el cableado del fix están presentes.
    const syncSrc = fs.readFileSync(path.join(ROOT, 'js', 'sync.js'), 'utf8');
    const authSrc = fs.readFileSync(path.join(ROOT, 'js', 'auth.js'), 'utf8');
    check('N22 estático: loadState acepta el override de localTs',
      /loadState\(\s*userId\s*,\s*\w+/.test(syncSrc));
    check('N22 estático: saveState respeta el gate _reconciled',
      /_reconciled/.test(syncSrc) && /if\s*\(\s*!\s*this\._reconciled\s*\)/.test(syncSrc));
    check('N22 estático: auth pasa el ts pre-init, usa _shouldApplyCloud y maneja _reconciled',
      /Sync\.loadState\(\s*user\.id\s*,/.test(authSrc)
      && /_shouldApplyCloud\(/.test(authSrc)
      && /Sync\._reconciled\s*=\s*false/.test(authSrc)
      && /Sync\._reconciled\s*=\s*true/.test(authSrc));
  }

  /* ---- N23: celebración de módulo completado + diploma de campus (2026-07-25) ---- */
  {
    const ctx = loadApp();
    const keys = ['celebr_badge', 'celebr_title', 'celebr_subtitle',
      'celebr_quote_0', 'celebr_quote_1', 'celebr_quote_2',
      'celebr_quote_3', 'celebr_quote_4', 'celebr_quote_5',
      'celebr_cta_next', 'celebr_cta_curriculum', 'celebr_cta_stay',
      'diploma_eyebrow', 'diploma_title', 'diploma_awarded_to',
      'diploma_body', 'diploma_cta', 'diploma_close'];
    check('N23 i18n: las 18 claves de celebración definidas y no vacías en ES y EN',
      keys.every(k => typeof ctx.TRANSLATIONS.es[k] === 'string' && ctx.TRANSLATIONS.es[k].length > 0
        && typeof ctx.TRANSLATIONS.en[k] === 'string' && ctx.TRANSLATIONS.en[k].length > 0));
  }

  /* --- Task 2: markup + CSS --- */
  {
    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    check('N23 markup: #celebration-modal es role=dialog aria-modal etiquetado por celebrationTitle',
      /<div id="celebration-modal"[^>]*role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="celebrationTitle"/.test(htmlSrc));
    check('N23 markup: la capa de confetti es decorativa (aria-hidden)',
      /<div id="celebrConfetti"[^>]*aria-hidden="true"/.test(htmlSrc));

    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    // Ancla a la regla real (/\.selector \{/), nunca includes() — lección N19/N21.
    const idxCelebrCard = cssSrc.search(/\.celebration-card \{/);
    check('N23 css: .celebration-card existe y va antes del bloque reduced-motion',
      // '...motion: reduce)' específico — ver nota N19/N21 (la landing, Task 3
      // 2026-07-25, añadió antes un segundo media query de motion "no-preference"
      // que un indexOf genérico encontraría primero).
      idxCelebrCard >= 0 && idxCelebrCard < cssSrc.indexOf('@media (prefers-reduced-motion: reduce)'));
    check('N23 css: el CTA usa --primary-dark con texto blanco (AA 5.83:1; --primary fallaría)',
      /\.celebr-cta\s*\{[^}]*background:\s*var\(--primary-dark\)/.test(cssSrc)
      && /\.celebr-cta\s*\{[^}]*color:\s*#fff/.test(cssSrc));
    check('N23 css: los toasts quedan por encima del modal (z-index 6000 > 5000)',
      /\.toast-container\s*\{[^}]*z-index:\s*6000/.test(cssSrc));
    check('N23 css: el override móvil lleva prefijo #celebration-modal (id gana la cascada; el tier va antes que la base)',
      /@media \(max-width: 480px\)[\s\S]*?#celebration-modal \.celebration-card\s*\{/.test(cssSrc));
    check('N23 css: los chips usan el par success validado (fondo tintado + --success-text)',
      /\.celebr-chip\s*\{[^}]*background:\s*rgba\(76,\s*175,\s*80,\s*0?\.12\)/.test(cssSrc)
      && /\.celebr-chip\s*\{[^}]*color:\s*var\(--success-text\)/.test(cssSrc));

    /* --- Task 3: JS del modal --- */
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    check('N23 xss: el nombre del diploma pasa por escapeHtml (dato controlable por el usuario)',
      /escapeHtml\(this\._getDisplayName\(\)\)/.test(appSrc));
    check('N23 motion: el confetti no se genera bajo prefers-reduced-motion (guard matchMedia, patrón _slideFlashcard)',
      /_spawnConfetti\(\)\s*\{[\s\S]{0,400}?matchMedia\('\(prefers-reduced-motion: reduce\)'\)/.test(appSrc));
    check('N23 a11y: Escape y clic en el scrim cierran el modal de celebración',
      /getElementById\('celebration-modal'\)[\s\S]{0,400}?Escape[\s\S]{0,200}?_closeCelebration/.test(appSrc)
      && /e\.target === celebrModal[\s\S]{0,100}?_closeCelebration/.test(appSrc));
    check('N23 a11y: el drawer ignora Escape nacido dentro del modal de celebración',
      /t\.closest\('#celebration-modal'\)/.test(appSrc));
    check('N23 sidebar: updateSidebar usa el helper _getDisplayName (sin IIFE duplicada)',
      /const displayName = this\._getDisplayName\(\)/.test(appSrc));
  }

  /* --- Task 4: disparo en completeLesson --- */
  const quiet = (c) => {
    c.App.updateSidebar = () => {};
    c.App.showXPPopup = () => {};
    c.App.showToast = () => {};
    c.App.checkAchievements = () => {};
  };
  {
    const ctx2 = loadApp();
    quiet(ctx2);
    ctx2.App.state = ctx2.App.loadState();
    const ch0 = ctx2.CHAPTERS[0].topics.map(t => t.id);
    ctx2.App.state.completedLessons = ch0.slice(0, -1);
    const shown = [];
    ctx2.App._showCelebration = (kind, chId) => shown.push([kind, chId]);
    ctx2.App.completeLesson(ch0[ch0.length - 1], 0, 10);
    check('N23 trigger: cerrar un capítulo dispara la card una vez',
      shown.length === 1 && shown[0][0] === 'chapter' && shown[0][1] === 0);
    check('N23 trigger: el capítulo queda marcado en celebratedChapters',
      Array.isArray(ctx2.App.state.celebratedChapters) && ctx2.App.state.celebratedChapters.includes(0));
    ctx2.App.completeLesson(ch0[ch0.length - 1], 0, 10);
    check('N23 trigger: repetir la lección ya completada no re-dispara', shown.length === 1);
    ctx2.App._maybeCelebrate(0); // llamada directa: capítulo completo Y ya celebrado
    check('N23 trigger: _maybeCelebrate con capítulo ya celebrado no re-dispara (dedup propio)', shown.length === 1);
    const ch1 = ctx2.CHAPTERS[1].topics.map(t => t.id);
    ctx2.App.completeLesson(ch1[0], 1, 10);
    check('N23 trigger: completar sin cerrar capítulo no celebra', shown.length === 1);
  }
  {
    // Diploma: todo el campus completo salvo la última lección del cap. 5.
    const ctx2 = loadApp();
    quiet(ctx2);
    ctx2.App.state = ctx2.App.loadState();
    const all = ctx2.CHAPTERS.flatMap(ch => ch.topics.map(t => t.id));
    const last = all[all.length - 1];
    ctx2.App.state.completedLessons = all.filter(id => id !== last);
    const shown = [];
    ctx2.App._showCelebration = (kind) => shown.push(kind);
    ctx2.App.completeLesson(last, 5, 10);
    check('N23 diploma: cerrar el campus muestra SOLO el diploma (sustituye a la card)',
      shown.length === 1 && shown[0] === 'diploma');
    check('N23 diploma: diplomaShown queda persistido', ctx2.App.state.diplomaShown === true);
    check('N23 diploma: el capítulo que cierra también queda en celebratedChapters (no habrá card después)',
      ctx2.App.state.celebratedChapters.includes(5));
  }
  {
    // Migración: estado guardado antes de esta feature (sin los campos nuevos).
    const ctx2 = loadApp();
    quiet(ctx2);
    ctx2.App.state = ctx2.App.loadState();
    delete ctx2.App.state.celebratedChapters;
    delete ctx2.App.state.diplomaShown;
    const ch0 = ctx2.CHAPTERS[0].topics.map(t => t.id);
    ctx2.App.state.completedLessons = ch0.slice(0, -1);
    const shown = [];
    ctx2.App._showCelebration = (kind) => shown.push(kind);
    let threw = false;
    try { ctx2.App.completeLesson(ch0[ch0.length - 1], 0, 10); } catch (e) { threw = true; }
    check('N23 migración: un estado legado sin los campos nuevos no revienta y celebra',
      !threw && shown.length === 1);
  }

  /* ---- N24: landing pública (2026-07-25) ---- */
  {
    const i18nSrc = fs.readFileSync(path.join(ROOT, 'js', 'i18n.js'), 'utf8');
    // restore(): rama de primera visita con navigator.language, antes de setLang
    // (setLang no existe en restore() hoy, pero el ancla mantiene el chequeo
    // robusto si restore() creciera más adelante).
    const restoreBody = i18nSrc.slice(i18nSrc.indexOf('restore()'));
    const beforeApply = restoreBody.slice(0, restoreBody.indexOf('apply()'));
    check('N24 i18n: restore() respeta navigator.language en primera visita',
      i18nSrc.indexOf('restore()') !== -1 && /navigator/.test(beforeApply));
    // Claves lp_* + auth_password_placeholder definidas en TRANSLATIONS
    // (la paridad ES/EN la cubre el check global "i18n: paridad ES/EN" más abajo).
    for (const k of ['lp_signin_link', 'lp_badge', 'lp_h1', 'lp_lede', 'lp_why_heading',
      'lp_why1_title', 'lp_why1_body', 'lp_why2_title', 'lp_why2_body', 'lp_why3_title', 'lp_why3_body',
      'lp_roadmap_title', 'lp_roadmap_intro', 'lp_included_label',
      'lp_included_1', 'lp_included_2', 'lp_included_3', 'lp_included_4',
      'lp_ch1_title', 'lp_ch1_body', 'lp_ch2_title', 'lp_ch2_body', 'lp_ch3_title', 'lp_ch3_body',
      'lp_ch4_title', 'lp_ch4_body', 'lp_ch5_title', 'lp_ch5_body', 'lp_ch6_title', 'lp_ch6_body',
      'lp_cta_title', 'lp_cta_body', 'lp_cta_btn', 'lp_footer', 'auth_password_placeholder']) {
      check(`N24 i18n: clave ${k} definida`, new RegExp(`\\b${k}:`).test(i18nSrc));
    }

    // Behavioral: loadApp() acepta un navigator mockeado (ver cambio en loadApp
    // arriba) — mismo sandbox que usan los checks N1/N22, sin reinventar carga.
    {
      const ctx = loadApp({ navigator: { language: 'en-US' } });
      ctx.i18n.restore();
      check('N24 i18n: restore() con navigator.language="en-US" y sin preferencia guardada arranca en EN',
        ctx.i18n.lang === 'en');
    }
    {
      const ls = makeLocalStorage();
      ls.setItem('mycampus_lang', 'es');
      const ctx = loadApp({ navigator: { language: 'en-US' }, localStorage: ls });
      ctx.i18n.restore();
      check('N24 i18n: la preferencia guardada (es) manda sobre navigator.language',
        ctx.i18n.lang === 'es');
    }
    {
      const ctx = loadApp({ navigator: {} });
      ctx.i18n.restore();
      check('N24 i18n: sin navigator.language (o navigator ausente) cae a "es" por defecto',
        ctx.i18n.lang === 'es');
    }

    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const iReg = htmlSrc.indexOf('id="tabRegister"');
    const iLog = htmlSrc.indexOf('id="tabLogin"');
    check('N24 markup: tarjeta de acceso con id="acceso"', htmlSrc.includes('id="acceso"'));
    check('N24 markup: tabs en orden Registrarse -> Iniciar sesión', iReg !== -1 && iLog !== -1 && iReg < iLog);
    check('N24 markup: labels del form ocultos con sr-only',
      /class="sr-only" data-i18n="auth_email_label"/.test(htmlSrc)
      && /class="sr-only" data-i18n="auth_password_label"/.test(htmlSrc)
      && /class="sr-only" data-i18n="auth_name_label"/.test(htmlSrc));
    check('N24 markup: link de login del header presente', htmlSrc.includes('id="lpSigninLink"'));
    check('N24 markup: CTA final presente', htmlSrc.includes('id="lpCtaBtn"'));
    check('N24 markup: placeholder de contraseña via i18n',
      htmlSrc.includes('data-i18n-placeholder="auth_password_placeholder"'));
    check('N24 markup: fuentes Space Grotesk y Manrope en <head>',
      /Space\+Grotesk/.test(htmlSrc) && /Manrope/.test(htmlSrc));
    const lpBlock = htmlSrc.slice(htmlSrc.indexOf('id="auth-screen"'), htmlSrc.indexOf('id="app-container"'));
    check('N24 markup: un solo <h1> en la landing', (lpBlock.match(/<h1/g) || []).length === 1);
    check('N24 markup: authForgot arranca oculto (modo registro por defecto)',
      /id="authForgot"[^>]*style="display:none"/.test(htmlSrc) || /style="display:none"[^>]*id="authForgot"/.test(htmlSrc));

    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    check('N24 css: tokens --lp-* scoped a #auth-screen (dark-only)',
      /#auth-screen \{[^}]*--lp-bg: ?#0B0B12/i.test(cssSrc) && /--lp-accent: ?#6C4EF6/i.test(cssSrc));
    check('N24 css: #auth-screen ya no es position:fixed (landing scrolleable)',
      !/#auth-screen \{[^}]*position: ?fixed/.test(cssSrc));
    for (const sel of ['.lp-header \\{', '.lp-hero \\{', '.lp-why \\{', '.lp-timeline \\{', '.lp-cta-btn \\{', '.lp-footer \\{', '.sr-only \\{']) {
      check(`N24 css: regla real ${sel.replace(' \\{', '')}`, new RegExp(sel).test(cssSrc));
    }
    check('N24 css: scroll suave con guard de reduced-motion',
      /@media \(prefers-reduced-motion: no-preference\) \{\s*html \{ scroll-behavior: smooth; \}/.test(cssSrc));
    check('N24 css: la landing va antes del tail (reduced-motion sigue detrás)',
      cssSrc.indexOf('.lp-hero {') !== -1
      && cssSrc.indexOf('.lp-hero {') < cssSrc.indexOf('@media (prefers-reduced-motion: reduce)'));
    check('N24 css: paso activo del timeline', /\.lp-step:first-child \.lp-step-num \{/.test(cssSrc));

    /* ---- N24-auth: landing pública — auth.js (registro por defecto, CTAs, aria-pressed) ---- */
    const authSrc = fs.readFileSync(path.join(ROOT, 'js', 'auth.js'), 'utf8');
    check('N24 auth: _showAuthScreen muestra con display block (landing scrolleable)',
      /_showAuthScreen\(\) \{[^}]*'block'/.test(authSrc)
      && !/_showAuthScreen\(\) \{[^}]*'flex'/.test(authSrc));
    check('N24 auth: modo por defecto register', /_mode: 'register'/.test(authSrc));
    check('N24 auth: CTAs de la landing cableados (_goToAuthCard + lpSigninLink + lpCtaBtn)',
      /_goToAuthCard/.test(authSrc) && /lpSigninLink/.test(authSrc) && /lpCtaBtn/.test(authSrc));
    check('N24 auth: scrollIntoView y focus con typeof-guard (DOM mockeado)',
      /typeof card\.scrollIntoView === 'function'/.test(authSrc)
      && /typeof email\.focus === 'function'/.test(authSrc));
    check('N24 auth: aria-pressed sincronizado en el switcher',
      /aria-pressed/.test(authSrc));
    check('N24 auth: authSubmit se retraduce en init (gap preexistente)',
      /init\(\)[\s\S]{0,900}authSubmit/.test(authSrc));

    // Behavioral: mismo patrón de carga que N7 (loadApp con supabase mock por defecto).
    {
      const ctx = loadApp();
      ctx.Auth._switchMode('login');
      check('N24 auth behavioral: _switchMode(login) activa tabLogin y oculta fieldName',
        ctx.document.getElementById('tabLogin').classList.contains('active')
        && ctx.document.getElementById('fieldName').style.display === 'none');
      ctx.Auth._switchMode('register');
      check('N24 auth behavioral: _switchMode(register) activa tabRegister y muestra fieldName',
        ctx.document.getElementById('tabRegister').classList.contains('active')
        && ctx.document.getElementById('fieldName').style.display === 'flex');
    }
    // Behavioral: init() retraduce authSubmit y sincroniza aria-pressed según i18n.lang.
    // supabase: null (mismo patrón que N7) para tomar la rama _showLoadFailure y no
    // depender de un session.user simulado que este arnés no modela.
    {
      const ls = makeLocalStorage();
      ls.setItem('mycampus_lang', 'en');
      const ctx = loadApp({ localStorage: ls, supabase: null });
      await ctx.Auth.init();
      check('N24 auth behavioral: init() retraduce authSubmit al idioma restaurado',
        ctx.document.getElementById('authSubmit').textContent === ctx.i18n.t('auth_submit_register'));
      check('N24 auth behavioral: init() sincroniza aria-pressed en authBtnES/EN',
        ctx.document.getElementById('authBtnES').getAttribute('aria-pressed') === 'false'
        && ctx.document.getElementById('authBtnEN').getAttribute('aria-pressed') === 'true');
    }
    // Behavioral: los CTAs de la landing cambian de modo, hacen scroll y enfocan el email.
    // El mock de document NO implementa scrollIntoView (motivo real del typeof-guard en
    // auth.js) — el primer click confirma que _goToAuthCard no revienta sin él; luego se
    // añade uno ad-hoc para confirmar que SÍ se invoca cuando el DOM real lo soporta.
    {
      const ctx = loadApp();
      ctx.Auth._bindEvents();
      const signin = ctx.document.getElementById('lpSigninLink');
      let threw = false;
      try { fireEl(signin, 'click', { preventDefault() {} }); } catch (e) { threw = true; }
      check('N24 auth behavioral: lpSigninLink no revienta sin scrollIntoView en el mock (guard) y cambia a login',
        !threw && ctx.document.getElementById('tabLogin').classList.contains('active'));

      let scrolled = false, focused = false;
      const card = ctx.document.getElementById('acceso');
      card.scrollIntoView = () => { scrolled = true; };
      const email = ctx.document.getElementById('authEmail');
      email.focus = () => { focused = true; };
      const cta = ctx.document.getElementById('lpCtaBtn');
      fireEl(cta, 'click', { preventDefault() {} });
      check('N24 auth behavioral: lpCtaBtn cambia a register, hace scroll y enfoca email cuando el mock los soporta',
        ctx.document.getElementById('tabRegister').classList.contains('active') && scrolled && focused);
    }
    // Behavioral: _setAuthLang sincroniza aria-pressed al cambiar idioma en runtime.
    {
      const ctx = loadApp();
      ctx.Auth._setAuthLang('en');
      check('N24 auth behavioral: _setAuthLang(en) pone aria-pressed=true en authBtnEN y false en authBtnES',
        ctx.document.getElementById('authBtnEN').getAttribute('aria-pressed') === 'true'
        && ctx.document.getElementById('authBtnES').getAttribute('aria-pressed') === 'false');
      ctx.Auth._setAuthLang('es');
      check('N24 auth behavioral: _setAuthLang(es) pone aria-pressed=true en authBtnES y false en authBtnEN',
        ctx.document.getElementById('authBtnES').getAttribute('aria-pressed') === 'true'
        && ctx.document.getElementById('authBtnEN').getAttribute('aria-pressed') === 'false');
    }
  }

  /* ---- N25: login siempre al dashboard (2026-07-26) ---- */
  {
    const authSrc = fs.readFileSync(path.join(ROOT, 'js', 'auth.js'), 'utf8');
    check('N25 auth: helper _clearSavedView definido con try/catch',
      /_clearSavedView\(\) \{/.test(authSrc)
      && /_clearSavedView\(\) \{[^}]*try[^}]*mycampus_current_view/.test(authSrc));
    const signedOutBranch = authSrc.slice(authSrc.indexOf("'SIGNED_OUT'"), authSrc.indexOf('getSession'));
    check('N25 auth: SIGNED_OUT limpia la vista guardada',
      authSrc.indexOf("'SIGNED_OUT'") !== -1 && /_clearSavedView\(\)/.test(signedOutBranch));
    const showAuthBody = authSrc.slice(authSrc.indexOf('_showAuthScreen() {'), authSrc.indexOf('_hideAuthScreen'));
    check('N25 auth: _showAuthScreen NO limpia (ruta de fallo de CDN)',
      authSrc.indexOf('_showAuthScreen() {') !== -1 && !/_clearSavedView/.test(showAuthBody));

    // La rama "if (session)" de init() y todo _onAuthSuccess (recarga CON sesión
    // activa) no deben limpiar la vista guardada — View Persistence sigue vivo
    // para F5 a mitad de lección. Estático: complementa los behaviorales de abajo.
    const getSessionIdx = authSrc.indexOf('getSession()');
    const elseIdx = authSrc.indexOf('} else {', getSessionIdx);
    const ifSessionBranch = authSrc.slice(getSessionIdx, elseIdx);
    check('N25 auth: la rama "if (session)" de init() no limpia la vista guardada',
      getSessionIdx !== -1 && elseIdx !== -1 && !/_clearSavedView/.test(ifSessionBranch));
    // Ancla al final al literal de la DEFINICIÓN de _shouldApplyCloud (con su
    // segundo parámetro, "hadLocalBase"), no al call site dentro de
    // _onAuthSuccess ("this._shouldApplyCloud(cloudState, preInitLocalTs > 0,"
    // ~línea 203) — ese call site aparece ANTES y corta el slice ~34 líneas
    // pronto, perdiendo el resto del .then/.catch/.finally de la rama
    // `if (!App._initialized)` y TODA la rama `else` (código real hallado en
    // code review: con el ancla vieja, reintroducir `_clearSavedView()` en esa
    // reconciliación no lo detectaba el gate).
    const onAuthSuccessDefIdx = authSrc.indexOf('async _onAuthSuccess(user) {');
    const shouldApplyCloudDefIdx = authSrc.indexOf('_shouldApplyCloud(cloudState, hadLocalBase');
    const onAuthSuccessBody = authSrc.slice(onAuthSuccessDefIdx, shouldApplyCloudDefIdx);
    check('N25 auth: _onAuthSuccess no limpia la vista guardada',
      onAuthSuccessDefIdx !== -1 && shouldApplyCloudDefIdx !== -1 && !/_clearSavedView/.test(onAuthSuccessBody));

    // Behaviorales — reutilizan el mecanismo de N7/N9: Auth.init() con supabase
    // y localStorage mockeados; sb._calls.authStateCb dispara los eventos de auth.
    {
      // (2) Boot sin sesión elimina la clave.
      const ls = makeLocalStorage();
      ls.setItem('mycampus_current_view', JSON.stringify({ view: 'simulator' }));
      const sb = makeSupabaseMock({ session: null });
      const ctx = loadApp({ supabase: sb, localStorage: ls });
      await ctx.Auth.init();
      check('N25 behavioral: boot sin sesión elimina mycampus_current_view',
        ctx.localStorage.getItem('mycampus_current_view') === null);
    }
    {
      // (1) SIGNED_OUT elimina la clave. Se re-siembra DESPUÉS del init() (que ya
      // la limpia por sí solo, cf. check anterior) para aislar el mecanismo bajo
      // prueba: el propio handler de SIGNED_OUT, no el boot sin sesión.
      const ls = makeLocalStorage();
      const sb = makeSupabaseMock({ session: null });
      const ctx = loadApp({ supabase: sb, localStorage: ls });
      await ctx.Auth.init();
      ls.setItem('mycampus_current_view', JSON.stringify({ view: 'simulator' }));
      check('N25 behavioral (sanity): la clave está sembrada antes de SIGNED_OUT',
        ctx.localStorage.getItem('mycampus_current_view') !== null);
      sb._calls.authStateCb('SIGNED_OUT', null);
      check('N25 behavioral: SIGNED_OUT elimina mycampus_current_view',
        ctx.localStorage.getItem('mycampus_current_view') === null);
    }
    {
      // (3) Boot CON sesión no la elimina. App "ya inicializada" (mismo patrón
      // que N9) toma la rama corta de _onAuthSuccess a la que init() delega tras
      // `if (session)` — cubre la invariante real sin recorrer todo App.init(),
      // fuera de alcance del DOM mínimo mockeado de este arnés.
      const ls = makeLocalStorage();
      ls.setItem('mycampus_current_view', JSON.stringify({ view: 'simulator' }));
      const sb = makeSupabaseMock();
      const ctx = loadApp({ supabase: sb, localStorage: ls });
      ctx.App._initialized = true;
      const user = { id: 'u1', email: 'a@b.c', user_metadata: {} };
      await ctx.Auth._onAuthSuccess(user);
      check('N25 behavioral: boot CON sesión no borra mycampus_current_view',
        ctx.localStorage.getItem('mycampus_current_view') !== null);
    }
  }

  /* ---- N26: clamp del scroll tras rotar (2026-08-06) ---- */
  // Bug en iOS Safari (móvil físico): al rotar retrato→apaisado→retrato con el
  // scroll casi al final de una lección, WebKit no re-clampa window.scrollY
  // contra la nueva altura del documento — pantalla en blanco (solo el FAB
  // fixed) hasta que un tap fuerza el re-clamp. El fix reproduce el tap:
  // listener sobre matchMedia('(orientation: portrait)') que, tras el settle
  // de 250ms estándar del repo, clampa scrollY solo si quedó fuera de rango.
  {
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    check('N26 estático: init() registra el listener de orientación con los guards del arnés',
      /matchMedia\('\(orientation: portrait\)'\)/.test(appSrc));
    // Evidencia de dispositivo (overlay 2026-08-06): a los 250ms WebKit aún
    // reportaba scrollY=max (sano) y la corrupción llegó después — un chequeo
    // único la esquiva. Ráfaga de chequeos cubriendo la ventana de la
    // restauración tardía de iOS.
    check('N26 estático: el listener programa la ráfaga de chequeos 250/700/1300/2000ms (la corrupción llega tarde)',
      /\[250, 700, 1300, 2000\]\.forEach\(\(ms\) => setTimeout\(\(\) => this\._clampScrollAfterRotate\(\), ms\)\)/.test(appSrc));
    check("N26 estático: el clamp usa behavior:'auto' (scroll-behavior:smooth global lo haría animado)",
      /_clampScrollAfterRotate\(\) \{[\s\S]*?behavior: 'auto'/.test(appSrc));

    // Comportamental: re-sincroniza cuando scrollY quedó fuera de rango O cuando
    // el visual viewport se desancló del layout viewport (vvOffTop > 1 sin
    // pinch-zoom — la firma exacta que capturó el overlay en el dispositivo).
    // El nudge son DOS scrollTo distintos: uno solo al valor actual se optimiza
    // a no-op y no re-engancha el visual viewport (por eso el tap sí funciona).
    {
      const ctx = loadApp();
      const scrolls = [];
      ctx.window.scrollTo = (arg) => { scrolls.push(arg); };
      ctx.window.innerHeight = 800;
      ctx.document.documentElement.scrollHeight = 2000; // max válido = 1200

      ctx.window.scrollY = 5000; // más allá del final → re-sync al máximo
      ctx.App._clampScrollAfterRotate();
      check('N26 comportamiento: sobre-scrolleado → nudge de 2 scrolls acabando en max con behavior auto',
        scrolls.length === 2 && scrolls[0].top === 1199 && scrolls[1].top === 1200
        && scrolls.every(s => s.behavior === 'auto'));

      scrolls.length = 0;
      ctx.window.scrollY = 500; // dentro de rango, sin drift → no toca nada
      ctx.App._clampScrollAfterRotate();
      check('N26 comportamiento: scroll válido → no-op (cero impacto en rotaciones normales)',
        scrolls.length === 0);

      // La firma del dispositivo: scrollY parece válido pero el visual viewport
      // quedó desanclado (pageTop - offsetTop = scroll real del layout).
      ctx.window.scrollY = 1200;
      ctx.window.visualViewport = { scale: 1, offsetTop: 500, pageTop: 1700, height: 300 };
      ctx.App._clampScrollAfterRotate();
      check('N26 comportamiento: drift del visual viewport sin pinch-zoom → re-sync al scroll real del layout',
        scrolls.length === 2 && scrolls[1].top === 1200);

      scrolls.length = 0;
      ctx.window.visualViewport = { scale: 2, offsetTop: 500, pageTop: 1700, height: 300 };
      ctx.App._clampScrollAfterRotate();
      check('N26 comportamiento: con pinch-zoom real (scale>1) nunca toca el scroll del usuario',
        scrolls.length === 0);

      delete ctx.window.visualViewport;
      ctx.window.scrollY = 100; // documento más corto que el viewport → max 0
      ctx.document.documentElement.scrollHeight = 600;
      ctx.App._clampScrollAfterRotate();
      check('N26 comportamiento: documento más corto que el viewport → acaba en 0, nunca negativo',
        scrolls.length === 2 && scrolls[1].top === 0 && scrolls.every(s => s.top >= 0));

      delete ctx.window.scrollTo; // arnés/navegador sin scrollTo → no revienta
      let threw = false;
      try { ctx.App._clampScrollAfterRotate(); } catch (e) { threw = true; }
      check('N26 comportamiento: sin window.scrollTo el método es no-op (guard typeof)', !threw);
    }
  }

  /* ---- N27: ranking global por XP (2026-08-06) ---- */
  {
    const ctx = loadApp();
    const rkKeys = ['nav_ranking', 'rk_intro', 'rk_publish_note', 'rk_name_label',
      'rk_name_placeholder', 'rk_join', 'rk_leave', 'rk_rename', 'rk_error', 'rk_offline',
      'rk_empty', 'rk_loading', 'rk_pos_header', 'rk_name_header', 'rk_xp_header',
      'rk_your_position', 'rk_you', 'rk_name_invalid', 'rk_left_toast'];
    check('N27 i18n: claves rk_* definidas en ES y EN',
      rkKeys.every(k => ctx.TRANSLATIONS.es[k] && ctx.TRANSLATIONS.en[k]));
  }

  {
    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    check('N27 markup: símbolo #i-podium en el sprite',
      /<symbol id="i-podium" viewBox="0 0 24 24">/.test(htmlSrc));
    check('N27 markup: nav-item data-view="ranking" con icono sprite y data-i18n',
      /data-view="ranking"[\s\S]{0,200}#i-podium[\s\S]{0,200}data-i18n="nav_ranking"/.test(htmlSrc));
    check('N27 markup: vista view-ranking con #rankingContent dentro',
      /<div class="view" id="view-ranking">[\s\S]{0,400}id="rankingContent"/.test(htmlSrc));
    check('N27 nav: navigate() despacha renderRanking y titleMap tiene ranking',
      /if \(view === 'ranking'\) this\.renderRanking\(\);/.test(appSrc)
      && /ranking: 'nav_ranking'/.test(appSrc));
  }

  // Comportamental: opt-in / opt-out / fetch contra el mock.
  {
    const ctx = loadApp();
    ctx.App.state = ctx.App.loadState();
    ctx.App.state.xp = 777;
    ctx.window.CAMPUS_USER_ID = 'u-rk';
    // Auth.user es lo que leen las acciones:
    ctx.Auth.user = { id: 'u-rk', email: 'a@b.c', user_metadata: {} };
    let saved = 0; ctx.App.saveState = () => { saved++; };
    ctx.App.renderRanking = () => {}; // Task 5; aquí solo datos
    ctx.App.showToast = () => {};

    check('N27 estado: _rankingEnsureState migra estados legados (defaults false/\'\')',
      (ctx.App._rankingEnsureState(), ctx.App.state.rankingOptIn === false
        && ctx.App.state.rankingName === ''));

    // Los awaits van directos: el cuerpo principal del arnés es async
    // (mismo patrón que los checks N25 con _onAuthSuccess).
    await ctx.App.rankingJoin('  Jorge C  ');
    const up = ctx.supabase._calls.upserts.find(u => u.table === 'leaderboard');
    check('N27 join: upsert a leaderboard con nombre limpio y xp del estado',
      up && up.display_name === 'Jorge C' && up.xp === 777 && up.user_id === 'u-rk');
    check('N27 join: activa rankingOptIn, guarda rankingName y persiste',
      ctx.App.state.rankingOptIn === true && ctx.App.state.rankingName === 'Jorge C'
      && saved > 0);

    const before = ctx.supabase._calls.upserts.length;
    await ctx.App.rankingJoin('');
    check('N27 join: nombre vacío → rechazado sin tocar Supabase',
      ctx.supabase._calls.upserts.length === before);
    await ctx.App.rankingJoin('x'.repeat(31));
    check('N27 join: nombre de 31 chars → rechazado',
      ctx.supabase._calls.upserts.length === before);

    await ctx.App.rankingLeave();
    check('N27 leave: DELETE en leaderboard y flag a false (el nombre se conserva)',
      ctx.supabase._calls.deletes.some(d => d.table === 'leaderboard')
      && ctx.App.state.rankingOptIn === false && ctx.App.state.rankingName === 'Jorge C');
  }

  {
    const sb = makeSupabaseMock({ selectQueue: [
      { data: [{ user_id: 'a', display_name: 'Ana', xp: 900 }], count: 60, error: null },
      { count: 7, error: null },
    ] });
    const ctx = loadApp({ supabase: sb });
    ctx.App.state = ctx.App.loadState();
    ctx.App.state.xp = 100; ctx.App.state.rankingOptIn = true; ctx.App.state.rankingName = 'Yo';
    ctx.Auth.user = { id: 'u-rk', email: 'a@b.c', user_metadata: {} };
    const res = await ctx.App._rankingFetch();
    check('N27 fetch: top + total + posición propia (superiores + 1) cuando estoy fuera del top',
      res.rows.length === 1 && res.total === 60 && res.myPos === 8);
  }

  // renderRanking: XSS: nombres ajenos escapados; render de tabla y panel opt-in.
  {
    const sb = makeSupabaseMock({ selectQueue: [
      { data: [
        { user_id: 'evil', display_name: '<img src=x onerror=alert(1)>', xp: 999 },
        { user_id: 'u-rk', display_name: 'Yo', xp: 777 },
      ], count: 2, error: null },
    ] });
    const ctx = loadApp({ supabase: sb });
    ctx.App.state = ctx.App.loadState();
    ctx.App.state.xp = 777; ctx.App.state.rankingOptIn = true; ctx.App.state.rankingName = 'Yo';
    ctx.Auth.user = { id: 'u-rk', email: 'a@b.c', user_metadata: {} };
    await ctx.App.renderRanking();
    const html = ctx.document.getElementById('rankingContent').innerHTML;
    check('N27 xss: display_name ajeno escapado en el innerHTML',
      !html.includes('<img src=x') && html.includes('&lt;img'));
    check('N27 render: fila propia resaltada (clase rk-me) y botón de salir presente',
      html.includes('rk-me') && html.includes('App.rankingLeave()'));
  }
  {
    const ctx = loadApp();
    ctx.App.state = ctx.App.loadState();
    ctx.Auth.user = { id: 'u-rk', email: 'a@b.c', user_metadata: {} };
    await ctx.App.renderRanking();
    const html = ctx.document.getElementById('rankingContent').innerHTML;
    check('N27 render: sin participar → panel de opt-in con nota de privacidad y botón Participar',
      html.includes('App.rankingJoin') && html.includes('rk-publish-note')
      && html.includes('id="rkNameInput"'));
  }

  {
    // Sync: upsert del ranking tras el push del progreso, gated por el flag,
    // y nunca bloqueante.
    const ctx = loadApp();
    ctx.Sync._reconciled = true;
    const st = { xp: 500, rankingOptIn: true, rankingName: 'Yo', _updatedAt: 1 };
    await ctx.Sync._push('u-rk', st);
    const tables = ctx.supabase._calls.upserts.map(u => u.table);
    check('N27 sync: con optIn el push sube progreso Y ranking (en ese orden)',
      tables.indexOf('user_progress') !== -1
      && tables.indexOf('leaderboard') > tables.indexOf('user_progress'));

    const before = ctx.supabase._calls.upserts.filter(u => u.table === 'leaderboard').length;
    await ctx.Sync._push('u-rk', { xp: 500, rankingOptIn: false, _updatedAt: 2 });
    check('N27 sync: sin optIn el push no toca leaderboard',
      ctx.supabase._calls.upserts.filter(u => u.table === 'leaderboard').length === before);
  }
  {
    // Un fallo del upsert del ranking no rompe el push del progreso.
    const sb = makeSupabaseMock();
    const origFrom = sb.from.bind(sb);
    sb.from = (table) => {
      if (table === 'leaderboard') return { upsert: async () => { throw new Error('boom'); } };
      return origFrom(table);
    };
    const ctx = loadApp({ supabase: sb });
    ctx.Sync._reconciled = true;
    let threw = false;
    try { await ctx.Sync._push('u-rk', { xp: 1, rankingOptIn: true, rankingName: 'Yo', _updatedAt: 3 }); }
    catch (e) { threw = true; }
    check('N27 sync: el upsert del ranking reventando no propaga ni impide el push',
      !threw && sb._calls.upserts.some(u => u.table === 'user_progress'));

    // Cobertura directa: sin esto, un futuro borrado del try/catch interno de
    // _pushRanking pasaría el check de arriba igualmente (el catch externo de
    // _push se lo tragaría con el mismo resultado observable). Llamando a
    // _pushRanking en aislamiento se prueba SU propio try/catch, no el ajeno.
    let threwDirect = false;
    try { await ctx.Sync._pushRanking('u-rk', { xp: 1, rankingOptIn: true, rankingName: 'Yo' }); }
    catch (e) { threwDirect = true; }
    check('N27 sync: _pushRanking en aislamiento nunca lanza (catch propio, no el de _push)',
      !threwDirect);

    /* ---- N27 css/responsive (Task 7) ---- */
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    check('N27 css: .ranking-table definida antes del bloque reduced-motion (orden del tail)',
      /\.ranking-table \{/.test(cssSrc)
      && cssSrc.search(/\.ranking-table \{/) < cssSrc.search(/@media \(prefers-reduced-motion: reduce\)/));
    check('N27 css: fila propia resaltada y botones táctiles de ≥44px',
      /\.rk-me \{/.test(cssSrc) && /\.rk-join-btn, \.rk-rename-btn, \.rk-leave-btn \{/.test(cssSrc));
    check('N27 responsive: la vista ranking entra en el barrido del gate',
      /'achievements', 'ranking'/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'validate-responsive.js'), 'utf8')));
    // Anclado al bloque del tier 480, no a cssSrc entero: sin esto, mover las
    // reglas fuera del tier (a la sección base o al tier 768) deja pasar el
    // check igual porque solo mira si el texto aparece en algún sitio del
    // fichero — no si está DENTRO del media query que le da la especificidad
    // de id que necesita para ganar la cascada. Ver la nota de especificidad
    // de id en el propio tier (~1531).
    const t480start = cssSrc.indexOf('@media (max-width: 480px)');
    const t480 = cssSrc.slice(t480start, cssSrc.indexOf('/* ===== UTILITY', t480start));
    check('N27 css: overrides del tier 480 con prefijo #view-ranking (especificidad de id — ganan a la base posterior) (dentro del tier)',
      /#view-ranking \.ranking-optin, #view-ranking \.ranking-controls \{/.test(t480));
    check('N27 css: input del nombre a fila completa en el tier 480 (móvil: los botones caen debajo) (dentro del tier)',
      (() => {
        const m = t480.match(/#view-ranking \.ranking-controls #rkNameInput \{([^}]*)\}/);
        return !!m && /flex-basis:\s*100%/.test(m[1])
          && /#view-ranking \.ranking-controls \.rk-rename-btn,\s*\n?\s*#view-ranking \.ranking-controls \.rk-leave-btn \{[^}]*flex:\s*1/.test(t480);
      })());
  }

  /* ---- N28: doble icono TTS en iOS Safari al girar la flashcard (2026-08-11) ---- */
  // WebKit no aplica el culling de backface a hijos posicionados con capa de
  // composición propia (absolute + z-index): en iPhone físico el botón TTS de
  // la cara oculta se veía en espejo a través de la tarjeta girada. Declarar
  // backface-visibility en el propio botón NO bastó (verificado en iOS 18 y
  // 26) — el fix real son las reglas de visibility por estado .flipped, que no
  // dependen del culling 3D. No reproducible en Chromium/arnés (quirk de
  // WebKit) — checks estáticos + verificación manual en dispositivo (N26).
  {
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    check('N28 css: el botón de la cara no visible se oculta por estado .flipped (fix real — sin depender del culling 3D)',
      /\.flashcard-inner\.flipped \.flashcard-front \.fc-tts-btn,\s*\n?\s*\.flashcard-inner:not\(\.flipped\) \.flashcard-back \.fc-tts-btn \{[^}]*visibility:\s*hidden/.test(cssSrc));
    check('N28 css: .fc-tts-btn conserva backface-visibility: hidden (cinturón, no fix)',
      (() => {
        const m = cssSrc.match(/\.fc-tts-btn \{([^}]*)\}/);
        return !!m && /backface-visibility:\s*hidden/.test(m[1]);
      })());
    check('N28 css: las caras conservan backface-visibility: hidden (el mecanismo base del flip)',
      (() => {
        const m = cssSrc.match(/\.flashcard-front, \.flashcard-back \{([^}]*)\}/);
        return !!m && /backface-visibility:\s*hidden/.test(m[1]);
      })());
  }

  /* ---- N29: export/import de progreso (2026-08-16) ---- */
  {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    const { TRANSLATIONS } = loadApp();
    const bkKeys = ['bk_title', 'bk_desc', 'bk_export', 'bk_import',
      'bk_export_ok', 'bk_import_ok', 'bk_import_invalid', 'bk_import_confirm'];
    check('N29 i18n: claves bk_* definidas en ES y EN',
      bkKeys.every(k => typeof TRANSLATIONS.es[k] === 'string' && typeof TRANSLATIONS.en[k] === 'string'));
    check('N29 markup: card de backup con los 3 controles',
      /id="backupExportBtn"[^>]*data-i18n="bk_export"/.test(html) &&
      /id="backupImportBtn"[^>]*data-i18n="bk_import"/.test(html) &&
      /<input type="file" id="backupImportInput" accept="\.json[^"]*" style="display:none"/.test(html));
    check('N29 css: regla real .backup-actions antes del bloque pointer:coarse',
      /\.backup-actions \{/.test(cssSrc) &&
      cssSrc.search(/\.backup-actions \{/) < cssSrc.indexOf('@media (pointer: coarse)'));
    check('N29 css: .btn-backup usa --primary-dark (AA), nunca --primary a secas',
      /\.btn-backup \{[^}]*var\(--primary-dark\)/.test(cssSrc) &&
      !/\.btn-backup \{[^}]*var\(--primary\)[;\s]/.test(cssSrc));

    // Behavioral checks for _buildBackup and exportProgress
    {
      const ctx = loadApp();
      ctx.App.state = { xp: 123 };
      const bk = ctx.App._buildBackup();
      check('N29 export: _buildBackup produce el envoltorio {app, version:1, exportedAt, state}',
        bk.app === 'mycampus-istqb' && bk.version === 1 &&
        typeof bk.exportedAt === 'string' && bk.state === ctx.App.state && bk.state.xp === 123);
      const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
      check('N29 export: exportProgress con guard de Blob/URL y nombre mycampus-backup-',
        /exportProgress\(\)/.test(appSrc) &&
        /typeof Blob === 'undefined'/.test(appSrc) &&
        /mycampus-backup-/.test(appSrc) &&
        /revokeObjectURL/.test(appSrc));
    }

    // Behavioral checks for _applyBackup / importProgress. Nota: la clave real
    // de localStorage es `mycampus_istqb_v1_${userId}` (no 'mycampus_state').
    // App.saveState() solo estampa _updatedAt cuando pasa por Sync.saveState,
    // lo que exige window.CAMPUS_USER_ID definido (mismo patrón que N22/N27) —
    // sin él cae en la rama localStorage.setItem directa, que no estampa nada.
    {
      const mkBackup = (over) => JSON.stringify(Object.assign({
        app: 'mycampus-istqb', version: 1, exportedAt: 'x',
        state: { xp: 500, completedLessons: ['1-1'], activityLog: [], examHistory: [] },
      }, over));

      const ctx1 = loadApp();
      ctx1.window.CAMPUS_USER_ID = 'u1';
      ctx1.App.state = { xp: 1 };
      check('N29 import: backup valido reemplaza el estado y estampa frescura via saveState',
        ctx1.App._applyBackup(mkBackup()) === true &&
        ctx1.App.state.xp === 500 &&
        typeof JSON.parse(ctx1.localStorage.getItem('mycampus_istqb_v1_u1') || '{}')._updatedAt === 'number');

      const ctx2 = loadApp();
      ctx2.App.state = { xp: 1 };
      const badOnes = [
        'no-es-json{{{',
        mkBackup({ app: 'otra-app' }),
        mkBackup({ version: 2 }),
        mkBackup({ state: null }),
        mkBackup({ state: { xp: 'no-numero', completedLessons: [] } }),
        mkBackup({ state: { xp: 5, completedLessons: 'no-array' } }),
        mkBackup({ state: { xp: 5, completedLessons: [], examHistory: [], activityLog: 'no-array' } }),
      ];
      check('N29 import: JSON roto / marcador ajeno / version 2 / state malformado no tocan el estado',
        badOnes.every(t => ctx2.App._applyBackup(t) === false) && ctx2.App.state.xp === 1);

      const ctx3 = loadApp({ confirm: () => false });
      ctx3.App.state = { xp: 1 };
      check('N29 import: confirmacion cancelada deja el estado intacto',
        ctx3.App._applyBackup(mkBackup()) === false && ctx3.App.state.xp === 1);

      const ctx4 = loadApp();
      const evil = mkBackup({ state: { xp: 5, completedLessons: [],
        activityLog: [{ text: '<img src=x onerror="window.__pwn=1">', xp: 0, time: 't' }], examHistory: [] } });
      ctx4.App._applyBackup(evil);
      ctx4.App.renderProgress();
      const actHtml = ctx4.document.getElementById('activityLog').innerHTML;
      check('N29 xss: activityLog de un backup malicioso llega escapado al innerHTML',
        actHtml.includes('&lt;img') && !actHtml.includes('<img src=x'));

      // Los campos numéricos (streak/examsCompleted/xp) también se interpolan en
      // progressStatsBig. Desde el saneado profundo (2026-11-16, N30) un backup
      // con un streak no numérico se RECHAZA entero; el escape sigue como
      // segunda barrera para estados que no vienen de un backup (nube/local).
      const ctx5 = loadApp();
      ctx5.App.state = { xp: 1 };
      const evilNum = mkBackup({ state: { xp: 5, completedLessons: [], activityLog: [], examHistory: [],
        streak: '<img src=x onerror="window.__pwn2=1">', examsCompleted: 3 } });
      check('N29 xss: un backup con streak con markup se rechaza sin tocar el estado',
        ctx5.App._applyBackup(evilNum) === false && ctx5.App.state.xp === 1);
      ctx5.App.state = Object.assign(ctx5.App._defaultState(),
        { streak: '<img src=x onerror="window.__pwn2=1">', examsCompleted: '<b>3</b>', xp: '<i>5</i>' });
      ctx5.App.renderProgress();
      const statsHtml = ctx5.document.getElementById('progressStatsBig').innerHTML;
      check('N29 xss: streak/examsCompleted/xp con markup llegan escapados a progressStatsBig',
        statsHtml.includes('&lt;img') && !statsHtml.includes('<img src=x') && !statsHtml.includes('<b>3</b>'));

      // Ventana de reconciliación de login (2026-08-16, fix del review final):
      // un import explícito durante la reconciliación no debe ser pisado por la
      // nube. _applyBackup marca Auth._importedInWindow; _shouldApplyCloud lo
      // respeta como primera condición, antes de cualquier otra regla N22.
      const ctx6 = loadApp();
      ctx6.window.CAMPUS_USER_ID = 'u1';
      ctx6.App.state = { xp: 1 };
      ctx6.App._applyBackup(mkBackup());
      check('N29 race: _applyBackup marca Auth._importedInWindow',
        ctx6.Auth._importedInWindow === true);
      check('N29 race: con la marca, _shouldApplyCloud rechaza la nube pese a un arranque limpio',
        ctx6.Auth._shouldApplyCloud({ _updatedAt: 999 }, false, 0, 0) === false);

      const ctx7 = loadApp();
      check('N29 race: sin import, _shouldApplyCloud conserva el comportamiento N22 (arranque limpio aplica la nube)',
        ctx7.Auth._shouldApplyCloud({ _updatedAt: 999 }, false, 0, 0) === true);
    }
  }

  /* ---- N30: auditoría de seguridad/rendimiento (2026-11-16) ---- */
  {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    const mkBackup = (stateOver) => JSON.stringify({
      app: 'mycampus-istqb', version: 1, exportedAt: 'x',
      state: Object.assign({ xp: 500, completedLessons: ['1.1'], activityLog: [], examHistory: [] }, stateOver),
    });

    // S2 — saneado profundo del backup
    {
      const ctx = loadApp();
      ctx.window.CAMPUS_USER_ID = 'u1';
      ctx.App.state = { xp: 1 };
      const bad = [
        { examHistory: [null] },
        { examHistory: [{ score: 'x' }] },
        { activityLog: [null] },
        { xp: 500001 },
        { xp: -1 },
        { xp: NaN },
        { completedLessons: [1] },
        { streak: '3' },
        { lastStudyDate: 5 },
        { achievements: [{}] },
        { chapterQuizPassed: [] },
        { rankingName: 'x'.repeat(31) },
      ];
      const rejected = bad.filter(o => ctx.App._applyBackup(mkBackup(o)) === false);
      check(`N30 S2: backups con entradas malformadas se rechazan enteros (${rejected.length}/${bad.length})`,
        rejected.length === bad.length && ctx.App.state.xp === 1);

      ctx.App._applyBackup(mkBackup({ completedLessons: ['1.1', '1.1', '1.2'], rankingOptIn: true,
        rankingName: 'Ana', __proto_junk: '<x>', streak: 4 }));
      const st = ctx.App.state;
      check('N30 S2: el backup válido se normaliza (dedupe, lessonsCompleted coherente, claves ajenas fuera)',
        st.xp === 500 && st.completedLessons.length === 2 && st.lessonsCompleted === 2 &&
        st.streak === 4 && !('__proto_junk' in st) && Array.isArray(st.celebratedChapters));
      check('N30 S2: rankingOptIn nunca se importa (consentimiento), rankingName sí',
        st.rankingOptIn === false && st.rankingName === 'Ana');
    }

    // S2 — init() sobrevive a un estado corrupto y registra los listeners
    {
      const ctx = loadApp();
      let threw = false;
      try {
        ctx.App.init(Object.assign(ctx.App.loadState(), { examHistory: [null], completedLessons: null }));
      } catch (e) { threw = true; }
      check('N30 S2: init() con estado corrupto no lanza', !threw);
      check('N30 S2: init() con estado corrupto registra igualmente los listeners',
        (ctx.document.getElementById('glossarySearch')._listeners['input'] || []).length === 1 &&
        (ctx.document.getElementById('globalSearch')._listeners['input'] || []).length === 1);
    }

    // S1 — re-login con OTRA cuenta sin recargar
    {
      const ls = makeLocalStorage();
      ls.setItem('mycampus_istqb_v1_uB', JSON.stringify({ xp: 10, completedLessons: [], examHistory: [],
        activityLog: [], achievements: [], _updatedAt: 1000 }));
      const sb = makeSupabaseMock({ singleResult: { data: { data: { xp: 700, completedLessons: [],
        examHistory: [], activityLog: [], achievements: [], _updatedAt: 2000 } }, error: null } });
      const ctx = loadApp({ supabase: sb, localStorage: ls });
      ctx.App._initialized = true;
      ctx.App.state = Object.assign(ctx.App.loadState(), { xp: 999, _updatedAt: Date.now() }); // cuenta A
      ctx.window.CAMPUS_USER_ID = 'uA';
      const p = ctx.Auth._onAuthSuccess({ id: 'uB', email: 'b@b.c', user_metadata: {} });
      const xpDuringWindow = ctx.App.state.xp;
      await p;
      await new Promise(r => setTimeout(r, 20));
      check('N30 S1: durante la ventana de red B ve SU copia local, nunca el estado de A',
        xpDuringWindow === 10);
      check('N30 S1: la nube de B gana a su copia local vieja (el sello de A ya no cuenta)',
        ctx.App.state.xp === 700);
      check('N30 S1: no se sube la copia local vieja de B ni el estado de A',
        !sb._calls.upserts.some(u => u.table === 'user_progress' && u.data && (u.data.xp === 10 || u.data.xp === 999)));
    }
    {
      const authSrc = fs.readFileSync(path.join(ROOT, 'js', 'auth.js'), 'utf8');
      check('N30 S1: la rama re-login re-apunta AvatarSelector al usuario entrante',
        /AvatarSelector\.setUser\(user\.id\)/.test(authSrc) &&
        /setUser\(userId\) \{/.test(fs.readFileSync(path.join(ROOT, 'js', 'avatar.js'), 'utf8')));
    }

    // S1/S7 — SIGNED_OUT suelta la cuenta saliente
    {
      const sb = makeSupabaseMock({ session: null });
      const ctx = loadApp({ supabase: sb });
      await ctx.Auth.init();
      ctx.window.CAMPUS_USER_ID = 'uA';
      ctx.Sync._reconciled = true; ctx.Sync._dirty = true;
      let fired = false;
      ctx.Sync._saveTimer = setTimeout(() => { fired = true; }, 10);
      ctx.App.examTimer = setInterval(() => {}, 1000);
      ctx.Auth._importedInWindow = true;
      await sb._calls.authStateCb('SIGNED_OUT', null);
      await new Promise(r => setTimeout(r, 30));
      check('N30 S1: SIGNED_OUT limpia CAMPUS_USER_ID, el push pendiente y el temporizador de examen',
        ctx.window.CAMPUS_USER_ID === null && !fired && ctx.Sync._dirty === false &&
        ctx.Sync._reconciled === false && ctx.App.examTimer === null && ctx.Auth._importedInWindow === false);
    }

    // S3 — recuperación de contraseña
    {
      check('N30 S3 markup: modal de nueva contraseña (dialog, input new-password)',
        /id="pwreset-modal"[^>]*role="dialog"[^>]*aria-modal="true"/.test(html) &&
        /<input type="password" id="pwresetInput"[^>]*autocomplete="new-password"/.test(html));
      check('N30 S3 css: regla real #pwreset-modal .pwreset-input a 16px, antes de pointer:coarse',
        /#pwreset-modal \.pwreset-input \{[^}]*font-size: 1rem/.test(cssSrc) &&
        cssSrc.search(/#pwreset-modal \.pwreset-input \{/) < cssSrc.indexOf('@media (pointer: coarse)'));
      const { TRANSLATIONS } = loadApp();
      check('N30 S3 i18n: claves pw_reset_* en ES y EN',
        ['pw_reset_title', 'pw_reset_sub', 'pw_reset_label', 'pw_reset_submit', 'pw_reset_ok']
          .every(k => typeof TRANSLATIONS.es[k] === 'string' && typeof TRANSLATIONS.en[k] === 'string'));

      const plain = loadApp();
      const rec = loadApp({ hash: '#access_token=t&expires_in=3600&type=recovery' });
      check('N30 S3: type=recovery en el hash se detecta antes de que supabase-js lo consuma',
        rec.Auth._recoveryPending === true && plain.Auth._recoveryPending === false);

      const sb = makeSupabaseMock({ session: null });
      const ctx = loadApp({ supabase: sb });
      await ctx.Auth.init();
      ctx.App._initialized = true;
      await sb._calls.authStateCb('PASSWORD_RECOVERY', { user: { id: 'u1' } });
      const modal = ctx.document.getElementById('pwreset-modal');
      check('N30 S3: el evento PASSWORD_RECOVERY con la app montada abre el modal',
        modal.style.display === 'flex' && ctx.Auth._recoveryPending === true);
      ctx.document.getElementById('pwresetInput').value = 'nueva-clave-123';
      await ctx.Auth._submitPasswordReset();
      check('N30 S3: guardar llama a auth.updateUser con la nueva contraseña y cierra el modal',
        sb._calls.updateUser && sb._calls.updateUser.password === 'nueva-clave-123' &&
        modal.style.display === 'none' && ctx.Auth._recoveryPending === false);

      const sbErr = makeSupabaseMock({ session: null,
        updateUserError: { message: 'Password should be at least 6 characters' } });
      const ctxE = loadApp({ supabase: sbErr });
      await ctxE.Auth.init();
      ctxE.Auth._openPasswordReset();
      ctxE.document.getElementById('pwresetInput').value = '123';
      await ctxE.Auth._submitPasswordReset();
      check('N30 S3: un error de updateUser se muestra y el modal sigue abierto',
        ctxE.document.getElementById('pwreset-modal').style.display === 'flex' &&
        ctxE.document.getElementById('pwresetMessage').textContent.length > 0);
    }

    // S4 — keepalive solo confirma con 2xx
    {
      const ctx = loadApp({ fetchOk: false });
      ctx.Sync._dirty = true;
      await ctx.Sync._pushKeepalive('u1', { xp: 1 });
      const ctxOk = loadApp();
      ctxOk.Sync._dirty = true;
      await ctxOk.Sync._pushKeepalive('u1', { xp: 1 });
      check('N30 S4: un keepalive con respuesta no-2xx deja _dirty=true; con 2xx lo limpia',
        ctx.Sync._dirty === true && ctxOk.Sync._dirty === false);
    }

    // S5 — temporizador de examen contra reloj real
    check('N30 S5: el temporizador de examen calcula contra un deadline, no decrementa ticks',
      /deadline - Date\.now\(\)/.test(appSrc) && !/this\.examTimeLeft--/.test(appSrc));

    // P1 — scripts diferidos (orden intacto, no bloquean el primer render)
    const scriptTags = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)];
    check(`N30 P1: los ${scriptTags.length} <script src> llevan defer`,
      // 2 del <head> (Sentry, supabase-js) + los locales de ORDER: 13 → 14 <script src> con feedback.js.
      scriptTags.length === ORDER.length + 2 && scriptTags.every(m => /\sdefer\b/.test(m[0])));
    const order = scriptTags.map(m => m[1]).filter(s => s.startsWith('js/')).map(s => s.slice(3));
    check('N30 P1: el orden de los scripts locales sigue siendo el de ORDER',
      JSON.stringify(order) === JSON.stringify(ORDER));
  }

  /* ---- N31: captcha Cloudflare Turnstile + contraseñas filtradas (2026-11-16) ---- */
  {
    const KEY = '0x4AAAA-test-key';
    const mkTurnstile = () => {
      const t = { renders: [], resets: [] };
      t.render = (el, o) => { t.renders.push(o); t.opts = o; return 'w1'; };
      t.reset = (id) => { t.resets.push(id); };
      return t;
    };
    const scripts = (ctx) => ctx.document.body._children.filter(c => c.tagName === 'SCRIPT');
    const submit = async (ctx) => {
      for (const fn of ctx.document.getElementById('authForm')._listeners['submit']) await fn({ preventDefault() {} });
    };
    const setCreds = (ctx, name) => {
      ctx.document.getElementById('authEmail').value = 'a@b.c';
      ctx.document.getElementById('authPassword').value = 'secreta-123';
      ctx.document.getElementById('authName').value = name || '';
    };

    check('N31 config: config.js trae una site key de Turnstile con formato válido (0x…)',
      /const TURNSTILE_SITE_KEY = '0x[0-9A-Za-z_-]{10,}';/.test(fs.readFileSync(path.join(ROOT, 'js', 'config.js'), 'utf8')));

    // Sin site key: nada de Cloudflare (ni para el visitante de la landing)
    {
      const ctx = loadApp({ supabase: makeSupabaseMock({ session: null }) });
      ctx.Auth._captchaSiteKey = '';
      await ctx.Auth.init();
      check('N31 sin site key: no se inyecta el script de Turnstile y el login va sin captchaToken',
        scripts(ctx).length === 0 && ctx.Auth._captchaState === 'off');
      setCreds(ctx); ctx.Auth._switchMode('login');
      await submit(ctx);
      check('N31 sin site key: signInWithPassword se llama igual que antes (sin token)',
        !!ctx.supabase._calls.signIn && !('captchaToken' in (ctx.supabase._calls.signIn.options || {})));
    }

    // Con site key: carga diferida, render, token en los 3 flujos, reset
    {
      const sb = makeSupabaseMock({ session: null });
      const ctx = loadApp({ supabase: sb });
      ctx.Auth._captchaSiteKey = KEY;
      await ctx.Auth.init();
      const s = scripts(ctx)[0];
      check('N31 carga: _showAuthScreen inyecta api.js de Turnstile (render explícito, async)',
        !!s && s.src === 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit' && s.async === true);
      const ts = mkTurnstile();
      ctx.window.turnstile = ts;
      fireEl(s, 'load', {});
      check('N31 render: widget con la site key, tema oscuro y estado ready',
        ts.renders.length === 1 && ts.opts.sitekey === KEY && ts.opts.theme === 'dark' &&
        ctx.Auth._captchaState === 'ready');

      setCreds(ctx); ctx.Auth._switchMode('login');
      await submit(ctx);
      check('N31 guard: widget sin resolver → no se llama a Supabase y se pide completar la verificación',
        !sb._calls.signIn &&
        ctx.document.getElementById('authMessage').textContent === ctx.i18n.t('auth_captcha_required'));

      ts.opts.callback('tok-1');
      await submit(ctx);
      check('N31 login: signInWithPassword recibe options.captchaToken',
        sb._calls.signIn && sb._calls.signIn.options && sb._calls.signIn.options.captchaToken === 'tok-1');
      check('N31 un solo uso: tras el intento el widget se resetea y el token se descarta',
        ts.resets.includes('w1') && ctx.Auth._captchaToken === null);

      ts.opts.callback('tok-2');
      setCreds(ctx, 'Ana'); ctx.Auth._switchMode('register');
      await submit(ctx);
      check('N31 registro: signUp recibe captchaToken junto al full_name',
        sb._calls.signUp && sb._calls.signUp.options.captchaToken === 'tok-2' &&
        sb._calls.signUp.options.data.full_name === 'Ana');

      ts.opts.callback('tok-3');
      ctx.Auth._switchMode('login');
      for (const fn of ctx.document.getElementById('authForgot')._listeners['click']) await fn({ preventDefault() {} });
      check('N31 reset: resetPasswordForEmail recibe captchaToken y redirectTo limpio',
        sb._calls.resetPw && sb._calls.resetPw.o.captchaToken === 'tok-3' &&
        sb._calls.resetPw.o.redirectTo === 'http://localhost/');

      ts.opts.callback('tok-4');
      ts.opts['expired-callback']();
      check('N31 caducidad: expired-callback descarta el token', ctx.Auth._captchaToken === null);
    }

    // Tamaño compacto en tarjetas estrechas (móvil de 320px)
    {
      const ctx = loadApp({ supabase: makeSupabaseMock({ session: null }) });
      ctx.Auth._captchaSiteKey = KEY;
      ctx.document.getElementById('authCaptcha').parentElement = { clientWidth: 250 };
      ctx.window.turnstile = mkTurnstile();
      ctx.Auth._loadCaptcha();
      check('N31 móvil: formulario de <300px → widget size compact (no desborda la tarjeta)',
        ctx.window.turnstile.opts.size === 'compact');
    }

    // Script bloqueado: aviso claro, sin excepción, login no bloqueado en cliente
    {
      const sb = makeSupabaseMock({ session: null });
      const ctx = loadApp({ supabase: sb });
      ctx.Auth._captchaSiteKey = KEY;
      let threw = false;
      try {
        await ctx.Auth.init();
        fireEl(scripts(ctx)[0], 'error', {});
      } catch (e) { threw = true; }
      check('N31 bloqueado: fallo de carga → estado failed + mensaje, sin excepción',
        !threw && ctx.Auth._captchaState === 'failed' &&
        ctx.document.getElementById('authMessage').textContent === ctx.i18n.t('auth_captcha_load_failed'));
      setCreds(ctx); ctx.Auth._switchMode('login');
      await submit(ctx);
      check('N31 bloqueado: el envío no se bloquea en cliente (decide el servidor)', !!sb._calls.signIn);
    }

    // Mensajes de error del servidor
    {
      const ctx = loadApp();
      check('N31 errores: captcha fallido y contraseña filtrada se traducen',
        ctx.Auth._getErrorMessage('captcha protection: request disallowed (timeout-or-duplicate)') === ctx.i18n.t('auth_err_captcha') &&
        ctx.Auth._getErrorMessage('Password is known to be weak and easy to guess, please choose a different one.') === ctx.i18n.t('auth_err_weak_password'));
      check('N31 i18n: claves de captcha/contraseña filtrada en ES y EN',
        ['auth_captcha_required', 'auth_captcha_load_failed', 'auth_err_captcha', 'auth_err_weak_password']
          .every(k => typeof ctx.TRANSLATIONS.es[k] === 'string' && typeof ctx.TRANSLATIONS.en[k] === 'string'));
    }

    // CSP y privacidad en el mismo cambio
    {
      const vj = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
      const csp = (vj.headers[0].headers.find(h => h.key === 'Content-Security-Policy') || {}).value || '';
      check('N31 CSP: challenges.cloudflare.com permitido en script-src y frame-src',
        /script-src [^;]*https:\/\/challenges\.cloudflare\.com/.test(csp) &&
        /frame-src [^;]*https:\/\/challenges\.cloudflare\.com/.test(csp));
      const priv = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
      check('N31 privacidad: Cloudflare Turnstile declarado en ES y EN',
        (priv.match(/Cloudflare Turnstile/g) || []).length >= 2);
      const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
      check('N31 markup: contenedor #authCaptcha dentro del formulario, antes del submit',
        /id="authForm"[\s\S]*id="authCaptcha"[\s\S]*id="authSubmit"[\s\S]*<\/form>/.test(html));
    }
  }

  /* ---- N32: la racha sobrevive a la reconciliación con la nube (2026-12-04) ----
     Bug real reportado: la copia de la nube (misma marca → gana) pisaba el
     cálculo de racha de App.init, así que un día sin XP (reto fallado) no
     contaba y al día siguiente la racha volvía a 1. */
  {
    const RealDate = Date;
    const setDay = (iso) => {
      const fixed = new RealDate(iso + 'T12:00:00').getTime();
      globalThis.Date = class extends RealDate {
        constructor(...a) { a.length ? super(...a) : super(fixed); }
        static now() { return fixed; }
      };
    };
    const flush = () => new Promise(r => setTimeout(r, 0));
    try {
      // Fin del día 02-12: local y nube idénticas, racha 14.
      setDay('2026-12-02');
      const base = { xp: 2491, streak: 14, lastStudyDate: new Date().toDateString(),
        completedLessons: [], examHistory: [], activityLog: [], _updatedAt: Date.now() };

      // Arranque (rama !_initialized) del día siguiente con la rama real de auth.js.
      const bootNextDay = async (initialized) => {
        setDay('2026-12-03');
        const ls = makeLocalStorage();
        ls.setItem('mycampus_istqb_v1_u1', JSON.stringify(base));
        const sb = makeSupabaseMock({ session: null,
          singleResult: { data: { data: JSON.parse(JSON.stringify(base)) }, error: null } });
        const ctx = loadApp({ localStorage: ls, supabase: sb });
        await ctx.Auth.init();
        ctx.window.CAMPUS_USER_ID = 'u1';
        const { App } = ctx;
        App.navigate = () => {};
        App.init = (s) => { App.state = s; App.updateStreakAndDate(); App._initialized = true; };
        ctx.AvatarSelector.init = () => {};
        ctx.AvatarSelector.setUser = () => {};
        ctx.Onboarding.start = () => {};
        if (initialized) { App._initialized = true; App.state = JSON.parse(JSON.stringify(base)); }
        await ctx.Auth._onAuthSuccess({ id: 'u1', email: 'a@b.c', user_metadata: {} });
        await flush(); await flush();
        return ctx;
      };

      const boot = await bootNextDay(false);
      check('N32 arranque: tras aplicar la nube la racha del día cuenta (14 → 15)',
        boot.App.state.streak === 15
        && boot.App.state.lastStudyDate === new Date().toDateString());

      const relog = await bootNextDay(true);
      check('N32 re-login: tras aplicar la nube la racha del día cuenta (14 → 15)',
        relog.App.state.streak === 15);

      // Reto diario fallado: cuenta como día de estudio.
      setDay('2026-12-03');
      const ctx = loadApp();
      const { App } = ctx;
      App.state = JSON.parse(JSON.stringify(base));
      App._dailyQuestion = { correct: 0 };
      let xpCalls = 0;
      App.addXP = () => { xpCalls++; };
      App.answerDailyChallenge(2);
      check('N32 reto fallado: la racha sube sin dar XP',
        App.state.streak === 15 && xpCalls === 0
        && App.state.lastStudyDate === new Date().toDateString());
      App.answerDailyChallenge(2);
      check('N32 reto fallado: segunda respuesta el mismo día no suma otra vez',
        App.state.streak === 15);
    } finally {
      globalThis.Date = RealDate;
    }

    const authSrc = fs.readFileSync(path.join(ROOT, 'js', 'auth.js'), 'utf8');
    check('N32 estático: auth.js recalcula la racha tras volcar la nube en ambas ramas',
      /App\.state = cloudState;[\s\S]{0,400}?App\.updateStreakAndDate\(\)/.test(authSrc)
      && /App\.state = cloudState \|\| App\.loadState\(\);\s*App\.updateStreakAndDate\(\)/.test(authSrc));
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    check('N32 estático: el toast de bienvenida evalúa la racha al disparar, no en init',
      /setTimeout\(\(\) => \{\s*if \(this\.state\.streak > 1\)/.test(appSrc));
  }

  /* ---- N33: decoración navideña de la landing (1–25 dic, 2026-12-04) ---- */
  {
    const ctx = loadApp();
    const { Auth } = ctx;
    const d = (m, day, h = 12, min = 0) => new Date(2026, m, day, h, min);
    check('N33 fecha: activa del 1 al 25 de diciembre (bordes incluidos)',
      Auth._isXmasSeason(d(11, 1, 0, 0)) && Auth._isXmasSeason(d(11, 25, 23, 59))
      && Auth._isXmasSeason(d(11, 4)));
    check('N33 fecha: apagada el 26-dic, el 30-nov y en enero (también otros años)',
      !Auth._isXmasSeason(d(11, 26, 0, 0)) && !Auth._isXmasSeason(d(10, 30))
      && !Auth._isXmasSeason(d(0, 2)) && Auth._isXmasSeason(new Date(2031, 11, 20)));

    const screen = ctx.document.getElementById('auth-screen');
    const snow = ctx.document.getElementById('lpSnow');
    Auth._applySeason(d(11, 4));
    const flakes = (snow.innerHTML.match(/class="lp-flake"/g) || []).length;
    check('N33 activa: clase xmas en #auth-screen y copos generados', screen.classList.contains('xmas') && flakes > 0);
    const first = snow.innerHTML;
    Auth._applySeason(d(11, 4));
    check('N33 activa: reabrir la landing no duplica los copos', snow.innerHTML === first);
    Auth._applySeason(d(11, 26));
    const appC = ctx.document.getElementById('app-container');
    check('N33 caducada: el 26 se quita la clase y se vacía la nieve',
      !screen.classList.contains('xmas') && snow.innerHTML === '' && !appC.classList.contains('xmas'));
    Auth._applySeason(d(11, 4));
    check('N33 app: #app-container también recibe la clase xmas en temporada',
      appC.classList.contains('xmas'));
    Auth._applySeason(d(11, 26));

    ctx.window.matchMedia = (q) => ({ matches: /reduce/.test(q) });
    Auth._applySeason(d(11, 10));
    check('N33 reduced-motion: decoración estática sí, copos no',
      screen.classList.contains('xmas') && snow.innerHTML === '');

    const es = ctx.TRANSLATIONS.es.lp_xmas_note, en = ctx.TRANSLATIONS.en.lp_xmas_note;
    check('N33 i18n: lp_xmas_note en ES y EN', !!es && !!en && es !== en);

    const authSrc = fs.readFileSync(path.join(ROOT, 'js', 'auth.js'), 'utf8');
    check('N33 cableado: _showAuthScreen y la ruta de fallo de carga llaman a _applySeason',
      /_showAuthScreen\(\) \{[\s\S]{0,300}?this\._applySeason\(\)/.test(authSrc)
      && /_showLoadFailure\(\) \{[\s\S]{0,600}?this\._applySeason\(\)/.test(authSrc)
      && /async init\(\) \{[\s\S]{0,2500}?this\._applySeason\(\);[\s\S]{0,200}?if \(!supabaseClient\)/.test(authSrc));
    check('N33 app markup: gorro del sidebar con aria-hidden dentro de .logo-icon',
      /class="logo-icon"><svg[^>]*><use href="#i-graduation-cap"\/><\/svg><svg class="app-xmas-hat"[^>]*aria-hidden="true"/.test(
        fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')));
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    check('N33 markup: #lpSnow y el gorro con aria-hidden, banda con data-i18n',
      /id="lpSnow" class="lp-snow" aria-hidden="true"/.test(html)
      && /class="lp-xmas-hat"[^>]*aria-hidden="true"/.test(html)
      && /class="lp-xmas-note" data-i18n="lp_xmas_note"/.test(html));
    const css = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    check('N33 css: decoración oculta por defecto fuera de .xmas',
      /\.lp-snow,\s*\.lp-xmas-hat,\s*\.lp-xmas-note,\s*\.app-xmas-hat \{ display: none; \}/.test(css));
    const snowRule = (css.match(/#auth-screen\.xmas \.lp-snow \{[^}]*\}/) || [''])[0];
    check('N33 css: la nieve no intercepta clics ni desborda (pointer-events none, overflow hidden)',
      /pointer-events: none/.test(snowRule) && /overflow: hidden/.test(snowRule));
    const heroLights = (css.match(/#auth-screen\.xmas \.lp-hero::before \{[^}]*\}/) || [''])[0];
    check('N33 css: las luces del hero no interceptan clics', /pointer-events: none/.test(heroLights));
    const topLights = (css.match(/#app-container\.xmas \.topbar::after \{[^}]*\}/) || [''])[0];
    check('N33 css app: luces del topbar dentro de él (bottom: 0) y sin interceptar clics',
      /pointer-events: none/.test(topLights) && /bottom: 0;/.test(topLights));
    check('N33 css app: gorro del sidebar oculto por defecto y visible solo bajo #app-container.xmas',
      /\.lp-xmas-note,\s*\.app-xmas-hat \{ display: none; \}/.test(css)
      && /#app-container\.xmas \.app-xmas-hat \{[^}]*display: block;/.test(css));
    check('N33 css: la sección navideña va antes del bloque reduced-motion (no en el tail)',
      css.search(/#auth-screen\.xmas \.lp-snow \{/) > 0
      && css.search(/#auth-screen\.xmas \.lp-snow \{/) < css.indexOf('@media (prefers-reduced-motion: reduce)'));
  }

  /* ---- N34: botón y ventana de feedback con antibot (2026-12-05) ---- */
  {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    // Sin comentarios: los checks estáticos miran el código, no la prosa que lo explica.
    const fbSrc = fs.readFileSync(path.join(ROOT, 'js', 'feedback.js'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
    const authSrc = fs.readFileSync(path.join(ROOT, 'js', 'auth.js'), 'utf8');
    const KEYS = ['fb_label', 'fb_title', 'fb_sub', 'fb_rating_label', 'fb_star_aria', 'fb_kind_label',
      'fb_kind_opinion', 'fb_kind_bug', 'fb_kind_suggestion', 'fb_comment_label', 'fb_comment_placeholder',
      'fb_send', 'fb_sending', 'fb_need_rating', 'fb_need_captcha', 'fb_captcha_failed', 'fb_error',
      'fb_thanks_title', 'fb_thanks', 'fb_cooldown', 'fb_close'];
    {
      const { TRANSLATIONS: T } = loadApp();
      check('N34 i18n: las 21 claves fb_* definidas en ES y EN',
        KEYS.every(k => typeof T.es[k] === 'string' && T.es[k] && typeof T.en[k] === 'string' && T.en[k]));
      check('N34 i18n: fb_star_aria lleva {n} y fb_cooldown lleva {min} en ambos idiomas',
        ['es', 'en'].every(l => T[l].fb_star_aria.includes('{n}') && T[l].fb_cooldown.includes('{min}')));
    }

    // Markup
    const endApp = html.indexOf('</div><!-- end #app-container -->');
    const fabIdx = html.indexOf('id="fbFab"'), modalIdx = html.indexOf('id="feedback-modal"');
    check('N34 markup: botón y ventana a nivel de <body>, después de #app-container (fuera de él y de #auth-screen)',
      endApp > 0 && fabIdx > endApp && modalIdx > endApp && html.indexOf('id="auth-screen"') < endApp);
    check('N34 markup: botón type=button con aria-haspopup y nombre vía data-i18n-aria; data-i18n solo en el <span>',
      /<button type="button" class="fb-fab" id="fbFab" data-i18n-aria="fb_label" aria-haspopup="dialog">\s*<svg class="icon" aria-hidden="true"><use href="#i-message"\/><\/svg>\s*<span data-i18n="fb_label">/.test(html)
      && !/<button[^>]*id="fbFab"[^>]*data-i18n="/.test(html));
    check('N34 markup: #feedback-modal es dialog modal etiquetado y oculto de inicio',
      /<div id="feedback-modal" style="display:none" role="dialog" aria-modal="true" aria-labelledby="fbTitle">/.test(html)
      && /id="fbTitle"/.test(html));
    check('N34 markup: honeypot fuera de pantalla (estilo inline), tabindex=-1, aria-hidden y autocomplete=off',
      /<div class="fb-hp" aria-hidden="true" style="position:absolute;left:-10000px[^"]*">\s*<input type="text" id="fbHp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">/.test(html));
    check('N34 markup: 5 estrellas role=radio en un radiogroup + 3 tipos role=radio (Opinión marcada)',
      /id="fbStars" role="radiogroup"/.test(html) && /id="fbKind" role="radiogroup"/.test(html)
      && (html.match(/class="fb-star" id="fbStar\d" role="radio"/g) || []).length === 5
      && /id="fbKindOpinion" role="radio" aria-checked="true"/.test(html));
    check('N34 markup: textarea maxlength=1000 con <label for>, contador aria-live, #fbCaptcha, #fbMsg role=alert, #fbDone',
      /<label[^>]*for="fbComment"/.test(html) && /<textarea id="fbComment"[^>]*maxlength="1000"/.test(html)
      && /id="fbCount" aria-live="polite"/.test(html) && /id="fbCaptcha"/.test(html)
      && /id="fbMsg" role="alert"/.test(html) && /id="fbDone" style="display:none"/.test(html));
    check('N34 markup: símbolo #i-message en el sprite', /<symbol id="i-message" viewBox="0 0 24 24">/.test(html));
    check('N34 markup: feedback.js con defer entre sync.js y auth.js',
      /<script defer src="js\/sync\.js"><\/script>\s*<script defer src="js\/feedback\.js"><\/script>\s*<script defer src="js\/auth\.js"><\/script>/.test(html));

    // Estáticos de seguridad / cableado
    check('N34 XSS: feedback.js no usa innerHTML (estados con textContent)', !/innerHTML/.test(fbSrc));
    check('N34 suplantación: feedback.js no menciona user_id', !/user_id/.test(fbSrc));
    check('N34 cableado: Auth.init llama a Feedback.init (guardado con typeof) tras _bindEvents',
      /this\._bindEvents\(\);[\s\S]{0,300}?if \(typeof Feedback !== 'undefined'\) Feedback\.init\(\);/.test(authSrc));
    check('N34 cableado: Feedback NO es módulo obligatorio en _onAuthSuccess',
      !/Feedback: typeof Feedback/.test(authSrc));

    const mkTurnstile = () => {
      const t = { renders: [], resets: [], removed: [] };
      t.render = (el, o) => { t.renders.push(o); t.opts = o; return 'fbw'; };
      t.reset = (id) => { t.resets.push(id); };
      t.remove = (id) => { t.removed.push(id); };
      return t;
    };
    const resp = (status, body, headers) => Promise.resolve({
      ok: status >= 200 && status < 300, status,
      json: async () => body,
      headers: { get: (k) => (headers || {})[k] || null },
    });
    // Landing con Turnstile ya disponible y el formulario listo para enviar.
    const setup = async (o = {}) => {
      const ls = o.localStorage || makeLocalStorage();
      const ctx = loadApp({ localStorage: ls,
        supabase: 'supabase' in o ? o.supabase : makeSupabaseMock({ session: null }),
        fetchImpl: o.fetchImpl || (() => resp(200, { ok: true })) });
      await ctx.Auth.init();
      ctx.window.turnstile = mkTurnstile();
      // Reloj virtual: _sleep avanza el reloj en vez de dormir (la espera de la
      // trampa de tiempo se prueba sin gastar 3 s reales por envío).
      let skew = 0;
      ctx.sleeps = [];
      ctx.advance = (ms) => { skew += ms; };
      ctx.Feedback._now = () => Date.now() + skew;
      ctx.Feedback._sleep = async (ms) => {
        ctx.sleeps.push({ ms, sending: ctx.Feedback._sending, btnDisabled: ctx.document.getElementById('fbSubmit').disabled });
        skew += ms;
      };
      return ctx;
    };
    const el = (ctx, id) => ctx.document.getElementById(id);
    const fillAndSend = async (ctx, token = 'tok-fb') => {
      fireEl(el(ctx, 'fbFab'), 'click', {});
      el(ctx, 'fbStar4')._listeners.click[0]({});
      ctx.window.turnstile.opts.callback(token);
      el(ctx, 'fbComment').value = 'Me gusta <b>mucho</b>';
      await ctx.Feedback.submit();
    };
    const until = (ctx) => Number(ctx.localStorage.getItem('mycampus_feedback_until')) || 0;

    // auth-visible
    {
      const ctx = await setup();
      const body = ctx.document.body;
      const onLanding = body.classList.contains('auth-visible');
      ctx.Auth._hideAuthScreen();
      const offInApp = !body.classList.contains('auth-visible');
      ctx.Auth._showAuthScreen();
      check('N34 auth-visible: _showAuthScreen la pone y _hideAuthScreen la quita',
        onLanding && offInApp && body.classList.contains('auth-visible'));
      const ctxF = loadApp({ supabase: null });
      await ctxF.Auth.init();
      check('N34 auth-visible: la ruta de fallo de carga (landing visible) también la pone',
        ctxF.document.body.classList.contains('auth-visible'));
    }

    // Apertura, captcha, estrellas obligatorias, payload, 200
    {
      const ctx = await setup();
      const fab = el(ctx, 'fbFab'), modal = el(ctx, 'feedback-modal');
      ctx.Feedback.init();
      check('N34 init idempotente: un segundo init no duplica el listener del botón',
        fab._listeners.click.length === 1);
      let focused = null;
      el(ctx, 'fbStar1').focus = () => { focused = 'star1'; };
      fireEl(fab, 'click', {});
      const ts = ctx.window.turnstile;
      check('N34 abrir: ventana visible, foco en la primera estrella y Turnstile con action feedback',
        modal.style.display === 'flex' && focused === 'star1' && ts.renders.length === 1
        && ts.opts.action === 'feedback' && ts.opts.theme === 'dark' && typeof ts.opts.sitekey === 'string' && ts.opts.sitekey.length > 0);

      await ctx.Feedback.submit();
      check('N34 estrellas obligatorias: sin valoración no se llama a fetch y se avisa',
        ctx.calls.fetches.length === 0 && el(ctx, 'fbMsg').textContent === ctx.i18n.t('fb_need_rating'));

      el(ctx, 'fbStar4')._listeners.click[0]({});
      await ctx.Feedback.submit();
      check('N34 captcha sin resolver: no se llama a fetch y se pide la verificación',
        ctx.calls.fetches.length === 0 && el(ctx, 'fbMsg').textContent === ctx.i18n.t('fb_need_captcha'));

      ts.opts.callback('tok-fb');
      let pd = false;
      el(ctx, 'fbKindOpinion')._listeners.keydown[0]({ key: 'ArrowRight', preventDefault() { pd = true; } });
      el(ctx, 'fbComment').value = 'Hola <img src=x onerror=alert(1)>';
      fireEl(el(ctx, 'fbComment'), 'input', {});
      check('N34 contador: refleja la longitud del comentario',
        el(ctx, 'fbCount').textContent === '33/1000');
      for (const fn of el(ctx, 'fbForm')._listeners.submit) await fn({ preventDefault() {} });
      await new Promise(r => setTimeout(r, 0));
      const f = ctx.calls.fetches[0] || {};
      const hdr = (f.init && f.init.headers) || {};
      let body = {};
      try { body = JSON.parse(f.init.body); } catch (e) {}
      check('N34 envío: POST a /functions/v1/submit-feedback con apikey y Bearer anon sin sesión',
        ctx.calls.fetches.length === 1 && /\/functions\/v1\/submit-feedback\?forceFunctionRegion=eu-west-3$/.test(f.url)
        && f.init.method === 'POST' && hdr['Content-Type'] === 'application/json'
        && typeof hdr.apikey === 'string' && hdr.apikey.length > 0 && hdr.Authorization === 'Bearer ' + hdr.apikey);
      check('N34 payload: sin user_id; con captchaToken, hp, elapsedMs y los 8 campos del contrato',
        !('user_id' in body) && !('userId' in body) && body.captchaToken === 'tok-fb' && body.hp === ''
        && typeof body.elapsedMs === 'number' && body.elapsedMs >= 0
        && body.rating === 4 && body.kind === 'bug' && body.comment === 'Hola <img src=x onerror=alert(1)>'
        && body.page === 'landing' && (body.lang === 'es' || body.lang === 'en')
        && Object.keys(body).sort().join(',') === 'captchaToken,comment,elapsedMs,hp,kind,lang,page,rating');
      check('N34 región: la URL fija París con ?forceFunctionRegion=eu-west-3 (parámetro, sin cabecera x-region: CORS intacto)',
        typeof f.url === 'string' && f.url.includes('forceFunctionRegion=eu-west-3')
        && !Object.keys(hdr).some(k => k.toLowerCase() === 'x-region'));
      check('N34 tipo: flecha derecha sobre Opinión selecciona Bug (preventDefault)', pd && ctx.Feedback._kind === 'bug');
      const left = until(ctx) - Date.now();
      check('N34 200: enfriamiento de 10 min guardado y botón aria-disabled + fb-cooling (sin disabled real)',
        left > 9.9 * 60000 && left <= 10 * 60000 && fab.getAttribute('aria-disabled') === 'true'
        && fab.classList.contains('fb-cooling') && fab.disabled === false);
      check('N34 200: estado «¡Gracias!» con textContent, formulario oculto',
        el(ctx, 'fbDone').style.display === '' && el(ctx, 'fbForm').style.display === 'none'
        && el(ctx, 'fbDoneTitle').textContent === ctx.i18n.t('fb_thanks_title')
        && el(ctx, 'fbDoneText').textContent === ctx.i18n.t('fb_thanks'));
      check('N34 un solo uso: el widget se resetea y el token se descarta tras el envío',
        ts.resets.includes('fbw') && ctx.Feedback._captchaToken === null);
      check('N34 XSS: el comentario no se pinta de vuelta en la ventana',
        !/onerror/.test(el(ctx, 'fbDoneText').textContent + el(ctx, 'fbMsg').textContent));

      // Recarga con el mismo localStorage: el enfriamiento sobrevive
      const ctx2 = await setup({ localStorage: ctx.localStorage });
      const fab2 = el(ctx2, 'fbFab');
      check('N34 recarga: el enfriamiento sobrevive (botón aria-disabled al arrancar)',
        fab2.getAttribute('aria-disabled') === 'true' && fab2.classList.contains('fb-cooling'));
      fireEl(fab2, 'click', {});
      check('N34 en enfriamiento: el clic abre la ventana en estado espera con los minutos, sin captcha',
        el(ctx2, 'feedback-modal').style.display === 'flex' && el(ctx2, 'fbForm').style.display === 'none'
        && el(ctx2, 'fbDoneText').textContent === ctx2.i18n.t('fb_cooldown').split('{min}').join('10')
        && ctx2.window.turnstile.renders.length === 0);
      // Caducidad
      ctx2.localStorage.setItem('mycampus_feedback_until', String(Date.now() - 1));
      ctx2.Feedback._applyCooldown();
      const ctx3 = await setup({ localStorage: ctx2.localStorage });
      check('N34 caducidad: al vencer el enfriamiento el botón se reactiva (también tras recarga)',
        fab2.getAttribute('aria-disabled') === null && !fab2.classList.contains('fb-cooling')
        && el(ctx3, 'fbFab').getAttribute('aria-disabled') === null);
    }

    // 429 → enfriamiento con retryAfterSec
    {
      const ctx = await setup({ fetchImpl: () => resp(429, { error: 'rate', retryAfterSec: 3600 }, { 'Retry-After': '3600' }) });
      await fillAndSend(ctx);
      const left = until(ctx) - Date.now();
      check('N34 429: enfriamiento con retryAfterSec (60 min) y estado espera',
        left > 59 * 60000 && left <= 60 * 60000
        && el(ctx, 'fbFab').getAttribute('aria-disabled') === 'true'
        && el(ctx, 'fbDoneText').textContent === ctx.i18n.t('fb_cooldown').split('{min}').join('60'));
    }

    // 403 → sin enfriamiento, aviso y reset
    {
      const ctx = await setup({ fetchImpl: () => resp(403, { error: 'captcha' }) });
      await fillAndSend(ctx);
      check('N34 403: sin enfriamiento, aviso de captcha inline, widget reseteado, formulario visible',
        until(ctx) === 0 && el(ctx, 'fbFab').getAttribute('aria-disabled') === null
        && el(ctx, 'fbMsg').textContent === ctx.i18n.t('fb_captcha_failed')
        && ctx.window.turnstile.resets.includes('fbw') && el(ctx, 'fbForm').style.display === '');
    }

    // 503 y red caída → error genérico, sin enfriamiento, el formulario conserva lo escrito
    {
      const ctx = await setup({ fetchImpl: () => resp(503, { error: 'busy' }) });
      await fillAndSend(ctx);
      const ctxN = await setup({ fetchImpl: () => Promise.reject(new Error('offline')) });
      await fillAndSend(ctxN);
      check('N34 503 / red: fb_error inline, sin enfriamiento y el comentario se conserva',
        [ctx, ctxN].every(c => until(c) === 0 && el(c, 'fbMsg').textContent === c.i18n.t('fb_error')
          && el(c, 'fbComment').value === 'Me gusta <b>mucho</b>'
          && el(c, 'fbSubmit').disabled === false && el(c, 'fbSubmit').textContent === c.i18n.t('fb_send')));
    }

    // Con sesión: Bearer = access_token; page = vista de la app (saneada)
    {
      const sb = makeSupabaseMock({ session: null });
      const ctx = await setup({ supabase: sb });
      // Sesión iniciada después del arranque (el boot con sesión pasaría por _onAuthSuccess).
      sb.auth.getSession = async () => ({ data: { session: { access_token: 'tok-mock' } } });
      ctx.Auth._hideAuthScreen();
      ctx.App.currentView = 'glossary';
      await fillAndSend(ctx);
      const f = ctx.calls.fetches.find(x => /submit-feedback/.test(x.url)) || { init: { headers: {}, body: '{}' } };
      const b = JSON.parse(f.init.body);
      check('N34 con sesión: Authorization lleva el access_token y page es la vista actual',
        f.init.headers.Authorization === 'Bearer tok-mock' && b.page === 'glossary' && !('user_id' in b));
      check('N34 page: una vista con caracteres fuera de [a-z-] cae a "app"',
        (ctx.App.currentView = 'Lesson<x>', ctx.Feedback._page() === 'app'));
    }

    // Sin site key / Cloudflare bloqueado: nunca se envía sin token
    {
      const ctx = await setup();
      ctx.Feedback._siteKey = () => '';
      fireEl(el(ctx, 'fbFab'), 'click', {});
      el(ctx, 'fbStar5')._listeners.click[0]({});
      await ctx.Feedback.submit();
      check('N34 sin site key: no se llama a fetch (el servidor exige token) y se muestra fb_error',
        ctx.calls.fetches.length === 0 && el(ctx, 'fbMsg').textContent === ctx.i18n.t('fb_error'));
    }

    // Fix del review final 2: la trampa de tiempo no debe tirar a humanos rápidos
    {
      const ctx = await setup();
      fireEl(el(ctx, 'fbFab'), 'click', {});
      el(ctx, 'fbStar5')._listeners.click[0]({});
      ctx.window.turnstile.opts.callback('tok-fast');
      ctx.advance(1000); // envío 1 s después de abrir
      await ctx.Feedback.submit();
      const f = ctx.calls.fetches.find(x => /submit-feedback/.test(x.url));
      let b = {};
      try { b = JSON.parse(f.init.body); } catch (e) {}
      check('N34 humano rápido: un envío 1 s tras abrir espera lo que falta (+margen), en estado «enviando», y manda elapsedMs ≥ 3000',
        ctx.sleeps.length === 1 && ctx.sleeps[0].ms >= 2000 && ctx.sleeps[0].ms <= 2200
        && ctx.sleeps[0].sending === true && ctx.sleeps[0].btnDisabled === true
        && !!f && b.elapsedMs >= 3000);
      const ctxS = await setup();
      fireEl(el(ctxS, 'fbFab'), 'click', {});
      el(ctxS, 'fbStar3')._listeners.click[0]({});
      ctxS.window.turnstile.opts.callback('tok-slow');
      ctxS.advance(5000);
      await ctxS.Feedback.submit();
      check('N34 humano normal: con más de 3 s desde la apertura no hay espera extra',
        ctxS.sleeps.length === 0 && ctxS.calls.fetches.length === 1);
    }

    // Fix del review final 3: tope del enfriamiento (1 h, el máximo que pide el servidor)
    {
      const ls = makeLocalStorage();
      ls.setItem('mycampus_feedback_until', String(Date.now() + 30 * 24 * 3600 * 1000));
      const ctx = await setup({ localStorage: ls });
      const fab = el(ctx, 'fbFab');
      const left = until(ctx) - Date.now();
      check('N34 tope de enfriamiento: un valor manipulado a 30 días se recorta a ≤60 min y se reescribe (el botón sigue enfriando)',
        left > 59 * 60000 && left <= 60 * 60000 && fab.getAttribute('aria-disabled') === 'true');
      fireEl(fab, 'click', {});
      check('N34 tope de enfriamiento: la ventana anuncia como mucho 60 min',
        el(ctx, 'fbDoneText').textContent === ctx.i18n.t('fb_cooldown').split('{min}').join('60'));
      ctx.Feedback._setCooldown(30 * 24 * 3600 * 1000);
      const left2 = until(ctx) - Date.now();
      check('N34 tope de temporizador: ningún setTimeout de reactivación pasa de 1 h (ni de 2^31-1)',
        left2 <= 60 * 60000 && ctx.Feedback._cooldownDelay(ctx.Feedback._cooldownLeftMs()) <= 60 * 60000 + 50
        && ctx.Feedback._cooldownDelay(30 * 24 * 3600 * 1000) === 2147483647
        && /setTimeout\(\(\) => this\._applyCooldown\(\), this\._cooldownDelay\(left\)\)/.test(fbSrc));
    }

    // Fix del review final 4: widget re-pintado si cambian tema o idioma
    {
      const ctx = await setup();
      const fab = el(ctx, 'fbFab'), ts = ctx.window.turnstile;
      fireEl(fab, 'click', {}); // landing: tema dark
      ctx.Feedback.close();
      ctx.Auth._hideAuthScreen();
      ctx.document.body.setAttribute('data-theme', 'light');
      fireEl(fab, 'click', {});
      const themeOk = ts.renders.length === 2 && ts.removed.includes('fbw') && ts.opts.theme === 'light';
      ctx.Feedback.close();
      const resetsBefore = ts.resets.length;
      fireEl(fab, 'click', {}); // sin cambios → solo reset
      const sameOk = ts.renders.length === 2 && ts.resets.length > resetsBefore && ts.removed.length === 1;
      ctx.Feedback.close();
      ctx.i18n.lang = ctx.i18n.lang === 'en' ? 'es' : 'en';
      const want = ctx.i18n.lang;
      fireEl(fab, 'click', {});
      check('N34 captcha: con otro tema u otro idioma se quita (turnstile.remove) y se re-pinta; sin cambios solo reset',
        themeOk && sameOk && ts.renders.length === 3 && ts.removed.length === 2 && ts.opts.language === want);
    }

    // Fix del review final 5: el estado 'failed' del captcha se recupera
    {
      const ctx = await setup();
      ctx.window.turnstile = undefined;
      const live = () => ctx.document.body._children.filter(c => c.tagName === 'SCRIPT' && !c._removed);
      const fab = el(ctx, 'fbFab');
      fireEl(fab, 'click', {}); // reutiliza la etiqueta de la tarjeta de acceso
      const authTag = live()[0];
      fireEl(authTag, 'error', {}); // Cloudflare bloqueado
      const failedOk = ctx.Feedback._captchaState === 'failed' && ctx.Auth._captchaState === 'failed' && live().length === 0;
      ctx.Feedback.close();
      fireEl(fab, 'click', {}); // reintento: sin etiqueta → se inyecta otra
      const retryTags = live();
      const retryOk = ctx.Feedback._captchaState === 'loading' && retryTags.length === 1 && retryTags[0] !== authTag;
      ctx.window.turnstile = mkTurnstile();
      fireEl(retryTags[0], 'load', {});
      check('N34 captcha: tras un fallo de carga (etiqueta retirada) la siguiente apertura reintenta y pinta',
        failedOk && retryOk && ctx.Feedback._captchaState === 'ready' && ctx.window.turnstile.renders.length === 1);
      const ctx2 = await setup(); // window.turnstile disponible
      ctx2.Feedback._captchaState = 'failed';
      ctx2.Auth._captchaState = 'failed';
      fireEl(el(ctx2, 'fbFab'), 'click', {});
      check('N34 captcha: Auth en failed no bloquea a Feedback si window.turnstile existe',
        ctx2.Feedback._captchaState === 'ready' && ctx2.window.turnstile.renders.length === 1);
    }

    // Fix del review final 6: Auth no inyecta un segundo script si Feedback ya lo hizo
    {
      const ctx = loadApp({ supabase: makeSupabaseMock({ session: null }) });
      const authKey = ctx.Auth._captchaSiteKey;
      ctx.Auth._captchaSiteKey = ''; // la tarjeta aún no carga nada
      await ctx.Auth.init();
      const live = () => ctx.document.body._children.filter(c => c.tagName === 'SCRIPT' && !c._removed);
      ctx.Feedback._loadCaptcha(); // Feedback inyecta primero
      const afterFb = live().length;
      ctx.Auth._captchaSiteKey = authKey || '0x4AAAA-test-key';
      ctx.Auth._captchaState = 'off';
      ctx.Auth._loadCaptcha();
      const tags = live();
      ctx.window.turnstile = mkTurnstile();
      if (tags[0]) fireEl(tags[0], 'load', {});
      check('N34/N31 cargador: Auth reutiliza el script que ya inyectó Feedback (una sola etiqueta, los dos pintan)',
        afterFb === 1 && tags.length === 1 && ctx.Auth._captchaState === 'ready'
        && ctx.Feedback._captchaState === 'ready' && ctx.window.turnstile.renders.length === 2);
    }

    // Teclado de las estrellas + Escape + clic en el fondo
    {
      const ctx = await setup();
      const fab = el(ctx, 'fbFab'), modal = el(ctx, 'feedback-modal');
      fireEl(fab, 'click', {});
      const key = (n, k) => { let pd = false; el(ctx, 'fbStar' + n)._listeners.keydown[0]({ key: k, preventDefault() { pd = true; } }); return pd; };
      const pd1 = key(4, 'ArrowRight');
      const r1 = ctx.Feedback._rating;
      key(1, 'ArrowLeft'); const r2 = ctx.Feedback._rating;
      key(5, 'Home'); const r3 = ctx.Feedback._rating;
      key(1, 'End'); const r4 = ctx.Feedback._rating;
      const pd2 = key(3, ' ');
      check('N34 teclado estrellas: flechas (con vuelta), Home/End y Espacio seleccionan con preventDefault',
        pd1 && pd2 && r1 === 5 && r2 === 5 && r3 === 1 && r4 === 5 && ctx.Feedback._rating === 3);
      check('N34 roving tabindex: solo la estrella marcada es tabulable y aria-checked la refleja',
        [1, 2, 3, 4, 5].every(n => el(ctx, 'fbStar' + n).getAttribute('tabindex') === (n === 3 ? '0' : '-1')
          && el(ctx, 'fbStar' + n).getAttribute('aria-checked') === String(n === 3)));
      check('N34 a11y: cada estrella con nombre accesible fb_star_aria',
        el(ctx, 'fbStar3').getAttribute('aria-label') === ctx.i18n.t('fb_star_aria').split('{n}').join('3'));
      let back = false, stopped = false;
      fab.focus = () => { back = true; };
      fireEl(modal, 'keydown', { key: 'Escape', stopPropagation() { stopped = true; } });
      check('N34 Escape: cierra, no se propaga al keydown de App y devuelve el foco al botón',
        modal.style.display === 'none' && stopped && back);
      fireEl(fab, 'click', {});
      fireEl(modal, 'click', { target: el(ctx, 'fbStar1') });
      const stillOpen = modal.style.display === 'flex';
      fireEl(modal, 'click', { target: modal });
      check('N34 fondo: un clic dentro no cierra; un clic en el fondo sí', stillOpen && modal.style.display === 'none');
      fireEl(fab, 'click', {});
      check('N34 reabrir: formulario limpio (sin valoración) y widget reseteado, no re-pintado',
        ctx.Feedback._rating === 0 && ctx.window.turnstile.renders.length === 1
        && ctx.window.turnstile.resets.length >= 1);
    }

    // Cargador de Turnstile: nunca inyecta el script dos veces
    {
      const ctx = await setup();
      ctx.window.turnstile = undefined;
      ctx.Auth._captchaState = 'off';
      ctx.document.querySelector = () => null; // sin script previo
      const before = ctx.document.body._children.length;
      ctx.Feedback._loadCaptcha();
      ctx.Feedback._loadCaptcha();
      const added = ctx.document.body._children.slice(before).filter(c => c.tagName === 'SCRIPT');
      check('N34 cargador: sin script previo se inyecta UNO (render explícito), aunque se pida dos veces',
        added.length === 1 && added[0].src === 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
      const ctxR = await setup();
      ctxR.window.turnstile = undefined;
      ctxR.Auth._captchaState = 'loading';
      const existing = makeEl('auth-script');
      ctxR.document.querySelector = () => existing;
      const beforeR = ctxR.document.body._children.length;
      ctxR.Feedback._loadCaptcha();
      ctxR.window.turnstile = mkTurnstile();
      fireEl(existing, 'load', {});
      check('N34 cargador: con el script de la tarjeta de acceso ya presente, se reutiliza (espera a su load)',
        ctxR.document.body._children.length === beforeR && ctxR.window.turnstile.renders.length === 1
        && ctxR.Feedback._captchaState === 'ready');
    }

    // CSS (Tarea 3). Anclado a reglas reales (/\.fb-fab \{/), nunca includes():
    // una mención en un comentario no debe satisfacer el check (lección N19/N21).
    {
      const css = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
      const idxRM = css.indexOf('@media (prefers-reduced-motion: reduce)');
      const idxSection = css.indexOf('/* ===== FEEDBACK (2026-12-05) =====');
      const baseFab = /\n\.fb-fab \{[^}]*\}/.exec(css);
      const bmcOverride = css.indexOf('.bmc-fab { padding: 0; width: 48px;');
      check('N34 css: sección FEEDBACK tras el override móvil de .bmc-fab y antes de reduced-motion (tail intacto)',
        idxSection > bmcOverride && bmcOverride > 0 && idxSection < idxRM
        && !!baseFab && baseFab.index > idxSection && baseFab.index < idxRM
        && css.lastIndexOf(':focus-visible {') > idxRM);
      check('N34 css: .fb-fab fixed, --primary-dark + #fff, z-index 900, ≥44px y offsets con safe-area (80px en la app)',
        !!baseFab && /position:\s*fixed/.test(baseFab[0]) && /background:\s*var\(--primary-dark\)/.test(baseFab[0])
        && /color:\s*#fff/.test(baseFab[0]) && /z-index:\s*900/.test(baseFab[0]) && /min-height:\s*44px/.test(baseFab[0])
        && /bottom:\s*calc\(80px\s*\+\s*env\(safe-area-inset-bottom/.test(baseFab[0])
        && /right:\s*calc\(24px\s*\+\s*env\(safe-area-inset-right/.test(baseFab[0]));
      check('N34 css: en la landing (body.auth-visible) el botón baja a 24px + safe-area',
        /body\.auth-visible \.fb-fab \{[^}]*bottom:\s*calc\(24px\s*\+\s*env\(safe-area-inset-bottom/.test(css));
      check('N34 css: oculto durante el examen (body.exam-active)',
        /body\.exam-active \.fb-fab \{[^}]*display:\s*none/.test(css));
      check('N34 css: enfriamiento atenuado con cursor not-allowed (sin cambiar el fondo)',
        /\.fb-fab\.fb-cooling \{[^}]*opacity:\s*0?\.55[^}]*cursor:\s*not-allowed/.test(css)
        && !/\.fb-fab\.fb-cooling \{[^}]*background/.test(css));
      // El override ≤768 debe ir DESPUÉS de la base (misma especificidad: gana por orden).
      const m768 = /@media \(max-width: 768px\) \{\s*\n\s*\.fb-fab \{[^}]*\}[\s\S]*?\n\}/.exec(css);
      check('N34 css: ≤768 círculo de 48px solo icono (84px en la app), DESPUÉS de la base .fb-fab',
        !!m768 && !!baseFab && m768.index > baseFab.index && m768.index < idxRM
        && /width:\s*48px/.test(m768[0]) && /height:\s*48px/.test(m768[0]) && /border-radius:\s*50%/.test(m768[0])
        && /padding:\s*0/.test(m768[0]) && /bottom:\s*calc\(84px\s*\+\s*env\(safe-area-inset-bottom/.test(m768[0])
        && /\.fb-fab span \{[^}]*display:\s*none/.test(m768[0]));
      check('N34 css: ≤768 el botón se oculta con el drawer abierto (body.drawer-open, la clase de App._setDrawerOpen)',
        !!m768 && /\n\s*body\.drawer-open \.fb-fab \{[^}]*display:\s*none/.test(m768[0])
        && /document\.body\.classList\[open \? 'add' : 'remove'\]\('drawer-open'\)/.test(fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8')));
      check('N34 css: toasts por encima de los dos botones (136px; 144px en ≤768, tras la base)',
        /\.toast-container \{[^}]*bottom:\s*calc\(136px\s*\+\s*env\(safe-area-inset-bottom/.test(css)
        && !!m768 && /\.toast-container \{[^}]*bottom:\s*calc\(144px\s*\+\s*env\(safe-area-inset-bottom/.test(m768[0])
        && css.search(/\.toast-container \{ position: fixed;/) < m768.index);
      // Reglas de la ventana: todas con prefijo de id (especificidad de id).
      const fbSection = idxSection >= 0 ? css.slice(idxSection, idxRM) : '';
      const modalSelectors = (fbSection.match(/^[^\n{}@/*]*\.fb-(?:card|stars?|kinds?|comment|count|captcha|msg|actions|submit|sub|label|done)[^\n{]*\{/gm) || []);
      check(`N34 css: reglas de la ventana con prefijo #feedback-modal (${modalSelectors.length} selectores)`,
        modalSelectors.length >= 15 && modalSelectors.every(s => s.trim().split(',').every(p => !p.trim() || p.trim().startsWith('#feedback-modal'))));
      check('N34 css: ventana fixed + tarjeta 440px con max-height vh→dvh y scroll interno',
        /#feedback-modal \{[^}]*position:\s*fixed/.test(css) && !/#feedback-modal \{[^}]*display:/.test(css)
        && /#feedback-modal \.fb-card \{[^}]*max-width:\s*440px[^}]*max-height:\s*90vh;[^}]*max-height:\s*90dvh;[^}]*overflow-y:\s*auto/.test(css));
      check('N34 css: estrellas 44×44, llena --warning (contorno --warning-text), vacía --text3',
        /#feedback-modal \.fb-star \{[^}]*width:\s*44px;[^}]*height:\s*44px;[^}]*color:\s*var\(--text3\)/.test(css)
        && /#feedback-modal \.fb-star\.fb-star--on \.icon \{[^}]*fill:\s*var\(--warning\)/.test(css)
        && /#feedback-modal \.fb-star\.fb-star--on \{[^}]*color:\s*var\(--warning-text\)/.test(css));
      check('N34 css: tipo segmentado ≥44px con estado marcado por aria-checked (relleno + blanco, no solo tono)',
        /#feedback-modal \.fb-kind \{[^}]*min-height:\s*44px/.test(css)
        && /#feedback-modal \.fb-kind\[aria-checked="true"\] \{[^}]*background:\s*var\(--primary-dark\)[^}]*color:\s*#fff/.test(css));
      check('N34 css: textarea a 16px (N13) y botones ≥44px (enviar con --primary-dark + #fff)',
        /#feedback-modal \.fb-comment \{[^}]*font-size:\s*1rem/.test(css)
        && /#feedback-modal \.avatar-btn-cancel \{[^}]*min-height:\s*44px/.test(css)
        && /#feedback-modal \.fb-submit \{[^}]*min-height:\s*44px[^}]*background:\s*var\(--primary-dark\)[^}]*color:\s*#fff/.test(css));
      check('N34 css: mensajes con tokens --danger-text / --success-text (nunca los crudos como texto)',
        /#feedback-modal \.fb-msg--error \{[^}]*color:\s*var\(--danger-text\)/.test(css)
        && /#feedback-modal \.fb-msg--success \{[^}]*color:\s*var\(--success-text\)/.test(css)
        && !/color:\s*var\(--(?:danger|success|warning)\)/.test(fbSection));
    }
  }

  /* ---- N5 + P5: chequeos estáticos de i18n ---- */
  {
    const ctx = loadApp();
    const es = Object.keys(ctx.TRANSLATIONS.es), en = Object.keys(ctx.TRANSLATIONS.en);
    check(`i18n: paridad ES/EN (${es.length}/${en.length})`,
      es.length === en.length && es.every(k => en.includes(k)));

    const uiFiles = ['js/app.js', 'js/auth.js', 'js/avatar.js', 'js/onboarding.js', 'js/feedback.js', 'index.html'];
    const used = new Set();
    for (const f of uiFiles) {
      const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
      for (const m of t.matchAll(/i18n\.t\('([^']+)'\)/g)) used.add(m[1]);
      for (const m of t.matchAll(/data-i18n(?:-placeholder|-title|-aria)?="([^"]+)"/g)) used.add(m[1]);
    }
    const undef = [...used].filter(k => !es.includes(k));
    check(`i18n: sin claves usadas-pero-no-definidas${undef.length ? ' (' + undef.join(', ') + ')' : ''}`,
      undef.length === 0);

    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    const authSrc = fs.readFileSync(path.join(ROOT, 'js', 'auth.js'), 'utf8');
    const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    check('i18n: sin "¡Sigue así!" hardcodeado en app.js', !appSrc.includes('¡Sigue así!'));
    check('i18n: sin fallback \'Estudiante\' hardcodeado en app.js/auth.js',
      !appSrc.includes("'Estudiante'") && !authSrc.includes("'Estudiante'"));
    check('i18n: sin "Logro:" hardcodeado en app.js', !appSrc.includes('Logro:'));
    check('i18n: la etiqueta visible del logout usa data-i18n',
      /class="logout-label"[^>]*data-i18n=|data-i18n="[^"]*"[^>]*class="logout-label"/.test(htmlSrc)
      || /<span class="logout-label" data-i18n=/.test(htmlSrc));
    check('i18n: tooltips del sidebar/topbar usan data-i18n-title',
      ['sidebarToggle', 'logoutBtn', 'themeToggle'].every(id =>
        new RegExp(`id="${id}"[^>]*data-i18n-title=|data-i18n-title="[^"]*"[^>]*id="${id}"`).test(htmlSrc)));
    check('i18n: sin ternarios i18n.lang sueltos en js/',
      !ORDER.some(f => /i18n\.lang === '(es|en)' \?/.test(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'))));
  }

  /* ---- N35: pendientes menores cerrados (2026-12-06) ----
     Racha con la pestaña abierta pasada la medianoche, trampa de Tab en el
     modal del avatar y los últimos glifos emoji estructurales al sprite. */
  {
    const RealDate = Date;
    const setDay = (iso) => {
      const fixed = new RealDate(iso + 'T12:00:00').getTime();
      globalThis.Date = class extends RealDate {
        constructor(...a) { a.length ? super(...a) : super(fixed); }
        static now() { return fixed; }
      };
    };
    try {
      setDay('2026-12-02');
      const mk = () => {
        const ctx = loadApp();
        const { App } = ctx;
        App.state = { xp: 10, streak: 14, lastStudyDate: new Date().toDateString(),
          completedLessons: [], examHistory: [], activityLog: [], unlockedAchievements: [] };
        App.updateSidebar = () => {};
        App.checkAchievements = () => {};
        ctx.Sync._reconciled = true;
        return ctx;
      };
      const a = mk();
      check('N35 medianoche: mismo día no recalcula', a.App._checkDayRollover() === false && a.App.state.streak === 14);
      setDay('2026-12-03');
      check('N35 medianoche: al cambiar de día con la pestaña abierta la racha sube (14 → 15)',
        a.App._checkDayRollover() === true && a.App.state.streak === 15
        && a.App.state.lastStudyDate === new Date().toDateString());
      check('N35 medianoche: segundo chequeo el mismo día no suma otra vez',
        a.App._checkDayRollover() === false && a.App.state.streak === 15);

      setDay('2026-12-02');
      const b = mk();
      b.Sync._reconciled = false;
      setDay('2026-12-03');
      check('N35 medianoche: no toca el estado antes de reconciliar con la nube',
        b.App._checkDayRollover() === false && b.App.state.streak === 14);

      setDay('2026-12-02');
      const c = mk();
      c.document.body.classList.add('auth-visible');
      setDay('2026-12-03');
      check('N35 medianoche: no toca el estado con la landing visible (tras logout)',
        c.App._checkDayRollover() === false && c.App.state.streak === 14);
    } finally {
      globalThis.Date = RealDate;
    }
    const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
    check('N35 medianoche: init arranca el vigilante (intervalo + visibilitychange, una sola vez)',
      /this\._startDayWatcher\(\);\s*\},/.test(appSrc)
      && /_startDayWatcher\(\)\s*\{\s*if \(this\._dayWatcherStarted\) return;/.test(appSrc)
      && /setInterval\([\s\S]{0,80}_checkDayRollover\(\)[\s\S]{0,40}60000\)/.test(appSrc)
      && /addEventListener\('visibilitychange'[\s\S]{0,80}_checkDayRollover\(\)/.test(appSrc));

    // Trampa de Tab del modal del avatar (comportamental con un modal falso).
    {
      const ctx = loadApp();
      const mkF = (n) => ({ n, focused: 0, focus() { this.focused++; ctx.document.activeElement = this; } });
      const f1 = mkF(1), f2 = mkF(2), f3 = mkF(3);
      const modal = { querySelectorAll: () => [f1, f2, f3] };
      const origGet = ctx.document.getElementById;
      ctx.document.getElementById = (id) => id === 'avatar-modal' ? modal : origGet.call(ctx.document, id);
      const ev = (shift) => ({ key: 'Tab', shiftKey: shift, prevented: false, preventDefault() { this.prevented = true; } });
      ctx.document.activeElement = f3;
      const e1 = ev(false); ctx.AvatarSelector._trapTab(e1);
      check('N35 avatar: Tab en el último foco vuelve al primero', e1.prevented && ctx.document.activeElement === f1);
      const e2 = ev(true); ctx.AvatarSelector._trapTab(e2);
      check('N35 avatar: Shift+Tab en el primero va al último', e2.prevented && ctx.document.activeElement === f3);
      ctx.document.activeElement = f2;
      const e3 = ev(false); ctx.AvatarSelector._trapTab(e3);
      check('N35 avatar: Tab en medio sigue el orden natural', !e3.prevented);
      const avSrc = fs.readFileSync(path.join(ROOT, 'js', 'avatar.js'), 'utf8');
      check('N35 avatar: el keydown del modal delega Tab en _trapTab',
        /getElementById\('avatar-modal'\)\.addEventListener\('keydown'[\s\S]{0,160}e\.key === 'Tab'\) this\._trapTab\(e\)/.test(avSrc));
    }

    // Glifos estructurales migrados al sprite.
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const avSrc = fs.readFileSync(path.join(ROOT, 'js', 'avatar.js'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'css', 'styles.css'), 'utf8');
    check('N35 sprite: símbolos #i-volume, #i-volume-x e #i-dot',
      ['volume', 'volume-x', 'dot'].every(n => html.includes(`<symbol id="i-${n}" viewBox="0 0 24 24">`)));
    check('N35 TTS: sin 🔇/🔊 en app.js; el botón usa el sprite',
      !/[🔇🔊]/u.test(appSrc) && /_icon\('volume-x'\)/.test(appSrc) && /_icon\('volume'\)/.test(appSrc));
    check('N35 revisión de examen: ✓/✗ sustituidos por #i-check/#i-x',
      /review-item-wrong">\$\{this\._icon\('x'\)\}/.test(appSrc)
      && /review-item-correct">\$\{this\._icon\('check'\)\}/.test(appSrc));
    check('N35 avatar: .av-check usa #i-check, no el glifo ✓',
      /class="av-check">\$\{App\._icon\('check'\)\}/.test(avSrc) && !avSrc.includes('✓'));
    check('N35 lección: el "Volver al curriculum" usa #i-arrow-left, no ←', !html.includes('←')
      && /<svg class="icon" aria-hidden="true"><use href="#i-arrow-left"\/><\/svg> <span data-i18n="back_curriculum">/.test(html));
    check('N35 flashcards: puntos de color del sprite en lugar de 🔴🟡🟢, con tokens --*-text',
      !/[🔴🟡🟢]/u.test(html)
      && ['hard', 'ok', 'easy'].every(k => html.includes(`class="icon fc-dot-${k}"`))
      && /\.fc-dot-hard \{ color: var\(--danger-text\); \}/.test(css)
      && /\.fc-dot-ok \{ color: var\(--warning-text\); \}/.test(css)
      && /\.fc-dot-easy \{ color: var\(--success-text\); \}/.test(css));
  }

  console.log(failures ? `\n❌ ${failures} chequeo(s) fallando.` : '\n✅ Todos los chequeos de runtime pasan.');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('❌ El arnés reventó:', e); process.exit(1); });
