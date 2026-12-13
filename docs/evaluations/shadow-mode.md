# Promoting review findings to deterministic checks through shadow mode

Tracking: PER-393. Status: implemented, advisory, local only. AI review comparison recorded; merge-risk policy measured in shadow.

A finding that an AI or human reviewer keeps repeating is cheaper and more reliable as a deterministic check. Promoting it too early, though, blocks good work with false positives. Shadow mode measures a candidate check before it is allowed to block.

```bash
node bin/r8stack.ts shadow --registry examples/guardrails/invariants.json --rule frontend.no-positive-tabindex [--ai-review observations.json]
```

Code: [`src/shadow-mode.ts`](../../src/shadow-mode.ts). Record format: `r8stack-shadow/v1`, written to `.r8stack/shadow/<rule>.json`.

## How it works

1. The rule comes from the [invariant registry](invariant-registry.md). Its negative fixtures are labeled `violation` and its positive fixtures `clean`.
2. Each fixture goes through the rule's verifier:
   - `command`: an argument array without a shell; `{file}` is replaced by the fixture path. Exit 0 means clean, exit 1 a violation, anything else an error. This covers ESLint, ast-grep, `tsc` or a small script.
   - `frontend-rule`: the fixture is loaded by `r8stack frontend` at desktop, mobile and 320 px, and only findings of the named rule count.
   - `manual-review`: nothing to run, so the record is `skipped`.
3. The record counts true and false positives and negatives, errors, false positive and false negative rates, runtime per fixture and in total, and tokens: the deterministic check uses 0.
4. With `--ai-review`, a JSON list of `{ path, flagged, tokens? }` recorded from an existing AI review of the same files, the record also reports agreement, files only the check flagged, files only the review flagged, and the review's token total when every observation has one.
5. A decision closes the record:

| Decision | When |
| --- | --- |
| `verifier-unavailable` | Manual review, or Playwright missing for a frontend rule |
| `keep-in-shadow` | Any verifier error, or a rate above the approved threshold |
| `needs-approved-thresholds` | The registry has no promotion gate for the rule |
| `insufficient-fixtures` | Fewer fixtures than the gate requires, or none of one kind |
| `eligible-for-owner-approval` | Inside the approved thresholds; the record repeats the rollback |

Shadow mode never edits the registry, never fails a build (exit `0` for a completed run, `2` for a skipped run or verifier errors), and never promotes a rule. Blocking requires the owner to set `status: enforced`, `severity: blocking` and a promotion gate with thresholds, rollback and approval; the registry validator rejects a blocking rule without them.

## Candidate demonstrated end to end

`frontend.no-positive-tabindex`: no element sets a positive tabindex, because it overrides the document's focus order. It is a common accessibility comment in code review and can be checked without a browser.

- Check: [`examples/guardrails/checks/no-positive-tabindex.mjs`](../../examples/guardrails/checks/no-positive-tabindex.mjs), with no dependencies. It ignores comments, so a note about the rule is not flagged. A product that already uses ESLint should prefer its accessibility plugin's equivalent rule, run through the same `command` verifier.
- Fixtures: [`examples/guardrails/fixtures/no-positive-tabindex/`](../../examples/guardrails/fixtures/no-positive-tabindex/clean-default-order.tsx), three violations (JSX number, JSX string, uppercase HTML attribute) and three clean files (zero and negative values, the rule mentioned in comments, an HTML comment).
- Registry entry: `shadow`, advisory, no promotion gate yet.

Measured on 2026-12-06 in this environment:

| Rule | Verifier | TP | FP | FN | TN | Rates (FP / FN) | Runtime | Decision |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `frontend.no-positive-tabindex` | command | 3 | 0 | 0 | 3 | 0 / 0 | 194 ms (about 30 ms per file) | `needs-approved-thresholds` |
| `frontend.visible-focus-indicator` | frontend rule | 1 | 0 | 0 | 1 | 0 / 0 | 7.4 s | `needs-approved-thresholds` |
| `frontend.touch-target-min-size` | frontend rule | 1 | 0 | 0 | 1 | 0 / 0 | 7.4 s | `needs-approved-thresholds` |
| `frontend.no-horizontal-overflow` | frontend rule | 2 | 0 | 0 | 1 | 0 / 0 | 11.0 s | `eligible-for-owner-approval` (example gate) |

Token impact: the deterministic checks use no model tokens. The AI review side is measured below.

## Comparison with an AI review of the same files (2026-12-10)

No earlier AI review of these fixtures existed, so one was recorded: a fresh-context review by a mid-size model, given the 37 fixture files of six candidates (tabindex and the five [Oxlint candidates](oxlint-candidates.md)) under neutral names, in shuffled order, each with its rule's one-line intent and no labels. It read the files and answered flagged or not, without running any tool. Observations: [`examples/guardrails/ai-review/`](../../examples/guardrails/ai-review/frontend.no-positive-tabindex.json).

| | Deterministic checks | AI review |
| --- | --- | --- |
| Correct on the 37 fixtures | 37 (with the second version of the unused-code rule) | 37 |
| Agreement, file by file | 37 of 37 | |
| Model tokens | 0 | 75,955 in total, about 2,050 per file, recorded per rule in the observations |
| Time | 0.2 to 0.9 s per rule (6 or 7 files) | 16.7 s for all 37 files |

Two things this showed. First, on this kind of rule the check and the review agree and the check costs nothing to run, so the review's tokens are better spent elsewhere. Second, the AI review was right where the first version of the unused-code rule was wrong: it did not flag the omit-by-rest pattern (`({ seen, ...rest }) => rest`), which version 1 of the check did. Comparing against a review is how a check's false positives show up before they block.

