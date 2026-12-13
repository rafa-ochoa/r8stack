# Repository and skill-contract audit

Tracking: PER-255. Index: [evaluation records](README.md). Audit date: 2026-12-05. Audited revision: `9463af5652db43422bc5fb995ab1e62bf25f0ead` (`main`, clean working tree).

This audit separates **observed** evidence (a command was run during the audit and its output is recorded here) from **claimed** evidence (a document says something exists or works, but nothing was executed to establish it). Documented capabilities are not new implementation gaps; they are listed so later work reuses them.

## Commands run and observed results

Environment: Linux container, Node.js `v22.23.5`, git checkout of the revision above.

| Command | Observed result |
| --- | --- |
| `node --test test/validate-skill-evaluations.test.mjs test/installation-docs.test.mjs` | 24 tests, 24 pass, 0 fail (≈160 ms) |
| `node scripts/validate-skill-evaluations.mjs` | `Skill evaluation policy: valid` |
| `node --test test/` | **Fails** (`not ok 1 - test`, `ERR_TEST_FAILURE`). On Node 22 a directory argument is treated as a test file, so the directory form is not a supported way to run the suite. CI lists files explicitly and is unaffected. |
| `git log --oneline \| wc -l` | 29 commits; every commit is authored by the owner |

CI (`.github/workflows/validate-skills.yml`) runs on pull requests and pushes to `main`: the two test files above plus the evaluation validator, on Node 22. No CI job calls a model, installs a skill, or publishes anything.

## Executable inventory

| Script | What it actually checks | Tested by |
| --- | --- | --- |
| `scripts/validate-skill-evaluations.mjs` | Each skill has `SKILL.md` with a matching `name`, a `README.md`, ≥3 positive / ≥2 negative triggers, ≥3 behavior evaluations with unique positive integer IDs, an overlap review naming catalog skills; every local Markdown link and image resolves inside the repository | 15 tests in `test/validate-skill-evaluations.test.mjs` |
| `scripts/validate-feature-map.mjs` | Structure of a feature map: 40-char revision, risk, unique flow IDs, evidence kinds, a command for test evidence, a path for other evidence, allowed statuses | 2 tests |
| `scripts/evaluate-skill.mjs` | Compares **recorded** baseline/candidate observations: ≥3 runs per side, every fixed case exactly once, stable `met` → non-`met` is a regression, unstable outcomes are `inconclusive`, verdict always requires human approval | 2 tests |
| `test/installation-docs.test.mjs` | Published `pnpm dlx skills add/update` commands name this repository and existing skills; no former project names | 3 tests |

## Skill contracts

Context cost is the file size divided by four, a rough token estimate. It is a comparison aid, not a measured tokenizer count.

| Skill | Triggers (+/−) | Behavior evals | Entry point | References | Contract summary |
| --- | --- | --- | --- | --- | --- |
| judgment-led-delivery | 7 / 3 | 5 | 14.1 KB (~3.5k tok) | 5.6 KB | Decide, build, refine, verify a user-facing outcome; honest reporting |
| verified-delivery | 4 / 3 | 10 | 10.2 KB (~2.5k tok) | 9.9 KB | Revision-bound evidence, exact-`head_sha` CI consumption, ≤3 review-and-fix rounds, never merges or deploys |
| verify-regression-tests | 3 / 2 | 12 | 4.7 KB (~1.2k tok) | 2.5 KB | Working → broken → restored proof of a named test; caught/missed/inconclusive/untestable |
| enforceable-guardrails | 5 / 5 | 7 | 4.0 KB (~1.0k tok) | 3.7 KB | One narrow executable check at the root cause, unsafe-rejected and valid-accepted proof |
| efficient-execution | 3 / 2 | 4 | 6.5 KB (~1.6k tok) | 2.5 KB | Optimization trials with a safety floor and rollback; Mods are experiments |
| skill-engineering | 3 / 2 | 3 | 4.0 KB (~1.0k tok) | — | One hypothesis, fixed evaluations, human approval for promotion |
| delivery-flow | 3 / 2 | 7 | 4.4 KB (~1.1k tok) | — | Explicit coordinator that prepares handoffs; does not invoke skills |

