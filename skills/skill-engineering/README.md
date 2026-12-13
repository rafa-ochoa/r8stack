# Skill engineering

Test a change to your skill on tasks it should accept and reject.

![Does the revision help? Reject revision. The proposed rule caught stale CI but triggered on a copy edit. Keep the original and record the routing regression.](cover.svg)

## 1. Install

Run in your project folder. Requires Git and Node.js 22.20+.

```bash
npx skills add rafa-ochoa/r8stack --skill skill-engineering
```

## 2. Try it

**You’ll need** · An existing skill and repeatable examples.

**Codex**

```text
$skill-engineering Test the
new rule on stale CI and a
copy edit. Report false alarms.
```

**Claude Code**

```text
/skill-engineering Test the
new rule on stale CI and a
copy edit. Report false alarms.
```

## 3. What to expect

> Reject revision. The proposed rule caught stale CI but triggered on a copy edit. Keep the original and record the routing regression.

### When to use it

Use this after ruling out a product defect or missing executable check. One frustrating answer is too little evidence.

<details>
<summary>Other installation options</summary>

For a global install in both Codex and Claude Code with pnpm, use this instead.

```bash
pnpm dlx skills add rafa-ochoa/r8stack --skill skill-engineering -g -a codex -a claude-code -y
```

Look for `$skill-engineering` in Codex or `/skill-engineering` in Claude Code. If you used the Claude Code marketplace instead, use `/r8stack:skill-engineering`.

</details>

## Inside this package

- [Agent instructions](SKILL.md)
- [Evaluation cases](evals/evals.json)
