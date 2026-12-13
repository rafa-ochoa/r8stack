# Claude Code and Codex execution adapters

Tracking: PER-264. Status: **adapters implemented and tested end to end with fake agent CLIs; no paid run has been made.** Strategy work package: "P2 — Agent evaluation adapters".

`node bin/r8stack.ts agent-run --spec <spec.json> --allow-paid-run` runs one fixed evaluation case with Claude Code or Codex and writes an `r8stack-agent-run/v1` record. `node bin/r8stack.ts agent-pair --baseline <a.json> --candidate <b.json>` checks a baseline/candidate pair before any money is spent. Both extend the [skill evaluation harness](../skill-evaluation-harness.md); the comparison runner (`scripts/evaluate-skill.mjs`) is unchanged.

## What a run does

1. **Authorization gate.** Without `--allow-paid-run` nothing executes; the record is `skipped` with the reason and the CLI exits 4. The owner authorizes budgets and paid runs.
2. **Preflight.** The provider's credential variable must be set (`ANTHROPIC_API_KEY` for Claude Code, because bare mode never reads a subscription login; `CODEX_API_KEY` for Codex) and the CLI must answer `--version`. Otherwise `skipped: credentials unavailable` or `skipped: <cli> CLI unavailable`. There is no fallback to another provider or model.
3. **Fixture.** A disposable git worktree at the recorded fixture revision; setup commands run through the allowlisted runner and must pass; the tree must be clean before the case.
4. **Skill at its revision.** `skills/<name>` is extracted from `skill.repository` at exactly `skill.revision` with `git archive`, and the record keeps its git tree id. `skill.revision: null` runs a baseline without the skill. A skill missing at that revision makes the run `inconclusive`; it never runs without it silently.
   - Claude Code: bare mode does not list skills, so `SKILL.md` is passed with `--append-system-prompt-file` and the skill folder with `--add-dir` (references stay readable).
   - Codex: the skill is placed in the worktree's `.agents/skills/<name>` and the prompt starts with `$<name>`. If the fixture already has that path, the run is `inconclusive`. The installed skill is excluded from the diff and from the changed files.
5. **Execution.** One argv command, no shell, with the spec's timeout:
   - Claude Code: `claude --bare -p <prompt> --output-format stream-json --verbose --model <model> [--effort <effort>] --max-budget-usd <usd> [--max-turns <n>] [skill flags] [--plugin-dir <dir>]... --permission-mode acceptEdits --permission-prompts none --no-session-persistence`. Bare mode keeps the fixture's hooks, MCP servers and `CLAUDE.md` from loading implicitly.
   - Codex: `codex exec --json --ephemeral --sandbox workspace-write --model <model> [-c model_reasoning_effort="<effort>"] <prompt>`.
6. **Preservation.** The redacted transcript (JSONL) and diff are hashed artifacts named `<side>-case-<id>-run-<n>`, so repeated runs never overwrite each other. The record keeps the agent version, model, effort, run number, skill revision and tree, plugins, evaluation revision, fixture revision, setup results, command, exit status, tool calls (Claude `tool_use` blocks; Codex `command_execution` items with exit codes and other non-message items), usage, changed files and cleanup status.
7. **Classification.** `complete` only when the agent exited 0, the transcript contains a final result event, and no error or budget/turn limit was reported. Timeouts, budget exhaustion, truncated transcripts, agent errors, setup failures and skill installation failures are `inconclusive`.
8. **Cleanup.** The worktree and the scratch skill folder are removed and pruned in every path, including timeouts and failures; `worktree_removed` records the result.

## From runs to observations

`toObservationRun(records, caseIds, reviewerMarks)` produces the observation format the comparison runner already consumes. A case is `met` or `not-met` only when the run is `complete` **and** a reviewer marked it; everything else is `unclear`. `planRuns` requires at least three runs per side and stops at the caller's maximum, reporting how many were not run. The comparison runner still enforces three runs per side, returns `approval_required: true` and `promotion_performed: false`, and never promotes.

## Baseline and candidate pairs

`comparePair` (and `r8stack agent-pair`) requires the same agent, skill name, evaluation, fixture, prompt and budget on both sides, and exactly one changed variable among `skill.revision`, `model`, `effort` and `plugins`. A pair that changes two things, or nothing, is refused before any run, so a difference in outcomes can be attributed to one cause.

## Usage and cost

