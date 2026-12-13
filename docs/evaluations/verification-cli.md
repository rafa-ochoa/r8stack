# Local verification CLI and next action

Tracking: PER-258. Status: implemented, opt-in, local only.

`bin/r8stack.ts` runs the commands a repository allowlists in `r8stack.verify.json` and writes an [evidence receipt](evidence-schema.md). It is TypeScript executed directly by Node's built-in type stripping (Node 22.18 or later; the README already requires 22.20), so it adds no build step and no dependency.

```bash
node bin/r8stack.ts verify                        # run every allowlisted check
node bin/r8stack.ts verify --check tests          # run a subset; unknown ids are rejected
node bin/r8stack.ts verify --flow recover-account # run the checks linked to a feature-map flow
node bin/r8stack.ts assess                        # is the latest receipt current, and what does it support?
node bin/r8stack.ts next                          # one read-only next action; --details for the rest
node bin/r8stack.ts next --state delivery.json    # include CI, review and approval state
node bin/r8stack.ts flows --feature-map map.json  # runner evidence behind each feature-map flow
```

Installed as a package (PER-262), the same commands are `pnpm exec r8stack verify`, and so on.

A first `r8stack.verify.json` does not have to be written by hand: `r8stack init` proposes one from the project's `package.json` scripts (typecheck, lint, test, build, in that order, run with the project's package manager), skips the default placeholder test script, and refuses to overwrite an existing config. Besides the config, it writes only one line: `.r8stack/` in `.gitignore` when that folder is not ignored yet, because untracked receipts would make every later run incomplete. It then says to commit before `verify`. `verify` without a config now points to it.

Exit codes: `0` passed or ready for review, `1` failed, `2` incomplete, stale or recoverable, `3` usage or configuration error.

## What the runner guarantees

- **Allowlist.** Only commands listed in the config run. Each is an argv array executed without a shell, so `&&`, pipes and substitutions are literal text. `--check` cannot name a command outside the list.
- **Timeouts.** Each check has `timeout_ms` (default 10 minutes). On timeout the whole process group gets SIGTERM, then SIGKILL after 2 s, and the check is recorded as `timed-out` with the reason.
- **Distinct outcomes.** Exit 0 → `passed`; non-zero → `failed`; cannot start (for example a missing binary) or killed by a signal → `error`; over time → `timed-out`.
- **Redaction.** Output is redacted before it is written: known token shapes (GitHub, Anthropic, OpenAI, AWS, Slack, bearer, URL credentials, private keys, `*_TOKEN=` style assignments) and the values of environment variables whose names look secret. Captured output is capped at 5 MB per check.
- **Revision binding.** The receipt records `git rev-parse HEAD` and `git status --porcelain` before and after the run. A dirty tree makes the receipt non-revision-bound; if HEAD moves during the run, passing checks become `inconclusive`.
- **Structured logs.** `.r8stack/evidence/events.jsonl` records run and check start/finish events with timestamps; each check's redacted output is a hashed artifact.
- **Truthful progress.** The terminal shows `[n/total] id: running`, a heartbeat every 10 s for long checks with the real elapsed time, and the final status and duration. There are no percentages, spinners pretending to measure work, or success messages before the exit code is known.
- **Atomic receipts.** The receipt is written to a temporary file and renamed, so an interrupted run never leaves a partial receipt.
- **No retries.** A failing check is not retried automatically: a retry that passes without a relevant change hides flakiness.
- **One run at a time.** A run takes `verify.lock` in the evidence directory. A second run while the first is alive is refused (exit 2) and starts nothing, so nothing runs twice and the receipt is never raced. A lock whose process is gone (killed, crashed) is reclaimed, and the run says so before it starts.
- **Clean interruption.** On SIGINT or SIGTERM the CLI kills the running check's process group, appends a `run-interrupted` event, removes the lock and exits 130 or 143 without a receipt. A hard kill (SIGKILL) cannot clean up; the next run reclaims the lock and the events log still shows the unfinished run.

## Next action (delivery-flow evaluation)

