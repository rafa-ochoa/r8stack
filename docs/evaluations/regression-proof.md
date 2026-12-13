# Working/broken/restored regression proof

Tracking: PER-259. Status: implemented, opt-in, local only.

`node bin/r8stack.ts proof --config <proof.json>` automates the [`verify-regression-tests`](../../skills/verify-regression-tests/README.md) contract. It does not replace the skill: the skill still decides which test and which faithful defect to use; the command executes the comparison and records it.

## How it works

1. Creates two disposable git worktrees at the working revision (default `HEAD`).
2. **Working:** runs the fixed test command `baseline_runs` times (default 2). Any failure, including pass-then-fail, is `inconclusive`: a flaky or failing baseline cannot prove anything.
3. **Broken:** applies the defect, which is one of:
   - a patch, rejected if it touches any `fixed_paths`, so the test and its configuration cannot be weakened;
   - a defect revision, with the `fixed_paths` copied from the working revision so only production code differs;
   - a Stryker mutant, read from a Stryker JSON report (see below), rejected if it mutates a fixed path or if the report was made from other source.

   Runs the same command once.
4. Classifies the broken run: exit 0 → `missed`; non-zero with output matching `intended_failure` → candidate `caught`; non-zero without the intended assertion (syntax, import, setup, unrelated failure) or a timeout → `inconclusive`.
5. **Restored:** reverts the defect in the same tree, confirms no residue against the working revision, reruns the test. It must pass, or the result is `inconclusive`.
6. **Valid variants** (optional `valid_variants`): applies each behavior-preserving patch (a refactor, an alternative implementation) to the restored tree and reruns the test. Every variant must pass. A test that rejects one pins implementation rather than behavior, so the result becomes `inconclusive`. Variant patches may not touch `fixed_paths` either.
7. Removes both worktrees and checks that the original checkout's revision and status are unchanged. The record reports `worktrees_removed` and `original_checkout_unchanged`.

A config may declare `untestable_reason` when no safe environment exists (for example, a live payment provider); the result is `untestable` and nothing runs.

Every run goes through the PER-258 runner, so commands have timeouts, logs are redacted and hashed, and nothing uses a shell. The record (`r8stack-regression-proof/v1`) is written to `.r8stack/proof/proof.json`.

## Reusing Stryker

Stryker already generates mutants and runs the tests against each one; r8stack does not duplicate that. It reads the report Stryker writes with the `json` reporter (the open mutation-testing report schema) and adds no dependency.

```bash
pnpm add -D @stryker-mutator/core          # in the project under test, not in r8stack
pnpm exec stryker run                      # reporters must include "json"
node bin/r8stack.ts mutants --report reports/mutation/mutation.json --status Survived
```

Pick a mutant and prove it:

```json
"defect": { "kind": "stryker", "report": "reports/mutation/mutation.json", "mutant": "404" }
```

`project_dir` is optional, for a report written inside a subdirectory of the repository.

What the proof adds to a Stryker result:

| Stryker says | What it means there | What the proof checks on top |
| --- | --- | --- |
| Killed | Some test failed | The failure is the intended assertion; the baseline is stable; the restored code passes; valid variants still pass |
| Survived | No test failed | Confirmed in a clean worktree, with the test inputs held fixed, as `missed` |

The record keeps Stryker's status and an `agrees` flag. `agrees: false` on a killed mutant means Stryker counted a failure that was not the intended assertion. On a survived mutant it means the tests changed since the report (as in the result below), and Stryker should be rerun.

The mutation is applied at the report's location (1-based lines and columns, end exclusive) only if the file at the working revision is byte-identical to the source Stryker mutated. Otherwise the report is stale and nothing runs against a broken version.

## Durable versus temporary tests

Each proof declares `durability`: `durable` (behavior, regression or architecture contract) or `temporary` (a check that only verified one change). `assessTestRemoval` answers whether a test may be removed: a temporary check needs a recorded rationale; a durable test needs a rationale **and** a `caught` proof for equivalent replacement coverage. It only answers the question; nothing in r8stack deletes tests.

## Proven results on this repository

### 1. A hand-written defect (PER-258 stale evidence)

[`examples/regression-proof/stale-revision.proof.json`](../../examples/regression-proof/stale-revision.proof.json) asks whether `test/evidence.test.mjs` catches a plausible defect in stale-evidence detection: the revision comparison is skipped whenever the caller passes `currentDirty` (which the CLI always does). The defect is [`ignore-stale-revision.patch`](../../examples/regression-proof/ignore-stale-revision.patch).

| Revision | Working → broken → restored | Result |
| --- | --- | --- |
| `d7526d4` (PER-258) | pass, pass → **pass** → pass | **missed**: the stale test only called `assessEvidence` without `currentDirty` |
| `be222a1` (test strengthened to cover both call shapes) | pass, pass → fail at `not ok … evidence for another revision is stale` → pass | **caught** |

Building this also exposed a runner defect: a verification command started from inside `node --test` inherited `NODE_TEST_CONTEXT`, so a nested `node --test` reported to the parent instead of running, and a broken test looked like a pass. The runner now strips that variable for every command.

