# Targeted anti-slop and maintainability review criteria

Tracking: PER-399. Status: criteria and diff-scoped signals implemented, benchmarked on seeded defects and valid code, measured on this repository's history; advisory only. `verified-delivery`'s `SKILL.md` is unchanged.

`verified-delivery` already asks the independent review to look at "unnecessary complexity". That is too vague to measure, and it is where generated code most often slips through: a wrapper that adds nothing, special cases bolted into an existing loop, an empty `catch`, comments that repeat the code, `any` to get past the compiler, tests that cannot fail. This ticket turns those into six named criteria with evidence rules, a deterministic first pass over the diff, and scoring rules in the [independent review harness](independent-review.md).

## Upstream checked

Two public review skills with the same aim were read in full (both MIT, in a repository with commits in December 2026; the two skill files last changed in November 2026). One is a short "remove AI slop from the branch" checklist: extra comments, abnormal defensive code, casts to `any`, deep nesting, inconsistency with the file. The other is a very strict maintainability review: structural simplification first, a 1,000-line file limit, no ad-hoc conditionals in existing flows, no magic, no thin wrappers, clean type boundaries, logic in its canonical layer. Neither is vendored or required. What r8stack takes from them is the list of failure modes; what it does not take is the tone ("be ambitious", "push hard") and the bias toward restructuring, which conflicts with `verified-delivery`'s rule that a finding is a hypothesis until validated, and with keeping changes scoped. Neither ships a benchmark, so their claims are untested here.

## The six criteria

| Criterion | What it looks for in the diff | Deterministic signal (first pass) |
| --- | --- | --- |
| `needless-abstraction` | A wrapper, layer or helper that only forwards | A new function whose whole body calls another function with the same arguments |
| `spaghetti-growth` | Special cases inserted into an existing flow; a file pushed past 1,000 lines | A short run of added lines (at most 12) between unchanged lines with 3 or more new branches; a file crossing 1,000 lines |
| `magical-workaround` | Code that hides a failure instead of handling it | An empty `catch`; a fixed sleep to wait for something; product code branching on an error message's wording |
| `redundant-comment` | A comment that says what the next line does | An added comment whose words are mostly the next line's identifiers, with no "why" marker (because, unless, workaround, a ticket, a link) |
| `unsafe-typing` | Types switched off instead of stated | Added `any`, `as unknown as`, `@ts-ignore`, `@ts-nocheck`, a bare `@ts-expect-error` |
| `low-value-test` | Tests that cannot fail, or tests removed | A new test with no assertion or only existence checks; more test declarations removed than added in a file |

Rules that apply to every maintainability finding, enforced by `maintainabilityClaimProblem` and by `scoreReviewRun` in the review harness:

1. **Evidence:** like every review finding, it cites a file, a line and the rule it breaks (or a failing test or reproduction). Without it the finding is `rejected-unsupported`.
2. **Actionable:** it carries a concrete suggestion. "This is messy" is rejected.
3. **No style-only blocking:** a maintainability finding can block only with a failing test or reproduction behind it. Otherwise it is advisory.
4. **No deleting tests for brevity:** a finding that removes a test must name the test that already covers the same behavior.

The deterministic signals never block either (`blocking: 0`, exit 0). They are a first pass that a reviewer validates, not a verdict.

## Running it

```bash
node bin/r8stack.ts maintainability --base main            # working tree against main
node bin/r8stack.ts maintainability --base HEAD~1 --head HEAD --json
node bin/r8stack.ts maintainability --diff change.diff
```

Code: [`src/maintainability-review.ts`](../../src/maintainability-review.ts). Format: `r8stack-maintainability/v1`.

## Benchmark: seeded defects and valid code

[`examples/maintainability-review/benchmark.json`](../../examples/maintainability-review/benchmark.json): 8 seeded defects (at least one per criterion, including a removed test and a file crossing 1,000 lines) and 8 valid changes written as near misses: a function that adds behavior, one guard clause, special cases moved into a new module, a `catch` that handles one error class and rethrows, a comment that explains why, `unknown` with narrowing and the word "any" in a comment, a meaningful test, and a renamed test.

Result: 8 of 8 seeded defects found under the right criterion, 0 of 8 valid changes flagged. These are fixtures written alongside the heuristics, so this proves the signals do what they claim on known shapes, not how they behave on real code.

## Measured on this repository's history (2026-12-10)

All 56 non-merge commits from `d0a3a0c` to `36e2421`, TypeScript and JavaScript only: 11,690 added lines, reviewed in 1.6 s in total.

The first version of the heuristics produced 191 signals. Two causes were plainly false positives and were fixed before this measurement: 43 "test asserts nothing" signals on tests that were only renamed (the diff shows the new name but not the body, so the test is now skipped when its body is not in the diff), and 32 "new branches" signals on code that was new rather than inserted: whole functions added between existing ones, larger rewrites, and optional-input plumbing such as `x === undefined ? undefined : read(x)` (runs longer than 12 lines are now treated as new code, and that plumbing is not counted as a branch). Because the fixes were made on the same history they were measured on, the numbers below are optimistic.

Second version, 115 signals:

| Criterion | Signals | Read by hand |
| --- | --- | --- |
| `unsafe-typing` | 106 | Real explicit `any` on added lines; the same finding the Oxlint candidate in [PER-397](oxlint-candidates.md) reports, where a linter runs it should own this one |
| `spaghetti-growth` | 8 | 4 new command handlers added to the single 670-line dispatch function in `bin/r8stack.ts` (true, low value per change: the remedy is one dispatch table, not a fix in each change); 3 special cases added to existing flows in `regression-proof.ts` and `frontend-check.ts` (true); 1 inside a larger rewrite of `next-action.ts` (false positive) |
| `magical-workaround` | 1 | An empty `catch` around killing a process that may already have exited (true per the criterion; acceptable with a comment) |
| Others | 0 | — |

Without `unsafe-typing`, that is 9 signals over 56 commits, 8 of them defensible. No file crossed 1,000 lines in that history.

## What the review does with it

- A reviewer (same session or fresh context) runs the command on the diff, validates each signal, and writes up only the ones that hold, as findings with the criterion, a cited line and a suggestion.
- The judgment criteria the signals cannot see (an abstraction that is not a pure pass-through, logic in the wrong layer, a test that asserts the wrong thing) stay with the reviewer, under the same four rules.
- In the [review harness](independent-review.md), these findings are scored like any other: on a valid change an advisory finding still counts as a false positive, so a reviewer that nitpicks valid code is measured as noisy.

## Not done

- **`verified-delivery` is unchanged.** Adding these criteria to the skill is a skill revision and goes through skill-engineering: baseline and candidate on the same review cases, with repeated runs, which need owner-authorized paid agent runs (the same block as [PER-326](independent-review.md)). The decision today is **inconclusive**, not a rejection.
- **Mempo.** The history measured is this repository's. A product codebase will have other patterns; run `r8stack maintainability --base` on a sample of its merged pull requests before trusting the false positive rate.
- **Comment heuristics are English-only** and word-based. Spanish comments are not judged.

## Tests

`node --test test/maintainability-review.test.mjs` (8 tests): the benchmark covers every criterion with at least as many valid changes; every seeded defect is found under its criterion and no valid change is flagged; every signal cites a file and line, explains itself, suggests a change and never blocks; a removed test is flagged for evidence and never suggested for brevity, while a renamed test is not; the file-size signal fires only when the change crosses 1,000 lines; the four claim rules; the review harness rejects a style-only blocker and a finding without a suggestion; the command's output and exit codes.
