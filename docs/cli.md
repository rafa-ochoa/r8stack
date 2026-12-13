# r8stack command guide

The command line tool is optional: the skills work without it. Install it in a project with `pnpm add -D github:rafa-ochoa/r8stack#<reviewed-sha>`, then run `pnpm exec r8stack <command>`, or `node bin/r8stack.ts <command>` from a clone. `r8stack help` prints every option.

Every command reads local files and runs only what you list. None of them merges, deploys, publishes or sends data anywhere. The one network request is `smoke`, which reads the deployment URLs you put in its config.

Exit codes are the same everywhere: `0` passed or ready, `1` failed, `2` incomplete or stale, `3` usage or configuration error, `4` skipped (an agent run without authorization).

## Report pages

HTML reports open offline. Each starts with a verdict and uses words alongside colors. The r8 icon is embedded. The footer links to the public r8stack repository on GitHub. Opening a report sends no requests and uploads no data.

- `summary`, `merge-risk`, `contract check`, `maintainability` and `review-guardrails` write a page with `--html <file>`, next to their usual output.
- `feasibility`, `architecture` and `dashboard` always write one (`report.html`, `index.html`).
- `pnpm run gallery` builds every page from the examples in this repository into `.r8stack/gallery/`; open `index.html` there.

The Markdown and text outputs keep their layout for pull request comments and terminals, with a mark next to each status word (✅ ⛔ ⚠️ in Markdown; ✓ ✗ ! in text) and level bars for merge risk.

## Start here

| Command | What it does |
| --- | --- |
| `doctor` | Checks that r8stack is set up here: Node version, git, the config, where the skills are installed (all seven, or which are missing), and whether Playwright starts Chromium. Says what to do for each gap |
| `init` | Proposes `r8stack.verify.json` from your `package.json` scripts (typecheck, lint, test, build). Writes nothing if the file exists |
| `verify` | Runs only the commands in `r8stack.verify.json` and writes a receipt tied to the current commit |
| `assess` | Says whether the receipt still describes the code: `current`, `stale` or missing |
| `next` | One next step from the receipt: proceed, wait, stop or escalate |
| `summary` | A short report for the terminal or a pull request: what ran, what is new, what was skipped |
| `proof` | Proves a test fails when its bug comes back: working, broken, restored |

[Getting started](getting-started.md) walks through the first four.

## Pull requests and deployments