### 2. Stryker mutants (receipt freshness)

StrykerJS 10.1.1 (command runner, `node --test test/evidence.test.mjs`, `mutate: ["src/evidence.ts"]`) was run on a copy of this repository at `d0a3a0c`. It generated 574 mutants: 341 killed, 233 survived (mutation score 59.41%). Among the survivors, mutant 404 turns the receipt age into `now + created_at`, so every receipt counts as too old once `maxAgeMs` is set. The only freshness test checked that an old receipt is stale, so a check that rejects everything passed it.

[`evidence-mutation.json`](../../examples/regression-proof/stryker/evidence-mutation.json) is that report trimmed to the 19 mutants in the freshness block (lines 207–213), with the full source Stryker mutated. Two proofs use it:

| Proof | At `d0a3a0c` | With this change |
| --- | --- | --- |
| [`fresh-receipt.proof.json`](../../examples/regression-proof/stryker/fresh-receipt.proof.json), mutant 404 (Stryker: Survived) | pass, pass → **pass** → pass: **missed** | pass, pass → fail at `not ok … a receipt within the allowed age stays current` → pass: **caught** |
| [`old-receipt.proof.json`](../../examples/regression-proof/stryker/old-receipt.proof.json), mutant 401 (Stryker: Killed) | pass, pass → fail at the intended assertion → pass: **caught**, agrees with Stryker | **caught** |

Both runs reported `worktrees_removed: true` and `original_checkout_unchanged: true`. The change adds two tests: a receipt within the allowed age (up to and including the limit) stays current, and a receipt from the future is flagged. Rerunning Stryker with them: 356 killed, 218 survived (62.02%). In the freshness block, three mutants survive: one that only differs when no maximum age is set and the receipt is from the future, one that only changes the message text, and one boundary at exactly 60 seconds in the future.

To reproduce: copy the repository at the revision you want, add Stryker there with the config above, run `pnpm exec stryker run`, then `node bin/r8stack.ts proof --config examples/regression-proof/stryker/fresh-receipt.proof.json`. The committed proofs work without installing Stryker, as long as `src/evidence.ts` is unchanged. Once it changes, they report a stale report as `inconclusive`, which is the intended behavior.

## Evidence

`node --test test/regression-proof.test.mjs` (17 tests) uses disposable fixture repositories to prove:

- caught with full cleanup, missed, and a syntax error classified as inconclusive rather than caught;
- a flaky baseline rejected, and a patch that edits the test rejected;
- a defect revision run with the fixed inputs copied from the working revision (the defect revision's weaker test is ignored);
- untestable recorded without running, and the durable-test removal rules;
- the CLI's exit code and output;
- with a real Stryker report ([`test/fixtures/stryker/price-mutation.json`](../../test/fixtures/stryker/price-mutation.json), StrykerJS 10.1.1 on the fixture's exact source): a killed mutant proven caught (agrees), a survived mutant proven missed (agrees), a mutant "killed" by the wrong failure kept inconclusive (disagrees), a stale report refused before anything runs, a mutant in a fixed path refused, and mutant locations applied exactly;
- a valid variant (a loop instead of `reduce`) accepted by a behavioral test, and rejected by a test that pins the implementation, which turns the proof inconclusive;
- `r8stack mutants` lists mutants by status.

## Limitations

- **Containers.** Isolation is a git worktree on the same machine. A test with external side effects (network, databases) is not sandboxed; such tests should declare `untestable_reason` or use local fakes. No production credentials are used.
- **Intended-failure matching** is a regular expression over the redacted output. A loose pattern can accept the wrong failure; the record keeps the full log so a reviewer can check.
- **Stryker runs outside r8stack.** r8stack reads its report but does not install or run it, and does not choose which survived mutants matter. Many survivors are equivalent mutants or message-text changes; a person picks the ones worth a durable test.
- **Valid variants are declared by hand.** r8stack does not generate them or decide that a change preserves behavior.
- **Trimmed report.** The committed example keeps 19 of 574 mutants to stay small. The full numbers above come from the complete run.

## Verdict against the strategy

The strategy's regression-proof package asks for disposable worktrees with fixed tests and configuration; caught, missed, inconclusive and untestable classification with the intended assertion required; known caught and missed fixtures, flaky-baseline and cleanup tests; no production credentials or side effects; and reuse of Stryker instead of duplicating mutation testing. The later evaluation adds durable versus temporary tests, no automated deletion, and working/broken/restored behavior with valid variants.

**Pass.** Every item is implemented and covered by the tests above. There are proven results on this repository: a hand-written defect and a Stryker survivor, each first missed and then caught after strengthening the test, plus a killed mutant whose proof agrees with Stryker.

On the strategy's open question (what regression proof adds over existing mutation tools): Stryker answers "did any test fail?" across many mutants. The proof answers "does this durable test fail for the intended reason, on a stable baseline, recover when restored, and still accept valid variants?" for one chosen defect. The fixture case where Stryker says killed and the proof says inconclusive is that difference, made concrete.

**Go** for PER-260 to use this as the oracle for corpus cases, with Stryker survivors as a source of candidate defects.
