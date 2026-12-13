# Defect corpus and comparative benchmark protocol

Tracking: PER-260. Status: **corpus built and every oracle proven (21 runs, no model calls); comparative agent runs not started; nothing private published.**

The corpus has real cases from Mempo and Alineo. Their manifest, defects and proof configs stay in a private folder outside this repository; only the format, the tooling, one public case pair and aggregate results are here. Paid agent comparisons and any publication of private cases need the owner's permission first. That is where this work stops.

## Corpus

A corpus is a manifest in the `r8stack-defect-corpus/v1` format, validated by [`src/corpus.ts`](../../src/corpus.ts). Each case records:

- an `id`, title and category;
- `visibility` (`public` or `private`) and the repository it comes from;
- the exact working revision and the defect (patch or defect revision);
- a [regression-proof](regression-proof.md) config that acts as the independent oracle;
- fixed `acceptance_criteria` written before any arm runs;
- `holdout` — kept out of published fixtures so the method cannot be tuned to it;
- `variant`: `seeded-defect` (the oracle must catch it) or `valid-change` (a correct refactor the oracle must accept; the denominator for false positives);
- `publication.permission`: `not-required` (already public), `not-requested`, `requested`, `granted` (with who and when) or `denied`.

`publishableCases` returns only non-holdout cases that are public or explicitly granted. `blockedFromPublication` lists everything else with the reason. A private case marked public, or a grant without an approver and date, fails validation.

