# Verify regression tests

Run the same test before, during and after recreating a bug.

![Would the test catch the bug? Caught. The baseline passed. With the write disabled, the saved-value assertion failed. After restoration the same test passed again.](cover.svg)

## 1. Install

Run in your project folder. Requires Git and Node.js 22.20+.

```bash
npx skills add rafa-ochoa/r8stack --skill verify-regression-tests
```

## 2. Try it

**You’ll need** · A named test, a known bug and a safe copy.

**Codex**

```text
$verify-regression-tests Test my
save check in a safe copy.
Does a missing write fail it?
```

**Claude Code**

```text
/verify-regression-tests Test my
save check in a safe copy.
Does a missing write fail it?
```

## 3. What to expect

> Caught. The baseline passed. With the write disabled, the saved-value assertion failed. After restoration the same test passed again.

## Reading the result

| Result | Evidence |
| --- | --- |
| Caught | The intended assertion failed only on broken code. |
| Missed | The relevant test ran and passed with the defect present. |
| Inconclusive | A missing test, unrelated failure or unstable baseline prevents comparison. |
| Untestable | No safe, faithful reproduction is available. |

### When to use it

Use this to measure test sensitivity. A setup failure, missing test or skipped restoration leaves the proof inconclusive.

<details>
<summary>Other installation options</summary>

For a global install in both Codex and Claude Code with pnpm, use this instead.

```bash
pnpm dlx skills add rafa-ochoa/r8stack --skill verify-regression-tests -g -a codex -a claude-code -y
```

Look for `$verify-regression-tests` in Codex or `/verify-regression-tests` in Claude Code. If you used the Claude Code marketplace instead, use `/r8stack:verify-regression-tests`.

</details>

## Inside this package

- [Agent instructions](SKILL.md)
- [Evaluation cases](evals/evals.json)
- [Comparison proof](references/comparison-proof.md)
