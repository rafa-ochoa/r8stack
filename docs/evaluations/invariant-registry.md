# Versioned invariant registry and ownership

Tracking: PER-392. Status: implemented, local only.

The registry (`r8stack-invariants/v1`) is an index of the guardrails that the [`enforceable-guardrails`](../../skills/enforceable-guardrails/README.md) skill has already justified. It extends that skill's contract (one narrow, executable protection per attributable failure) with the fields a team needs to keep those protections over time. It is not a second policy system: it enforces nothing itself. Each rule names the verifier that does the enforcing: a rule of `r8stack frontend`, a command, or manual review while it is still a candidate.

Example: [`examples/guardrails/invariants.json`](../../examples/guardrails/invariants.json). Code: [`src/invariants.ts`](../../src/invariants.ts).

## Fields

| Field | Meaning |
| --- | --- |
| `id` | Stable dotted slug, such as `frontend.no-horizontal-overflow`. A change publishes a new `version`; it never adds a second entry. |
| `intent` | What must always hold, in one sentence. |
| `contract` | The skill contract the rule comes from (today always `enforceable-guardrails`). |
| `scope` | Path patterns, and optional surfaces, where the rule applies. |
| `asserts` | A subject and whether it is `required` or `forbidden`. Used for conflict detection. |
| `verifier` | `frontend-rule` (with `ref`), `command` (argument array, no shell) or `manual-review`. |
| `severity` | `blocking` or `advisory`. |
| `status` | `candidate`, `shadow`, `enforced` or `retired`. |
| `provenance` | One or more sources (`review-feedback`, `incident`, `audit`, `ticket`, `skill-contract`) with a reference and a summary. |
| `owner` | The person who answers for the rule. Agent or bot names are rejected. |
| `approved` | Who approved enforcement, and when. |
| `review_by` | Date of the next review. |
| `exceptions` | Waivers with a scope, a reason, who approved them, and an expiry date. |
| `fixtures` | Files that satisfy the rule (positive) and files that violate it (negative). |
| `promotion` | For a blocking rule: false positive and false negative thresholds, minimum fixtures, rollback and approval. |

## What the validator enforces

- Every rule has an id, a version, an intent, a contract, a scope, an assertion, a verifier, a severity, provenance, a human owner and a review date.
- **Acceptance criteria are not invariants.** An entry whose `kind` is not `invariant` is rejected. A criterion for one change lives in its feature map or its [intent record](intent-drift.md) (PER-394). An invariant cuts across changes and has a scope of paths.
- **Lifecycle:** a `shadow` or `enforced` rule needs at least one positive and one negative fixture and an executable verifier. An `enforced` rule needs a recorded human approval. Only an `enforced` rule may be `blocking`, and then it needs a promotion gate with thresholds, a rollback and an approval.
- **Exceptions expire.** Each one needs an approver, an approval date and an expiry date, at most 180 days later. A longer waiver is a change to the rule. An expired exception no longer waives anything.

`assessRegistry` also reports, without failing validation:

- **Conflicts:** two live rules about the same subject on overlapping paths. Opposite expectations are a `contradiction`; equal ones are a `duplicate`. Overlap is conservative: it can report an overlap that does not exist, never miss one. A rule that names the other in `supersedes`, or a retired rule, does not conflict.
- Overdue reviews, expired exceptions and active exceptions at a given date.

`ruleApplies(rule, path, now)` answers whether a rule applies to a file and which unexpired exception waives it.

## Command

```bash
node bin/r8stack.ts invariants --registry examples/guardrails/invariants.json
```

Exit codes: `0` valid with nothing to review, `1` invalid, `2` valid with conflicts, overdue reviews or expired exceptions.

## Representative frontend rules

The example holds four rules at different stages, all tied to the [mobile UX standard](../mobile-ux-standard.md) and the [frontend checks](frontend-quality.md):

| Rule | Stage | Verifier | Fixtures |
| --- | --- | --- | --- |
| `frontend.no-horizontal-overflow` | enforced, blocking, with an expiring exception | `horizontal-overflow` | `valid.html` / `overflow.html`, `narrow-overflow.html` |
| `frontend.touch-target-min-size` | enforced, advisory | `touch-target-size` | `valid.html` / `small-targets.html` |
| `frontend.visible-focus-indicator` | shadow | `focus-indicator` | `valid.html` / `no-focus-style.html` |
| `frontend.respect-reduced-motion` | candidate | manual review | none yet |

The exception in the example (`wide-report-table`), the owner and the approvals ("Example Owner") are illustrative; nobody approved them. A real registry lives in the product repository.

## Evidence

`node --test test/invariants.test.mjs` (9 tests): the example is valid, has no conflicts, and its fixture files exist; missing ids, owners, provenance and dates are rejected, and so is an agent as owner; an acceptance criterion is rejected; each lifecycle requirement is rejected when missing and accepted when present; exceptions without expiry or longer than 180 days are rejected, and `ruleApplies` honors an exception before its expiry and not after; contradictions and duplicates on overlapping paths are reported, but not for retired or superseding rules; overdue reviews; glob matching; and the command's exit codes.

## Limits

- Running the fixtures through their verifier is the job of [shadow mode](shadow-mode.md) (PER-393). The registry only checks that fixtures are declared.
- Conflict detection compares declared subjects. Two rules that describe the same thing with different subjects are not detected.
- No skill text changed. Pointing `enforceable-guardrails` at the registry would be a skill revision and goes through `skill-engineering`.

## Verdict

**Pass:** schema, conflict detection, ownership, expiring exceptions and the split between acceptance criteria and invariants, with representative frontend rules and positive and negative fixtures.