Loading every entry point costs roughly 12k tokens; references are loaded only on demand (progressive disclosure is in place).

## Observed versus claimed

| Claim (source) | Status |
| --- | --- |
| Evaluation prompt sets are well formed (README, harness doc) | **Observed**: validator passes and is tested |
| The comparison runner rejects regressions and never promotes (harness doc) | **Observed** at unit level: two tests; never run on real agent observations |
| Agent adapters are out of scope (README, architecture) | **Observed**: no adapter code exists |
| Feature maps are revision-bound (README) | **Partly observed**: the validator checks the SHA format only. It does not compare the SHA with the current checkout or check that commands ran |
| verify-regression-tests produces working/broken/restored proof | **Claimed**: it is an instruction contract; no script automates or records the comparison |
| verified-delivery consumes CI evidence for the exact revision | **Claimed**: instruction contract; no receipt format or validator rejects stale evidence |
| enforceable-guardrails proves unsafe-rejected / valid-accepted | **Claimed** per use; the skill itself has no guardrail fixtures in this repository |
| Mods and dashboard | **Planned**, correctly labelled as not installed |

## Feature maps, ADRs and agent instructions

- There is one feature-map example (`examples/feature-map.json`) and a structural validator. There is no catalog of primitives and no `AGENTS.md` / `CLAUDE.md` in the repository. `docs/r8stack.md` acts as the single decision record (no numbered ADRs).
- A machine-readable catalog would duplicate what `skills/*/SKILL.md` front matter and `evals.json` already encode. Direct discovery (`ls skills`, reading front matter) costs a few hundred tokens for seven skills. **Recommendation: no new catalog** until the skill count or cross-references grow enough to make stale references a measured problem.
- Freshness: all Markdown links resolve (validator observed). There is no check that prose referencing a script or flag stays accurate; this audit found none stale.

## Historical research reconciliation

`docs/r8stack.md` already records the two earlier design themes: low friction with no heavy control plane, and measured, human-approved learning. enforceable-guardrails and verified-delivery already cover the "convert recurring corrections into tested rules" and "evidence for the exact revision" themes. A checkpoint pattern (compact review handoff, saved resume state) overlaps with verified-delivery's review-ready result and delivery-flow's handoff record; the remaining gap is a machine-readable receipt, tracked in PER-257/PER-263.

## Gaps verified by this audit

1. **No revision-bound evidence format.** Nothing rejects stale or missing evidence mechanically. → PER-257.
2. **No executor for verification commands.** All evidence is agent-reported. → PER-258.
3. **Regression proof is manual.** → PER-259.
4. **`node --test test/` fails on Node 22.** Low impact; CI and CONTRIBUTING already list files explicitly.
5. **Guardrail maturity hierarchy** (architecture/API → static analysis/types → executable verification → prose → human judgment) is implicit in enforceable-guardrails ("prefer a product invariant, type, test, linter rule … over another reminder") but not stated as an ordered ladder. Changing the skill requires `skill-engineering` evidence, so this audit records the proposal instead of editing the skill.
6. **Deprecated-pattern baselines (ratchets)**, import-boundary and React effect/timer pilots need a target codebase with React code. This repository has none; they belong in a product repository pilot (Mempo first).

## Limitations

- Single environment (Linux, Node 22.23.5); macOS and Windows were not run.
- Token estimates are byte-based approximations.
- No agent was run against the skills; skill effectiveness is not assessed here.
- Reconciliation relies on the existing decision record and the strategy page; no external sources were re-reviewed.

## Verdict (2026-12-05, revision `9463af5`)

**Pass** for the audit acceptance criteria: exact revision, actual commands and outputs, CI/test/script inventory, seven contracts, gaps, and observed-versus-claimed distinctions are recorded. **Go** for the next foundation steps (PER-257 evidence schema, PER-258 runner). **No-go** for a new primitive catalog or skill edits from this audit alone.

