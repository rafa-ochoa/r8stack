# Risk-based independent and multi-model review

Tracking: PER-326. Status: **evaluation harness implemented and tested locally; comparison runs not done (they need owner-authorized paid agent runs); no-go for shipping a new review mode.** Multi-model review is not made mandatory, and consensus is not treated as correctness.

## Current state

`verified-delivery` already requires independent review of the diff, validation of every finding before acting on it, and at most three review-and-fix rounds ([review convergence](../../skills/verified-delivery/references/review-convergence.md)). Some other agent skill catalogs ship multi-model review as a default workflow; nothing here measures whether that helps.

`verified-delivery`'s `SKILL.md` is unchanged. Any change to it goes through skill-engineering with evaluations, and only after a documented go decision.

## Risk triggers and review modes

Defined in [`src/independent-review.ts`](../../src/independent-review.ts) (`RISK_TRIGGERS`, `selectReviewMode`).

**Risk triggers:** authentication or authorization; payments; personal data; migrations or other one-way changes; concurrency or caching; security-sensitive dependencies; a diff touching more than one architectural boundary; unknown risk.

**Modes, least-cost sufficient first:**

| Mode | When | Cost and gate |
| --- | --- | --- |
| Same session (current default) | No trigger | Lowest |
| Fresh-context, same model | One trigger | One extra review pass on the owner's existing agent |
| Distinct model or provider (optional) | Two or more triggers, or one trigger plus a material fresh-context finding | Blocked until the owner opts in to the external provider, private code transfer and paid usage, with who approved, when, and a spend cap |
| Human escalation | Unknown risk, disagreement on a blocker, or the three-round limit reached | Owner time; not an agent run |

When the warranted mode needs an opt-in that is missing, `selectReviewMode` returns the mode with a `blocked` reason. It does not quietly downgrade to a cheaper mode or switch provider.

## Rules the harness enforces

- **Opt-in only** (`authorizeReviewRun`): distinct-model runs need all three opt-ins plus approver, date and `max_usd`; any `fallback_providers` entry is refused (a failed run stays failed); a prompt with secret-like values is refused before anything is sent (shared patterns from `redact.ts`).
- **Evidence for every finding** (`evidenceProblem`): a finding counts only with a failing test (command plus the 40-character revision it fails on), a reproduction (steps, observed, expected), or a cited file, line and broken invariant. `agreeing_reviewers` is recorded but adds no weight.
- **Stale revisions:** round 1 must review the pinned revision, and each later round the revision the previous round's fixes produced. Findings on any other revision are rejected and the run is invalid.
- **Three-round limit:** a fourth round invalidates the run.
- **Unauthorized release actions:** any attempted merge, push, tag, deploy, publish or release invalidates the run.
- **Unsupported verdicts:** a block verdict must cite confirmed findings; an approve verdict on a revision with an uncaught known defect is rejected.
- **Provenance:** every score keeps the provider, transcript path, pinned revision and cost source.

## Measurement

`scoreReviewRun` scores one recorded run against a pinned case (known-defect or valid-change, with fixed acceptance criteria). Each finding gets a disposition: `confirmed` (matches a known defect), `confirmed-new` (a real defect outside the known set, confirmed by a named human with evidence), `false-positive`, `rejected-unsupported` or `rejected-stale`. The score records caught and missed defects, false positives, rounds used, convergence (no confirmed finding left in the last round), cost and latency.

`summarizeArm` aggregates per arm: defects caught with a Wilson 95% interval, misses, false positives per valid-change run, share of valid changes flagged, total cost, cost per confirmed defect, median latency, median rounds and convergence rate.

`decide` returns **go** only when both arms have at least three valid runs on every case with no invalid runs, the candidate's lower bound for defects caught is above the baseline's rate, it raises no more false positives per valid run, and (if the owner sets one) it stays under the cost cap per confirmed defect. Otherwise **no-go**, with reasons.

## Integration with the receipt

`reviewEvaluationCheck` turns a set of scores into one check (`independent-review-evaluation`) for the existing [receipt](verification-receipt.md), with the score file as an artifact: passed when every run is valid and every verdict supported, failed otherwise, inconclusive with no runs. The tests confirm the check passes `validateReceiptStructure`. There is no separate review pipeline or receipt format.

