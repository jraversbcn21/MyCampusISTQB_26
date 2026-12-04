/* Gate de la lógica pura de la Edge Function submit-feedback (2026-12-05) —
   dev-only, nunca servido al navegador. Importa
   supabase/functions/submit-feedback/logic.mjs (JS sin Deno ni Node) y prueba
   sus bordes sin red ni base de datos. Hermano de verify-runtime.js: se
   ejecuta con `node scripts/verify-feedback-fn.js` y sale con código 1 si algo
   falla. Lo corren el pre-commit (si se stagea supabase/functions/ o este
   script) y el CI. */
const path = require('path');
const { pathToFileURL } = require('url');

const LOGIC = path.join(__dirname, '..', 'supabase', 'functions', 'submit-feedback', 'logic.mjs');

let failures = 0;
function check(name, ok) {
  console.log(`${ok ? '✅' : '❌'} ${name}`);
  if (!ok) failures++;
}

const VALID = Object.freeze({
  rating: 4, kind: 'opinion', comment: 'Muy útil', lang: 'es', page: 'landing',
  captchaToken: 'tok-123', hp: '', elapsedMs: 12000,
});
const withField = (k, v) => ({ ...VALID, [k]: v });
const without = (k) => { const o = { ...VALID }; delete o[k]; return o; };

