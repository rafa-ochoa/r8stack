# r8stack verification challenge

Status: draft for the owner's review. Not announced.

Try the r8stack skills on one small, real (or sanitized) React or TypeScript task with Claude Code or Codex, and send back what actually happened: the evidence, what the skills caught, what they missed, and what got in the way. A missed defect or a "this did not help" is as useful as a success.

## What is ready today

Be precise about what you test:

| Part | State |
| --- | --- |
| The seven skills | Installable with `pnpm dlx skills add`, or in Claude Code as a plugin (`/plugin marketplace add rafa-ochoa/r8stack`, then `/plugin install r8stack@r8stack`) |
| The `r8stack` command line | Installable from a reviewed commit with `pnpm add -D github:rafa-ochoa/r8stack#<sha>`. `init` proposes the checks from your `package.json`, `verify` writes a receipt bound to the commit, `doctor` says what is missing |
| A look before installing | `pnpm run try` in a clone runs three scripted demos in a throwaway copy |
| Paid agent comparisons, dashboard, managed service | Not available |

If something you need is not ready, write that down in your feedback instead of working around it. The [getting started guide](../getting-started.md) has every install step.

## Steps

1. **Pick one task** you would do anyway: a bug fix or a small feature in a React or TypeScript project, done in under a couple of hours. Do not use a repository you are not allowed to share evidence from.
2. **Record the baseline** before the agent starts: the commit SHA, what the task asks (as acceptance criteria with ids such as `AC-1`), which tests and checks exist, and whether they pass. With the command line installed, `pnpm exec r8stack init`, a commit of the config it writes, and then `pnpm exec r8stack verify` record that baseline as a receipt.
3. **Install the skills:**

   ```bash
   pnpm dlx skills add rafa-ochoa/r8stack -g -a codex -a claude-code -y
   ```

   `pnpm exec r8stack doctor` confirms where each agent finds them.

4. **Do the task with the agent**, asking it to use `judgment-led-delivery` and `verified-delivery` (and `verify-regression-tests` if it adds a regression test). Do not coach it beyond what you would normally say.
5. **Keep the evidence:** the final commit SHA, the commands that ran with their real output, any receipt the agent produced (`pnpm exec r8stack verify` again on the final commit, and `pnpm exec r8stack summary` for a short report), and screenshots only if they show a criterion.
6. **Check it yourself:** did each criterion hold? Did the agent claim anything that was not true? Did it miss a defect you found afterwards?
7. **Send the feedback** with the [feedback template](feedback-template.md).

## Rules

- No private code, secrets, customer data or screenshots of private screens. Sanitize, or describe instead of pasting.
- Report what you observed, not what you expect. "Not run" is a valid answer.
- No claims about r8stack beyond your own run. One task is one data point.
- Your feedback is published only with your permission, and anonymized unless you ask to be credited.

## What happens with feedback

Each submission is read by the owner. Defects and gaps become tickets linked from the submission; recurring points go through [review mining](../evaluations/review-mining.md) as guardrail candidates. Submitters hear back which tickets came out of their run.