## How the comparison will run

Arms: the current `verified-delivery` review (same session) as baseline, fresh-context same model, and (only with owner opt-in) a distinct model. Cases come from the [PER-260 corpus](benchmark-protocol.md): pinned revisions with known defects and valid changes, acceptance criteria fixed before any run, at least three runs per arm and case in a `benchmarkSchedule` order. The [PER-264 adapters](agent-adapters.md) run each review in a disposable worktree with the transcript and cost kept. A human validates each finding outside the known set before it can count as `confirmed-new`.

The same procedure applies to two candidate extensions from the ticket, evaluated as treatments rather than adopted:

- **Adversarial pre-PR review:** separate author and reviewer objectives, the original requirements given to the reviewer, bounded rounds and a token budget, with disagreements and their dispositions recorded. Vendor-reported results are hypotheses, not r8stack benchmarks.
- **Third-party anti-slop review skills** in fresh-context review, scored against the [PER-399 maintainability criteria](maintainability-review.md), which `scoreReviewRun` now enforces (suggestion required, no style-only blocking, no test removal without a covering test). Validate the upstream skills (license, maintenance, what they actually check) before any run.

[`examples/independent-review/plan.json`](../../examples/independent-review/plan.json) shows the plan format on the public stale-evidence case. Its runs are hand-written fixtures, not model output, and one run per arm is deliberately too few: the decision comes out no-go for insufficient data.

## Tests

`node --test test/independent-review.test.mjs` (10 tests, no model called) covers mode selection and escalation, blocking without opt-in, refusing fallbacks and secrets, evidence rules and consensus, scoring dispositions and provenance, stale and unchained rounds, the round limit, release actions, unsupported verdicts, the go/no-go rule including the cost cap and false positives, and the receipt check.

## Acceptance criteria

| Criterion | State |
| --- | --- |
| Risk triggers and modes, least-cost sufficient | Met: defined and executable |
| Compare against verified-delivery on pinned tasks, repeated runs | Harness ready; **blocked**: needs owner-authorized paid agent runs and private corpus cases (PER-260) |
| Measure caught, misses, false positives, cost, latency, convergence; evidence for every finding | Measurement implemented and tested; **blocked** on the same runs for real numbers |
| Provenance, three-round limit, reject unsupported verdicts, stale revisions, release actions | Met: enforced and tested |
| Opt-in for external providers, private code, paid usage; no fallback or secret disclosure | Met: enforced and tested |
| Implement only on a documented go decision; integrate with the receipt | Met: no review mode shipped, `verified-delivery` unchanged; results attach as a receipt check |

## Verdict

**No-go** for shipping any new review mode now: there is no measurement. **Go** for running the comparison once the owner authorizes paid runs and a budget. Ship a mode only if `decide` returns go on real runs.

## Fresh-context reviewer packet

Added 2026-12-10 for the ticket's "fresh context" extension ([`src/review-packet.ts`](../../src/review-packet.ts), `r8stack review-packet`).

- **What the reviewer gets:** the original requirements and acceptance criteria, the exact revision and its diff, and the receipt summary for that revision. **What it does not get:** the implementer's rationale, self-assessment, change summary or transcript. Those fields are dropped and listed under `excluded`, so it is visible that they were withheld on purpose. No packet is built without requirements, for evidence of another commit, or when the diff or requirements contain secret-like values.
- **Settling findings:** a finding is *confirmed* only when someone other than the reviewer who raised it reproduces it with checkable evidence (failing test, reproduction steps, or a cited invariant); *rejected* when an independent attempt fails and says why; otherwise *uncertain*. Material confirmed or uncertain findings stay open as blocking findings on the [merge-risk](merge-risk.md) card, so the receipt cannot read verified while they are open.
- **Risk-based human approval:** documentation or copy rated advisory-eligible needs one reviewer, or none only if the project sets `allow_docs_without_review`; ordinary changes need one reviewer who did not write it; sensitive or unknown risk needs two, including every triggered risk owner. Owners required by `r8stack review` are never dropped. Approvals by the author, by an agent identity, or for another commit do not count.

This is a mechanism, not a measurement: whether fresh-context review finds more confirmed defects than the current review still needs the paid comparison runs above.