(async () => {
  const L = await import(pathToFileURL(LOGIC).href);
  const { validatePayload, isTrap, rateDecision, turnstileOk, corsHeaders } = L;

  /* ===== validatePayload ===== */
  const ok = (b) => validatePayload(b).ok === true;
  const errOf = (b) => validatePayload(b).error;

  check('FB1 payload válido completo → ok', ok(VALID));
  check('FB1 cuerpo null / array / string → rechazado', !ok(null) && !ok([]) && !ok('x'));
  check('FB1 rating 0 → rechazado', errOf(withField('rating', 0)) === 'rating');
  check('FB1 rating 1 → ok', ok(withField('rating', 1)));
  check('FB1 rating 5 → ok', ok(withField('rating', 5)));
  check('FB1 rating 6 → rechazado', errOf(withField('rating', 6)) === 'rating');
  check('FB1 rating 2.5 → rechazado', errOf(withField('rating', 2.5)) === 'rating');
  check('FB1 rating "3" (string) → rechazado', errOf(withField('rating', '3')) === 'rating');
  check('FB1 rating ausente → rechazado', errOf(without('rating')) === 'rating');
  check('FB1 kind bug/suggestion → ok', ok(withField('kind', 'bug')) && ok(withField('kind', 'suggestion')));
  check('FB1 kind inválido → rechazado', errOf(withField('kind', 'spam')) === 'kind');
  check('FB1 comment de 1000 chars → ok', ok(withField('comment', 'a'.repeat(1000))));
  check('FB1 comment de 1001 chars → rechazado', errOf(withField('comment', 'a'.repeat(1001))) === 'comment');
  check('FB1 comment con espacios alrededor se recorta (1000 + espacios → ok)',
    ok(withField('comment', '  ' + 'a'.repeat(1000) + '  ')));
  {
    const r = validatePayload(withField('comment', '   '));
    check('FB1 comment solo espacios → null', r.ok && r.data.comment === null);
  }
  {
    const r = validatePayload(without('comment'));
    check('FB1 comment ausente → ok con null', r.ok && r.data.comment === null);
  }
  check('FB1 comment no-string → rechazado', errOf(withField('comment', 42)) === 'comment');
  check('FB1 lang inválido → rechazado', errOf(withField('lang', 'fr')) === 'lang');
  check('FB1 page con mayúsculas → rechazado', errOf(withField('page', 'Landing')) === 'page');
  check('FB1 page con guion → ok', ok(withField('page', 'my-view')));
  check('FB1 page de 31 chars → rechazado', errOf(withField('page', 'a'.repeat(31))) === 'page');
  check('FB1 page vacía → rechazado', errOf(withField('page', '')) === 'page');
  check('FB1 captchaToken vacío → rechazado', errOf(withField('captchaToken', '')) === 'captchaToken');
  check('FB1 captchaToken de 2049 → rechazado', errOf(withField('captchaToken', 'x'.repeat(2049))) === 'captchaToken');
  check('FB1 captchaToken de 2048 → ok', ok(withField('captchaToken', 'x'.repeat(2048))));
  check('FB1 hp no-string → rechazado', errOf(withField('hp', 0)) === 'hp');
  check('FB1 elapsedMs negativo / NaN / string → rechazado',
    errOf(withField('elapsedMs', -1)) === 'elapsedMs'
    && errOf(withField('elapsedMs', NaN)) === 'elapsedMs'
    && errOf(withField('elapsedMs', '5000')) === 'elapsedMs');
  {
    const r = validatePayload({ ...VALID, user_id: 'aaaa-bbbb', extra: 1 });
    check('FB1 campos desconocidos (user_id) ignorados: no llegan a data',
      r.ok && !('user_id' in r.data) && !('extra' in r.data));
  }

  /* ===== isTrap ===== */
  const data = (over) => validatePayload({ ...VALID, ...over }).data;
  check('FB2 hp relleno → trampa', isTrap(data({ hp: 'http://spam' })) === true);
  check('FB2 elapsedMs 2999 → trampa', isTrap(data({ elapsedMs: 2999 })) === true);
  check('FB2 elapsedMs 3000 → no trampa', isTrap(data({ elapsedMs: 3000 })) === false);
  check('FB2 envío humano normal → no trampa', isTrap(data({})) === false);

  /* ===== rateDecision ===== */
  const zero = { ipLast10m: 0, ipLast24h: 0, userLast10m: 0, globalLastHour: 0 };
  const rd = (over) => rateDecision({ ...zero, ...over });
  check('FB3 constantes: 1/10min IP, 10/24h IP, 1/10min usuario, 200/h global',
    L.LIMIT_IP_10M === 1 && L.LIMIT_IP_24H === 10 && L.LIMIT_USER_10M === 1 && L.LIMIT_GLOBAL_1H === 200);
  check('FB3 todo a cero → allow', rd({}).allow === true);
  check('FB3 usuario anónimo (userLast10m null) → allow', rd({ userLast10m: null }).allow === true);
  {
    const r = rd({ ipLast10m: 1, ipLast24h: 1 });
    check('FB3 1 envío de la IP en 10 min → 429 / 600s', !r.allow && r.status === 429 && r.retryAfterSec === 600);
  }
  {
    const r = rd({ ipLast24h: 9 });
    check('FB3 9 envíos de la IP en 24h → allow', r.allow === true);
  }
  {
    const r = rd({ ipLast24h: 10 });
    check('FB3 10 envíos de la IP en 24h → 429 / 3600s', !r.allow && r.status === 429 && r.retryAfterSec === 3600);
  }
  {
    const r = rd({ ipLast10m: 1, ipLast24h: 10 });
    check('FB3 límite diario y de 10 min a la vez → gana la espera larga (3600s)', r.status === 429 && r.retryAfterSec === 3600);
  }
  {
    const r = rd({ userLast10m: 1 });
    check('FB3 1 envío del usuario en 10 min → 429 / 600s', !r.allow && r.status === 429 && r.retryAfterSec === 600);
  }
  check('FB3 199 globales en la hora → allow', rd({ globalLastHour: 199 }).allow === true);
  {
    const r = rd({ globalLastHour: 200 });
    check('FB3 200 globales en la hora → 503', !r.allow && r.status === 503);
  }
  {
    const r = rd({ globalLastHour: 500, ipLast10m: 3, ipLast24h: 20, userLast10m: 2 });
    check('FB3 cortacircuitos tiene prioridad sobre todos los 429 → 503', !r.allow && r.status === 503);
  }

  /* ===== turnstileOk ===== */
  const HOSTS = ['mycampusistqb.vercel.app'];
  const good = { success: true, hostname: 'mycampusistqb.vercel.app', action: 'feedback' };
  check('FB4 siteverify correcto → ok', turnstileOk(good, 'feedback', HOSTS) === true);
  check('FB4 success false → rechazado', turnstileOk({ ...good, success: false }, 'feedback', HOSTS) === false);
  check('FB4 hostname ajeno → rechazado', turnstileOk({ ...good, hostname: 'evil.example' }, 'feedback', HOSTS) === false);
  check('FB4 action ajena (token del login) → rechazado', turnstileOk({ ...good, action: 'login' }, 'feedback', HOSTS) === false);
  check('FB4 resultado null / success "true" string → rechazado',
    turnstileOk(null, 'feedback', HOSTS) === false
    && turnstileOk({ ...good, success: 'true' }, 'feedback', HOSTS) === false);

  /* ===== corsHeaders ===== */
  const ORIGINS = ['https://mycampusistqb.vercel.app', 'http://localhost:8000'];
  {
    const h = corsHeaders('https://mycampusistqb.vercel.app', ORIGINS);
    check('FB5 origen permitido → Allow-Origin reflejado',
      h['Access-Control-Allow-Origin'] === 'https://mycampusistqb.vercel.app');
    check('FB5 cabeceras permiten authorization/apikey/content-type y POST',
      /authorization/.test(h['Access-Control-Allow-Headers']) && /apikey/.test(h['Access-Control-Allow-Headers'])
      && /content-type/.test(h['Access-Control-Allow-Headers']) && /POST/.test(h['Access-Control-Allow-Methods'])
      && h['Vary'] === 'Origin');
  }
  check('FB5 localhost:8000 permitido', corsHeaders('http://localhost:8000', ORIGINS)['Access-Control-Allow-Origin'] === 'http://localhost:8000');
  check('FB5 origen ajeno → sin Allow-Origin',
    !('Access-Control-Allow-Origin' in corsHeaders('https://evil.example', ORIGINS)));
  check('FB5 sin origen (null) → sin Allow-Origin',
    !('Access-Control-Allow-Origin' in corsHeaders(null, ORIGINS)));
  check('FB5 nunca comodín *', Object.values(corsHeaders('https://evil.example', ORIGINS)).every(v => v !== '*'));

  console.log(failures ? `\n❌ ${failures} chequeo(s) fallando.` : '\n✅ Todos los chequeos de submit-feedback pasan.');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('❌ El gate reventó:', e); process.exit(1); });
