# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this
repository. It is the **single official project document** — there is no `AGENTS.md` (it was
folded into this file on 2026-07-22). Detailed specs/plans/audits still live under `docs/`
(`docs/superpowers/specs/`, `docs/superpowers/plans/`, `docs/audit-*.md`,
`docs/content-audit-report.md`) and are pointed to from the relevant sections below.

## Project Overview

MyCampus ISTQB is a browser-based study platform for the ISTQB Certified Tester Foundation
Level (CTFL) v4.0 certification. It is a **vanilla JavaScript SPA** — no framework, no build
system, no package manager.

Live in production at **https://mycampusistqb.vercel.app** (soft launch 2026-07-20).

### Repository

- **GitHub:** https://github.com/jraversbcn21/MyCampusISTQB_26 — **public**, default branch
  `master`.
- **`LICENSE`: MIT, copyright Sid Maier (2026-08-05)** — added after the repo link was shared on
  Reddit and a commenter asked about reuse terms; before this the repo was public but had no
  explicit license (default all-rights-reserved).
- **No PR review workflow** — work happens as direct commits to `master` (the repo's actual
  practice; tracked here so an agent doesn't assume a branch/PR process that isn't there). Since
  2026-08-16 a minimal CI exists: `.github/workflows/gates.yml` runs the fast Node gates
  (questions/content/runtime/contrast, plus feedback-fn since 2026-12-05: 5 in total) on every push — a safety net for clones without the
  pre-commit hook, NOT a deploy pipeline (deploys stay manual via Vercel CLI, push ≠ deploy).
  `validate-responsive.js` is deliberately not in CI (Playwright, manual pre-release step).
- **Git history was rewritten on 2026-07-02** (`git filter-repo` + force-push) to purge the
  `ISTQB 2026/` folder — copyrighted third-party PDFs (official syllabus, sample exam, reference
  book) accidentally tracked since the repo's initial commit. **Every commit hash in the repo
  changed as a result.** Any SHA cited in this doc from before that date is illustrative only —
  to find the real current hash for a milestone, use `git log --oneline --grep="<message>"`
  rather than trusting a literal SHA.
- **The 2026-07-02 purge was INCOMPLETE, discovered 2026-08-15.** A closing audit found the three
  largest PDFs still present as **unreachable blobs** in the local `.git` (7.4 MB of 15 MB), held
  alive by the orphaned pre-rewrite commit `ac572a66`. Worse, **GitHub was still serving them by
  SHA to unauthenticated requests** on this public repo
  (`GET /repos/.../git/blobs/<sha>` → 200 with the full file). The local side is fixed
  (`git reflog expire --expire-unreachable=now --all` + `git gc --prune=now`; `.git` 15 MB → 1.1 MB,
  0 dangling, verified). A force-push and a local `gc` cannot purge server-side unreachable
  objects — only GitHub Support can. **The Support ticket was SENT on 2026-08-16** (Repositories →
  repository functions/Data). **RESOLVED — verified 2026-11-16:** `bash scripts/verify-prod.sh`
  reports all three blobs as purged (`GET .../git/blobs/<sha>` → 404). Full write-up:
  `docs/2026-08-15-github-unreachable-pdf-blobs.md` (never contains the SHAs — they are
  recomputed with `git hash-object`).
- **Lesson for any future audit: a clean `git status` and `local == origin/master` prove nothing
  about a history purge.** The two checks that actually work are
  `git cat-file --batch-all-objects --batch-check='%(objecttype) %(objectsize)' | awk '$1=="blob" && $2>1000000'`
  (large blobs anywhere in the object DB, reachable or not) and curling the blob SHA against the
  host's API. Neither was run in 2026-07-02.

## Running the Project

Open `index.html` directly in a browser, or serve it with any static file server:

```bash
python -m http.server 8000
# then open http://localhost:8000
```

There is no build step. No `npm install`, no compilation.

## Production Deployment (Vercel, 2026-07-20)

Live at **https://mycampusistqb.vercel.app** — Vercel project `mycampusistqb` under the account
`jorgeborn3-3085` (Vercel CLI login), deployed from the local working copy with the Vercel CLI.

- **Deploys are manual, CLI-driven:** `vercel deploy --prod --yes` from the repo root. There is
  **no Git integration** — pushing to GitHub does *not* deploy anything. After any change that
  should reach users, deploy explicitly, and only from a clean, committed tree so production
  matches a commit.
- **`.vercelignore` is load-bearing — never remove the `ISTQB 2026/` line.** The Vercel CLI does
  **not** respect `.gitignore` when uploading. The very first production deploy (2026-07-20)
  publicly exposed the copyrighted PDFs in the local-only `ISTQB 2026/` folder (verified: a direct
  file URL returned 200). Fixed the same hour by adding `.vercelignore` (which also excludes
  `docs/`, `scripts/`, `.githooks/`, `.claude/`, `CLAUDE.md` and, since 2026-12-05, `supabase/`
  (SQL and Edge Function source, deployed to Supabase, never to Vercel) — nothing the browser needs),
  redeploying, and **deleting the exposed deployment** (`vercel rm <deployment-url>`; verified 404
  afterward on both the production alias and the removed deployment's own URL).
- **`privacy.html` declares Vercel** as the hosting processor (ES/EN, section 4) — hosting is a
  third-party service, so the same-commit policy rule (see Privacy Policy below) applies.
- **`vercel.json` (2026-11-16) sets the security headers** on every route: a CSP plus
  `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`. **Load-bearing for any
  new third party:** the CSP allowlists exact origins — Cloudflare Turnstile
  (`challenges.cloudflare.com`, script-src + frame-src), supabase-js and Sentry by their **pinned
  version path** (`.../supabase-js@2.110.0/`, `.../10.63.0/`), Google Fonts, the project's Supabase
  host (https + wss) and the Sentry ingest host. **Bumping a CDN version, adding a CDN/font/API or
  changing Supabase project means updating the CSP in the same commit** (and `privacy.html` if it is
  a new processor), or production silently blocks it. `'unsafe-inline'` in `script-src` is forced
  by the inline `onclick` handlers — removing it would mean migrating them all to listeners.
  Verify a CSP change in real Chromium before deploying (pattern: serve the repo with the
  `vercel.json` headers applied, load landing + bypassed app + `privacy.html`, listen for
  `securitypolicyviolation`; negative-test by dropping one origin).
- **Supabase URL configuration (dashboard task, not code):** `auth.js` builds `redirectTo` from
  `window.location.origin`, so the code needs no per-domain change. Supabase → Authentication →
  URL Configuration is set to the production domain: **Site URL** = `https://mycampusistqb.vercel.app`
  and the same URL as the single **Redirect URLs** allowlist entry. Verified end-to-end on the
  live URL (signup, Brevo confirmation email, login). Two known follow-ups, suggested but not
  applied: `http://localhost:8000` is no longer allowlisted (add it back to Redirect URLs if login
  needs testing in local dev — until then local OAuth bounces to production); the allowlist entry
  could be widened to `https://mycampusistqb.vercel.app/**` for robustness (not critical — the
  Site URL fallback lands on the same domain anyway).
- The project is linked via the `.vercel/` folder (gitignored, per-clone). Re-link on a fresh
  clone with `vercel link --yes --project mycampusistqb`. The CLI also drops a `.env.local` with a
  `VERCEL_OIDC_TOKEN` (gitignored, harmless, not used by the app).

### Corporate-network TLS interception (Inditex) — deploy workaround

On the Inditex corporate network the CLI dies with `TypeError: fetch failed` /
`SELF_SIGNED_CERT_IN_CHAIN` — a TLS-interception issue, not a Vercel/project problem. The network
runs an SSL-inspecting proxy: `api.vercel.com` arrives signed by `CN=Inditex SSL Proxy RSA 2025`
instead of its real CA. Browsers accept it (Windows trusts the corporate root via group policy)
but **Node.js ships its own CA list and ignores the Windows certificate store**, so every Node
tool (Vercel CLI, npm) fails. Symptom that identifies it: DNS resolves fine, but `curl` fails
instantly with exit 35 (~0.15s, not a timeout). The VPN doesn't *block* the deploy — it just
routes you through this same inspecting proxy, so the CA workaround is required whenever you're
on the corporate path.

**Fix — point Node at the Windows trust store, never disable TLS verification:**

```powershell
# One-off (current shell):
$env:NODE_EXTRA_CA_CERTS="C:\Users\<user>\.certs\corporate-ca.pem"; vercel deploy --prod --yes
# Persistent (new shells only):
setx NODE_EXTRA_CA_CERTS "C:\Users\<user>\.certs\corporate-ca.pem"
```

Generate the bundle by exporting the Windows root store to PEM (≈105 certs on Jorge's machine,
including `Inditex Corporate Root CA v3`):

```powershell
$certs = Get-ChildItem Cert:\LocalMachine\Root, Cert:\LocalMachine\CA, Cert:\CurrentUser\Root |
         Sort-Object Thumbprint -Unique
$sb = New-Object System.Text.StringBuilder
foreach ($c in $certs) {
  [void]$sb.AppendLine("-----BEGIN CERTIFICATE-----")
  [void]$sb.AppendLine([Convert]::ToBase64String($c.RawData,'InsertLineBreaks'))
  [void]$sb.AppendLine("-----END CERTIFICATE-----")
}
[IO.File]::WriteAllText("$env:USERPROFILE\.certs\corporate-ca.pem", $sb.ToString())
```

`NODE_EXTRA_CA_CERTS` **adds** to Node's trust list — it keeps full certificate validation. Do
**not** reach for `NODE_TLS_REJECT_UNAUTHORIZED=0`: that turns verification off entirely and would
ship deploy credentials over an unverified channel. Keep the `.pem` outside the repo (never
commit/deploy it). The 2026-07-20 launch deploy worked because it ran from a different network;
the 2026-07-22 deploy worked over the VPN with this CA bundle.

**`curl` against production from this network (2026-08-07):** the same proxy makes plain `curl`
die with exit 35, and `--cacert <bundle>` alone still fails — Windows curl uses schannel, which
then errors with "the revocation status is unknown" (exit 60) because the revocation check can't
traverse the proxy. Working combination, still fully verifying the certificate:

```bash
curl --ssl-revoke-best-effort --cacert "$USERPROFILE/.certs/corporate-ca.pem" <url>
```

(`--ssl-revoke-best-effort` only tolerates an unreachable revocation server; it does not disable
verification.) Used to verify deployed CSS and the `ISTQB 2026/`/`.superpowers/` 404s directly
from the corporate network.

### Windows shell traps on this workstation (2026-08-16 session audit)

Recurring, verified failure modes from real sessions — agents and subagents must avoid them:

- **`/tmp` does not exist for Git Bash here** — paths like `/tmp/x.txt` or `/out.txt` resolve to
  the C: drive root and die with `Permission denied`/`ENOENT`. Write ALL temporary files to the
  session scratchpad directory, never `/tmp` or drive-root paths.
- **Inline `node -e` with quotes/regex breaks systematically on Windows** (quoting mangles into
  `SyntaxError`/`ERR_INVALID_ARG_TYPE`). Write the snippet as a `.js` file in the scratchpad and
  run `node <file>` instead — this is the pattern that always ends up working anyway.
- **Windows backslash paths get eaten by bash** (`C:repositorioMyCampus...`) — use forward
  slashes in Bash-tool commands, and absolute paths for git (subagent cwd is often NOT the repo,
  producing `fatal: not a git repository`).
- **Never `git add` sdd/review artifacts** (`.superpowers/`, `review-package`, `sdd-workspace`,
  `review-fixes-report.md`) — they are gitignored and the add fails; they are workflow scratch,
  not repo content.
- **PDF tooling:** `pdftoppm` is NOT installed; PyMuPDF (Python) IS — read/render PDFs via Python
  + PyMuPDF when the Read tool's page mode isn't enough.
- **The `vercel` command is broken in the active Node (2026-11-16).** Under the active nvm
  version (v22.13.1) it fails with `error: CommandNotFound`: the shim survives but the package is
  gone. The CLI is still installed under nvm **v22.23.1**. Prepend that folder to `PATH`
  (`.../nvm/installs/v22.23.1`) and check `vercel whoami` → `jorgeborn3-3085` before
  `vercel deploy --prod --yes`. Don't `npm i -g` blindly on top.
- **Playwright IS available globally** (`require` falls back to `%APPDATA%\npm\node_modules`).
  Real-Chromium checks against production or a local server with the `vercel.json` headers
  applied are cheap: write the script in the scratchpad.

## Architecture

### Script Load Order (Critical)

The Sentry CDN bundle loads in `<head>`, before supabase-js, so `window.Sentry` is defined as
early as possible. **Loading the bundle only defines the global — it does not yet capture
anything.** Capture starts once `Monitoring.init()` runs, when `js/monitoring.js` executes in
`<body>` after `config.js`. That leaves a real gap: a synchronous top-level error thrown by the
`<head>` supabase-js `<script>` itself, before `Monitoring.init()` has run, is not captured.
Known and accepted (closing it would mean moving `config.js`/`monitoring.js` into `<head>` ahead
of supabase-js) — don't describe Sentry as covering the whole page lifecycle without this caveat.
The rest load near the end of `<body>`. **Since 2026-11-16 every `<script src>` carries `defer`**
(audit P1; 13 then, **14 since 2026-12-05** with `feedback.js`): they download in parallel with
parsing, no longer block the landing's first render, and
still **execute in document order** (head ones first) before `DOMContentLoaded`, which is what fires
`Auth.init()`. Never switch any of them to `async` (breaks the order). Gate: `N30 P1` (all of them
deferred, counted as `ORDER.length + 2` — the harness `ORDER` plus the two `<head>` CDN scripts —
and local order == harness `ORDER`; adding a script means adding it to `ORDER`, nothing else).

```
sentry-cdn (in <head>) → config.js → monitoring.js → i18n.js → content.js → questions.js → gamification.js → app.js → onboarding.js → avatar.js → sync.js → feedback.js → auth.js
```

`feedback.js` sits before `auth.js` because `Auth.init()` calls `Feedback.init()`. `Feedback` is
**not** in `_onAuthSuccess`'s required-globals list: if it fails to load, the app works without the
button.

**Do not reorder these.** Earlier modules are dependencies of later ones. In practice reordering
the current scripts wouldn't break anything today (no top-level cross-dependencies) — the real
risk is one failing to load entirely (blocked, 404). `Auth._onAuthSuccess()` guards against that:
it checks that `App`/`i18n`/`CHAPTERS`/`QUESTIONS`/`Gamification`/`AvatarSelector`/`Onboarding`/
`Sync` are actually defined and shows a clear message instead of letting `App.init()` crash with
an uncaught `ReferenceError` mid-render; a missing/failed `config.js` is covered separately by the
top-level guard in `auth.js` (same `_showLoadFailure()` path as a failed CDN load). Don't treat
those guards as permission to reorder — a future change could introduce a real top-level dependency.

### Module Pattern

Every module is a **global singleton object** — a plain object with an `init()` method and private
helpers prefixed with `_`. Modules communicate through the global `App` object. Naming is
inconsistent (note `i18n` is lowercase, not `I18n`).

| Global | File | Responsibility |
|--------|------|----------------|
| `App` | `js/app.js` | Main controller: state, navigation, view rendering. Also holds `_expandedChapters` (Set), `_currentCard` (TTS), `currentLesson` |
| `Auth` | `js/auth.js` | Supabase auth (email + Google OAuth), session handling. Entry point on `DOMContentLoaded` |
| `Monitoring` | `js/monitoring.js` | Sentry error monitoring; no-op if the Sentry CDN/DSN is missing |
| `Sync` | `js/sync.js` | Debounced cloud save/load to Supabase `user_progress` (4s debounce) |
| `Gamification` | `js/gamification.js` | XP, levels (7 tiers), achievement badges |
| `i18n` | `js/i18n.js` | Spanish/English translations; all UI strings go through this |
| `AvatarSelector` | `js/avatar.js` | Tester-personality avatar picker |
| `Onboarding` | `js/onboarding.js` | First-run guided tour |
| `Feedback` | `js/feedback.js` | Floating feedback button + modal (landing and app), posts to the `submit-feedback` Edge Function. Started by `Auth.init()` (see the feedback section at the end) |
| *(data)* | `js/content.js` | Curriculum chapters, lessons, glossary |
| *(data)* | `js/questions.js` | Exam question bank (120 questions) |

### Entry Point

`Auth.init()` is called on `DOMContentLoaded`. On successful auth it calls `App.init()`.

### State & Data Flow

```
User Action → App.* method → mutate App.state → App.saveState()
                                                   ├─→ localStorage (immediate)
                                                   └─→ Sync.saveState() (4s debounce → Supabase)
```

`App.state` is the single source of truth. All views read from it directly.

**Conflict resolution (since the 2026-07-04 second pass):** every `Sync.saveState()` stamps
`state._updatedAt`; `Sync.loadState()` compares that stamp between the localStorage copy and the
cloud copy and **the newer one wins** (unstamped copies count as older than any stamped one; ties
go to the cloud, preserving multi-device behavior). A `visibilitychange→hidden` listener in
`sync.js` flushes a pending debounced save via a keepalive REST call so closing the tab inside the
4s debounce doesn't leave the cloud stale.

**Freshness-decision hazard (2026-07-22 fix) — read before touching sync/auth reconciliation.**
The "newer local wins" rule is only safe if the local timestamp it trusts reflects *real user
progress*. It does not, by default, at fresh login: `App.init()` calls `updateStreakAndDate()`
(`app.js:1564`), which for a default/empty state (`lastStudyDate === null`) calls `saveState()`,
stamping `App.state._updatedAt` fresh **and** writing that empty state to localStorage — all
synchronously, before the background cloud reconciliation runs. See the next section.

### Persistence — cloud progress loss on re-login (2026-07-22)

Bug reported on real use: a user with progress does **Inspector → Application → Storage → Clear
site data**, logs back in, and their progress **does not come back** — and the Supabase copy is
**destroyed**. Spec: `docs/superpowers/specs/2026-07-22-cloud-progress-loss-on-reauth-fix-design.md`.
Executed directly with TDD (no subagents); a manual export/import backup was deliberately deferred
as a separate follow-up.

**Root cause.** With `App._initialized === false` (`auth.js:_onAuthSuccess`):
1. `App.loadState()` over an empty localStorage returns the default initial state **without
   `_updatedAt`**.
2. `App.init(emptyState)` runs synchronously; at `app.js:1564` `updateStreakAndDate()` enters its
   branch (`lastStudyDate === null`) and calls `saveState()`.
3. `Sync.saveState` stamps the empty state with `_updatedAt = Date.now()` (fresh) and writes it to
   localStorage.
4. The background `Sync.loadState()` **re-reads** that freshly-stamped empty state
   (`localTs = now`), sees it as newer than the real cloud (`cloudTs` older) → `_push` uploads the
   empty state over the cloud.

It manifested through **three doors**: (a) `loadState`'s internal re-push; (b) the 4s-debounce push
from init's `saveState` (wins the race on slow networks, before `loadState`'s `SELECT`); (c)
`_onAuthSuccess`'s `.finally`, whose guard `cloudState._updatedAt >= App.state._updatedAt` was also
fooled by the fresh stamp (cloud looked "older" than the empty state) → it didn't apply the cloud
and re-dumped the empty `App.state`.