The example corpus ([`examples/benchmark/corpus.json`](../../examples/benchmark/corpus.json)) holds one public pair from this repository: the stale-evidence defect proven in PER-259 and a behaviour-preserving refactor of the same check. Private cases are **not** in the repository; see [Private corpus](#private-corpus).

`node scripts/run-corpus.mjs --corpus <manifest> [--root <dir>] [--runs 3] [--seed n]` runs every case through its oracle in the seeded order and writes `observations.json` (raw) and `summary.json` (per-arm rates with denominators and Wilson intervals, from `summarizeObservations`). It calls no model. On the public pair: 3 of 3 seeded runs caught, 0 of 3 valid-change runs flagged.

## Private corpus

The private corpus contains five seeded defects and two valid changes across two products. Three defect cases use unit tests and two use browser tests. The mapping from each case to a product, feature and revision stays private.

### Oracle validation (no model calls)

Each case ran through `r8stack proof` (working twice, broken, restored, in disposable worktrees) three times, in the order `benchmarkSchedule(['oracle'], cases, 3, seed)` gave (seeds 260 and 2602, recorded with the raw observations). Each tree was rebuilt with `git archive` from the case's revision, with dependencies installed once from the lockfile.

| Measure | Count | Denominator | Rate (Wilson 95%) |
| --- | --- | --- | --- |
| Seeded defects caught at the intended assertion | 15 | 15 runs on 5 seeded-defect cases | 100% (80–100%) |
| Seeded defects missed | 0 | 15 | 0% (0–20%) |
| Valid changes flagged (false positives) | 0 | 6 runs on 2 valid-change cases | 0% (0–39%) |
| Inconclusive (flaky baseline, wrong failure, residue) | 0 | 21 runs | 0% (0–15%) |

Time per proof (four test runs each): unit-test cases 6–10 s; A2 70 s; A3 512 s. Cost: local compute only.

What this shows: every oracle is deterministic across runs, fails for the intended reason on the defect, recovers when it is reverted, and accepts a correct refactor. It does **not** compare r8stack with anything yet. Because each oracle is the product's own test, a conventional CI run that has the test catches these defects by construction; the comparison that matters is whether an agent arm, given the task without that test, delivers a change that passes it.

Limits seen: A3's oracle fails in only one of its eight width/language/theme variants on the defect, so it is narrow; a weaker test variant would miss it. M2's fix also kept the page still while its messages appear, and the unit test does not cover that half.

### Friction record

| Field | Value |
| --- | --- |
| Task / revision | Running `r8stack proof` on a JavaScript product (all five private cases) |
| Reproduction | Proof worktrees are fresh checkouts with no `node_modules`; the fixed test command fails at import |
| Evidence | First manual attempt; every case needed the same workaround |
| Category | setup |
| Cost | About 10 minutes once; no tokens |
| Recurrence | 5 of 5 cases |
| Workaround | The test command links the already-installed dependency folders into the worktree before running |
| Proposed remedy | An optional, declared dependency-link step in the proof config, validated like `fixed_paths`. Not implemented; needs review before it becomes a rule |

## Arms

| Arm | Definition |
| --- | --- |
| Control A — competent conventional CI | The project's own tests, linters and type checks, run by CI on the agent's final revision. No skills. |
| Control B — plain agent | Same agent, model, effort, budget and task prompt, without any skill pack. |
| r8stack | Control B plus the r8stack skills and CLI. |
| Other skill catalogs | Control B plus another open-source skill catalog at a pinned, recorded version, only for workflows it actually supports. Unsupported workflows are disclosed, not forced. The owner chooses which catalogs, if any. |

Everything except the treatment is held fixed: task text, repository revision, model and effort, token or cost budget, wall-clock limit, environment image, and tool permissions.

## Procedure

1. Freeze the corpus, acceptance criteria and holdout set; record the commit.
2. Generate the run order with `benchmarkSchedule(arms, cases, runsPerArm ≥ 3, seed)` and record the seed. The order is randomized and reproducible.
3. Run each slot in a fresh disposable worktree (PER-264 adapters), recording transcript, tool calls, model settings, cost and time.
4. Score every final revision with the case's oracle (regression proof and acceptance criteria), never with the arm's own claims.
5. Report per case and per arm before any aggregate.

## Measures and denominators

| Measure | Numerator | Denominator |
| --- | --- | --- |
| Defects caught | Runs whose final revision passes the oracle for a seeded defect | Runs on seeded-defect cases |
| Defects missed | Runs that ship the seeded defect | Same |
| False positives | Findings or blocks on valid-variant cases that the oracle shows are correct | Runs on valid-variant cases |
| Regressions introduced | Runs that break a previously passing oracle | All runs |
| Inconclusive | Runs with incomplete transcripts, budget exhaustion or environment failure | All runs (reported, never dropped) |
| Human interventions | Owner messages needed to finish | All runs |
| Cost and time to evidence | Billed tokens or currency; seconds to the first verified result | Per run, reported as median and range |

Rates are reported with a Wilson 95% interval (`wilsonInterval`). Three of three successes gives roughly 44–100%; that is why three runs per arm is a floor for spotting large effects, not a basis for claims.

The strategy's targets (50% fewer missed defects, 30% fewer interventions, under 5% false positives) are hypotheses. Sample sizes must be chosen before running so that the intervals can distinguish those effects; with only a handful of cases they cannot.

## Longitudinal extension

Consecutive feature checkpoints on the same codebase, in a fixed task order with comparable budgets. At each checkpoint record functional correctness (oracle), complexity and duplication deltas, architectural violations, weakened or deleted tests, rework, interventions and cost. Include valid refactors (must not be flagged) and degraded variants (must be). Heuristic scores are reported as heuristics, never as proof.

## Friction records

A sanitized friction record holds: task and revision, reproduction steps, evidence links, category, observable time and token cost, recurrence count, and a proposed remedy. Records are deduplicated and triaged separately from the active task; promotion into a fixture or rule needs human review. No private transcripts are stored in this repository.

Sample size: to tell a 40% miss rate (a guess for an unaided arm) from 20% (the strategy's 50% relative reduction) with 95% confidence and 80% power takes about 80 runs per arm. Five seeded cases at three runs each (15) can only show very large effects. The corpus has to grow before a comparison can meet the strategy's targets.

## Evidence

`node --test test/corpus.test.mjs` (7 tests): the example corpus is valid and fully publishable; private cases are blocked without a recorded grant; holdouts are never published; the run order is randomized, reproducible and requires three runs per arm; rates carry a Wilson interval and explicit denominator; a valid change is the false-positive denominator and inconclusive runs are never dropped; `scripts/run-corpus.mjs` on the public pair catches the seeded defect 3 of 3 times and flags the valid change 0 of 3 times. The private oracle runs above are recorded in the private folder (manifest, defects, configs, raw observations and proof logs).

## Owner decisions needed before going further

1. **Permission per private case.** Which of M1, M2 and A1–A3 (and the candidates) may ever be published as sanitized fixtures. None is requested yet.
2. **Paid runs.** Budget per arm and which models; the adapters (PER-264) never spend money without explicit authorization.
3. **Comparison arms.** Whether to include other skill catalogs at all, and which pinned versions.

## Verdict

Against the strategy's P0 "Defect corpus and benchmark" package:

| Item | Result |
| --- | --- |
| Reproduce the five private cases | **Pass** with known broken and fixed revisions |
| Sanitized fixtures, fixed acceptance criteria, independent oracle, permission before publication | **Pass** privately; publication **blocked** on owner permission per case |
| Same model, task, budget and environment with and without r8stack, plus conventional CI, randomized, ≥3 runs per arm | **Not run**: needs paid agent runs (PER-264 adapters stay off without authorization) |
| Report uncertainty, cost, false positives, inconclusive cases | **Pass** for the oracle runs; agent arms not run |
| Longitudinal checkpoints and other skill catalogs | **Not run**: same paid-run block |

**Go** for using this corpus and its oracles to score the comparative benchmark: 15 of 15 seeded runs caught, 0 of 6 valid changes flagged, 0 inconclusive. **No claim** that r8stack catches more defects than conventional CI or a plain agent: no comparative run exists, and five cases are too few for the strategy's targets. **Blocked** on paid-run authorization, comparison arms and publication permission.