| Command | What it does | Record |
| --- | --- | --- |
| `review` | Lists which risk owner (auth, privacy, migrations...) has to review which changed files | [GitHub integration](evaluations/github-integration.md) |
| `merge-risk` | Rates a change on five separate risks (reach, complexity, damage, reversibility, evidence) and says whether it can go to advisory approval, needs a person, or is blocked. Never merges | [Merge risk](evaluations/merge-risk.md) |
| `review-packet` | Builds what an independent reviewer sees: the original requirements, the exact diff and the evidence, never the implementer's reasoning | [Independent review](evaluations/independent-review.md#fresh-context-reviewer-packet) |
| `hooks` / `hook` | Prints the Claude Code or Codex hook settings (lint after an edit, tests when the agent says it is done) and runs them; never edits the agent's config | [Agent adapters](evaluations/agent-adapters.md#lifecycle-hooks-claude-code-and-codex) |
| `smoke` | After a deploy, checks with plain GET requests that the site serves the approved commit | [GitHub integration](evaluations/github-integration.md) |
| `flows` | Maps the flows in a feature map to the checks that cover them | [Verification CLI](evaluations/verification-cli.md) |
| `clarify` | Before code: asks the owner the next open question, checks the refinement record and hands approved criteria to `drift` | [Requirement refinement](evaluations/requirement-refinement.md) |
| `contract` | `init` proposes a project contract, `approve` records a person's approval, `check` gates a change: PASS, BLOCKED or INCONCLUSIVE | [Verification contract](evaluations/verification-contract.md) |
| `architecture` | Measures coupling, shallow modules and test seams; writes cards with before/after diagrams and each refactor as a hypothesis to validate | [Architecture audit](evaluations/architecture-audit.md) |
| `feasibility` | Before code: compares candidate architectures per capability and platform with dated docs and device proofs; blocks production while critical capabilities are unproven. `--format text` prints the short card for a receipt | [Feasibility gate](evaluations/architecture-feasibility.md), [receipt card](evaluations/verification-receipt.md#feasibility-receipt) |
| `drift` | Compares the change with the ticket's stated intent and acceptance criteria | [Intent drift](evaluations/intent-drift.md) |
| `mutants` | Reads a Stryker mutation report and lists surviving mutants | [Regression proof](evaluations/regression-proof.md) |
| `maintainability` | Points out needless abstractions, workarounds, redundant comments, unsafe typing and weak tests in a diff, each with a suggestion. Never blocks | [Maintainability review](evaluations/maintainability-review.md) |

The repository also ships a GitHub Action (`action.yml`) that runs `verify` and writes the `summary` to the workflow run's job summary. It is opt-in and advisory.

## Frontend and design

Need Playwright installed in your project; they skip, and say so, when it is missing.

| Command | What it does | Record |
| --- | --- | --- |
| `frontend` | Checks local pages (localhost or `file:`, never production) at phone and desktop sizes: errors, layout shift, tap targets, focus, loading/error/empty states, design tokens, motion | [Frontend quality](evaluations/frontend-quality.md) |
| `visual` | Screenshots declared checkpoints for one commit and keeps a history | [Visual history](evaluations/visual-history.md) |
| `provenance` | Checks that UI components come from declared sources | [Design contract](evaluations/design-contract.md) |
| `prototype` | Validates a prototype record and its approved variant | [Prototyping workflow](evaluations/prototyping-workflow.md) |
| `fidelity` | Compares the built screen with the approved prototype | [Prototype fidelity](evaluations/prototype-fidelity.md) |
| `demo` | Replays a scripted product demo against the real UI | [Product demos](evaluations/product-demos.md) |

## Guardrails and project memory

| Command | What it does | Record |
| --- | --- | --- |
| `invariants` | Validates the registry of enforced rules, their owners and expiring exceptions | [Invariant registry](evaluations/invariant-registry.md) |
| `shadow` | Runs a candidate rule in advisory mode and measures it before enforcing it | [Shadow mode](evaluations/shadow-mode.md) |
| `merge-risk --cases` | Measures a merge-risk policy on labeled cases in shadow mode: unsafe approvals and false escalations. Never merges | [Shadow mode](evaluations/shadow-mode.md#merge-risk-policy-in-shadow-mode) |
| `mine` | Ranks repeated review comments as guardrail candidates | [Review mining](evaluations/review-mining.md) |
| `review-guardrails` | Periodic review of rules: keep, change or retire, with evidence | [Guardrail maintenance](evaluations/guardrail-maintenance.md) |
| `decision` | Saves a material decision as a short Markdown note | [Decision capture](evaluations/decision-capture.md) |
| `decision-index`, `decision-find` | Index and search decision notes across projects; with `--capability` and `--environment`, say whether production work can rely on a capability there | [Decision index](evaluations/decision-index.md) |
| `context` | Builds a task-scoped context bundle for an agent | [Context bundles](evaluations/context-bundles.md) |
| `doc-pilot` | Measures a week of decision notes for the documentation pilot, and reads the pilot log's verdicts | [Documentation pilot](evaluations/documentation-pilot.md) |
| `context-audit` | Reports what CLAUDE.md, AGENTS.md and skills cost in context, and what is stale, duplicated, contradictory or discoverable. Changes nothing | [Context bundles](evaluations/context-bundles.md#instruction-audit) |
| `context-compare` | Compares full and scoped context on pinned tasks: size, missing facts, cacheable prefix | [Context bundles](evaluations/context-bundles.md#full-versus-scoped-context) |

## Evaluation and experiments

For people improving r8stack itself or measuring it. Off by default.

| Command | What it does | Record |
| --- | --- | --- |
| `agent-run`, `agent-pair` | Run one fixed case with Claude Code or Codex in a throwaway worktree; refuses paid runs without `--allow-paid-run` | [Agent adapters](evaluations/agent-adapters.md) |
| `dashboard` | One static page from the files in `.r8stack/`; shows "not measured" instead of guessing | [Dashboard](evaluations/dashboard.md) |
