# Merge risk: five separate ratings, advisory only

Tracking: PER-326 (owns the assessment), PER-263 (receipt card), PER-324 (routing in shadow mode), PER-260 (labeled cases). Status: **implemented and tested locally; advisory only; comparison against independently adjudicated labels still open.**

`r8stack review` already says *who* must look at a change (risk owners per category). It never says *whether the change is ready to merge*, and it cannot block. `r8stack merge-risk` adds that second question without replacing the first, and without ever merging anything.

The same module also holds the merge-risk policy of PER-393, which runs in shadow mode over labeled cases (`r8stack merge-risk --cases ... --policy ...`, see [shadow mode](shadow-mode.md#merge-risk-policy-in-shadow-mode)). When the policy is given a five-dimension assessment of the same head, a `blocked` route, or a `human-review` route without a recorded human review of that head, adds a reason to hold; an assessment of another revision asks to assess again. The assessment can never make a change ready on its own.

## What it rates

Five dimensions, each with its own level and one sentence naming the evidence it rests on ([`src/merge-risk.ts`](../../src/merge-risk.ts)):

| Dimension | High when | Evidence it cites |
| --- | --- | --- |
| Blast radius | an architecture trigger, shared code (`--shared <glob>`), 3+ areas, or 30+ code files | the areas or shared paths |
| Behavioral complexity | a concurrency trigger **whatever the size**, or 400+ changed lines | the files and line count |
| Potential damage | auth, payments, personal data, security, migrations | the triggering files |
| Reversibility | a one-way change (migration) without an exercised rollback | the migration files, the rollback plan |
| Evidence confidence | failing checks; *unknown* when the receipt is missing, stale or invalid; at least *medium* when the change removes more test lines than it adds, edits test fixtures, or changes executable files under docs, examples or fixtures | the receipt state for the exact revision, the weakening files |

Rules:

- **No averaging.** The overall level is the highest dimension.
- **Unknown material risk is high.** An unclassified file, an unreadable diff or a missing/stale receipt on code changes is `unknown`, and `unknown` routes like `high`.
- **Routes:** low on every dimension *and* every mandatory check passed → *eligible for advisory approval* (a person still approves); medium → *human review*; high or unknown → *blocked*, with what is needed first (architecture review, specialist review, recovery plan with an exercised rollback, current receipt, interleaving tests).
- **Unresolved blocking findings block**, even on a docs change, and the receipt can never read *verified* while one is open.
- **Fresh assessment per revision.** `--previous <assessment.json>` reassesses the *new* revision after a mitigation; the same revision is refused, and round 4 is blocked (the existing three-round limit). An assessment for another revision is not shown on the receipt.
- **No self-assessment.** The change's author cannot be the assessor.
- **Mitigations** that keep the approved intent are proposed for each high dimension (split the change, ship dark behind a flag, expand-then-contract migration, isolate the concurrent path, re-run verification).

## Work packages across repositories

`assessWorkPackage` takes one assessment per repository plus `depends_on` and the exact revisions each item was verified against (`requires`). It returns a merge order (or a cycle), and blocks on: a dependency outside the package, an assessment for a stale revision, a dependency revision that differs from the one an item was verified against, a dependent merged before its dependency, a partial failure (names what merged and must be rolled back or fixed forward), and a missing rollback plan when more than one repository is involved. The package's level is the highest of its items.

## Where it shows up

- `r8stack merge-risk --base main [--receipt …] [--findings findings.json] [--rollback rollback.json] [--previous …] [--out …] [--format text]` prints the card. Exit 0 advisory-eligible, 2 human review, 1 blocked.
- `r8stack summary --merge-risk assessment.json` adds the card to the PR receipt (Markdown table and plain text), with machine fields under `merge_risk` (route, overall, level per dimension, unresolved findings, reviewers, next action, `advisory: true`).
- The opt-in delivery executor can record `shadowMergeRoute(state, assessment, revision)`: route and owner action only, after a passing verify stage, refusing a stale assessment. It performs nothing and grants no action; `merge` and `pull-request` stay guarded actions that need the owner.

## Labeled cases (PER-260)

`examples/merge-risk/cases.json`: 15 tuning cases and 4 held-back cases covering isolated docs, shared components, small concurrency changes (one visible, one hidden), auth, payments, data migrations (destructive, and additive with an exercised rollback), stale evidence, an unclassified file, and two cross-repository packages (one with a partial failure). Labels were written before either side ran; the labeling policy is in the file.

`node scripts/merge-risk-benchmark.mjs` (deterministic, no model, $0, under 10 ms per case):

| Set | Arm | Agreement with label | Unsafe approvals | Unnecessary escalations | Human steps |
| --- | --- | --- | --- | --- | --- |
| Tuning (15) | review triggers | 27% (95% CI 11–52%) | 11 | 0 | 13 |
| Tuning (15) | merge risk | 87% (95% CI 62–96%) | 1 (`hidden-race`) | 1 (`additive-column-rollback`) | 14 |
| Held back (4) | review triggers | 25% (95% CI 5–70%) | 3 | 0 | 4 |
| Held back (4) | merge risk | 100% (95% CI 51–100%) | 0 | 0 | 4 |

Reading it honestly:

- Most of the triggers' "unsafe approvals" are by design: they never block, they only name reviewers. The comparison shows what the new question adds, not that the triggers are wrong.
- **Miss:** `hidden-race` (an in-flight request map in a shared library file, no concurrency keyword) is rated medium. Detection is path and keyword based; it cannot see a race that uses no recognisable name. A reviewer still sees it (human review), but it is not blocked.
- **Over-escalation:** an additive, nullable column with an exercised rollback is still blocked, because migrations count as potential data damage. A data owner may reasonably accept it with a review.
- Four held-back cases are too few to say much (the interval spans 51–100%).

## Limits

- **Labels are not independent.** The same author wrote the rules and the labels, before running. Independent adjudication by a person who did not write either is still needed; until then this is a self-consistency check, not a benchmark.
- Path and keyword classification only; it reads no code semantics.
- Local trust: anyone who can edit `r8stack.review.json` can change the tiers. Protect that file with the base branch, like the verification config (see [verification-cli.md](verification-cli.md#verification-integrity)).
- Advisory only. No automatic approval, pull request or merge exists, and any future auto-merge needs a separate, explicit owner decision and a calibrated policy.

## Verdict

**Go as advisory output** (CLI card, receipt section, shadow record). **No-go for any automation that acts on the route** until independently adjudicated labels and real review data show unsafe approvals near zero without many unnecessary escalations.
