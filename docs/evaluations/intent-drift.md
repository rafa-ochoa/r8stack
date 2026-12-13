# Intent and acceptance-criteria drift before merge

Tracking: PER-394. Status: implemented, local only.

An agent under pressure to finish can quietly change what "done" means: edit a criterion, skip a test, or touch files nobody approved. Drift detection compares a change with what a person approved for it, before merge.

```bash
node bin/r8stack.ts drift --intent intent/PER-123.json --spec PER-123.current.json [--base <sha>] [--head HEAD]
```

Code: [`src/intent-drift.ts`](../../src/intent-drift.ts). Example: [`examples/intent/PER-0000.json`](../../examples/intent/PER-0000.json) and its [current ticket snapshot](../../examples/intent/PER-0000.current-spec.json).

## The intent record

`r8stack-intent/v1`, committed in the branch (for example `intent/<ticket>.json`; `.r8stack/` is ignored by git, so it does not go there):

- `ticket`: the Linear ticket id the change answers to.
- `intent`: the outcome in one sentence.
- `base_revision`: the 40-character SHA the intent was approved against.
- `approved`: who approved the intent and when. Without it the record cannot anchor a comparison.
- `scope.paths`: the paths the change may touch.
- `criteria`: behavior criteria with stable ids (`AC-1`, `AC-2`) and the tests that show each one holds.
- `amendments`: the only way to change criteria or scope after approval. Each has a kind (`added`, `modified`, `removed`, `scope`), a reason, and who approved it and when.

These are behavior criteria for one change. Cross-cutting rules that apply to every change are [invariants](invariant-registry.md).

The approved version is the record at the base revision, or as first committed after it. The record at the head revision may only append amendments.

## What counts as drift and what is unresolved

| Finding | Severity | Meaning |
| --- | --- | --- |
| `changed-criterion` | drift | The approved intent, a criterion, the ticket or the base revision was edited, deleted or added in the record instead of amended. |
| `unapproved-amendment` | drift | An amendment has no approver, date or reason. It has no effect: an unapproved removal does not remove the criterion. |
| `stale-spec` | drift | The ticket's current criteria differ from the approved ones (changed, removed or new) and no amendment records it. |
| `stale-spec` | unresolved | The current ticket text was not provided, or is for another ticket. |
| `unauthorized-scope` | drift | A file outside the approved paths changed and no scope amendment covers it, or the scope itself was edited. |
| `weakened-test` | drift | A test file was deleted, more assertion lines were removed than added, a `skip`, `only` or `todo` marker was added, a mapped test is missing, or a test was unmapped from an approved criterion. |
| `missing-test` | unresolved | A criterion has no mapped test, so it cannot be shown to hold. |
| `ambiguous` | unresolved | A criterion is not decidable as written (TBD, "as needed", "if possible", a question). |
| `invalid-record` | unresolved | The record is missing or invalid. |

The verdict is `drift` if any finding is drift, `unresolved` if any finding remains, and `aligned` only when there are none. Exit codes: `0` aligned, `1` drift, `2` unresolved. Ambiguity is never a pass.

The current ticket snapshot (`--spec`) is a JSON copy of the ticket's criteria at review time, taken by the person or through the Linear connector. r8stack does not call Linear.

## Evidence

`node --test test/intent-drift.test.mjs` (10 tests), with fixtures for each case the ticket names:

- **Aligned:** an in-scope change with the approved spec passes.
- **Stale spec:** the ticket changed one criterion and gained another after approval; both are drift. Without a ticket snapshot the result is unresolved.
- **Unauthorized scope:** a billing file changed in an export change; widening the scope in the record is also drift.
- **Changed criteria:** editing, deleting or adding an approved criterion in the branch.
- **Approved amendments:** a criterion changed to match the updated ticket and a scope extension, both approved, are aligned and reported as `amended`. A self-approved removal is drift and has no effect.
- **Weakened tests:** a deleted test file, net removed assertions, an added `skip`, and an unmapped test.
- **Ambiguity:** a vague criterion and a criterion without a test are unresolved.
- **End to end with git:** in a disposable repository, an aligned branch exits 0; after a commit that skips a test, edits a criterion and touches an unrelated file, the command exits 1 and names all three.

## Limits

- Assertion counting is line-based and recognizes `assert(...)`, `assert.x(...)`, `expect(...)` and `t.x` forms. Weakening that keeps the same number of assertion lines (for example, a looser expected value) is not detected; the reviewer still reads the test diff.
- Whether a test really checks its criterion is not decided here. That is what [regression proof](regression-proof.md) answers for one test.
- Vague-criterion detection is a short word list. It catches obvious cases, not every unclear criterion.
- The approved record is trusted as committed. If the first commit of the record was never approved, the `approved` field is the only protection, and it is a claim, not a signature.

## Verdict

**Pass:** criteria bound to the ticket and base revision with stable ids, explicit approved amendments, drift for stale specs, unauthorized scope, changed criteria and weakened tests, and unresolved instead of pass for ambiguity.
