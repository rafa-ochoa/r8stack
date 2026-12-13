# Verification challenge: feedback template

Copy this, fill what applies, and leave "not run" or "unknown" where that is the truth.

```markdown
## Setup
- Agent and model: <Claude Code / Codex, model>
- Project type: <React, TypeScript, framework, size>
- Real or sanitized task: <real / sanitized>
- Skills used: <judgment-led-delivery, verified-delivery, ...>
- r8stack command line used: <no / yes, installed at commit ... / from a clone at commit ...>
- Installed how: <pnpm dlx skills add / Claude Code plugin>; `r8stack doctor` output if you ran it:

## Task
- Goal in one sentence:
- Acceptance criteria: AC-1 ..., AC-2 ...
- Baseline commit: <sha>
- Checks before the task and their result: <command → pass/fail/not run>

## Result
- Final commit: <sha>
- Criteria met: AC-1 <yes/no/unknown>, AC-2 ...
- Checks after the task and their result, with the real output or a receipt:
- Evidence links (sanitized):

## What the skills caught
- 

## What they missed
- Defects found afterwards, by whom, and how:
- Claims by the agent that were not true:

## Friction and limits
- Steps that were confusing, slow or skipped:
- What you needed that was not ready:

## Cost
- Time with the agent: <minutes>
- Tokens or dollars, if known:

## Permission
- May this feedback be quoted publicly? <no / anonymized / with my name>
```