`next` derives one action from the latest receipt, the current checkout, the events log, the lock and, when given, a delivery-state file. It is the deterministic state transition for delivery-flow's `verify` state; it does not add an orchestrator and never invokes a skill.

Each action has a **control** that tells the agent what to do with it:

| Control | Meaning | Actions |
| --- | --- | --- |
| `proceed` | the agent can act now | `run-verification`, `rerun-for-current-revision`, `fix-failing-checks`, `fix-ci-failure`, `address-review` |
| `wait` | something outside the agent is running; check again later and do nothing else | `wait-for-running-verification`, `wait-for-ci`, `wait-for-review` |
| `stop` | no progress without a change the agent must not invent | `commit-or-stash-before-verifying`, `investigate-timeout`, `investigate-ci-timeout`, `resolve-incomplete-evidence`, `resolve-ambiguous-evidence` |
| `escalate` | a person decides next | `escalate-repeated-failure`, `request-owner-approval`, `request-human-review` |

Every action lists `commit, push, merge, deploy, publish` as needing owner approval, whatever the state says. A delivery state with `approval.granted: true` only moves the action to `request-human-review`; it is not authorization the agent can act on.

**Delivery state** is a small JSON file that a person or an integration writes; `next` only reads it:

```json
{ "revision": "<40-char sha>", "ci": { "status": "pending", "url": "https://…" }, "review": { "status": "approved" }, "approval": { "required": true, "for": "merge" } }
```

Local evidence is decided first: a stale, failing or dirty local state wins over any CI or review status. A delivery state for another revision is rejected as ambiguous.

**Bounded retries.** `next` counts failed and timed-out results per check at the current revision from the events log. After two (`MAX_ATTEMPTS_PER_REVISION`), it stops suggesting another run and returns `escalate-repeated-failure`. A new commit resets the count, because the rerun is then at a different revision.

**Idempotency.** `next` writes nothing. Its `key` is a hash of the action, revision, receipt time, assessment, delivery state, unfinished checks and lock state: the same inputs always give the same key, so a caller can drop a repeated action.

**Interruption and restart.** After a restart, `next` reconciles three things before trusting anything:

- the lock: a live holder means `wait-for-running-verification`; a dead holder does not count;
- the events log: a run that started without finishing means `run-verification` (recoverable), listing the unfinished checks, and says so when HEAD has moved since the interrupted run;
- the receipt against the log: a current receipt whose revision does not match the last finished run (copied, relabelled or from another run) means `resolve-ambiguous-evidence` (blocked).

**Concise by default.** Text output is the action, its control and one sentence, a count of details, and the approval line. `--details` adds the details, the outcome and the key; `--json` has everything.

## Feature-map flows

A check in `r8stack.verify.json` can name the [feature-map](../../scripts/validate-feature-map.mjs) flows it verifies:

```json
{ "id": "recovery-e2e", "command": ["pnpm", "exec", "playwright", "test", "recovery"], "flows": ["recover-account"] }
```

`verify --flow <id>` runs the checks linked to that flow (an unlinked flow is a usage error, not a silent no-op). `flows --feature-map <map>` reports each flow as `verified` (every linked check passed in a current, revision-bound receipt), `failed`, `unverified` (stale, not run, skipped or dirty) or `no-runner-check` (its evidence lives outside the runner, such as a manual review). A check naming a flow that is not in the map is reported as a configuration problem. The feature-map format is unchanged; the link lives in the runner config, which is already the allowlist.

This is the reusable typed driver the ticket asks to evaluate: the agent runs one allowlisted, typed command per flow instead of writing a new script each time, and the result is joined to the flow by id.

## Evidence

Fixture tests (`node --test test/runner.test.mjs`, 16 tests) create disposable git repositories and prove:

- allowlist and no-shell config validation; pass with a hashed log; failure, timeout and missing executable recorded distinctly; redaction from the environment and token shapes; stale rejection after a new commit; a dirty tree that cannot pass;
- next action for missing evidence, interruption, a dirty tree and readiness; CLI exit codes and progress output;
- **CI failure, CI timeout, CI pending, review pending, changes requested, approval required, approval granted and a delivery state for the wrong revision**, and that CI state never overrides failing or stale local evidence;
- **bounded retries**: the second failure at one revision escalates, and a new commit resets the count; the same inputs give the same key;
- **a concurrent run** is refused and starts nothing, while `next` says to wait;
- **SIGTERM** mid-check logs `run-interrupted` and leaves no receipt and no lock, and the restart completes;
- **SIGKILL** leaves a stale lock that the next run reclaims and reports;
- an interruption at an older revision is reported as superseded, and **a relabelled receipt is ambiguous**;
- `next` prints three lines by default, details on demand, rejects an invalid delivery state, and does not write to the evidence directory;
- **feature-map flows**: `verify --flow`, the four flow statuses, an unlinked flow and a check that names an unknown flow.

### Timings

Measured with `node scripts/measure-verification-feedback.mjs --runs 5` (no network, no model). The baseline is the same argv run directly, one after another, the way an agent without the runner would run them. Runner and direct runs alternate order. Medians, with ranges:

| Fixture | First feedback, runner | First feedback, direct | Verified result, runner | Result, direct | `next` |
| --- | --- | --- | --- | --- | --- |
| pass (prints at once) | 129 ms (121–140) | 29 ms (25–34) | 190 ms (187–202) | 34 ms (29–38) | `request-human-review` |
| fail | 111 ms (100–120) | 27 ms (25–31) | 177 ms (159–208) | 30 ms (28–35) | `fix-failing-checks` |
| 3 s build that prints at start | 118 ms (106–131) | 27 ms (25–33) | 3191 ms (3166–3207) | 3034 ms (3032–3041) | `request-human-review` |
| 3 s build, silent until done | 126 ms (106–135) | 3033 ms (3029–3036) | 3196 ms (3170–3205) | 3038 ms (3032–3039) | `request-human-review` |
| hang, runner timeout 2 s | 118 ms (106–124) | none | 2150 ms (2137–2156) | no result (killed at 10 s cap) | `investigate-timeout` |

What this shows, and what it does not:

- The runner's first feedback (the `run-start` line) costs about 0.1 s: Node startup with type stripping plus `git rev-parse` and `git status`. A command that prints immediately reaches its first byte sooner when run directly (about 30 ms).
- For a command that is silent while it works, the runner gives truthful feedback in about 0.1 s and a real-elapsed heartbeat every 10 s, while the direct run shows nothing until the command prints, about 3 s here.
- For a hanging command, the runner returns a `timed-out` result after its 2 s timeout; the direct run never produces a result and had to be killed at the 10 s cap.
- Time to a verified result costs about 0.15 s more than the bare commands (git state, hashing, the receipt). That is the price of a revision-bound receipt.
- `next` answers in about 0.13 s and gave the same key in five calls on every fixture.
- One machine, a 4-CPU Linux container, Node 22.23.5. These are not general performance claims, and there is no arbitrary latency target.

This repository's own two allowlisted checks (the full CI test list and the evaluation validator), measured once each way with `--repo`, on the working tree before this change was committed:

| Measure | Runner | Same commands run directly |
| --- | --- | --- |
| First feedback | 110 ms | 55 ms |
| Verified result | 167.1 s | 166.2 s |
| Output to read for the verdict | 219 characters (about 55 tokens, estimated) | 22,870 characters (about 5,700 tokens, estimated) |

The tree was dirty during that run, so the runner's verdict was `incomplete` and `next` said `commit-or-stash-before-verifying`, which is the intended behavior. The timing comparison does not depend on the verdict.

### Reading cost (a proxy, not a token measurement)

The measurement also counts what a reader has to take in to learn the verdict: the raw combined output of the commands, against the `next` text. Tokens are estimated as characters / 4; this is not a model's token count. For the tiny fixtures `next` is longer than the raw output (about 190 characters against 0 to 18), because it always states the action and the approval boundary. The difference only favors the runner when the raw output is large, as in this repository's own suite above. Real token and time savings for an agent need agent runs; see below.