- Claude Code reports `total_cost_usd`, tokens and turns. The record labels it a client-side estimate that can differ from the bill. `--max-budget-usd` checks that estimate, and spend can pass the cap, so leave headroom.
- Codex reports tokens per turn but no cost; the record keeps `cost_usd: null` rather than estimating.
- Actual billed usage must be read from the provider console for any published comparison.

## Efficient-execution evaluation

The [Mod compatibility pilot](../mod-compatibility-pilot.md) becomes runnable with fixed baseline/candidate settings. Each mechanism is evaluated on its own pair:

- **Context handoff, routing, browser payload and cache** are behaviors the efficient-execution skill governs, so each is a pair of `efficient-execution` revisions that differ only in that instruction (`skill.revision` changes).
- **Effort** is a pair where only `effort` changes.
- **A Mod** is a pair where only `plugins` changes. It is loaded for one session with `--plugin-dir` in bare mode with no session persistence; nothing is installed or written to the user's configuration, so the rollback is running without the entry. A test checks that the baseline command carries no plugin flag.

Nothing installs a Mod, downgrades a model automatically, or enables the planned dashboard. The original transcript behind the Mods work is still unrecovered, so no source-specific coverage is claimed.

## Lifecycle hooks (Claude Code and Codex)

Added 2026-12-10 ([`src/lifecycle-hooks.ts`](../../src/lifecycle-hooks.ts), `r8stack hooks`, `r8stack hook`). Checked against each agent's current hook documentation on 2026-12-10 (Claude Code hooks reference; Codex hooks page).

| Moment | Claude Code | Codex | What r8stack runs |
| --- | --- | --- | --- |
| After an edit | `PostToolUse`, matcher `Write\|Edit\|MultiEdit`. Exit 2 shows stderr to Claude; it cannot block, the edit already happened | `PostToolUse`, matcher `apply_patch\|Edit\|Write` (apply_patch is covered). Exit 2 replaces the tool result with the reason; it does not undo the edit | `hooks.after_edit.check` on the edited files only (for example a linter), within 60 s |
| Agent says it is done | `Stop`. Exit 2 keeps Claude working with stderr as the reason | `Stop`. Exit 2 (or `decision: "block"`) continues the turn with the reason as the next prompt; plain-text stdout is invalid | `hooks.task_complete` checks; skipped when HEAD, the diff and untracked files are the same as when they last passed |
| Session end | `SessionEnd`: no blocking, a shared 1.5 s budget | `SessionEnd`: no blocking, at most 3 s | **Nothing.** Unsupported for running checks; the fallback is `r8stack verify` before handoff, and CI |

Other exit codes are non-blocking errors in both agents. `stop_hook_active` is honoured: after one continuation for the same failure the hook lets the agent stop and returns a `systemMessage` saying the checks still fail and the work is not verified, so a failing suite cannot loop forever. Each check is bounded by the hook budget; a hang is reported as `timed-out`, not waited on.

`r8stack hooks --agent <agent>` prints the settings to add to `.claude/settings.json` or `.codex/hooks.json`; r8stack does not edit agent configuration itself. `--settings <file>` names which r8stack hooks are missing. Codex runs project hooks only after the user reviews them with `/hooks`.

**Tested** (`test/lifecycle-hooks.test.mjs`): edited-file extraction from both agents' inputs (including apply_patch), lint failure and pass, a hanging linter stopped by the budget, Stop failure then `stop_hook_active`, the unchanged-tree skip, SessionEnd running nothing, missing-hook detection, and the bypass case: with no hook and no verify, `r8stack assess` still reports missing evidence. Not tested: a live Claude Code or Codex session firing the hooks (no signed-in agent in this environment).

