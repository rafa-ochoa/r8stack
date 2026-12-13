# r8stack architecture

![r8stack system](assets/r8stack-system.svg)

`r8stack` is a composable engineering system. It does not run every stage for every request and does not grant agents publication authority.

## Implemented now

- **Product Judgment:** `judgment-led-delivery` scopes the outcome and alternatives.
- **Skills:** each skill is independently installable through the Agent Skills format for Codex and Claude Code.
- **Agent Orchestration:** `delivery-flow` selects explicit, necessary handoffs and is optional.
- **Enforceable Guardrails:** `enforceable-guardrails`, repository validators, and regression proof keep protections close to failures.
- **Runtime Verification:** `verified-delivery`, `verify-regression-tests`, and revision-bound feature maps preserve actual evidence.
- **Continuous Improvement:** `skill-engineering` requires repeatable evidence, fixed evaluations, comparison, and human approval.
- **Verification CLI (opt-in):** `r8stack init`, `verify`, `assess`, `summary` and `proof` write and check revision-bound receipts; the [command guide](cli.md) lists the rest. Opt-in Claude Code and Codex adapters ([record](evaluations/agent-adapters.md)) run one fixed evaluation case in a disposable worktree, only with an explicit paid-run authorization and never in CI.
- **Distribution:** the `skills` installer for Codex and Claude Code, and a Claude Code plugin marketplace (`.claude-plugin/`).

## Planned, intentionally not implied as active

- Mods that change execution (context handoff, output reduction, routing, caching). None is installed or enabled; the [Mod compatibility pilot](mod-compatibility-pilot.md) defines what must be shown first.
- A benchmark with published results ([protocol](evaluations/benchmark-protocol.md)).

![Delivery flow showing comparable checks, evidence by acceptance criterion, and the review-and-fix loop](assets/end-to-end-execution.svg)

![Learning loop](assets/learning-loop.svg)

![Trust model](assets/trust-model.svg)
