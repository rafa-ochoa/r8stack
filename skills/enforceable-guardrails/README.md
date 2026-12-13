# Enforceable guardrails

Turn a recurring mistake into an automated check.

![One rule, two outcomes The receipt validator rejected the old revision and accepted the current one. Both cases exercised the same assessment command.](cover.svg)

## 1. Install

Run in your project folder. Requires Git and Node.js 22.20+.

```bash
npx skills add rafa-ochoa/r8stack --skill enforceable-guardrails
```

## 2. Try it

**You’ll need** · One failing case and one valid case.

**Codex**

```text
$enforceable-guardrails Block
stale receipts. Show that a
current receipt still passes.
```

**Claude Code**

```text
/enforceable-guardrails Block
stale receipts. Show that a
current receipt still passes.
```

## 3. What to expect

> The receipt validator rejected the old revision and accepted the current one. Both cases exercised the same assessment command.

## Feature maps

For high-risk changes, record the revision, affected flows, checks and evidence. In a full r8stack checkout, use `examples/feature-map.json` and run `node scripts/validate-feature-map.mjs path/to/feature-map.json`. This checks the record, without rerunning its commands.

### When to use it

Use this when the same mistake recurs. If the product behavior itself is broken, fix that behavior first.

<details>
<summary>Other installation options</summary>

For a global install in both Codex and Claude Code with pnpm, use this instead.

```bash
pnpm dlx skills add rafa-ochoa/r8stack --skill enforceable-guardrails -g -a codex -a claude-code -y
```

Look for `$enforceable-guardrails` in Codex or `/enforceable-guardrails` in Claude Code. If you used the Claude Code marketplace instead, use `/r8stack:enforceable-guardrails`.

</details>

## Inside this package

- [Agent instructions](SKILL.md)
- [Evaluation cases](evals/evals.json)
- [Root-cause scoping](references/root-cause-scoping.md)
