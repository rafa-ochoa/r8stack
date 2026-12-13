# Efficient execution

Find out whether a shortcut hides evidence you need.

![What did the shortcut cost? Do not adopt. The shorter log lost the failing line. Keep the original output and try removing only repeated progress messages.](cover.svg)

## 1. Install

Run in your project folder. Requires Git and Node.js 22.20+.

```bash
npx skills add rafa-ochoa/r8stack --skill efficient-execution
```

## 2. Try it

**You’ll need** · Two runs of the same task to compare.

**Codex**

```text
$efficient-execution Compare
these logs. Does the shorter
one keep the failing line?
```

**Claude Code**

```text
/efficient-execution Compare
these logs. Does the shorter
one keep the failing line?
```

## 3. What to expect

> Do not adopt. The shorter log lost the failing line. Keep the original output and try removing only repeated progress messages.

## Optional tool evaluation

1. Inspect its manifest, source, supported host versions, tests, permissions, data flow, and disable path.
2. Define a fixed baseline and a small representative task set before changing any configuration.
3. Run an opt-in, reversible pilot. Keep the same acceptance criteria and repository verification commands.
4. Compare completion quality and required evidence first; then compare measured latency and available usage data.
5. Ask for explicit approval before installing, enabling, authenticating, or updating it.

Passing plugin tests only establishes the behavior covered by those tests. It does not prove security, compatibility, cost savings, or safe operation in a particular repository.

### When to use it

Use this before adopting a faster workflow or an optional tool. A lower cost alone cannot justify dropping checks.

<details>
<summary>Other installation options</summary>

For a global install in both Codex and Claude Code with pnpm, use this instead.

```bash
pnpm dlx skills add rafa-ochoa/r8stack --skill efficient-execution -g -a codex -a claude-code -y
```

Look for `$efficient-execution` in Codex or `/efficient-execution` in Claude Code. If you used the Claude Code marketplace instead, use `/r8stack:efficient-execution`.

</details>

## Inside this package

- [Agent instructions](SKILL.md)
- [Evaluation cases](evals/evals.json)
- [Optional plugin evaluation](references/plugin-evaluation.md)
