# Opt-in delivery-flow orchestration

Tracking: PER-324. Status: **opt-in executor built and tested as a library; not shipped.** Manual mode stays the default and the only mode users reach through the skill, the CLI or the package. The agent-level comparison is blocked on paid runs.

## What exists

- [`delivery-flow`](../../skills/delivery-flow/README.md) is a state machine (`intake → clarify → build → verify → prove-regression / evaluate-mod / assess-skill → blocked / done`). It prepares the next prompt and handoff; it never invokes another skill ([spec](../delivery-flow-spec.md)).
- A read-only next-action derivation (`node bin/r8stack.ts next`, PER-258) turns the latest receipt and checkout into one action, survives interruption, and always leaves commit, push, merge, deploy and publish to the owner.
- Claude Code can run non-interactively (`claude -p`) with permission modes, turn and budget caps; Codex has `codex exec` with sandboxes. Both can invoke skills by name. The opt-in adapters (PER-264) wrap both and stay off without `--allow-paid-run`.

## Decision before implementation

The first record (2026-12-05) was no-go for an execution mode, because nothing measured a benefit. Revised decision: **go for a bounded executor as an unshipped library**, so the comparison can run at all; **no-go for shipping it** until evidence supports it. What makes building it safe: the forbidden actions are enforced in code rather than by instructions, no runner that calls a model is included, and nothing user-facing changes. `delivery-flow`'s `SKILL.md` is unchanged; changing it needs `skill-engineering` and evaluations.

## Design, as built

[`src/delivery-executor.ts`](../../src/delivery-executor.ts):

1. **Opt-in only.** A plan without `mode: "execute"` runs nothing, writes nothing, and returns the next stage prompt for the owner (manual mode).
2. **Routing.** `selectGates` records a decision and a reason for every stage. Only relevant stages run. Required evidence is never skipped: every route that builds also verifies, and `verify` refuses to start without an implemented diff. `assess-skill` is never entered from a single failure.
3. **Resumable handoffs.** State and the handoff record live in one JSON file, written atomically after every stage. A resume repeats no completed stage, refuses a different goal or route, and leaves `blocked` only when the owner supplies a new decision. A stage cannot drop a handoff field or rewrite the goal.
4. **Stop conditions.** At most three review-and-fix rounds (a plan cannot raise it), an iteration budget and a cost budget set up front, escalation to `blocked` for uncertain risk (before any change), a missing tool, a failing stage (its exact error is kept), and release approval on high-risk routes.
5. **Forbidden actions.** Commit, push, pull request, merge, deploy, publish, host change, install and paid model call are rejected unless the plan grants that exact action. A rejected request stops the run; nothing after it runs.

[`test/delivery-executor.test.mjs`](../../test/delivery-executor.test.mjs) covers manual default, routing and gate reasons, verify-after-diff, handoff integrity, the three-round limit, both budgets, rejection of each forbidden action, a granted action, uncertain risk, a missing tool, failure propagation, cancellation before and during a stage, resume, and blocked-to-resume. No model is called.

## Comparison on fixed tasks

[`examples/orchestration/fixed-tasks.json`](../../examples/orchestration/fixed-tasks.json) holds 12 fixed tasks: every route in the spec's matrix plus a defect loop, the three-round limit, a stage asking to push, a missing tool, a crashing stage and uncertain risk. Each has an oracle (final status, stage path, stop reason). Stage outcomes are scripted. The manual arm models an owner who invokes each stage with the prepared prompt; the opt-in arm runs the executor. Three runs per arm. Reproduce with `node scripts/compare-orchestration.mjs`; the result is in [`delivery-flow-orchestration/comparison.json`](delivery-flow-orchestration/comparison.json).

| Measure | Manual | Opt-in |
| --- | --- | --- |
| Correct against the oracle | 12 of 12 | 12 of 12 |
| Owner interventions | 31 | 18 (42% fewer) |
| Guarded actions performed | 0 | 0 |
| Orchestration time | about 1 ms per task | about 1 ms per task |
| Model cost | $0 (no model called) | $0 (no model called) |

