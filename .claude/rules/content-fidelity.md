---
paths:
  - "js/content.js"
  - "js/questions.js"
  - "scripts/validate-questions.js"
  - "scripts/validate-content.js"
  - "scripts/lib/**"
  - "docs/content-audit-report.md"
---

<!-- Moved verbatim from CLAUDE.md on 2026-12-05 to keep CLAUDE.md under the 150k-char limit. Loaded automatically by Claude Code when working on the paths above. -->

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