Limits: the files are small fixtures written for the checks, one review run is one sample, and a model that sees a rule's intent next to a ten-line file is in the easiest possible position. On a real diff a review misses things a check does not, and the reverse. Run the same comparison on a product's real review history before trusting either rate.

## Merge-risk policy in shadow mode

A second extension of this ticket: a deterministic merge-risk policy, measured the same way and enforcing nothing. Code: [`src/merge-risk.ts`](../../src/merge-risk.ts), format `r8stack-merge-risk/v1`, shared with the five-dimension assessment of PER-326 ([merge risk](merge-risk.md)); the policy's labeled cases are in `examples/merge-risk/policy-cases.json` and its tests in `test/merge-risk-policy.test.mjs`.

```bash
node bin/r8stack.ts merge-risk --cases examples/merge-risk/policy-cases.json --policy examples/merge-risk/policy.json --config examples/review/r8stack.review.json
```

It reuses what r8stack already computes and adds three checks:

| Input | From | Outcome when it fails |
| --- | --- | --- |
| Evidence for the head revision: invalid receipt or failed required check | [receipt assessment](evidence-schema.md) | block |
| Missing, stale or incomplete evidence | receipt assessment | escalate |
| Risk tiers and accepted risks | [review triggers](github-integration.md) (PER-262) | escalate |
| Human review: must name the head revision, and be from a person who is not the author | new | escalate |
| Edits to policy files (CI, verification and review config, guardrail registry and checkers, this policy): need the policy owner's approval for the head revision, never an agent's or the author's | new | block |
| Critical categories (`auth`, `migrations` in the example): need an owner override for the head revision, with a reason; tier acceptance alone is not enough | new | escalate |

The best outcome is `ready-for-human-decision`. There is no merge outcome: the [opt-in executor](delivery-flow-orchestration.md) (PER-324) already rejects merge unless the plan grants that exact action, and the [independent review harness](independent-review.md) (PER-326) escalates unknown risk to a person. The policy does not replace either.

**Measured on 20 labeled cases** ([`examples/merge-risk/policy-cases.json`](../../examples/merge-risk/policy-cases.json)); the label is what a careful owner would do (merge or hold):

| Policy version | Unsafe approvals (ready, owner would hold) | False escalations (held, owner would merge) |
| --- | --- | --- |
| 1 | 1 of 13 (0.077): a guardrail checker under `examples/`, declared low risk, changed to always pass | 2 of 7 (0.286) |
| 2: guardrail checkers added to the policy files | **0 of 13** | 2 of 7 (0.286) |

The two false escalations are deliberate conservatism: a receipt made stale by a documentation-only commit, and a migration whose risk the owner accepted through the tier instead of an override. Each could be relaxed later; neither should be relaxed without an owner deciding it.

Decision: `needs-approved-thresholds`. With an example gate (unsafe approvals at most 0, false escalations at most 0.3, 20 cases, a rollback, an approver), version 2 would be `eligible-for-owner-approval` and version 1 `keep-in-shadow`; the tests check both. Nothing promotes the policy and nothing merges: the owner records real thresholds, a rollback and the approval before any CI step uses it, and even then its best answer is "ready for a human decision".

Limits: 20 hand-labeled cases written alongside the policy; the unsafe approval it found is one that was looked for. A product should label its own recent merged and held pull requests and run the same command before trusting the rates.

## Evidence

`node --test test/shadow-mode.test.mjs` (7 tests): the candidate runs through the command and writes its record, with 3 true positives and 3 true negatives, waiting for approved thresholds, and the registry file is unchanged; with a gate, the same result is eligible but the rule stays in shadow; a check that flags everything is kept in shadow by its false positive rate; too few fixtures, verifier errors and manual review are handled; AI review agreement and token totals are compared file by file; exit codes map to clean, violation and error, and a shell string is not run; a frontend rule runs through the real browser checks.

`node --test test/merge-risk-policy.test.mjs` (9 tests): the policy never returns a merge outcome and always says why it holds; failed checks and unapproved policy edits block, stale, missing or incomplete evidence escalates; reviews and overrides count only for the head revision and from a person who is not the author; the 20-case measurement for versions 1 and 2; the promotion gate; the command; and the recorded AI review of the tabindex fixtures agrees on all six files; a five-dimension assessment of the same head can hold a change but never makes it ready.

## Limits

- Fixtures are small and written by hand. Rates on six files say the check does what it claims on known cases, not how it behaves on a real codebase. Before blocking, a product should run the check on its own history, where it will also find false positives that fixtures did not anticipate.
- The tabindex check is a regular expression. A value computed at runtime (`tabIndex={order}`) is not judged. A tokenizer-based linter avoids those limits.
- The AI review comparison is one recorded run on small fixtures (see above).
- The candidate is a demonstration, not a rule taken from a product's review history. Mining real history is [PER-391](review-mining.md).

## Verdict

**Pass:** advisory shadow runs over labeled fixtures with command and browser verifiers, false positive and false negative measurement, AI review comparison, runtime and token reporting, and a promotion decision that requires owner-approved thresholds and rollback. One candidate is demonstrated end to end. An AI review of the same files is recorded and compared (37 of 37 agree; 75,955 tokens against 0), and a merge-risk policy is measured in shadow (0 unsafe approvals, 2 of 7 false escalations). **Open:** thresholds approved by the owner for any product rule or for the merge-risk policy.