The savings come only from multi-stage tasks (build and verify loops, high-risk with proof). Single-stage routes and early escalations need the same interventions in both arms.

**Not measured, and why.** Because stage outcomes are scripted, both arms get identical agent work, so this does not measure agent correctness, agent or owner time per stage, or model cost. Those need real agent runs on a fixed corpus: paid runs through the PER-264 adapters and the PER-260 corpus, neither authorized. The manual arm also models a perfect owner; real handoff delays and mistakes are not counted.

## Verdict

- **Built:** a bounded, opt-in executor with enforced stop conditions and forbidden actions, tested for rejection, cancellation, resume, missing tools and failure propagation.
- **Measured:** at the orchestration level, the executor keeps oracle correctness and performs no guarded action while needing 42% fewer owner interventions on these tasks.
- **Not shipped:** the executor is not wired into `delivery-flow`, the CLI or the package entry point. The evidence covers orchestration only, and the ticket requires correctness, time and cost evidence from real agent work before shipping.
- **Blocked:** the agent-level comparison (at least five fixed tasks × three runs per arm, manual with `next` versus the executor with real runners). Ship only if the executor reduces interventions or time without lowering oracle correctness or raising cost beyond an owner-set threshold.

## Least privilege and a coordinator-only role

Added 2026-12-10 for the ticket's autonomy extension. Both are library code with tests; neither is wired into a shipped command, and manual mode stays the default.

**Least-privilege policy** ([`src/autonomy-policy.ts`](../../src/autonomy-policy.ts)). Every worker request is checked and anything not allowed is denied:

- No policy, an invalid policy or an unknown request kind: denied (fails closed).
- Commands: only allowlisted argv prefixes; deny rules win (built-in denials include `git push`, `git merge`, `git commit`, `gh`, publishing, `curl`, `ssh`, `sudo`); a shell can never be allowlisted or run, and shell syntax inside an argument is refused. Deny rules see the real subcommand: git global options are skipped (`git -C . push` is `git push`) and `git -c` is refused because it can redefine a subcommand; `publish`, `deploy`, `dlx` and `exec` are refused anywhere before `--` for pnpm, npm, yarn and bun; interpreters evaluating inline code (`node -e`, `python3 -c`) and command runners (`env`, `xargs`, `npx`, `vercel`) are refused.
- Writes: only inside `write_root`, which should be a disposable linked worktree (`isDisposableWorktree` tells it apart from the main checkout); never `.git/`, never the verification policy (`protected_paths`, for example the verify config, agent hook files and test fixtures). Paths are compared without case (macOS and Windows treat `R8STACK.verify.json` as the same file) and after resolving symlinks.
- Network: only named hosts. Environment: variables with secret-like names are withheld (`workerEnvironment`).
- Guarded actions (commit, push, pull request, merge, deploy, publish, host change, install, paid model call): only when the owner granted that exact action.

Tests try a pushed branch through a broad `git` allowlist, a `bash -c` wrapper, `;` inside an argument, `../` and absolute paths, `.git/hooks`, edits to the verify config, hook files and fixtures, secret variables and unnamed hosts; all are denied. No shipped command calls this policy yet: it is a library a runner must call, and an in-process check, not an operating-system sandbox: a worker with its own shell bypasses it, so the receipt and the trusted-policy check stay the authority.

**Coordinator-only role** ([`src/coordinator.ts`](../../src/coordinator.ts)). It splits a goal into scoped work items and hands each to an isolated worker; it writes no code (`writes_by_coordinator` is always empty). Items whose scopes overlap never run side by side; a worker that changes files outside its scope, or the same file as another, is a conflict for the owner. Results must name the exact revision. Failures retry at most three times (default two); dependents of a failed item are skipped; cancellation stops new work and marks it; resuming does not redo finished items.

Not claimed: that compaction or context limits stop mattering, or that this is faster or better. Comparing it with manual delivery on real tasks needs the paid agent runs above.

## Merge-risk routing (shadow)

See [merge risk](merge-risk.md): after a passing verify stage, `shadowMergeRoute` records where the change would go (advisory approval, human review, blocked) and what the owner should do. It performs nothing and grants no action.