**Hooks are not a gate.** They can be disabled, skipped or never installed. The authority stays the receipt check at handoff and in CI (see [verification integrity](verification-cli.md#verification-integrity)).

## Harness footprint audit

Added 2026-12-10 for the minimal-harness extension. What r8stack adds to an agent's context and tools, measured with `node scripts/audit-repository.mjs`:

| Component | Always loaded? | Size | Decision |
| --- | --- | --- | --- |
| Skill names and descriptions (7) | Yes, by the agent's skill discovery | about 900 tokens per session (measured earlier with the Claude Code plugin details) | **Keep.** It is the only always-on cost |
| Skill entry files | Only when a skill is used | 1,000 to 3,576 tokens; `judgment-led-delivery` is the largest (3,576) and `verified-delivery` next (2,544) | **Consolidate candidate:** measure a shorter `judgment-led-delivery` through skill-engineering before cutting |
| References | Only when a step needs them | 25,788 bytes in total | **Keep** as on-demand detail |
| Tool schemas, MCP servers, wrappers | None | 0 | **Keep at zero.** r8stack is a CLI the agent calls through its normal shell tool |
| Hooks | Only if the owner installs them | two command hooks | **Keep opt-in**; no new harness |

The full-versus-minimal-versus-code-mode comparison the extension asks for needs paid runs through these adapters, so it is not done.

## Evidence

`node --test test/agent-adapters.test.mjs` (14 tests) uses fake `claude` and `codex` executables that edit a file, report which skill text they received, and print canned JSONL; no model is called. They prove:

- no execution without paid-run authorization, from the library and from the CLI (exit 4, a skipped record written);
- skips for missing credentials and a missing CLI;
- a complete Claude Code run with transcript, tool calls, version, cost, diff, secret redaction and cleanup;
- budget exhaustion, a truncated transcript and a timeout as inconclusive, with cleanup;
- a Codex run with command executions, token usage and no invented cost;
- a failing fixture setup stopping before the agent;
- spec validation: explicit model, Claude spend cap, documented effort values only, a skill repository for every skill revision, no skill-less candidate, plugins only for Claude Code;
- for both agents, the candidate run receives the candidate skill text, the baseline run the baseline text and the skill-less run none; the record's tree id matches the revision; the installed skill never shows up as a change;
- a skill missing at its revision is inconclusive and the agent never starts;
- three baseline and three candidate runs with separate artifacts, marked from their preserved diffs, flowing into the comparison runner with `human-review-required`, approval required and no promotion;
- pairs refused unless exactly one variable changes; a Mod pair changes only `plugins`;
- `agent-pair` accepts a valid pair and refuses an identical one.

The CLI flags were checked on 2026-12-06 against the Claude Code CLI reference and headless guide (`--bare`, `--effort`, `--max-budget-usd`, `--append-system-prompt-file`, `--add-dir` skills in bare mode, `--plugin-dir`, `--permission-prompts none`, `--no-session-persistence`) and the Codex non-interactive and skills guides (`--json`, `--ephemeral`, `--sandbox workspace-write`, `CODEX_API_KEY`, `.agents/skills`, `$skill` mentions).

## Limitations

- **Not run against real agents.** A real CLI may differ by version: `--permission-prompts` needs Claude Code 2.1.259 or later. The first paid run should be a single smoke case per agent.
- **Codex skill invocation** relies on the `$<name>` mention documented for the interactive CLI; the guide does not say whether `codex exec` honors it. The smoke case must confirm it from the transcript.
- **Codex has no spend cap flag**; only the timeout bounds it. Codex runs need a short timeout and an owner-approved budget.
- **Isolation** is a git worktree on the same machine. `acceptEdits` and `workspace-write` limit writes to the worktree, but network access depends on the agent's own sandbox. Untrusted fixtures should run in a container.
- **Tool-call capture** depends on each CLI's stream format; unknown event types are counted but not interpreted.
- **Reviewer marks** are human work. The tests script them from the diff only to prove the data path.

## Verdict against the strategy

The strategy's acceptance for this work package: preserve model settings, fixture revision, transcript, tool calls, costs and budget caps; skip missing credentials; treat incomplete evidence as inconclusive; no automatic promotion; keep human review and the fixed evaluation contracts.

- **Capture of transcript, tool calls, fixture SHA, model and effort, commands and exit status, budget and artifacts, with redaction: pass.**
- **Timeouts, budget exhaustion, isolation and cleanup tested; no model calls in ordinary CI; no automatic promotion: pass.**
- **Missing credentials skip and incomplete data is inconclusive: pass.**
- **Baseline/candidate demonstration with at least three observations per side: pass with fake agents, open with real ones.** The full path (skill at revision, three runs per side, preserved artifacts, observations, comparison without promotion) is proven locally. Three real runs per side need paid runs and a budget that the owner has not approved.

**Go** for keeping the adapters as the way to run skill and efficient-execution comparisons, behind `--allow-paid-run`. **No-go** for any published comparison or any skill promotion until the owner approves a budget and the real runs exist.
