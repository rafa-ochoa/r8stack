# Delivery flow

Choose the next task and prepare a handoff for the person doing it.

![Where should work go next? Next step: verified-delivery. Check reload on the current diff. The earlier screenshot covers the initial selection only. Merge remains with the owner.](cover.svg)

## 1. Install

Run in your project folder. Requires Git and Node.js 22.20+.

```bash
npx skills add rafa-ochoa/r8stack --skill delivery-flow
```

## 2. Try it

**You’ll need** · The goal, the current change and any checks already run.

**Codex**

```text
$delivery-flow Plan a handoff.
The reload check is missing.
Stop before merge.
```

**Claude Code**

```text
/delivery-flow Plan a handoff.
The reload check is missing.
Stop before merge.
```

## 3. What to expect

> Next step: verified-delivery. Check reload on the current diff. The earlier screenshot covers the initial selection only. Merge remains with the owner.

## Routes

| Request | Route | Stop |
| --- | --- | --- |
| Clear feature | Build with `judgment-led-delivery`, then verify with `verified-delivery` | Review-ready evidence, before merge |
| Narrow bug fix | Build with repository guidance, then verify | Verified fix or a blocker |
| Named test proof | `verify-regression-tests` | Caught, missed, inconclusive, or untestable |
| Mod or efficiency evaluation | `efficient-execution` | Recommendation, rejection, or evidence gap with no configuration changes |
| Evidence for revising a skill | `skill-engineering` | One proposal, rejection, or inconclusive decision |

### When to use it

Invoke this skill explicitly. It prepares a prompt for the next step and never starts other skills on its own.

<details>
<summary>Other installation options</summary>

For a global install in both Codex and Claude Code with pnpm, use this instead.

```bash
pnpm dlx skills add rafa-ochoa/r8stack --skill delivery-flow -g -a codex -a claude-code -y
```

Look for `$delivery-flow` in Codex or `/delivery-flow` in Claude Code. If you used the Claude Code marketplace instead, use `/r8stack:delivery-flow`.

</details>

## Inside this package

- [Agent instructions](SKILL.md)
- [Evaluation cases](evals/evals.json)