### Maintenance

The runner, next action and flow link are about 630 lines of TypeScript (`src/runner.ts`, `src/next-action.ts`, `src/feature-map-link.ts`), with no dependencies and 16 fixture tests. A repository adds one JSON file. The alternative, scripts an agent writes per task, has no tests and is rewritten each time.

## Verification integrity

Added 2026-12-10 for the ticket's verification-integrity extension ([`src/verification-trust.ts`](../../src/verification-trust.ts)).

- **What the receipt records:** `verify` hashes the verification config (path, SHA-256, config version) and every tracked file matching its `protected_paths` (hooks, contracts, fixtures the checks rely on) when the run starts. If any of them changes during the run, passing checks become `inconclusive`.
- **Trusted baseline versus agent-editable workspace:** `r8stack assess --trusted-base main` reads the config from the base branch, not from the workspace. Its checks are the required ones and its `protected_paths` decide what counts as a policy change, so deleting a check or a protection in the branch does not weaken what is required.
- **Blocked when evidence is not trustworthy:** no receipt; no trust record; the config or a protected file changed after the run; a required check missing, skipped or inconclusive; a log or artifact that no longer matches its recorded hash; or a policy change (config, hook, contract, fixture) between the trusted base and the receipt's commit without an approval for that exact commit from someone who is neither an author of the change nor an agent identity. `assess` prints `verdict: blocked` and exits 2.
- **Tested** in `test/verification-trust.test.mjs`: dropped check, skipped check, modified hook and fixture (author, agent and other-commit approvals rejected; a maintainer's approval accepted), config or hook edited after the run, tampered log, missing trust record, no trusted config, and the CLI path.

**Local trust limits.** This is tamper-evident, not a security boundary. Anyone with write access to the working tree, the git history and `.r8stack/` can forge a receipt, a hash or an approval file, and hooks can be skipped (`--no-verify`, editing the hook, or not installing it). The boundary is a protected base branch plus CI that runs `verify` and `assess --trusted-base` itself, with approvals coming from the code host's reviews rather than a file in the branch. Locally, the check catches mistakes and casual weakening; it does not stop a determined actor.

## Not done, and why

- **Token and time savings against a skill-only baseline, measured with agents.** Both the Closing-the-Agentic-Loop and the typed-driver criteria ask for this. It needs paid agent runs through the opt-in adapters (PER-264) on a fixed corpus (PER-260), and those runs are not authorized. The reading-cost proxy and the timings above are what can be measured locally.
- macOS and Windows were not run. On Windows the runner kills only the child process, not its process group, and the signal handler relies on POSIX signals.
- The delivery state is written by hand or by an integration; `next` does not query GitHub. Keeping it a file keeps `next` read-only and offline.

## Verdict against the strategy

The strategy's P0 evidence engine asks for a local TypeScript runner with allowlisted commands, timeouts, redaction, structured logs and validator compatibility, proven by pass/fail/timeout, stale, missing and redaction fixtures, and for actual progress and elapsed time. Its PER-258 extension asks for a deterministic, read-only next-action prototype within delivery-flow, with bounded retries, idempotency, resumability and explicit escalation, and no new orchestrator.

- **Pass** for the core runner, the evidence above and truthful progress.
- **Pass** for the next-action prototype: proceed, wait, stop and escalate are explicit; retries are bounded per revision; the action is idempotent and resumable; interruption, restart, concurrent runs and stale or ambiguous evidence are handled; approval boundaries are fixed.
- **Pass** for the concise next action with details on demand, and for separate first-feedback and time-to-result measurements on fixtures with the baseline and environment recorded.
- **Go** for linking feature-map flows to runner checks through the config, without changing the feature-map format.
- **Not met yet:** token and time savings against a skill-only baseline with real agent runs. Needs authorized paid runs.
- **No-go** for a new orchestrator: the next action stays read-only, and delivery-flow stays a coordinator.