## Re-audit and evaluation extension (2026-12-06)

Audited revision: `d0a3a0c6a2ce29a47b9e9ff18133010d6f33a731` (local branch, clean working tree) plus the changes in the PER-255 commit that adds this section. Environment: Linux container, Node.js `v22.23.5`, pnpm `10.28.0`. Every number below comes from a command that can be run again; none is copied from another document.

### Commands run and observed results

| Command | Observed result |
| --- | --- |
| The `node --test …` file list from `.github/workflows/validate-skills.yml` (14 files after this change) | 110 tests, 110 pass, 0 fail, 0 skipped (≈162 s; the browser checks dominate) |
| `node scripts/validate-skill-evaluations.mjs` | `Skill evaluation policy: valid` |
| `node scripts/audit-repository.mjs` | 7 skills, 53 Markdown files, 91 path/command/anchor references checked, 0 stale; exit 0. The first draft of this section had 5 stale paths (fixture-relative paths written without their folder); the check caught them and they were fixed |
| `node scripts/guardrail-pilot.mjs test/fixtures/guardrail-pilot` | `Guardrail pilot: no new violations` (2 baselined deprecated calls) |
| `node scripts/validate-feature-map.mjs examples/feature-map.json` | `Feature map: valid` (now with a behavior model) |

### Gaps from the first audit, re-checked

| Gap (2026-12-05) | State at `d0a3a0c` | Evidence |
| --- | --- | --- |
| 1. No revision-bound evidence format | Closed by PER-257 | `test/evidence.test.mjs` passes in the suite above |
| 2. No executor for verification commands | Closed by PER-258 | `test/runner.test.mjs` passes |
| 3. Regression proof is manual | Closed by PER-259 | `test/regression-proof.test.mjs` passes |
| 4. `node --test test/` fails on Node 22 | Still true; `pnpm test` uses the `test/*.test.mjs` glob and CI lists files | Low impact, unchanged |
| 5. Guardrail maturity ladder | Evaluated through `skill-engineering`; not applied | [Skill revisions](skill-revisions.md): baseline already met the cases, candidate kept as a tag |
| 6. Ratchets, import boundaries, effect/timer misuse | Piloted on fixtures in this repository (below); a product-repository pilot is still the real test | `test/guardrail-pilot.test.mjs` |

### Machine-readable catalog compared with direct discovery

Measured by `scripts/audit-repository.mjs`:

- A minimal catalog (`name`, `description`, `path` for each skill) is 4,292 bytes. Reading the seven front-matter blocks plus the directory listing directly is 3,988 bytes. The catalog is larger and every field in it already exists in `skills/*/SKILL.md`, so it would be a second copy that can drift.
- Context cost: all seven entry points are 48,106 bytes (~12.0k tokens by the bytes/4 estimate); references add 25,788 bytes and are loaded only on demand. `judgment-led-delivery` is the largest entry point (14,305 bytes).
- Paths, commands and decision references: backticked repository paths, `node scripts/…` lines in code blocks and `file.md#heading` links are checked against the tree and GitHub heading slugs. The evaluation validator already checks that linked files exist. 0 stale references were found; `test/repository-audit.test.mjs` keeps it that way and proves that a renamed script, a removed command and a renamed heading are each caught.
- Identifiers: skill names in overlap reviews are already checked by the evaluation validator. Linear ticket ids in docs cannot be checked offline and are not.
- Ownership: there is no `CODEOWNERS` file. The repository has one owner and every commit is theirs, so ownership metadata would add nothing today.
- `AGENTS.md` / `CLAUDE.md`: still absent, on purpose. CONTRIBUTING and the skill files carry the instructions; adding agent instruction files would duplicate them. No line limit is proposed.

**Decision: no-go for a catalog.** Keep direct discovery and the stale-reference test.

### Guardrail pilot on fixtures

`scripts/guardrail-pilot.mjs` runs against a small React-style fixture (`test/fixtures/guardrail-pilot/`). It checks three things, each with an actionable message:

1. **Directory/import boundary:** code under `test/fixtures/guardrail-pilot/src/ui/` may not import `test/fixtures/guardrail-pilot/src/db/` (relative or `@/` imports). The message names the allowed route (`test/fixtures/guardrail-pilot/src/api/`).
2. **React effect timers:** a `useEffect` that starts `setTimeout` or `setInterval` must return a cleanup that clears it. Effects themselves are not banned, and comments are ignored.
3. **Deprecated pattern with a baseline:** `toLocaleDateString(` is inventoried with its canonical replacement (`formatDate()`). Existing uses are counted per file in `guardrail-baseline.json`; a new use fails, a fixed use is reported so the baseline can shrink.

Scoped exceptions use `// guardrail-allow <rule>: <reason>` on the same or the previous line. An exception without a reason is itself a violation.

The baseline cannot grow silently: updating it with more violations than before throws unless an explicit `--allow-growth "<reason>"` is given, and that reason is stored in the file's `growth` list so it shows up in review. Shrinking needs no reason.

Measured results (`test/guardrail-pilot.test.mjs`, 5 tests):

| Scenario | Before | After |
| --- | --- | --- |
| Committed fixture | 0 blocking, 2 baselined | — |
| Seeded bad patterns (2 boundary imports, 1 effect timer, 1 exception without reason plus its import, 2 new deprecated calls) | 0 blocking | 5 blocking + 2 baseline increases, all caught |
| Valid variants (effect without a timer, interval with cleanup, comment naming the forbidden path, the fixture's API layer importing its database client) | 0 | 0 (no false positives in the fixture set) |
| One legacy call fixed | 2 baselined | 1, baseline shrinks without a reason |

Maintenance cost: 221 lines of script, 19 lines of configuration, 100 lines of tests. The checks are pattern based, not a parser. Known limits: a timer started from a string literal, imports built at run time and effects split across helpers are not seen. A real project should use its own linter or type system for these rules; the pilot shows the shape (diagnostic, scoped exception, baseline that only shrinks) and the proof (seeded failures, valid variants).

### Feature map: states, events, transitions and invariants

`scripts/validate-feature-map.mjs` accepts an optional `behavior` block in the same feature map: `initial`, `states`, `events`, `transitions` (`from`, `event`, `to`, `flow`) and `invariants` (`id`, `statement`, `flows`, `verification`). It rejects unknown states, events and flows, unreachable states, unused events, invariants without evidence, and high-criticality flows that no transition or invariant covers. Maps without the block stay valid. `examples/feature-map.json` shows one (`test/feature-map.test.mjs`, 6 tests).

### Historical research reconciliation, re-checked

`docs/r8stack.md` and the existing skills already cover the themes the ticket names: low-friction delivery without a heavy control plane, measured and human-approved learning, guardrails at the root cause, and evidence for the exact revision. The checkpoint and saved-handoff idea is now executable as revision-bound receipts and the read-only next action (PER-257, PER-258, PER-263), and delivery-flow's handoff record. These were treated as existing capabilities and verified by running their tests, not reimplemented.

### Limitations (extension)

- Single environment again (Linux, Node 22.23.5).
- The guardrail pilot runs on fixtures written for it; false-positive and maintenance numbers from a real product codebase are still needed (Mempo first).
- Token counts remain byte estimates.
- The private design-quality gate and human approval are unchanged; nothing here approves or promotes anything.

### Verdict (2026-12-06, revision `d0a3a0c` plus this change)

**Pass** for every PER-255 acceptance criterion: reproducible evidence, limitations, observed-versus-claimed status, a measured catalog-versus-discovery comparison, stale-reference detection, a fixture pilot that proves seeded bad patterns fail and valid variants pass, a baseline that cannot grow silently, and feature-map behavior modeling without a duplicate catalog. **No-go** for a primitive catalog and for the guardrail-ladder skill change (evaluated, no measured difference). **Go** for repeating the guardrail pilot in a product repository before turning any of its rules into a skill instruction.