**Fix in three layers (all load-bearing — do not collapse to one):**
- **Layer 1 — `Sync.loadState(userId, localTsOverride)`:** the freshness decision uses the local
  timestamp captured **before** `App.init` can write, not a re-read of the already-mutated
  localStorage. `auth.js` captures `preInitLocalTs` before `App.init` (a *number*, not the object
  reference — `init` mutates the object) and passes it (0 on a clean boot → the cloud wins). Without
  the override the behavior is identical to before (no other caller breaks).
- **Layer 2 — gate `Sync._reconciled`** (initial `false`): `saveState` always stamps and writes
  localStorage, but only schedules the cloud push when `_reconciled === true`; `flushNow` and the
  `visibilitychange` listener respect it too. `auth.js` sets `_reconciled = false` before
  reconciling (both branches) and `= true` in the `.finally` (runs on error too → never leaves the
  push blocked forever), then does `App.saveState()` to flush the reconciled state. **The internal
  `_push` inside `loadState` is NOT gated** — it *is* the reconciliation; the gate lives only on
  App-originated pushes (init streak, in-window changes).
- **Layer 3 — `Auth._shouldApplyCloud(cloudState, hadLocalBase, appStateTs, postInitTs)`** (pure,
  testable — the harness can't run `App.init`): replaces the `.then` guard. No `cloudState` → don't
  apply (new user). `hadLocalBase === false` (clean boot, `preInitLocalTs === 0`) → **always** apply
  the cloud (any in-window action was taken on an incomplete empty state). Real local base → apply
  unless the user made a genuine in-window change (`appStateTs > postInitTs`, with `postInitTs`
  captured just after `App.init`).

**Why the app must be online for the problem scenario:** "Clear site data" also wipes the session;
there is no offline login (Supabase is required to authenticate), so an empty boot after clear is
always online with `preInitLocalTs === 0` → the cloud wins. No clear+offline combination can produce
an authenticated empty session.

**Editing constraints an agent must know:**
- Do **not** re-read localStorage or `App.state` for the freshness decision during background
  reconciliation — always use the pre-init stamp captured in `auth.js` before `App.init`. Any new
  automatic `saveState()` inside `App.init` reintroduces the contamination — it must sit behind the
  `_reconciled` gate.
- The `_reconciled` gate lives in `saveState`/`flushNow`/`visibilitychange`, **never inside
  `_push`** (that would break `loadState`'s legitimate re-push).
- Regression gate: the **`N22`** family in `scripts/verify-runtime.js` (bug repro via
  `Sync.loadState('u1', 0)` with a populated cloud → empty not uploaded, cloud wins; push gate:
  `_reconciled=false` schedules no timer/keepalive, `=true` does; `_shouldApplyCloud` in its 4 cases
  incl. the no-local-base boot the old guard failed; plus static wiring checks). The existing `N2`
  check now sets `Sync._reconciled = true` because it tests the already-reconciled flush. `N1`
  (multi-device) is intact.

## Export/import de progreso (2026-08-16)

Follow-up deliberadamente diferido del fix de persistencia del 2026-07-22 (arriba): backup manual
como red de seguridad complementaria a la reconciliación automática, no un sustituto. Spec:
`docs/superpowers/specs/2026-08-16-progress-export-import-design.md`.

- Card "Copia de seguridad" al final de la vista Progreso. **Export** (`App.exportProgress`) es
  nativo: `_buildBackup()` envuelve el estado en `{app: 'mycampus-istqb', version: 1, exportedAt,
  state}` y lo descarga vía `Blob` + `<a download>` como `mycampus-backup-YYYY-MM-DD.json`. El
  marcador `app`/`version` es lo que permite rechazar JSONs ajenos en el import.
- **Import (`App.importProgress`) es reemplazo total**, no fusión, tras `confirm()`. Validación
  estructural mínima antes de aceptar: marcador `app`/`version` correcto, `state.xp` numérico,
  `state.completedLessons`/`state.examHistory`/`state.activityLog` arrays. Cualquier fallo (JSON
  roto, marcador ajeno, `version` distinta, `state` malformado, `confirm()` cancelado, o un
  `FileReader` que no puede leer el fichero — `reader.onerror`) deja el estado intacto — nunca un
  reemplazo parcial. `URL.revokeObjectURL` en `exportProgress` se difiere con `setTimeout(…, 0)`
  (revocar en el mismo tick puede cancelar la descarga en WebKit).
- **Lo crítico: no se tocó `sync.js`.** Tras el reemplazo, `saveState()` estampa `_updatedAt`
  fresco como cualquier cambio normal, así que el estado importado gana en toda la maquinaria de
  sync existente (freshness stamps, `_reconciled`, etc. — ver sección de arriba) sin mecanismo
  nuevo. Sin migración en el import: los guards en punto de uso ya existentes
  (`_rankingEnsureState` y equivalentes) cubren backups antiguos, misma lección de siempre.
- **Ventana de reconciliación de login (hallazgo del review final, cerrado el mismo día):** un
  import ejecutado durante la reconciliación de un login (arranque limpio, `hadLocalBase===false`)
  podía ser pisado por la copia de la nube en el `.then` de `Auth._onAuthSuccess`. `_applyBackup`
  marca `Auth._importedInWindow = true` justo después de `saveState()`;
  `Auth._shouldApplyCloud` la comprueba como primera condición (antes de cualquier regla N22) y
  devuelve `false` si está marcada — un import explícito del usuario gana siempre.
- **Lección de seguridad de este mismo fix:** el import amplía la frontera de confianza de
  `App.state` de "la propia fila del usuario en Supabase" a "cualquier fichero que le hayan
  pasado" — un backup ajeno puede traer `streak`/`examsCompleted`/`xp` con markup. Esos tres
  campos numéricos se interpolaban crudos en `progressStatsBig` y en el toast de racha; ahora
  pasan por `escapeHtml()` como el resto de campos de `App.state` (regla ya vigente desde
  2026-07-04, cerrada aquí para los campos numéricos que antes se asumían "seguros por ser
  números").
- Arnés: el `confirm()` de `loadApp()` en `verify-runtime.js` ahora es inyectable
  (`opts.confirm`), retrocompatible (sin `opts.confirm` se comporta como antes).
- Gate: familia **N29** (i18n `bk_*`, markup/CSS anclados a regla real, reemplazo+sello de
  frescura, los 7 casos inválidos, cancelación, XSS vía `escapeHtml` en el render post-import
  incl. los campos numéricos, la marca `_importedInWindow` y su efecto en `_shouldApplyCloud`).

### i18n

- `i18n.t(key)` in JS code
- `data-i18n="key"` — text content in HTML
- `data-i18n-placeholder="key"` — input placeholders
- `data-i18n-title="key"` — `title` tooltips
- `data-i18n-aria="key"` — `aria-label` (added 2026-07-14; a fourth block in `i18n.apply()` doing
  `el.setAttribute('aria-label', this.t(key))`, so it re-applies on language switch like the others)
- Default language is Spanish (`i18n.lang = 'es'`) — but since the 2026-07-25 landing,
  **first visit with no saved preference follows `navigator.language`** (non-`es*` browser →
  EN); a saved preference always wins. `privacy.html` replicates the same fallback inline.
- Translations live in `TRANSLATIONS` in `js/i18n.js` — **290 keys**, all ES/EN paired, enforced by
  `scripts/verify-runtime.js` (parity, no used-but-undefined keys, no known hardcoded-language
  residues). The count grew over time: 160 after the 2026-07-04 remediation → 165 (2026-07-08 global
  search `gs_*`) → 170 (2026-07-14 a11y `data-i18n-aria` keys + `goto_question_aria`) → 174/175
  (2026-07-15 round-2 mobile-search/combobox + `achievement_toast_prefix` + `bmc_label`) → 177/178
  (2026-07-21 `lesson_next`/`lesson_finish_chapter`/`lesson_next_locked_toast`) → 196 (2026-07-25
  celebración de módulo/diploma) → 231 (2026-07-25 landing pública, claves `lp_*` + the public-landing
  section further below) → 250 (2026-08-06 ranking global por XP, `nav_ranking` + claves `rk_*` — see
  the Ranking section further below) → 258 (2026-08-16 backup, claves `bk_*`) → 264 (2026-11-16
  auditoría, `pw_reset_*` + `auth_err_same_password`) → 268 (2026-11-16 Turnstile, `auth_captcha_*`
  + `auth_err_captcha`/`auth_err_weak_password`) → 269 (2026-12-04 Navidad, `lp_xmas_note`) → 290 (2026-12-05 botón de feedback, 21 claves `fb_*`).
- `i18n.restore()` reads the saved language from localStorage (falling back to
  `navigator.language` on first visit, see above) and applies it; `i18n.setLang(lang)`
  sets + persists + applies. `Auth.init()` calls `restore()` before the login screen ever paints
  (the auth screen renders outside `App`, so it can't wait for `App.init()`'s own restore) — the
  auth screen has its own `#authBtnES`/`#authBtnEN` switcher for exactly this reason.
  `App.setLang()` delegates to `i18n.setLang()` rather than duplicating persist logic.
- **Covers the whole app since 2026-07-04**, including `onboarding.js`, `avatar.js`, and the auth
  screen — before that pass those three were 100% hardcoded Spanish. Any hardcoded Spanish/English
  string in those files (or a new `i18n.lang === 'es' ? … : …` ternary anywhere) is new drift, not a
  pre-existing gap.

### Key Modules

See the Module Pattern table above. `js/content.js`/`js/questions.js` are pure data (schemas under
"Data Schemas" below).

### Views

All views are HTML sections in `index.html` toggled via the `.view.active` class (`css/styles.css`
does `.view { display: none } / .view.active { display: block }` — nothing sets inline `display` on
views). Navigation is `App.navigate(viewName)`. Valid names: `dashboard`, `curriculum`, `lesson`,
`flashcards`, `simulator`, `glossary`, `progress`, `achievements`.

### Flashcard TTS

Each flashcard has a mute/unmute button on both question and answer sides, positioned bottom-right
via CSS. Uses the native **Web Speech API** (SpeechSynthesis) — no external libraries.
- `App._handleTTS(side, e)` — toggles speech; calls `e.stopPropagation()` to prevent card flip.
- `App._setVoice(utterance, voices, langCode)` — female voice matching active language, with
  fallbacks (female match → any language match → system default).
- `App.renderFlashcard()` stores card text in `this._currentCard` and renders TTS buttons via
  `innerHTML`; `App.flipFlashcard()` cancels speech and resets all TTS buttons.
- CSS: `.fc-tts-btn` (absolute, bottom-right), `.fc-tts-playing` (green pulse via `@keyframes
  fc-tts-pulse`).

### Flashcard Carousel Animation (2026-07-07)

Clicking prev/next (`#fcPrev`/`#fcNext`) slides the current card out and the next in from the
opposite side, instead of an instant content swap. Design/plan under `docs/superpowers/` for
`2026-07-07-flashcard-carousel-animation`.
- **Direction:** next (→) slides current card out left, new card in from the right; prev (←) is the
  mirror. 50px distance, 250ms per phase (out, then in) — `App._slideFlashcard(direction, advance)`,
  driven entirely by inline styles (`transform`/`opacity`/`transition`) on `#flashcard`, not CSS
  classes.
- **Sequencing is `setTimeout`-based, not `transitionend`-based** — a deliberate deviation to match
  every other timed-UI call in `js/app.js` and to stay testable against the mocked DOM in
  `verify-runtime.js`. On-screen behavior is identical either way. (This `setTimeout`-only property
  is also what makes the reduced-motion blunt block safe — see UI/UX below.)
- **Independent of the 3D flip:** the slide transforms the outer `#flashcard`; the flip
  (`.flashcard-inner.flipped`, `App.flipFlashcard()`) transforms the inner element. Two distinct
  elements — don't conflate them (this matters again for the mobile grid-stack flip below).
- **Reentrancy guard:** `App._fcAnimating` blocks overlapping animations from rapid clicks; reset to
  `false` in `initFlashcards()` on every view entry.
- `shuffleFlashcards()` and the deck `<select>` deliberately do **not** animate (session reset, not
  sequential navigation). A retiming bug was fixed during planning: `rateFlashcard()`'s "deck
  completed" boundary check moved into a `nextFlashcard(onAdvanced)` callback so it fires after the
  index actually moves (it used to rely on synchronous increment).
- Gate: the `N10` checks in `scripts/verify-runtime.js` (17 today — direction, guard reentrancy,
  both deck boundaries, the `rateFlashcard` retiming).

### Curriculum Expanded State

Chapters stay expanded when navigating to a lesson and back via `App._expandedChapters` (a `Set` of
chapter indices). `toggleChapter(i)` adds/removes; `navigateToLesson()` adds the chapter before
rendering; `renderCurriculum()` restores the `open` class after HTML rebuild (and emits
`aria-expanded` from the Set — `toggleChapter` syncs it manually since it only toggles the class,
it does NOT re-render).

### View Persistence

Saves the current view to the localStorage key `mycampus_current_view`, restores on init.
`_saveCurrentView(view)` serializes view name + lesson data + expanded chapters to JSON;
`_restoreSavedView()` reads/parses (returns `null` on error/missing); `App.init()` restores the
lesson with topic or falls back to `'dashboard'`. `navigateToLesson()` sets
`this.currentView = 'lesson'` (critical for post-sync re-navigation). `auth.js`'s
`_onAuthSuccess()` navigates to `App.currentView || 'dashboard'` (both branches) instead of a
hardcoded `'dashboard'`.

Desde 2026-07-26 la vista guardada se **descarta al quedarse sin sesión**
(`Auth._clearSavedView()` en la rama `SIGNED_OUT` y en el boot sin sesión — nunca en
`_showAuthScreen`, que también se muestra en la ruta de fallo de CDN sin saber si hay
sesión): todo login/registro aterriza siempre en el dashboard. La restauración de vista
queda solo para recargas CON sesión activa (F5 a mitad de lección). Gate: familia `N25`.

### Privacy Policy

`privacy.html` is a standalone bilingual (ES/EN) static page — deliberately self-contained (own
inline CSS/JS, no `styles.css`, no app modules) so it renders even if the app itself breaks. It
reuses the `mycampus_lang`/`mycampus_theme` localStorage keys for a coherent language/theme, and is
linked from the auth screen and sidebar footer via the `privacy_link` i18n key. **Its statements
about data handling (providers, storage region, retention) must stay accurate to the code** — update
it in the same commit as any change to sync, auth providers, storage, or third-party services (CDN,
fonts, hosting), and bump its "last updated" date. Controller: Sid Maier
(sidmaierlabs@gmail.com). Data residency: EU, West EU (Paris) Supabase region — no international-
transfer clause needed. Since 2026-12-05 it also has a «Feedback voluntario» / «Voluntary feedback»
`h3` under section 2 (exactly what the `feedback` table stores), the consent/legitimate-interest
basis for it in section 3, Turnstile's scope widened to the feedback form in section 4, and the
`on delete set null` consequence in section 6. **If the `feedback` columns, the cooldown or the
Turnstile scope change, update those paragraphs in the same commit.**

### Backend (Supabase)

- Credentials in `js/config.js` (anon key + `SENTRY_DSN` — both public by design, safe to commit).
- Single table `user_progress`: `user_id` (UUID), `data` (JSONB), `updated_at` (timestamptz).
- **RLS enabled and verified (2026-07-02)** directly in the dashboard via the actual policy SQL (not
  just the "RLS enabled" toggle): `SELECT`/`INSERT`/`UPDATE` policies all scope on
  `auth.uid() = user_id`; **no `DELETE` policy** (default-deny — matches the app, which never
  deletes rows).
- **Supabase client pinned to an exact version + SRI hash** in `index.html` (not a floating `@2`
  tag): `@supabase/supabase-js@2.110.0/dist/umd/supabase.js` with an `integrity="sha384-…"`
  `crossorigin="anonymous"`. **To bump the version:** resolve the new version, fetch the exact
  `/dist/umd/supabase.js` file (not the bare `@x.y.z` URL — jsdelivr's own header warns "do NOT use
  SRI with dynamically generated files"), compute its sha384, cross-check the hash against a second
  CDN (e.g. unpkg) before trusting it, then update version + `integrity` together.
- Google OAuth redirect URL is handled and cleaned by `auth.js` to prevent hash pollution after
  login.
- **Custom SMTP (2026-07-07): Brevo, resolves a real production blocker.** Supabase's built-in email
  service is rate-limited to **2 emails/hour** — with "Confirm email" enabled (it is), real signups
  past the second in an hour would never receive their confirmation email. Configured under
  Authentication → Emails → SMTP Settings: host `smtp-relay.brevo.com`, port `587`, sender
  `sidmaierlabs@gmail.com` ("My Campus ISTQB"), username `b13600001@smtp-brevo.com` (Brevo's SMTP
  login, **not** the Supabase project name — a real mistake made and caught while setting this up).
  No custom domain was available, so Brevo was chosen over Resend because its free tier verifies a
  single sender email instead of full domain DNS/DKIM. Verified end-to-end (a real signup's
  confirmation arrived via Brevo's relay and the link worked).

### Error Monitoring (Sentry)

`js/monitoring.js` (`Monitoring`) wraps `@sentry/browser`, loaded as a pinned CDN bundle in
`index.html`'s `<head>` before supabase-js. Capture starts only once `Monitoring.init()` runs in
`<body>` (see Script Load Order for the known `<head>` gap).
- **Never a hard dependency.** Same no-op degradation as the Supabase CDN guard: if `window.Sentry`
  is missing (CDN blocked, offline, SRI mismatch) or `SENTRY_DSN` is undefined, `init()` no-ops and
  every `Monitoring.*` call becomes a no-op. Verified by the `N9` checks.
- `Sentry.init()` runs with `sendDefaultPii: false` and a `beforeSend` scrubber
  (`Monitoring._scrub`) that strips `user.email`/`user.username`/`user.ip_address` and redacts any
  email-shaped substring anywhere in the event. Users are identified **only** by their Supabase UUID
  (`Monitoring.identify(user.id)` from `_onAuthSuccess`; cleared on `SIGNED_OUT` via `clearUser()`).
  Never email or name.
- **CDN pin (2026-07-07):** `https://browser.sentry-cdn.com/10.63.0/bundle.min.js`,
  `sha384-DK4NLLOVDh6BGBXQ48eIAFQ6DET3Y3pPMh/1xZBluw9YlZC9d51bMNXIerBn9sQM`. The minimal error-only
  bundle — no tracing, no session replay, consistent with `privacy.html`'s minimal-data stance.
- **SRI verification — documented deviation from the Supabase procedure.** `@sentry/browser`'s
  prebuilt CDN bundles are **not** published to the npm package (only ESM/CJS builds), and the only
  official host is `browser.sentry-cdn.com` — so there is no second mirror to diff against. Verified
  instead by (1) fetching the file twice and confirming byte-identical content, and (2) matching the
  version+commit comment in the bundle header (`/*! @sentry/browser 10.63.0 (2362e9f) | … */`)
  against the `10.63.0` tag's commit SHA in the public `getsentry/sentry-javascript` repo. Pinned to
  `10.63.0` not `10.64.0` (the CDN returned `403` for `10.64.0` — propagation lag). Any future bump
  must repeat this (double-fetch + GitHub tag match), not assume a second-CDN cross-check exists.

### Offline / Graceful Degradation

Fully functional without cloud sync — falls back silently to localStorage. Since 2026-07-04 the
*auth* gate also degrades instead of crashing: if the Supabase CDN script fails to load,
`supabaseClient` stays `null` and `Auth._showLoadFailure()` shows a message instead of an uncaught
`TypeError` killing the app. There's no working offline login, though — Supabase is required to
authenticate at all; this only prevents a silent crash when it can't load.

### Monetization — Buy Me a Coffee button (2026-07-15)

A floating "Invítame un café" / "Buy me a coffee" pill (bottom-right) links to
`https://buymeacoffee.com/jorgeborn3m` for non-intrusive soft-launch tips (no content gating, no
payment infra of our own). **Chosen approach: self-hosted outbound link, NOT the official BMC widget
script** — avoids a new third-party CDN dependency (which the repo's discipline would require pinning
+ SRI + no-op degradation for) and keeps full control over a11y/i18n/theming. It's a plain
`<a target="_blank" rel="noopener noreferrer">`. Design/plan under `docs/superpowers/` for
`2026-07-15-buymeacoffee-button`.

Load-bearing details:
- The pill lives **inside `#app-container`** (`index.html`, right after `</main>`), so it hides
  automatically on the login screen (`#app-container` is `display:none` there) and shows once signed
  in. During an exam it's hidden via `body.exam-active .bmc-fab { display:none }`.
- **Exam visibility is driven by `App._setExamActive(active)`** (`js/app.js`) — the single source of
  truth that both sets `this._examActive` and toggles the `exam-active` class on `<body>`. The four
  former direct `this._examActive = …` assignments (navigate / renderSimulatorMenu / launchExam /
  finishExam) route through it. Never reintroduce a direct assignment (the `N19` gate forbids it).
- Background is `var(--primary-dark)` (`#5a52d5`), **not** `--primary` (`#6C63FF`): white text on
  `--primary` is 4.32:1 (fails AA); on `--primary-dark` it's 5.83:1 (passes). `color:#fff` is
  explicit because the icon `<svg>` uses `currentColor`. Not a `--*-text` token pair, so
  `validate-contrast.js` doesn't cover it — the AA choice is locked by the `N19` CSS check.
- The label's `data-i18n="bmc_label"` sits on the **inner `<span>`, never on the `<a>`**: the `<a>`
  also contains the `#i-coffee` `<svg>`, and `i18n.apply()` does `el.textContent = t(key)`, which
  would wipe the icon if the attribute were on the `<a>`. A real bug the final review caught; the
  `N19` markup check now forbids `data-i18n` on the `<a>`. (In ≤768px the pill collapses to an
  icon-only 48px circle — see Lesson Flow & Mobile FAB for the accessible-name handling there.)
- `.toast-container` was raised to `bottom: 80px` so transient `aria-live` toasts stack **above**
  the persistent pill. **Since 2026-12-05 it sits at `calc(136px + env(safe-area-inset-bottom, 0px))`
  (`144px` in ≤768px)**: the feedback button now stacks above the coffee pill (coffee 24px →
  feedback 80px, 84px in ≤768 → toasts), so the toasts must clear both. The ≤768 override lives in
  the FEEDBACK CSS section, after the base rule (wins by source order). See the feedback section at
  the end.
- Gate: the `N19` family in `scripts/verify-runtime.js`. `privacy.html` declares the outbound link
  (ES/EN, section 4).

### Global Search Dropdown (2026-07-08)

The topbar's global search box (`#globalSearch`) no longer forces navigation to the
glossary/curriculum while typing (the old listener did, and persisted the forced view via
`_saveCurrentView`, which could break an in-progress exam screen). Design:
`docs/superpowers/specs/2026-07-08-global-search-dropdown-design.md`.
- With >2 chars a `#globalSearchResults` panel opens inside `.search-box` (on mobile that box opens
  as a full-width bar under the topbar via `#mobileSearchBtn` — see UI/UX round 2 / I7) with up to 5
  `GLOSSARY` terms (definition clamped to 2 lines) and up to 3 `CHAPTERS`/topic matches with a
  lesson. Logic in the `GLOBAL SEARCH` section of `js/app.js`.
- Clicking a term **expands it in place** (`_gsToggleTerm`); the "View in glossary" link
  (`_gsGoGlossary`) is the *only* path that writes into `#glossarySearch`. Clicking a content result
  → `_gsGoLesson` → `navigateToLesson()`.
- **Exam guard:** `App._examActive` is set/cleared only through `App._setExamActive` (reset
  unconditionally as the first statement of `navigate()`, covering every destination — a chapter
  exam abandoned via any sidebar link used to leave the flag stuck `true` and block the dropdown
  app-wide). With the flag active, `_gsBlockIfExam()` blocks the two navigating actions with a toast;
  expanding definitions still works.
- **XSS:** the user's query is never interpolated into the panel's `innerHTML` — only static
  `GLOSSARY`/`CHAPTERS` data. No match highlighting, deliberately.
- Gate: the `N11` checks in `scripts/verify-runtime.js`, plus manual Chromium (Playwright)
  verification that caught a real defect the mocked DOM couldn't: the document-level "click outside
  closes it" listener used `e.target.closest('.search-box')`, which broke because expanding a term
  re-renders the panel's `innerHTML` mid-click and detaches the original target before the event
  bubbles to `document`. Fixed with `e.composedPath()` (captured before dispatch, unaffected by DOM
  mutations) plus a static `N11` regression check. Not reproducible in the mocked DOM (no real
  parent/child linkage, no `composedPath()`), hence the static check.

## Data Schemas

**Ground rule for all ISTQB content** (still active for any future content work): every new/changed
question, lesson fact, or glossary term must cite a `source` traceable to official material
(syllabus PDF, official sample exams) — **never invent exam content.**

### Lesson Content Schema (`js/content.js`)

Every topic in `CHAPTERS[i].topics[]` (22 total across 6 chapters: 5/4/2/5/5/1) carries, alongside
`id`/`title`/`xp`:
- `lo`: array of official learning-objective codes, format `FL-x.y.z` (e.g. `["FL-4.2.1","FL-4.2.2"]`)
- `source`: citation string, format `"Syllabus v4.0 §x.y"`

Every `LESSONS[id].es/en.content` HTML string ends with a footer:
`<p class="lesson-source">Fuente: …</p>` (es) / `Source: …` (en). **Any edit to `CHAPTERS`/`LESSONS`
must be followed by `node scripts/validate-content.js`** — it enforces per-chapter topic counts,
`lo`/`source` presence+format, and footer presence in both languages. Sibling of
`validate-questions.js` (different data shape, kept separate on purpose — don't merge them).

### Glossary Schema (`js/content.js`, `GLOSSARY` array)

107 entries, covering all 97 official ISTQB v4.0 syllabus keywords (verified by
`validate-content.js`). Each: `{ term: { es, en }, def: { es, en }, chapter: "1"–"6", source }`.
- `term` is a **bilingual object, not a single `"ES / EN"` string** (changed 2026-07-02) —
  `renderGlossary()`, the letter filters, and both search bars read `term[i18n.lang]` so only the
  active language is displayed. Code/docs referring to `term` as a plain string are stale.
- Letter-filter buttons rebuild on every render (including language switch) so the A–Z grouping and
  selected letter stay correct per language — don't reintroduce a "build once" cache (it was a real
  bug: letters computed from the wrong language after switching).

### Question Bank Schema (`js/questions.js`)

120 questions in `QUESTIONS`, distributed by official ISTQB exam weight per chapter (0-indexed):
Cap0=24, Cap1=18, Cap2=12, Cap3=36, Cap4=24, Cap5=6. Every question with `id > 50` also carries
`lo` (`FL-x.y.z`), `k` (cognitive level 1|2|3 = K1 recall / K2 understand / K3 apply), and `source`.
**Any edit must be followed by `node scripts/validate-questions.js`** — per-chapter counts,
bilingual/structural integrity, `lo`/`k`/`source` presence for `id > 50`. A failing run is a
blocker, not a warning.

## Conventions

- Private methods/helpers prefixed with `_` (e.g. `_onAuthSuccess`).
- Initial hidden elements use inline `style="display:none"` (not a CSS class) — except views, which
  toggle via `.view.active`.
- Single CSS file: `css/styles.css`.
- All inline onclick handlers use global function calls (e.g. `onclick="App.navigate('curriculum')"`).
- The `data-theme` attribute lives on `<body>`, not `<html>` (matters for browser-automation
  assertions).
- Dead-code note: an empty `<span class="nav-badge" id="curriculumBadge">` (scaffolding for a
  never-implemented counter that no JS ever wrote to) and its CSS were deleted in the 2026-07-21
  dead-code sweep. If a nav counter is ever wanted, recover the markup from history
  (`git log -S nav-badge`) rather than re-inventing it.

## No Tests, No Linter

There is no test suite or linter for the application itself — manual browser testing is the primary
mechanism for UI changes. Six exceptions, all Node-only dev scripts never served to the browser:

- **`scripts/validate-questions.js`** gates `js/questions.js` — see Question Bank Schema.
- **`scripts/validate-content.js`** gates `CHAPTERS`/`LESSONS`/`GLOSSARY`/`FLASHCARDS` in
  `js/content.js` — see Lesson Content / Glossary schemas. Shares `scripts/lib/validate-utils.js`
  with `validate-questions.js` (loading browser globals from Node, the `FL-x.y.z` regex, the
  bilingual-field check); both accept an optional staged-file path argument.
- **`scripts/verify-runtime.js`** — behavior harness: loads the real `js/` modules into a mocked
  minimal DOM (no browser, no npm install) and exercises sync freshness/flush, the script-load
  guards, the CDN-failure auth screen, `innerHTML` escaping of state-derived values, i18n
  parity/residue, and the `N*` regression families below. Run it after any change to `js/` or
  `index.html`; add a check when you fix a runtime behavior.
- **`scripts/validate-contrast.js`** (2026-07-14) gates `css/styles.css` — parses the `:root` and
  `[data-theme="light"]` custom-property blocks and asserts WCAG AA 4.5:1 for every
  status-text/background pair in **both** themes, including `rgba()`-tinted backgrounds
  alpha-blended over `--surface` (the same real-render math a CSS engine would use). It cannot see
  JS-inline text colors (`style="color:…"` from `js/app.js` templates) — those are covered by the
  `N12` static check in `verify-runtime.js`. Together the two gate the full surface.
- **`scripts/validate-responsive.js`** (2026-07-21) — **the only gate needing a real browser.**
  Launches Playwright/Chromium at 320/375/414px with touch emulation, serves the repo from its own
  `node:http` server, bypasses the auth gate, and asserts: zero horizontal overflow across the 7
  views + a tabled lesson + an active exam, ≥44px touch targets, the exam dot-strip height, the full
  drawer open/scrim/close/inert cycle, the avatar modal at 1 column, the `.bmc-fab`
  `getComputedStyle` (`padding:0`/`border-radius:50%`, proving the mobile circle wins the cascade at
  runtime — this FAB check runs at four widths 320/375/414/600, all ≤768), and the whole onboarding
  tour (tooltip in-viewport and ≤25% over the spotlight at every
  step). Since 2026-07-26 it also measures the **public landing BEFORE the auth bypass** (no
  horizontal overflow at 320/375/414/600 + a 1195 desktop pass, ≥44px targets on
  signin/lang/tab/submit/CTA, 6 timeline steps) and pins `locale: 'es-ES'` on every context —
  `i18n.restore()` now follows `navigator.language`, and without the pin the headless (en-US)
  would never measure the longer Spanish strings. No-op dependency pattern: without Playwright it prints `SKIP: Playwright no disponible` and
  exits 0. **Deliberately outside the pre-commit hook** (slow, adds a dependency) — run it manually
  before any release and after any layout change. What it can't see without a browser is covered by
  the `N20`/`N20b`/`N20c` families in `verify-runtime.js`. Since 2026-12-05 it also checks the
  feedback button (visible, ≥44px, inside the viewport and disjoint from `.bmc-fab`, hidden during
  an exam) and its modal (no horizontal overflow at 320px, stars ≥44px), on the landing and in the
  app.
- **`scripts/verify-feedback-fn.js`** (2026-12-05) — gates the pure logic of the
  `submit-feedback` Edge Function (`supabase/functions/submit-feedback/logic.mjs`: payload
  validation, traps, rate-limit decision, Turnstile result check, CORS) by importing it from Node
  with `import()` + `pathToFileURL`. No network, no database, no Deno. It does **not** cover
  `index.ts` (Deno, needs the real Supabase/Cloudflare) — that is verified with `curl` after deploy
  (see the feedback section at the end). Wired into the pre-commit hook (when anything under
  `supabase/functions/` or the script itself is staged) and into CI.

```bash
node scripts/validate-questions.js
node scripts/validate-content.js
node scripts/verify-runtime.js
node scripts/validate-contrast.js
node scripts/verify-feedback-fn.js
node scripts/validate-responsive.js   # manual pre-release step, not in pre-commit
bash scripts/verify-prod.sh           # post-deploy: prod serving, sensitive 404s, GitHub blob status
```

**`scripts/verify-prod.sh`** (2026-08-16) — post-deploy verification against the live production
URL: app assets return 200, sensitive paths (`ISTQB 2026/`, `docs/`, `CLAUDE.md`, `scripts/`,
`.githooks/`) return 404, and the three unreachable PDF blobs' status on GitHub's API (OK = 404,
purged — the state since GitHub Support resolved the ticket, verified 2026-11-16; a WARN would
mean they reappeared and is worth investigating). It hardcodes **no blob SHAs**
(public repo) — it recomputes them via `git hash-object` from the local `ISTQB 2026/` folder and
SKIPs that section on clones without it. Auto-detects the corporate network (uses the
`~/.certs/corporate-ca.pem` bundle + `--ssl-revoke-best-effort` when present). Exit 1 only on real
production failures; the GitHub-blob WARN does not fail the run. `.gitattributes` forces LF on
`*.sh` so Git Bash on Windows can execute it.

**Pre-commit gate** version-controlled at `.githooks/pre-commit` — activate once per clone with
`git config core.hooksPath .githooks` (the only per-clone setup this repo has). It validates the
**staged** copy of the three gated files (`js/questions.js`, `js/content.js`, `css/styles.css`) and
runs the runtime harness when `js/`, `index.html`, or the harness itself is staged, and
`verify-feedback-fn.js` when `supabase/functions/` or that script is staged; the commit is
blocked on failure. `validate-responsive.js` is deliberately not in the hook. CI
(`.github/workflows/gates.yml`) runs the **5** fast Node gates (questions, content, runtime,
contrast, feedback-fn) on every push.

## Reference Materials

The `ISTQB 2026/` folder contains official ISTQB PDFs (syllabus, sample exams). Not part of the
application code — do not modify. **Not version-controlled** (gitignored — copyrighted third-party
material, must never be committed/pushed to the public repo, and must stay in `.vercelignore`). It
exists only on this local checkout; a fresh clone won't have it. A future content-audit session must
source its own copies first.

## ISTQB Content Fidelity Effort — complete (all 3 phases merged)

The question bank, lessons, and glossary were brought into closer alignment with the official
**ISTQB CTFL v4.0 syllabus**, in three phases, all merged to `master`. Full spec:
`docs/superpowers/specs/2026-07-01-content-and-question-bank-expansion-design.md`. Per-phase plans
under `docs/superpowers/plans/`; audit trail with per-lesson verdicts in
`docs/content-audit-report.md`. Built via subagent-driven-development.

| Phase | Status | Summary |
|-------|--------|---------|
| 1. Question bank (50 → 120) | ✅ Done | 120 questions matching official exam-weight distribution (24/18/12/36/24/6). Every added question has `lo`/`k`/`source`. |
| 2. Lesson content audit | ✅ Done | All 22 lessons audited; every topic has `lo`/`source`; every lesson has a `.lesson-source` footer. Real errors found and fixed (below). |
| 3. Glossary expansion (48 → 107) | ✅ Done | All 97/97 official v4.0 keywords covered. `FLASHCARDS` swept term-by-term for v4.0 fidelity. `GLOSSARY.term` is `{es, en}`. |

**Phase 1 minor gaps — CLOSED (2026-07-14).** Both gaps (light BVA coverage in Ch.4 — the
pre-existing BVA questions ids 15/80/38 were all 2-value on the same 1–100 domain; no dedicated
FL-2.1.2 question) were closed by **replacing three redundant/flawed questions** (bank stays at 120,
distribution intact, new ids > 50 so the `lo`/`k`/`source` rule covers them):
- **id 17 → id 122** — decision tables were over-represented (6 questions) and id 17 carried the same
  unqualified "2^n rules" imprecision Phase 3 fixed; id 122 is 3-value BVA applied on a fresh 10–50
  domain. **FL-4.2.2/K3, source "Syllabus v4.0 §4.2.2".**
- **id 31 → id 123** — id 31 was a near-duplicate of id 20; id 123 is the syllabus's own "x ≤ 10
  miscoded as x = 10" defect-detection example. **FL-4.2.2/K3, source "Syllabus v4.0 §4.2.2".**
- **id 43 → id 121** — id 43 was a literal duplicate of id 11 (same stem/answer); id 121 covers the
  four good testing practices of §2.1.2 (its three distractors are direct negations of the other
  three official practices). **FL-2.1.2/K1, source "Syllabus v4.0 §2.1.2".**

Result: BVA now has 5 questions; state transition keeps 4. Design:
`docs/superpowers/specs/2026-07-14-question-bank-gap-closure-design.md`. No content work currently
pending.

**User-reported gap, CLOSED (2026-08-10).** A Reddit commenter reported that lesson 2.3's
non-functional testing section was missing portability and safety. Verified true against the
official syllabus v4.0.1 §2.2.2 (p. 29), which lists **eight** ISO/IEC 25010 non-functional quality
characteristics; the lesson's table had only 6. Fixed: both rows added (ES/EN, reordered to the
syllabus order) plus the v4.0.1 aliases (usability = "interaction capability", portability =
"flexibility"; the v4.0.1 release notes, p. 72, document the ISO 25010:2023 rename and the new
"safety" characteristic); the glossary "Prueba no funcional" definition and the functional-vs-non-
functional flashcard now enumerate all 8 instead of a partial 4. **Safety translates to "seguridad
funcional" in official ES material** (Sample Exam A ES, question A23): don't retranslate it as
plain "seguridad" (that's *security*). Same commit also fixed the citation drift the check
uncovered: topic/lesson 2.3 cited "§2.3" and 2.4 cited "§2.4" following the app's own topic
numbering, but in the real syllabus test types are **§2.2.2-2.2.3** and maintenance testing is
**§2.3** (§2.4 doesn't exist). `questions.js` and the glossary already used the real numbering;
only `CHAPTERS` sources and the four lesson footers were wrong. A full-repo sweep on 2026-08-10
checked every `§` citation (22 topic sources, 22×2 lesson footers, 107 glossary sources, 74
question sources) against the 92 real sections of the v4.0.1 PDF: chapter 2 was the only drift
(the app's topic numbering coincides 1:1 with the syllabus everywhere else). The sweep is now a
**permanent gate**: `scripts/lib/validate-utils.js` hardcodes `SYLLABUS_SECTIONS` (chapters,
sections, and per-section LO counts from the official PDF) and `checkSyllabusRefs()`, wired into
both validators — every `§x.y.z` in a `source`/lesson footer must exist in the syllabus, and every
`lo`/`FL-x.y.z` code must be a real learning objective. Sources without `§` (the two glossary
entries citing the reference book) are deliberately skipped, and cross-chapter citations are
allowed (legitimate case: the glossary cites smoke tests at §5.1.3, the syllabus's only mention).
Negative-tested: re-introducing the old `§2.4` citation or a bogus `FL-2.9.9` fails the validators.
Follow-up in the
question bank (same day, same replace-don't-add discipline as 2026-07-14): **id 11 replaced by
id 124**. Legacy id 11 ("which of these is a non-functional test type?", no `lo`/`k`/`source`)
covered the same ground superficially; id 124 tests the ISO 25010 classification itself, with
portability and safety among the options and the three FUNCTIONAL characteristics of §2.2.2 as the
basis for the correct answer ("functional correctness" is NOT non-functional). **FL-2.2.2/K1,
source "Syllabus v4.0 §2.2.2".** Bank stays at 120, distribution intact; the other FL-2.2.2
question (id 72, white-box) is untouched.

**Second user-reported gap, CLOSED (2026-08-12).** A user reported 6 issues in chapter 3
(static testing). Verified against the official EN syllabus v4.0.1 (§3.1.2/§3.2, pp. 33-37) and
the official ES v4.0 translation: 4 were real gaps/errors, 1 a correct fidelity improvement, 1 a
pedagogical extra. Fixed in lessons 3.1/3.2 only (`LESSONS` in `js/content.js`; `CHAPTERS`,
questions, glossary and flashcards were verified correct and untouched): (a) the review process
now lists the official **5 activities** of §3.2.2 (it taught 6, with "Seguimiento/Follow-up" as
its own step; follow-up belongs INSIDE "Communication and analysis") — this also removed a
contradiction with question id 78, whose explanation already enumerated the 5 correctly; (b) the
review-types table gained a key-characteristics column (the "Led by" column was folded into it, so the table stays at 4 columns) and lost two errors of its own: "Certified
moderator" (does not exist in v4.0) and the informal review's objective now reads "detecting
anomalies" (not "find defects quickly"); (c) 9th review success factor added ("Facilitar las
reuniones"/"Facilitating meetings", §3.2.5); (d) inspection now states the author cannot act as
review leader or scribe (§3.2.4); (e) lesson 3.1 gained the two §3.1.2 benefits (requirements
match real needs; shared understanding); (f) exam tip extended with the formality order, framed
as a study aid (the syllabus only asserts the extremes). **Known EN/ES translation defect in
§3.2.4, decision: follow the ENGLISH.** The official ES translation says the author cannot act as
"revisor" (reviewer) where the EN original says "review leader" — not the same role. Same
precedent as safety = "seguridad funcional": the exam is built from the EN LOs, so both languages
say "líder de la revisión ni escriba" / "review leader or scribe". Spec:
`docs/superpowers/specs/2026-08-12-chapter3-review-fidelity-fix-design.md`.

**Third user-reported gap, CLOSED (2026-08-15).** A Reddit commenter listed 27 points on chapter 4
(test techniques). Each was checked against the official EN syllabus v4.0.1 (§4.1-4.5, pp. 38-46)
**and** against the 36 chapter-4 questions: 18 were real gaps, 7 partial, 2 already covered. Fixed
in lessons **4.2-4.5 only** (ES+EN) plus one flashcard (below); `CHAPTERS`, questions and glossary
were verified correct and untouched. Spec:
`docs/superpowers/specs/2026-08-15-chapter4-techniques-fidelity-fix-design.md`.

- **§4.2.1 anomaly — read this before "correcting" the EP exam tip.** The v4.0.1 **release notes**
  (p. 73) state: *"in 4.2.1 added that invalid equivalence partitions should be tested in isolation
  to avoid defect masking"*. A full-text search of the 78 pages confirms **that sentence is NOT in
  the body of §4.2.1** — ISTQB announced the change and never applied it (the concept is only
  defined in §4.2.4, for invalid *transitions*). The lesson therefore carries the tip attributed to
  the **release notes**, not to §4.2.1. **Do not delete it as "unsourced"** and do not re-cite it as
  a plain §4.2.1 claim. Note the citation gate (`checkSyllabusRefs()`) only scans `topic.source`,
  the `.lesson-source` footer and `GLOSSARY.source` — never the lesson body — so inline citations
  are on the honor system.
- **The source comment contained an error; it was not copied.** It claimed *"X means that the
  actions should not occur"*. §4.2.3 says the opposite: **"X" = the action SHOULD occur, blank =
  should NOT**. The lesson implements the official version.
- **Real error fixed in EN:** lesson 4.4 said **"Defect attacks"**; the official §4.4.1 term is
  **"fault attacks"** — which question id 97 already spelled correctly in EN, so the app was
  contradicting itself. ES uses **"ataques de defecto (fault attacks)"**, taken from that same
  question rather than coined.
- **The 2^n imprecision came back, in flashcard id 18** (found by the final whole-branch review,
  not by the comment). Phase 3 had qualified it to "in a FULL decision table" — enough at the time,
  **not enough once this fix introduced extended-entry tables**, where a full table has the product
  of each condition's value count, not 2^n. It contradicted both the new lesson and **question id
  89**, which examines exactly that 3x2 = 6 case. Now qualified as limited-entry vs extended-entry.
  Lesson: qualifying 2^n by "full" alone is insufficient — the axis that matters is
  limited-entry vs extended-entry.
- **Four teach/test mismatches closed** — the lesson did not teach vocabulary our own simulator
  examines: N/A "infeasible" and extended-entry tables (questions id 88 / id 89), the state table
  showing invalid transitions as empty cells (id 93), and ordered/discrete partition properties
  (id 85, and without them "BVA only works on ordered partitions" has nothing to attach to).
- **Translation decisions, all sourced, none coined:** decision-table notation in ES is
  **V / F / – / N/A / X / blank**, which is what the **official ES Sample Exam A (question #22)**
  uses; "elemento de cobertura", "subsume", "condición de guarda", "enmascaramiento de defectos"
  and "entrada limitada/ampliada" all reuse wording already present in the glossary or the bank.
- **Em-dashes:** the new content initially reintroduced them; they were stripped in the same wave,
  per the convention commit `15c5c61` (em-dashes are removed from *content*, replaced by commas or
  parentheses). The `«–»` of the decision-table notation is **official notation, not punctuation** —
  never convert it.
- **Deliberately deferred** (documented, not forgotten): the pre-existing ES/EN structural asymmetry
  in lessons 4.4 and 4.5 (EN has fewer `example-box`/`<li>` than ES) deserves its own spec; and the
  global terminology unification between lesson headings and the glossary ("Análisis de Valor
  Límite" vs "Análisis del valor frontera") — this fix aligned "Predicción de Errores" **inside
  lesson 4.4 only**, so lesson 4.1 ES still says "Adivinanza de Errores".

**Real errors found and fixed during Phase 2** (precedent for how thorough the audit needs to be):
Ch.2 lesson's false "4 test levels" (syllabus defines 5); Ch.3's two review roles (Gestor, Moderador)
silently merged into one, split back out; Ch.4's non-syllabus "Prueba de Caso de Uso" (removed in
v4.0) and an OCR-corrupted self-contradictory BVA example; Ch.6's non-official tool taxonomy plus two
non-v4.0 concepts ("false sense of security", "tool adoption considerations"). **Phase 3** fixed
`FLASHCARDS` errors the same sweep found (ids 9, 14, 27, 28, 8, 17, 18 — e.g. "4 test levels", a
mislabeled "formal reviews" list, non-syllabus automation benefits/risks, unqualified "2^n rules").
Full detail: `docs/content-audit-report.md`.

## Reliability & Security Remediation Pass (2026-07-04)

A follow-up audit (separate from the content effort) covered the runtime code — `auth.js`/`sync.js`
reliability, XSS surface, script-load fragility, validator duplication, and i18n completeness. It was
**independently re-audited the same day** (second pass), which found two partial closures and several
sibling risks — all fixed the same day. Full write-up (drift map, severity-ranked findings, how each
was verified, plus a pre-soft-production spot-check addendum from 2026-07-10):
`docs/audit-2026-07-04-architecture-security.md`. Highlights after both passes:
- `auth.js` no longer lets a stale cloud-state refetch overwrite recent local progress or interrupt
  an in-progress exam — on any path: the refocus re-emit (first pass) and the initial page load
  (second pass, via `_updatedAt` freshness stamps in `sync.js`). A pending debounced save is flushed
  on tab hide/close. (See also the 2026-07-22 fix above, which closed a hole this freshness
  mechanism still had at fresh login.)
- No `innerHTML` sink is fed unescaped user-controllable data: the avatar `<img>` (built through the
  DOM, first pass) plus activity log and exam history from `App.state` (`escapeHtml()`, second pass).
- A failed load of the Supabase CDN script, `config.js`, or any required script shows a clear message
  instead of crashing — and the auth screen stays functional (language switcher, form handlers).
- `i18n` covers the whole app (onboarding, avatar picker, auth screen were Spanish-only before;
  ~35 ad-hoc ternaries consolidated into `TRANSLATIONS`).
- Data hygiene: glossary chapter-tag map was missing chapter 6; the "Full Curriculum" achievement
  still required the pre-Phase-2 lesson count (16, not 22); two `localStorage.setItem` calls lacked
  `try/catch`; `examHistory` grew unbounded (now capped like `activityLog`); chapter 6's description
  still mentioned a non-syllabus concept Phase 2 had purged from the lesson.
- The pre-commit hook became version-controlled (`.githooks/`); the runtime harness
  (`scripts/verify-runtime.js`) makes the behavior fixes re-verifiable on any clone.

## Production Readiness — closed 2026-07-07 (pre-launch, historical)

Was the gate for the 2026-07-20 launch, which has since happened (see Production Deployment above).
Both items from the 2026-07-04 conversation resolved. Plan:
`docs/superpowers/plans/2026-07-04-monitoring-and-signup-abuse.md`.
- **Error monitoring (Sentry free tier): DONE** — see Error Monitoring above; `privacy.html` (ES/EN)
  updated in the same commit.
- **Signup rate-limiting/captcha: DONE.** The dashboard audit found native rate limits adequate
  (sign-ups/sign-ins 30 per 5 min, token refresh 150 per 5 min, OTP 30 per 5 min) and caught the
  real blocker (the built-in email 2/hour cap, fixed via Brevo SMTP). Captcha (Part B2) was
  deferred while the launch was soft. Once the repo link went public on Reddit, **Turnstile was
  enabled and enforced on 2026-11-16**. Leaked-password protection is **unavailable on the free
  plan** and stays off. See the Turnstile section at the end.

## UI/UX Remediation — ui-ux-pro-max Review (2026-07-14 + round 2 2026-07-15)

A full UI/UX review (with the `ui-ux-pro-max` skill) produced a prioritized findings list;
everything was remediated across two rounds via subagent-driven-development, each block with its own
plan, per-task reviews, a final whole-branch review (each round found and fixed real cross-task
issues), and real-browser Playwright verification. Specs/plans under `docs/superpowers/` for
`2026-07-14-*` and `2026-07-15-uiux-remediation-round2`.

**Round 1 (2026-07-14):**

| Block | Findings | Summary | Gate |
|-------|----------|---------|------|
| Contrast | C2 + I1 | Semantic `--success-text`/`--warning-text`/`--danger-text`/`--primary-text` tokens per theme (light-theme status text was 1.27–2.37:1); `--text3` raised to AA (`#8C8CC8` dark / `#666688` light); a fix wave swapped 7 JS-inline text colors the CSS validator couldn't see | `validate-contrast.js` + `N12` |
| A11y quick wins | I6 + I5 + I4 | `aria-live="polite"` on `#toastContainer` (+ `aria-hidden` on decorative `#xpPopup`); the `data-i18n-aria` mechanism naming five icon-only controls; four form inputs to 16px (kills iOS focus auto-zoom) | 12 `N13` checks |
| Keyboard operability | C1 | `#themeToggle` → real `<button>`; `role="button" tabindex="0"` on template-rendered divs + ONE delegated `document` keydown handler; global `:focus-visible`; `selectAnswer` focus restore; keyboard-operable flashcard flip | 11 `N14` checks |
| Reduced motion | I2 | Global `prefers-reduced-motion` blunt block (durations + delays → 0.01ms `!important`, beats inline styles) + `matchMedia` guard collapsing the carousel's `setTimeout` sequencing | 2 `N15` checks |

Exact token values (recoverable from `css/styles.css`, recorded here for completeness): light theme
`--success-text:#1B5E20` / `--warning-text:#7A5600` / `--danger-text:#B71C1C` / `--primary-text:#4F46C4`;
dark theme kept `#81C784`/`#FFD54F`/`#EF9A9A` and added `--primary-text:#A29DFF`. The round-2
`--secondary-text` pair is `#00D2FF` dark / `#007A99` light. Reduced-motion notes: the exam-timer
danger state stays distinguishable without its pulse (danger text color + tinted background — motion
was never the only signal); and the `_slideFlashcard` `typeof matchMedia` guard deliberately keeps the
mocked harness (no `matchMedia`) on the 250ms path so the `N10` timing checks run unchanged.

**Round 2 (2026-07-15)** closed everything round 1 left open (I3, I7, I8 + per-block follow-ups),
commits `2df5af2..4879e14`:
- **I3 — touch targets:** a `@media (pointer: coarse)` block (touch only — desktop visuals
  unchanged): `.lang-btn`/`.exam-dot` ≥44px, gaps to 8px, `.name-edit-btn` always visible on touch;
  plus an all-devices rule making the edit button visible to keyboard focus. **Editing hazard:** the
  coarse block's hit-area expansion on `.name-edit-btn` uses a `margin: -17px` shorthand that silently
  kills the base `margin-left`, so an explicit `margin-left: -9px` follows it (17 − 9 = 8px visual gap,
  matching desktop; hit area stays 44×44) — don't tidy the shorthand or the pencil glues to the
  username on touch.
- **I7 — mobile search + combobox:** `#mobileSearchBtn` (≤768px, `data-i18n-aria` + synced
  `aria-expanded`) opens `.search-box` as a full-width `.mobile-open` bar under the topbar, **reusing
  the same `#globalSearch` input and all its JS**. `App._closeMobileSearch()` (Escape/`#searchCloseBtn`)
  returns focus to the button. The dropdown got the full ARIA combobox pattern (desktop too):
  `role="combobox"`/`aria-controls`/`aria-expanded`/`aria-activedescendant`, `role="listbox"` panel
  with stable `gs-opt-N` `role="option"` ids, arrows without wrap, two-phase Enter on glossary terms,
  Escape to close.
- **I8 — structural emojis → inline SVG sprite:** a hidden sprite (`display:none`, `aria-hidden`) of
  Lucide-style `#i-*` symbols (26 originally; `#i-coffee` added later by the BMC round — note the
  `N17` check hardcodes the original 26-name list, so a symbol added later isn't gate-protected) as
  the first element of `<body>`; `.icon` class (1em, `currentColor` — theme-proof); `App._icon(name)`
  for `innerHTML` templates (unknown name → empty string; the name is always an internal literal,
  never user data). All structural HTML + JS-template emojis migrated; decorative emojis that stay
  carry `aria-hidden`. A real regression it caught: `.theme-btn`/`.name-edit-btn` declared no `color`,
  so their `currentColor` SVGs inherited UA black (1.18:1 in dark) — fixed with explicit colors + the
  14th `N17` check.
- **Minor follow-ups:** avatar modal as a `role="dialog" aria-modal` with Escape + focus-return
  (launcher/`.av-card` keyboard-operable via the delegated handler); `aria-expanded` on chapter
  headers and `#mobileMenuBtn`; dashboard `continue-item`s keyboard-operable; roving tabindex +
  `aria-current` on exam dots (ArrowLeft/Right in the delegated keydown); assertive `role="alert"` on
  `warning`/`error` toasts; new `--secondary-text` token (extra `validate-contrast.js` pair).
- New gates: the `N16`/`N16b`, `N17`, `N18` families.

**Editing constraints an agent must know (load-bearing):**

- **The tail of `css/styles.css` is ordered on purpose.** Today (line numbers re-measured
  2026-08-16): the `≤480px` tier (~1463) → `@media (pointer: coarse)` (~2771) → **the `.bmc-fab`
  `≤768px` override block** (~2846) → reduced-motion (~2864) → `:focus-visible` **literally last**
  (~2881 — it must win the `outline` property over earlier equal-specificity `outline: none` input
  rules). The `.bmc-fab` override sits
  there — *after* the pill's base rule (~2810), not back in the main `≤768px` tier — because media
  queries add no specificity: two rules at the same specificity resolve by source order, so a
  same-specificity override placed *before* its target silently loses. That was a real bug (found in
  the 2026-07-21 final review): the override lived ~800 lines before the base rule, so
  `padding:0`/`border-radius:50%` were dead declarations and the FAB only *looked* circular by
  coincidence. **Do not "tidy" this block back into the main `≤768px` tier** — it silently
  reintroduces the bug. Don't append CSS after `:focus-visible`.
- **New interactive elements in `innerHTML` templates:** give them `role="button" tabindex="0"` — the
  delegated keydown listener in `App.init()` (Enter/Space over a `[role="button"]` → `preventDefault`
  + `.click()`) makes them keyboard-operable automatically. Never add per-element key listeners (the
  templates are regenerated constantly, so per-element listeners get wiped; one document-level
  listener survives every regeneration).
- **New icon-only controls:** name them with `data-i18n-aria="key"`.
- **Structural icons:** use the `#i-*` inline sprite (static HTML:
  `<svg class="icon" aria-hidden="true"><use href="#i-name"/></svg>`) or `App._icon(name)` in JS
  templates — do not reintroduce emojis as UI icons (the `N17` gate blocks it). Decorative emojis
  that stay must carry `aria-hidden`.
- **Status-feedback text colors:** use the `--*-text` tokens (or `.text-success`/`.text-warning`/
  `.text-danger`), never the raw `--success`/`--warning`/`--danger`/`--secondary` tokens as text —
  the two-part gate (`validate-contrast.js` + `N12`) blocks the commit otherwise.
- **Reduced motion:** `#xpPopup` never becomes visible (intentional and adjudicated — decorative,
  `aria-hidden`, XP duplicated in the sidebar counter and toasts). Nothing in `js/` may rely on
  `transitionend`/`animationend` without re-verifying under reduced motion — today everything is
  `setTimeout`-driven, which is what makes the blunt block safe.

**Still open (deliberate leftovers after round 2 + the mobile round):** the avatar modal has no Tab
focus-trap (Escape + focus-return work); the nested-TTS AT nit in `#flashcard` (decision upheld —
functionally safe, verified no double-fire); three pre-existing accent/raw-color-as-text exceptions
enumerated in the `N12` comment in `verify-runtime.js` (`.chapter-number` — large/bold, 3:1 threshold;
`.lesson-chapter-tag` — a hex literal invisible to the token regex; `.lesson-content code` —
`var(--secondary)` in CSS with no validator pair); and a handful of structural ✓/✗ and icon-only
emoji glyphs left out of I8's scope (exam-review markers, avatar `.av-check`, TTS 🔇/🔊, the "Volver"
← arrow, fc-stats 🔴🟡🟢) queued for a future minor pass. The answered daily-challenge options'
focusable-but-inert parity is an upheld decision, not a bug.

## Mobile Adaptability (2026-07-21)

The app had a tablet breakpoint (≤768px) but no phone one — a real-browser Chromium audit (touch
emulation, 320/375/414px) found the glossary, lesson tables, exam dot navigator, flashcard flip,
sidebar drawer, and onboarding tour all overflowing or unusable below 768px. Fixed via
subagent-driven-development (11 tasks) plus a final whole-branch review that caught 1 Critical +
2 Important cross-task bugs (mobile-scoped state leaking into desktop), all fixed same-day. Spec/plan
under `docs/superpowers/` for `2026-07-21-mobile-adaptability`.

- **New `@media (max-width: 480px)` tier** in `css/styles.css`, right after the 768px block (the old
  `@media (max-width: 500px)` — `.avatar-grid` only — was folded in). Reduced paddings,
  `.stats-grid`/`.results-stats` to 1 column, `flex-wrap` on rows that never wrapped. File-tail order
  as in the UI/UX editing constraints above.
- **Avatar-grid cascade — the same source-order trap as `.bmc-fab`.** Folding the old
  `@media (max-width: 500px)` into the 480 tier moved it *before* the avatar-modal CSS section, so at
  equal specificity the base `.avatar-grid { 1fr 1fr }` (~line 1812) silently won by source order and
  rendered 2 squeezed columns on a phone. Fixed by giving the tier rule **id specificity —
  `#avatar-modal .avatar-grid`** (order-independent); the `N20` tier check now requires the
  `#avatar-modal` prefix. **Do not "simplify" `#avatar-modal .avatar-grid` back to `.avatar-grid`** —
  it reintroduces the 2-column regression. General lesson: **merging a media block changes its cascade
  position — check what its rules used to beat.**
- **Text safety net (all widths):** `overflow-wrap: break-word` on 9 content containers and
  `min-width: 0` on 4 flex items that couldn't shrink before; `.page-title` truncates with an
  ellipsis.
- **`100vh` → `dvh` with a fallback pair** (`vh` kept, `dvh` added right after) at the 4 `100vh` sites
  (`body`, `.sidebar`, `.main`, `#app-container`) + `.avatar-modal-card`'s `88vh` — `dvh` discounts
  the mobile URL bar, so the sidebar footer no longer lands under the browser chrome. Related
  load-bearing invariant from the 2026-07-07 short-viewport fix: `.sidebar` uses a real `height`
  (not `min-height`, which doesn't force a fixed size and let the fixed box grow past the viewport,
  making the footer unreachable) + `overflow-y: auto`, and **`.sidebar-nav` keeps `min-height: 0`**
  (the flexbox gotcha that actually lets the nav shrink and scroll internally) — don't "tidy" that
  `min-height: 0` away.
- **Safe areas:** `viewport-fit=cover` on the viewport meta **in the same commit** as
  `env(safe-area-inset-*)` insets on every edge-fixed element (`.bmc-fab`, `.toast-container`,
  `.sidebar`/`.sidebar-footer`, `.topbar`) — activating `cover` without the insets would have exposed
  what the pre-`cover` letterboxing hid by accident. **Any new fixed-position, edge-anchored element
  must add `env(safe-area-inset-*)` insets** (see the `calc(base + env(inset, 0px))` pattern).
- **`App._setDrawerOpen(open)`** (parallel to `_setExamActive`) is the single source of truth for the
  mobile sidebar drawer — scrim (`#sidebarScrim`), Escape (a branch in the delegated keydown, last in
  priority after search/avatar-modal), body scroll-lock, `inert` on the sidebar while closed on
  mobile. Nothing else may toggle `mobile-open` via `classList`. `.topbar` was raised to
  `z-index: 120` so `#mobileMenuBtn` stays reachable with the drawer open; `#sidebarToggle` (desktop
  collapse-to-rail) hides on mobile. `#sidebarScrim` reuses the previously-dead `.sidebar-overlay`
  CSS; `inert` covers 11 focusables that were tabbable off-screen before. **The scrim's
  visibility/scroll-lock CSS (`body.drawer-open …`) must stay inside the `≤768px` media block** — it
  lived outside one until the final review caught a desktop bug (clicking the sidebar logo darkened the
  whole page); the logo-icon open branch is now also `matchMedia('(max-width: 768px)')`-guarded.
  **Crossing back above 768px (e.g. rotating a tablet) with the drawer open must close it:** the
  breakpoint-change listener's desktop branch calls `App._setDrawerOpen(false)` — it used to only
  remove `inert`, leaving `mobile-open`/`drawer-open` stuck.
- **`App._wrapLessonTables()`**, called at the end of `renderLesson()`, wraps every lesson `<table>`
  in a `.table-scroll` div (`overflow-x: auto`) by DOM manipulation — this is how mobile table
  scrolling works **without ever editing `js/content.js`** (content-fidelity rule intact). Do not add
  scroll wrappers by editing lesson HTML directly. (11 of 16 tabled lessons overflowed at 320px before
  this.)
- **Glossary stacks at ≤480px** instead of overflowing (`.glossary-item` was 3 columns with a
  `min-width:200px` term + `min-width:60px; white-space:nowrap` chapter chip that never fit a phone).
  The chapter chip is visually reordered next to the term via CSS `order`, but **the DOM order
  (term → definition → chip) is untouched** — the round-2 `N11` checks guard that DOM order, so don't
  reorder the markup itself.
- **Flashcard flip is grid-stack, not absolute-positioned faces:** `.flashcard-inner` (not
  `.flashcard`) is the rotator; `.flashcard` is the perspective container **and** the element the
  2026-07-07 carousel translates via inline styles — two distinct elements, don't conflate them. Faces
  use `grid-area: 1/1` so the card grows with long content instead of clipping it. `.fc-arrow` gained
  `flex-shrink: 0` at all widths; at ≤480px the arrows drop below the full-width card via `flex-wrap`
  + CSS `order` (tab order stays prev→card→next — a documented WCAG 2.4.3 nit at that one breakpoint).
- **`App._centerExamDot()`** (called from `renderExamDots()`, the single point all dot-moving flows
  funnel through) centers the mobile dot strip via `strip.scrollTo()` scoped to the dot container —
  **never `scrollIntoView`**, which was tried first and reverted because it drags the whole page's
  scroll on desktop whenever the strip sits below the fold.
- **Onboarding tour works on mobile:** `_updateStep()` opens the drawer (via `_setDrawerOpen`, gated)
  before positioning a sidebar-target step and closes it for the welcome step and on finish/skip;
  tooltip widths clamped to `innerWidth - 32`, vertical clamp measures real `offsetHeight`, a third
  "below the target" placement when neither side fits; `resize`/`orientationchange` listeners live
  only for the tour's duration. A drawer-just-opened step needs an extra `setTimeout` (50ms
  reduced-motion / 250ms normal, **never `transitionend`**) before measuring — the drawer's transform
  transition hasn't settled when position is computed synchronously.
- Gate: `scripts/validate-responsive.js` (real-browser, manual pre-release) + the `N20`/`N20b`/`N20c`
  families in `verify-runtime.js`.

## Lesson Flow & Mobile FAB (2026-07-21)

Two usability defects reported on a real device after the mobile round. Spec/plan under
`docs/superpowers/` for `2026-07-21-lesson-next-button-and-mobile-fab` and
`2026-07-21-lesson-advance-gating-design.md`.

- **Lesson bottom bar** went from `[← Volver] [Completada]` to `[Marcar como completada] [Siguiente
  lección: <tema> →]` (primary on the right). The bottom "Volver al curriculum" was an exact duplicate
  of the one in `.lesson-nav` (`index.html:342`) and was removed — the top one stays.
- **`App.advanceLesson(topicId, chapterId, nextTopicId)`** (formerly `completeAndAdvance`) **only
  navigates, and only if the lesson is already in `completedLessons`.** If not, guard clause → toast
  `warning` (`lesson_next_locked_toast`) and `return` without touching `completeLesson` or state. If
  completed, it branches: `navigateToLesson(chapterId, nextTopicId)` if there's a next topic, or
  `navigate('curriculum')` if it's the chapter's last lesson (**product decision, still current:** the
  flow **stops** at chapter close, it doesn't chain into the next chapter). The next topic is derived
  from `ch.topics` inside `renderLesson()` — **`js/content.js` is not touched.** The primary is
  emitted dimmed (`locked` + `aria-disabled="true"`, never a real `disabled` — so the click still
  reaches the guard and fires the toast) when the lesson isn't completed, and `completeLesson()`
  unlocks it **in place** on the same `#nextLessonBtn` without re-rendering. On a successful advance it
  does `window.scrollTo(0, 0)` (guarded by a `typeof` check for the mocked-DOM harness) so you don't
  land mid-lesson. **Deliberate revocation
  (same afternoon, after testing on a real device)** of the morning's complete-and-advance chaining:
  it gave XP as a side effect and made "Marcar como completada" meaningless. **XP lives exclusively in
  `completeLesson`.** Do not restore the chaining.
- **`.lesson-next-btn` uses `--primary-dark`, not `--primary`** (white on `#6C63FF` is 4.32:1, fails
  AA; on `#5a52d5` it's 5.83:1). So it does **not** reuse `.btn-primary`, which carries that
  pre-existing failure. Same criterion as `.bmc-fab`. In the 480 tier `.next-topic-title` is hidden
  (button becomes "Siguiente lección →").
- **Icon-only coffee FAB in ≤768px** (48px circle — with its text it overlapped the lesson buttons).
  Its accessible name moves to `data-i18n-aria="bmc_label"` **on the `<a>`** — compatible with the
  `N19` check that forbids `data-i18n` there (its regex requires `data-i18n=` with the immediate `=`,
  which `data-i18n-aria="` doesn't satisfy). The span is hidden with the descendant selector
  `.bmc-fab span`, **not** a dedicated class, because `N19` literally requires `<span
  data-i18n="bmc_label">`.
- **`.lesson-actions` gains `padding-bottom: calc(72px + env(safe-area-inset-bottom, 0px))`** in
  ≤768px (48px circle + 24px offset). Deliberately only on the lesson view. **Since 2026-12-05 it
  is `calc(132px + …)`**: the feedback circle stacks above the coffee one at 84px, so 84 + 48 = 132
  keeps both off the lesson buttons at the end of the scroll (`N19`/`N21` updated to the new value).
- **Presence guard in the CSS-order checks (`N19`/`N21`).** The "new rules come before the
  reduced-motion block" check used `cssSrc.indexOf(selector) < cssSrc.indexOf('@media
  (prefers-reduced-motion')`; if `selector` is absent, `indexOf` returns `-1` and `-1 < anything` is
  `true` — the check passed vacuously even if the whole rule was deleted. Both checks now anchor to
  `/\.selector \{/` (a real rule, not any mention — a comment mentioning the selector used to satisfy
  a naive `includes(selector)`). **Lesson: always anchor to `/\.selector \{/`, never
  `includes(selector)`.**
- Gate: the `N21` family (17 checks — 2 behavioral: they load a real `App` via `loadApp()`,
  monkeypatch `navigateToLesson`/`showToast`, and call `App.advanceLesson()` for real, first with
  `completedLessons = []` asserting no-nav + toast, then with the lesson added asserting nav), plus
  the re-anchored `N19` and the new cascade assert in `validate-responsive.js`.

## Celebración de módulo + diploma de campus (2026-07-25)

Modal centrado al completar módulos. Spec:
`docs/superpowers/specs/2026-07-25-chapter-completion-celebration-design.md`.

- **Disparo en `completeLesson` → `App._maybeCelebrate(chapterId)`**: al llegar un
  capítulo al 100% (aunque se complete en desorden), una sola vez por usuario —
  `state.celebratedChapters` (array) y `state.diplomaShown` (bool), persistidos en el
  JSONB existente (sync intacto). Si con él los 6 quedan al 100% → **diploma**, que
  sustituye a la card (nunca dos popups). Guard de migración dentro de
  `_maybeCelebrate` (estados legados y copias de nube sin los campos nuevos) — no en
  `loadState`, que no fusiona defaults sobre estados guardados.
- **`#celebration-modal`** estático en `index.html` (patrón avatar-modal: Escape con
  listener propio + exclusión en la rama drawer del keydown delegado, clic en scrim,
  foco al CTA al abrir y de vuelta al cerrar). Interior por JS: card «Camino de
  módulos» (`_chapterCardHtml`) o diploma (`_diplomaHtml`, clase `diploma`).
- **CTA de la card** → primera lección pendiente del siguiente capítulo (escaneo solo
  hacia delante; sin pendientes posteriores → curriculum). **CTA del diploma** →
  `navigate('simulator')`.
- **Fecha del diploma vía `i18n.t('date_locale')`** (`es-ES`/`en-US`), no un ternario de
  idioma — el plan original proponía `lang === 'es' ? 'es-ES' : 'en-GB'`, revisado y
  corregido durante la implementación porque reinventaba un mecanismo ya existente
  (usado también en `activityLog`) e introducía el patrón `i18n.lang === 'es' ? … : …`
  que este documento marca como drift.
- **Sin celebración retroactiva (decisión deliberada):** el disparo vive dentro de
  `completeLesson()`, que no se re-ejecuta sobre lecciones ya marcadas. Un usuario con
  un capítulo ya completo antes de este despliegue no verá su card al recargar; si
  tenía **los 6** completos, nunca disparará el diploma automáticamente (nadie vuelve a
  marcar la última lección). Ningún catch-up retroactivo implementado — quedaría como
  trabajo nuevo si se necesita.
- **Confetti solo en el diploma**, generado por JS con guard
  `matchMedia('(prefers-reduced-motion: reduce)')` (patrón `_slideFlashcard` — con
  reduce NO se genera ninguna pieza); autolimpieza a los 6s y al cerrar.
- **`_getDisplayName()`** — resolución del nombre extraída de `updateSidebar` (IIFE)
  y reutilizada por el diploma **con `escapeHtml`** (dato controlable por el usuario).
- **`.toast-container` subió a `z-index: 6000`** (antes 1000): los toasts de
  logro/level-up saltan en el mismo `completeLesson` que abre el modal (5000) y deben
  verse sobre su scrim. Siguen bajo el onboarding (9999+).
- CSS en sección propia tras el avatar-modal; overrides móviles dentro del tier 480
  **con prefijo `#celebration-modal`** (especificidad de id — misma lección que
  `#avatar-modal .avatar-grid`; el tier va antes que la base en el archivo).
- Gate: familia **N23** en `verify-runtime.js` (i18n, markup/CSS anclado a
  `/\.celebration-card \{/`, XSS del nombre, guard reduced-motion, Escape/drawer, y
  comportamentales: card una vez, no-recelebración, diploma sustituye a la card,
  migración de estado legado).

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

## Clamp de scroll tras rotación en móvil físico (2026-08-06)

Bug reportado en dispositivo real (iOS Safari): con el scroll casi al final de una lección,
rotar retrato→apaisado→retrato dejaba la pantalla en blanco (solo el FAB del café visible —
fixed se pinta; el topbar sticky no, porque el viewport queda fuera de su contenedor) hasta
que un tap lo recuperaba. **Verificado como cerrado en el dispositivo real el mismo día.**
**El primer intento (clamp único de `scrollY` a los 250ms) NO lo arregló** — un overlay de
diagnóstico temporal en el dispositivo (`?debugrotate` en la URL; ya retirado, recuperable
de la historia con `git log -S debugrotate`) capturó el mecanismo real: a los 250ms WebKit todavía
reporta un estado sano (`scrollY = max`), la corrupción llega DESPUÉS, y su firma es el
**visual viewport desanclado del layout viewport** — `visualViewport.offsetTop = 2913` (debe
ser ~0 sin pinch-zoom) con `scrollY = 4719 = layout 1806 + drift 2913`. El tap funciona
porque re-engancha el visual viewport; el fix lo reproduce programáticamente.

- **`App._clampScrollAfterRotate()`** — detecta el estado roto por dos vías: `scrollY > max`
  **o** `visualViewport.offsetTop > 1` sin pinch-zoom; con zoom real (`scale > 1.001`) no
  toca nada (un offsetTop grande ahí es legítimo). Re-sincroniza a la posición real del
  layout viewport (`vv.pageTop - vv.offsetTop`, clampada al documento) con un **nudge de DOS
  `scrollTo` con valores distintos** — uno solo al valor vigente se optimiza a no-op y no
  re-engancha el visual viewport. `behavior: 'auto'` explícito (el `html { scroll-behavior:
  smooth }` global lo haría animado). No-op absoluto en rotaciones normales. Guard `typeof
  window.scrollTo` para el arnés.
- **Listener sobre `matchMedia('(orientation: portrait)')`** en `App.init()`, junto al de
  768px y con sus mismos guards — la mq de orientación, no la de 768px, porque el apaisado
  de un móvil pequeño (p. ej. iPhone SE, 667px) no cruza ese breakpoint. Programa una
  **ráfaga de chequeos a 250/700/1300/2000ms** (no uno solo — la lección del primer intento:
  la corrupción llega tarde y un chequeo único la esquiva; nunca `transitionend`).
- No reproducible en Chromium/Playwright ni en el arnés (quirk de WebKit) — la verificación
  fue manual en el dispositivo físico: primero con el overlay `?debugrotate` como
  herramienta de evidencia (capturó la firma del drift), después confirmando que la
  pantalla se recupera sola sin tap con el fix v2. El overlay se retiró tras el cierre;
  si un bug similar reaparece, recuperarlo de la historia en vez de reescribirlo.
- Gate: familia **N26** en `verify-runtime.js` (estáticos: listener registrado, ráfaga
  250/700/1300/2000, `behavior:'auto'`; comportamentales: nudge de 2 scrolls acabando en
  max sobre-scrolleado, no-op en rango, re-sync con drift del visual viewport, respeto del
  pinch-zoom, clamp a 0 con documento corto, no-op sin `scrollTo`).

## Ranking global por XP (2026-08-06)

Nueva categoría **«Ranking»** en el nav: clasificación global por XP acumulado, opt-in
explícito. Spec completa (decisiones, SQL, flujos, fuera-de-alcance):
`docs/superpowers/specs/2026-08-06-ranking-design.md`.

**Enfoque: tabla dedicada, `user_progress` intacto.** Se descartaron una función
`security definer` sobre `user_progress` (riesgo innecesario sobre los datos de progreso
reales) y un backend agregador (sobredimensionado). `leaderboard` es una **proyección**
`{display_name, xp}` refrescada por el ciclo de sync existente — `App.state.xp` sigue
siendo la única fuente de verdad del XP.

**Modelo de datos (SQL de dashboard, tarea manual — mismo procedimiento que la
verificación RLS de `user_progress` del 2026-07-02, aplicado y verificado por Jorge:
listado real de `pg_policies` comprobado, no solo el toggle "RLS enabled"):**

```sql
create table public.leaderboard (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 30),
  xp           integer not null default 0 check (xp >= 0 and xp <= 500000),
  updated_at   timestamptz not null default now()
);

alter table public.leaderboard enable row level security;

create policy "leaderboard_insert_own" on public.leaderboard
  for insert to authenticated with check (auth.uid() = user_id);
create policy "leaderboard_update_own" on public.leaderboard
  for update to authenticated using (auth.uid() = user_id);
create policy "leaderboard_delete_own" on public.leaderboard
  for delete to authenticated using (auth.uid() = user_id);
create policy "leaderboard_select_all" on public.leaderboard
  for select to authenticated using (true);

create index leaderboard_xp_desc on public.leaderboard (xp desc);
```

- **`xp <= 500000` es una cota de cordura anti-flexing, no un máximo teórico:** el XP es
  acumulable sin techo (reto diario, flashcards, exámenes repetibles); 500 000 solo mata
  valores absurdos inyectados por consola (el top real hoy ronda ~3 000). El fraude fino
  (inflarse dentro de la cota) no se puede impedir sin backend propio — el cliente escribe
  su propio XP; riesgo asumido para un soft launch, igual que hoy puede falsearse el
  progreso propio. **Sin anti-fraude retroactivo más allá de este `CHECK`** — decisión
  deliberada de alcance (ver la spec, "Fuera de alcance").
  `on delete cascade` limpia la fila sola al borrar el usuario en Supabase.
- **Solo usuarios autenticados** (`to authenticated` en las cuatro políticas) — nunca
  público anónimo, ni siquiera de solo lectura.
- **Sin periodos** (no hay ranking semanal/mensual): no existe historial de XP con fechas
  y no se introduce uno para esto — clasificación única por XP total acumulado.

**Estado nuevo en `App.state`:** `rankingOptIn` (bool, default `false`) y `rankingName`
(string, default `''`); viajan en el JSONB existente de `user_progress` → multi-dispositivo
y conflict-resolution gratis (nada nuevo que sincronizar).

**Flujos** (`js/app.js`, sección `/* ===== RANKING (2026-08-06) ===== */`):
- **Opt-in** (`App.rankingJoin(name)`): valida 1–30 chars (toast `rk_name_invalid` si no),
  upsert a `leaderboard` con `{user_id, display_name, xp, updated_at}`, `rankingOptIn = true`,
  `saveState()`.
- **Cambio de nombre** (`App.rankingRename(name)`): mismo upsert; **no toca el flag** —
  reutiliza `_rankingUpsertSelf` sin poner `rankingOptIn = true` de nuevo (un fallo de
  validación en un rename no debe activar accidentalmente el opt-in de alguien que ya
  estaba dentro, ni un rename exitoso reactivar a quien ya salió).
- **Opt-out** (`App.rankingLeave()`): `DELETE` de la fila propia, `rankingOptIn = false`,
  **`rankingName` se conserva** en el estado por si vuelve a entrar (no se limpia).
- **Render** (`App.renderRanking()`): `SELECT user_id, display_name, xp ORDER BY xp DESC
  LIMIT 50` (`user_id` va en el `SELECT` para poder identificar cuál fila, si alguna, es la
  propia) con `count: 'exact'` (total M en la misma petición); si el usuario participa y no
  aparece en el top, una segunda consulta `head: true` cuenta filas con `xp > <mi xp>` →
  «Tu posición: #N / M» (N = superiores + 1). Fila propia resaltada (`.rk-me` + tag
  `rk_you`) cuando sí aparece. Degradación sin excepción: sin `supabaseClient` → mensaje
  `rk_offline`; `SELECT` en error → `rk_error`; tabla vacía → `rk_empty`; mientras carga →
  `rk_loading`.

**Actualización del XP — enganchada al sync existente (`js/sync.js`).**
`Sync._pushRanking(userId, state)` se llama desde `_push` **justo después de
`this._dirty = false`** (progreso de `user_progress` ya confirmado), gated por
`state && state.rankingOptIn`. Tiene su **propio `try/catch`** — un upsert de ranking que
revienta nunca lanza hacia `_push` ni contamina/bloquea el push de progreso real (verificado
en aislamiento, no solo dentro de `_push`, porque un `catch` exterior podía enmascarar uno
interior roto — la razón de que exista el check "en aislamiento" de N27 más abajo).
**El flush keepalive de `visibilitychange` NO replica el upsert del ranking** (decisión
deliberada de la spec, "mantenerlo simple"): al cerrar la pestaña dentro del debounce de 4s
solo el progreso se garantiza vía keepalive; la tabla del ranking se pone al día en el
siguiente sync con sesión abierta — el desfase es aceptable en un ranking, no en el progreso.

**XSS — el punto crítico de esta feature.** Los `display_name` que se renderizan son datos
elegidos por *otros* usuarios y llegan a `innerHTML`. **Todo `display_name` ajeno pasa por
`escapeHtml()` sin excepción** (incluido dentro de atributos `value="…"`, no solo texto de
nodo) — misma disciplina que el resto del repo (avatar/activityLog/examHistory,
2026-07-04). El XP ajeno pasa por `Number(r.xp) || 0`, nunca interpolado crudo. Gate-
protegido con un check comportamental que renderiza un `display_name` malicioso
(`<img onerror=…>`) y confirma que el HTML resultante lo contiene escapado.

**Editing hazards que un agente debe conocer:**
- **Guard de migración en el punto de uso, nunca en `loadState`.** `_rankingEnsureState()`
  rellena `rankingOptIn`/`rankingName` con defaults justo antes de usarlos — la misma
  lección que `celebratedChapters` (2026-07-25): `loadState` no fusiona defaults sobre
  estados guardados, así que un guard ahí no cubre estados legados ni copias de nube.
  Cualquier método de ranking nuevo debe empezar llamando a `_rankingEnsureState()`, no
  asumir que el campo existe.
- **`_pushRanking` vive *después* de `this._dirty = false` dentro de `_push`, nunca antes
  y nunca en `flushNow`/el listener `visibilitychange`.** El gate `_reconciled` (2026-07-22,
  ver Persistencia arriba) sigue viviendo solo en `saveState`/`flushNow`/`visibilitychange`
  — `_pushRanking` no necesita su propio gate porque solo se alcanza desde dentro de `_push`,
  que ya pasó por él.
- **El mock de Supabase del arnés (`makeSupabaseMock` en `scripts/verify-runtime.js`) es
  thenable, no solo query-builder.** `from(table)` registra `calls.upserts` como
  `{table, ...row}` (aplanado, no anidado) y `calls.deletes` como `[{table}]`; la cadena
  soporta `.order()/.limit()/.gt()/.eq()` y resuelve vía `.then(resolve)` consumiendo
  `opts.selectQueue` en orden — retrocompatible (N1/N2/N22 intactos). Un test de ranking
  nuevo que necesite una respuesta concreta de `SELECT` debe empujarla a `selectQueue`, no
  asumir un resultado por defecto.
- **`#i-podium` no está protegido por N17.** El check N17 hardcodea la lista original de 26
  símbolos del sprite I8; un símbolo añadido después (como `#i-coffee`/N19 y ahora
  `#i-podium`) se protege desde su propia familia — aquí, **N27**. No añadir `#i-podium` a
  la lista de N17 pensando que así queda cubierto; ya lo está, solo que desde otro sitio.
  Y no es `#i-trophy` — ese símbolo ya existe y lo usa el nav de Logros.
- **El tercer caso del cascade trap de especificidad de id.** Igual que
  `#avatar-modal .avatar-grid` (2026-07-21) y `#celebration-modal .celebration-card`
  (2026-07-25): el tier `≤480px` vive ANTES de la sección base `RANKING` en
  `css/styles.css` (el tier ~1536, la sección base ~2472), así que a igual especificidad
  la regla base posterior ganaría por orden de fuente. Los overrides del tier llevan
  **prefijo `#view-ranking`** (`#view-ranking .ranking-optin`, `#view-ranking
  .ranking-table th/td`) precisamente para ganar por especificidad de id en vez de
  depender del orden — una ronda de revisión encontró las reglas sin prefijo como CSS
  muerto antes de este fix. **No "simplificar" quitando el prefijo** — reintroduce el bug.
  Lección general (repetida ya tres veces): fusionar o mover un bloque de media query
  cambia su posición en la cascada — comprobar qué reglas posteriores estaba ganando antes
  de tocarlo.
- **Resurrección del opt-out en multi-dispositivo (aceptada, inherente al "más reciente
  gana").** Un usuario sale del ranking en el dispositivo A (`rankingLeave()` borra su fila
  y pone `rankingOptIn = false`); si el dispositivo B tenía `rankingOptIn: true` desatualizado
  en su copia local y luego genera progreso propio, su push (más fresco) vuelve a hacer
  `upsert` de la fila vía `_pushRanking` — la salida queda revertida sin que nadie la pidiera
  de nuevo. Autoconsistente (el estado sincronizado dice `rankingOptIn: true`, coherente con
  la fila reaparecida) y aceptado para el modelo de conflictos existente (mismo criterio que
  "más reciente gana" en `Sync.loadState`) — no es un bug a corregir, se documenta para que
  un futuro agente no lo redescubra como tal.

**Privacidad (mismo commit — regla del repo):** sección "Ranking voluntario"/"Voluntary
ranking" en `privacy.html` ES/EN — qué se publica (nombre elegido + XP), a quién (solo
usuarios autenticados), que el nombre es editable y que salir borra el dato de inmediato;
fecha "última actualización" al 2026-08-06. La página estila ahora también `h3` (solo
estilaba `h2` y los encabezados nuevos salían más grandes que su sección — jerarquía
invertida, cazada por el review final).

**Pulido post-lanzamiento (mismo día, reporte de Jorge en desktop real):**
`.ranking-optin`/`.ranking-controls` llevan `max-width: 560px` — sin él, el panel del
opt-in (campo + botón) se estiraba de extremo a extremo del contenido (~1400px) en
desktop. Mismo criterio de tarjeta compacta que la `.auth-card` de la landing; en móvil
no cambia nada (el contenedor ya es más estrecho que el tope). La tabla del top-50 queda
deliberadamente a ancho completo. En móvil (reporte de Jorge en dispositivo real,
2026-08-07): en `.ranking-controls` el input del nombre compartía fila con los dos
botones y con `min-width: 0` se encogía a ~60px en vez de saltar de línea (de "Jorge
Indi" solo se veía "Joi") — en el tier 480, `#view-ranking .ranking-controls
#rkNameInput` pasa a `flex-basis: 100%` (fila propia) y los botones a `flex: 1` (segunda
fila a partes iguales). Se descartó mostrar iniciales: el campo es el input editable del
rename, no un display. Check propio en N27. Verificado en producción con los tres gates
de CSS.

**Gate: familia N27 en `scripts/verify-runtime.js`** (24 checks) — i18n (`rk_*` +
`nav_ranking` definidas y pareadas ES/EN); estáticos (símbolo `#i-podium` en el sprite,
nav-item e `id="view-ranking"` con `#rankingContent`, `navigate()` despachando
`renderRanking()` + `titleMap`); comportamentales de estado (guard de migración
`_rankingEnsureState` sobre estado legado, join valida y persiste, nombre vacío/de 31 chars
rechazado sin tocar Supabase, leave hace `DELETE` y conserva el nombre, fetch calcula
posición como superiores + 1); XSS (`display_name` malicioso escapado); sync (con `optIn`
el push sube progreso y LUEGO ranking, sin `optIn` no toca `leaderboard`, un upsert de
ranking que revienta no propaga ni bloquea el push de progreso, y `_pushRanking` en
aislamiento nunca lanza); css/responsive (`.ranking-table` **anclada a regla real, nunca
`includes()`** — lección N19/N21 — antes del bloque reduced-motion, targets ≥44px, fila
propia resaltada, la vista `ranking` entra en el barrido de `validate-responsive.js`,
overrides del tier 480 con el prefijo `#view-ranking`).

## Doble icono TTS en iOS Safari al girar la flashcard (2026-08-11)

Bug reportado en iPhone físico (visto en iOS 26 y 18; Android/Blink y Chrome responsive
correctos): al girar la flashcard, el botón TTS de la cara oculta se veía **en espejo** en la
esquina opuesta (bottom-left, reflejo del bottom-right real) — dos iconos de sonido en la cara
trasera. **Verificado como cerrado en ambos dispositivos iOS el mismo día.**

- **Causa raíz:** WebKit no aplica el culling de `backface-visibility: hidden` de la cara a
  hijos posicionados que promociona a capa de composición propia (`.fc-tts-btn` es
  `absolute` + `z-index: 2`). El texto de la cara se oculta bien (no tiene capa propia); solo
  el botón "atraviesa" la carta girada. Mismo patrón que el clamp de rotación (N26): quirk de
  WebKit invisible para Chromium/Playwright/arnés — la verificación es manual en dispositivo.
- **El primer intento NO funcionó — no volver a él:** declarar `backface-visibility: hidden`
  en el propio `.fc-tts-btn` (el fix "estándar" documentado para este bug) se desplegó y
  falló en dispositivo real en iOS 18 y 26 — WebKit tampoco lo respeta en el hijo con capa
  propia. La declaración se conserva en la regla como cinturón, comentada como tal.
- **Fix real — determinista, sin depender del culling 3D:** dos reglas en la sección
  FLASHCARD TTS BUTTON de `css/styles.css` ocultan con `visibility: hidden` el botón de la
  cara no visible según el estado: `.flashcard-inner.flipped .flashcard-front .fc-tts-btn` y
  `.flashcard-inner:not(.flipped) .flashcard-back .fc-tts-btn`. La clase `.flipped` que ya
  gobierna el giro es la única fuente de verdad. Bonus a11y: el botón de la cara oculta deja
  de ser tabulable (antes ambos estaban en el orden de tabulación). El `transition: all` del
  botón suaviza el cambio a mitad de giro; con reduced-motion el bloque global lo hace
  instantáneo. La sección TTS (~2700) sigue antes de la cadena final del tail
  (`pointer: coarse` → `.bmc-fab` → reduced-motion → `:focus-visible`) — orden intacto.
- Gate: familia **N28** en `verify-runtime.js` (3 checks estáticos anclados a regla real: las
  reglas de visibility por estado — el fix real —, el backface del botón como cinturón, y el
  backface de las caras como mecanismo base del flip).

## Auditoría de seguridad y rendimiento (2026-11-16)

Revisión por lectura de código (sin sondear producción ni Supabase) más arreglos en el mismo día.
Informe completo con cada hallazgo, evidencia y estado: `docs/audit-2026-11-16-security-performance.md`.
Gate: familia **N30** en `verify-runtime.js` (prueba negativa hecha: los checks de S1 fallan con el
`auth.js` anterior).

**Arreglado en código:**
- **S1, cambio de cuenta sin recargar** (logout A → login B en la misma pestaña). La rama `else` de
  `_onAuthSuccess` tomaba la frescura de `App.state`, que todavía era el de A. Su sello reciente
  hacía que `Sync.loadState` diera por "más nueva" una copia local vieja de B y **la subiera
  encima del progreso real de B en la nube**. Además, durante la ventana de red B veía (y podía
  guardar bajo su clave) el estado de A, y `AvatarSelector` seguía apuntando a A. Ahora esa rama
  carga primero la copia local **del usuario que entra** y usa su sello pre-init (mismo criterio
  N22). `AvatarSelector.setUser(id)` re-apunta sin re-registrar listeners (`init()` no es
  idempotente). `SIGNED_OUT` suelta la cuenta: `CAMPUS_USER_ID = null`, cancela el push pendiente,
  resetea `_dirty`/`_reconciled`/`_importedInWindow` y para el temporizador de examen.
  **Restricción:** la rama re-login nunca debe leer la frescura de `App.state`.
- **S2, backup malicioso que dejaba la app muerta.** `_applyBackup` solo validaba el primer nivel:
  `examHistory: [null]` se guardaba (local + nube) y reventaba el primer render en **cada**
  arranque, antes de registrar los listeners, así que la víctima ni siquiera podía volver a
  importar. Ahora `App._sanitizeBackupState()` reconstruye el estado sobre `App._defaultState()`
  solo con campos conocidos y bien tipados (rechazo total si algo no cuadra, como antes),
  deduplica lecciones, recorta longitudes y aplica `xp ≤ 500000` (la misma cota que el `CHECK` de
  `leaderboard`). **`rankingOptIn` nunca se importa:** publicar el nombre es un consentimiento y un
  fichero ajeno no puede darlo. Además `App.init()` envuelve el render inicial en try/catch para
  que un estado corrupto (de cualquier origen) no impida registrar los listeners.
- **S3, "¿Olvidaste tu contraseña?" no servía.** El enlace del email iniciaba sesión pero no había
  `PASSWORD_RECOVERY` ni `updateUser`, así que la contraseña nunca cambiaba. Ahora
  `#pwreset-modal` (patrón avatar-modal: dialog, Escape, foco, input de 16px, botones de 44px)
  llama a `auth.updateUser({password})`. **Detalle importante:** `type=recovery` se detecta en el
  hash en la carga de `auth.js`, ANTES de `createClient`, porque supabase-js consume el hash y
  puede emitir el evento antes de que `Auth.init()` se suscriba. El evento también se escucha
  (para cuando la app ya está montada). `redirectTo` del reset usa la URL limpia, como en OAuth.
- **S4:** `_pushKeepalive` solo da por guardado un 2xx.
- **S5:** el temporizador de examen calcula contra un `deadline` de reloj real. Antes contaba
  ticks de `setInterval`, que el navegador ralentiza con la pestaña oculta, y eso regalaba tiempo.
- **V3:** cabeceras de seguridad y CSP en `vercel.json` (ver Production Deployment, con la regla de
  mantener la CSP al día). **V4:** `permissions: contents: read` en el workflow de CI.
- **P1:** `defer` en los 13 scripts (ver Script Load Order). **P3:** preconnect a
  `fonts.gstatic.com` y retirada de Inter 300, que ninguna regla usa.

**Decidido no hacer:**
- **P2 (caché larga de estáticos):** sin paso de build no hay versionado de assets, y una caché
  larga mezclaría HTML nuevo con JS viejo tras un deploy. Vercel ya revalida con ETag (304), así
  que la ganancia era pequeña frente a ese riesgo.
- P4, P5 y P6 (escrituras repetidas de estado, ranking sin caché, re-render del glosario por
  pulsación) son imperceptibles con el tamaño actual. Quedan anotados en el informe.

**Pendiente del dueño (dashboard, no código):**
- **V1:** ✅ captcha **activo en producción** desde el 2026-11-16 (ver "Captcha Cloudflare
  Turnstile" abajo). La protección de contraseñas filtradas **no está disponible**: Supabase la
  reserva al plan Pro y el proyecto está en el gratuito. Queda inactiva.
- **V2:** comprobar si `user_progress.data` tiene tope de tamaño. Si no lo tiene, cualquier cuenta
  puede escribir blobs grandes vía REST. SQL propuesto en el informe.
- **V5:** ✅ resuelto. GitHub purgó los blobs de los PDFs (ver Repository).

## Captcha Cloudflare Turnstile + contraseñas filtradas (2026-11-16)

Reabre la Parte B2 del plan `docs/superpowers/plans/2026-07-04-monitoring-and-signup-abuse.md`:
la condición "lanzamiento público" se cumplió (repo compartido en Reddit). Integración nativa de
Supabase. Gate: familia **N31** en `verify-runtime.js`.

- **Site key en `js/config.js`** (`TURNSTILE_SITE_KEY`, pública por diseño, como la anon key).
  El widget de Cloudflare se llama "MyCampus ISTQB", en modo Managed y con hostname
  `mycampusistqb.vercel.app`. **La secret key vive solo en Supabase** (Auth → Attack
  Protection), nunca en el repo. Con la clave vacía, el captcha queda desactivado en el cliente.
- **Carga diferida y acotada:** `Auth._loadCaptcha()` inyecta
  `challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` desde `_showAuthScreen()`. Solo
  lo descarga quien ve la pantalla de acceso; un usuario con sesión nunca toca Cloudflare.
  **No está en `index.html`**, así que no entra en la cadena de `defer` (N30 P1 sigue con 14
  scripts desde el feedback del 2026-12-05). No tiene SRI posible porque el script es dinámico; es una excepción documentada en el
  plan B2.
- **Widget:** render explícito en `#authCaptcha`, dentro del `<form>` y antes del submit. Usa el
  tema `dark`, porque la landing es dark-only, y el idioma `i18n.lang`.
  - **Tamaño:** `compact` si el formulario mide menos de 300px (móvil de 320px); si no, `normal`.
  - **Trampa ya pisada:** el ancho se mide en el **formulario**, no en el contenedor. Vacío, el
    contenedor está en `display:none` (`.auth-captcha:empty`), mide 0 y el widget desbordaba la
    tarjeta en 320px.
- **Token de un solo uso:** viaja en `options.captchaToken` en `signInWithPassword`, `signUp` y
  `resetPasswordForEmail`, y `_resetCaptcha()` se ejecuta tras cada intento, salga bien o mal.
  - Google OAuth y `updateUser` (el modal de contraseña nueva) no lo necesitan.
  - Con el widget pintado y sin resolver, el envío se frena en cliente con el aviso
    `auth_captcha_required`.
- **Degradación:** si un bloqueador impide cargar el script, el estado pasa a `failed` y aparece
  un aviso que ofrece entrar con Google. El envío **no** se bloquea en cliente: decide el servidor.
  Con el captcha activo en Supabase, el email no funciona sin widget. Es un trade-off asumido;
  Google sigue disponible.
- **Errores traducidos:** el captcha fallido o caducado da `auth_err_captcha`. La contraseña
  filtrada (HaveIBeenPwned, "known to be weak") da `auth_err_weak_password`, y aplica también en
  el modal de recuperación.
- **CSP:** `challenges.cloudflare.com` está en `script-src` y en `frame-src` (el widget es un
  iframe). Verificado en Chromium real con la clave de prueba `1x00000000000000000000AA`:
  cero violaciones, el token llega en el cuerpo de `/auth/v1/token`, y no hay desborde a
  320/375/1195px.
- **`privacy.html`:** Cloudflare Turnstile figura como encargado del tratamiento (ES/EN), con la
  fecha actualizada al 16-11-2026.
- **ORDEN DE ACTIVACIÓN (B2.1), no invertir:** primero se despliega el cliente con la site key y
  después se activa el captcha en Supabase. Al revés, nadie puede entrar con email. Para
  desactivarlo en una emergencia: apagar el captcha en Supabase. No hace falta tocar código.
- **Estado (2026-11-16):** hecho en ese orden. El cliente se desplegó y se comprobó en producción
  con la clave real: el widget se pinta y Cloudflare acepta el hostname. Después Jorge activó el
  captcha en Supabase.
  - **Comprobación del enforcement:** un `POST /auth/v1/token?grant_type=password` con
    credenciales inventadas responde `400 captcha_failed`. Sin token da "no captcha_token
    found"; con un token falso, "invalid-input-response". Es decir, el captcha corta antes de
    mirar la contraseña.
  - En Chromium automatizado Cloudflare pide la casilla "Verifique que es un ser humano"; es lo
    esperado con un bot.
  - Las violaciones de CSP que salen en consola con el widget son de la CSP **interna del iframe
    de Cloudflare** (hosts `*.challenges.cloudflare.com`, sonda `data:`). No son de la nuestra:
    no "arreglarlas" tocando `vercel.json`.
- **Contraseñas filtradas: NO activas.** "Prevent use of leaked passwords" es solo del plan Pro y
  el proyecto está en el gratuito. El mapeo `auth_err_weak_password` queda en el código sin
  efecto. Alternativa gratuita aún no aplicada (decisión del dueño): en Supabase → Auth → Email,
  subir la longitud mínima y exigir tipos de caracteres. Si se activa, mapear el mensaje
  "Password should contain at least one character of each…" en `_getErrorMessage`.

## Racha: el día no contaba tras reconciliar con la nube (2026-12-04)

Bug reportado por una usuaria: con 14 días de racha falló el reto diario; al día siguiente acertó
y la racha volvió a 1. Reproducido con los módulos reales y cerrado. Gate: familia **N32** en
`verify-runtime.js` (prueba negativa hecha: los 6 checks fallan con el código anterior).

- **Causa raíz:** `updateStreakAndDate()` solo corría en `App.init` y en `addXP`. En cada recarga,
  `auth.js` arranca con la copia local (calcula bien la racha) y, al llegar la nube, la **sustituye
  entera**. En el uso normal de un solo dispositivo las dos copias tienen el mismo `_updatedAt`, el
  empate lo gana la nube y esta aún trae la `lastStudyDate` anterior: el cálculo del día se perdía
  y el `.finally` lo re-subía así. Resultado: **solo contaban los días con XP**. Un reto fallado no
  da XP, así que ese día se saltaba y al siguiente `addXP` veía un hueco y ponía la racha a 1.
- **Fix:** `App.updateStreakAndDate()` justo después de volcar la nube sobre `App.state`, en las dos
  ramas de `_onAuthSuccess` (arranque y re-login, incluido su `catch`). El `.finally` ya sube el
  resultado. `sync.js` y la regla "gana la copia más reciente" no se tocan.
- **Decisión de producto (Jorge):** responder el reto diario **cuenta como día aunque se falle**.
  `answerDailyChallenge` llama a `updateStreakAndDate()` + `checkAchievements()` + `updateSidebar()`
  en la rama de fallo (la de acierto ya lo hacía vía `addXP`). Abrir la app también sigue contando,
  como siempre fue la intención del código.
- El toast de bienvenida ("🔥 N días seguidos") evalúa la racha **al dispararse** (1s), no en
  `init`, para mostrar el valor ya reconciliado.
- **Regla para un agente:** cualquier campo **derivado de la fecha actual** que `App.init` calcule
  sobre la copia local se pierde cuando se aplica la nube; hay que recalcularlo tras el volcado.
- **No recupera rachas ya rotas:** la de la usuaria que lo reportó solo se restauraría a mano en
  Supabase (`user_progress.data.streak`/`lastStudyDate`).
- Sin arreglar (menor): con la pestaña abierta pasada la medianoche, la racha no se recalcula hasta
  la siguiente acción que la toque.
- Arnés: `loadApp()` expone ahora también `AvatarSelector` y `Onboarding` para poder stubearlos y
  recorrer la rama de arranque real de `_onAuthSuccess` (con `App.init` stubeado).

## Decoración navideña de la landing (2026-12-04)

Nevada, gorro de Papá Noel en el logo, banda «¡Felices fiestas!» y luces en el borde del hero,
**solo en la landing** (`#auth-screen`) y **solo del 1 al 25 de diciembre**, hora local del
visitante, **cada año**: el 26 se apaga sola y vuelve el 1-dic siguiente sin tocar código.
Gate: familia **N33** en `verify-runtime.js` + pasada con reloj fijado en `validate-responsive.js`.

- **Interruptor único: la clase `xmas` en `#auth-screen`.** `Auth._isXmasSeason(date)` (pura) y
  `Auth._applySeason()` en `js/auth.js`, llamada desde `_showAuthScreen()` **y desde
  `_showLoadFailure()`** (la ruta de CDN caído no pasa por `_showAuthScreen` y la landing sigue
  visible). Va en `auth.js` y no en un módulo nuevo para no tocar la cadena de 13 `defer` (14 desde 2026-12-05) (N30 P1).
- **Todo el adorno vive en el HTML/CSS, oculto por defecto** (`.lp-snow, .lp-xmas-hat,
  .lp-xmas-note { display: none }`) y visible solo bajo `#auth-screen.xmas`: fuera de fechas o sin
  JS no se ve nada. CSS en la sección de la landing (tras `.lp-lede`), nunca en el tail.
- **Nieve:** ~28 `<span class="lp-flake">` generados por JS en `#lpSnow` (capa `fixed`,
  `overflow: hidden`, `pointer-events: none`, `aria-hidden`) con estilos inline aleatorios
  (la CSP ya permite `style-src 'unsafe-inline'`). Círculos CSS, no emojis (N17). Con
  `prefers-reduced-motion: reduce` **no se genera ni un copo** (el resto, estático, sí se ve).
  Reabrir la landing no duplica copos; fuera de fechas se vacía.
- **Gorro:** SVG inline multicolor en `.lp-brand-icon` (no va al sprite `#i-*`, que es
  `currentColor`). **Luces:** `#auth-screen.xmas .lp-hero::before` con `radial-gradient`
  repetidos, estáticas.
- **Banda:** `lp_xmas_note` (ES/EN), color `#F6C2C2`: 12.5:1 sobre `--lp-bg` y 10.9:1 sobre el
  tono más claro del degradado del hero, verificado a mano (`validate-contrast.js` no ve la landing).
- **`validate-responsive.js` fija el reloj** (`page.clock.setFixedTime`) en 10-dic (320/1195:
  decoración presente, sin overflow, submit y CTA reciben el clic a través de la nieve) y en 26-dic
  (375: nada visible), así el gate no depende del día en que se ejecute. Ojo al medir con
  `scrollIntoView` en la landing: `html { scroll-behavior: smooth }` exige `behavior: 'instant'`.
- **También dentro de la app con sesión (2026-12-05):** gorro sobre el birrete del sidebar
  (`.app-xmas-hat`, mismo SVG con contorno fino `#B8B8CC` para que el ribete blanco se vea en el
  tema claro) y luces en el borde inferior del topbar (`#app-container.xmas .topbar::after`).
  `_applySeason()` marca también `#app-container` y se llama además al principio de
  `Auth.init()` (antes del early-return de CDN caído): el arranque con sesión nunca pasa por
  `_showAuthScreen`. Sin nieve dentro de la app (deliberado: distrae al estudiar).
  - **Las luces van DENTRO del topbar (`bottom: 0`), no colgando por fuera:** en ≤768px la
    búsqueda móvil se abre como barra `fixed` justo en `top: var(--topbar-h)` con z-index menor
    que el topbar (120), y unas luces colgantes la taparían.
  - Prefijo `#app-container` (id) en las reglas para no depender del orden de fuente frente a
    `.logo-icon`/`.topbar`, que viven ~1400 líneas antes. En móvil el logo queda bajo el topbar
    con el drawer abierto (ya era así), así que allí solo se ven las luces.
- **Para quitarla para siempre:** borrar el bloque CSS «Navidad», `#lpSnow`/`.lp-xmas-hat`/
  `.lp-xmas-note`/`.app-xmas-hat` del HTML, `_isXmasSeason`/`_applySeason` y sus tres llamadas, la clave i18n y N33.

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
- **Aún pendiente:** la prueba de `cf-connecting-ip` (dos envíos válidos en <10 min desde el
  mismo equipo con `X-Forwarded-For` distintos → el segundo debe dar 429). El aviso amarillo de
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
     Si da 200, la IP sale de XFF (falsificable) y el límite por IP no sirve.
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
