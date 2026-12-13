# Verified delivery

Check what passed, what failed and what still needs a test.

![Revision A passed. After an edit, the receipt is stale. Rerun checks on revision B.](cover.svg)

## 1. Install

Run in your project folder. Requires Git and Node.js 22.20+.

```bash
npx skills add rafa-ochoa/r8stack --skill verified-delivery
```

## 2. Try it

**You’ll need** · A local change to review.

**Codex**

```text
$verified-delivery Check export
access for two accounts.
Do not edit files.
```

**Claude Code**

```text
/verified-delivery Check export
access for two accounts.
Do not edit files.
```

## 3. What to expect

> Verification incomplete. The owner could download the file. The second account was unavailable, so access control still needs a test.

## Verdicts

**Ready for review** means the evidence covers the change. **Not ready** means a confirmed defect blocks review. **Verification incomplete** means a required check is missing. None grants permission to merge.

### When to use it

Use this before review or handoff. For the narrower question of whether one test detects its bug, use `verify-regression-tests`.

<details>
<summary>Other installation options</summary>

For a global install in both Codex and Claude Code with pnpm, use this instead.

```bash
pnpm dlx skills add rafa-ochoa/r8stack --skill verified-delivery -g -a codex -a claude-code -y
```

Look for `$verified-delivery` in Codex or `/verified-delivery` in Claude Code. If you used the Claude Code marketplace instead, use `/r8stack:verified-delivery`.

</details>

## Inside this package

- [Agent instructions](SKILL.md)
- [Evaluation cases](evals/evals.json)
- [PR readiness](references/pr-readiness.md)
- [Review convergence](references/review-convergence.md)
- [Risk and release](references/risk-and-release.md)
- [Verification evidence](references/verification-evidence.md)
