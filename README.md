# <img src="docs/assets/r8stack.svg" width="184" alt="r8stack">

**What did your coding agent actually check?**

A skill gives your agent a repeatable way to do a task. Start with **verified-delivery** to review a change and see what still needs testing.

![A review connects your code change to the checks that ran and the gaps left to investigate.](docs/assets/first-review.svg)

## 1. Install in your terminal

Open your project folder. You’ll need [Node.js 22.20+](https://nodejs.org/en/download), [Git](https://git-scm.com/downloads) and **Codex** or **Claude Code**.

```bash
npx skills add rafa-ochoa/r8stack
```

When asked, choose **verified-delivery** → **your agent** → **this project**.

## 2. Paste in your agent’s chat

In the same project, pick one message for a change you’ve made.

**Codex**

```text
$verified-delivery Review my diff.
List gaps. Do not edit files.
```

**Claude Code**

```text
/verified-delivery Review my diff.
List gaps. Do not edit files.
```

**Skill missing?** Start a new chat in the same folder. Type `$` in Codex or `/` in Claude Code and look for `verified-delivery`.

## 3. Read the verdict

> **Example · Verification incomplete**
>
> **Passed** · The filter worked on desktop.
>
> **Untested** · Mobile layout.
>
> **Next** · Try the filter on a phone.

Changed the code? Run [verified-delivery](skills/verified-delivery/README.md) again. A passing check only covers the version it tested.

<img src="skills/verified-delivery/cover.svg" width="520" alt="After an edit, the previous review is stale. Run the checks again.">

## Choose your next task

Rerun the install command to select another skill. Paste one example into either agent and adapt it to your project.

### Fix a frustrating interaction

[judgment-led-delivery](skills/judgment-led-delivery/README.md) follows the user’s steps from the first click through the fix.

```text
Use judgment-led-delivery to
keep my filters on reload.
Check Back and Clear too.
```

<img src="skills/judgment-led-delivery/cover.svg" width="520" alt="The Open filter survives reload and Back. Clear resets the list and URL.">

### Would my test catch the bug?

[verify-regression-tests](skills/verify-regression-tests/README.md) checks the same test with the bug absent, present and fixed again. [See the cart example](docs/content/transcripts/weak-test.txt).

```text
Use verify-regression-tests to
check my save test in a copy.
Does a missing write fail it?
```

<img src="skills/verify-regression-tests/cover.svg" width="520" alt="The test passes, fails on the broken write, then passes after restoration.">

### Stop a recurring mistake

[enforceable-guardrails](skills/enforceable-guardrails/README.md) turns a rule into a check that accepts valid changes and blocks bad ones.

```text
Use enforceable-guardrails to
reject stale approvals.
Show a valid one still passes.
```

<img src="skills/enforceable-guardrails/cover.svg" width="520" alt="The same check accepts a current receipt and rejects an old one.">

### Shorten logs without losing clues

[efficient-execution](skills/efficient-execution/README.md) compares two runs and flags missing evidence.

```text
Use efficient-execution to
compare my two logs. Can I
still find the failing line?
```

<img src="skills/efficient-execution/cover.svg" width="520" alt="A short log is useful only if it keeps the failure location.">

### Fix a skill that starts at the wrong time

[skill-engineering](skills/skill-engineering/README.md) tests revised instructions against examples where the skill should run or stay quiet.

```text
Use skill-engineering to
test my new rule on stale CI
and an unrelated copy edit.
```

<img src="skills/skill-engineering/cover.svg" width="520" alt="The revision catches stale CI but triggers on an unrelated copy edit.">

### Hand off unfinished work

[delivery-flow](skills/delivery-flow/README.md) identifies the next check and prepares a message for whoever takes over.

```text
Use delivery-flow to
prepare a handoff. The reload
check is still missing.
```

<img src="skills/delivery-flow/cover.svg" width="520" alt="The code is ready, but the reload test is still pending.">

## Other ways to install

Use just one method.

<details>
<summary>pnpm in your project</summary>

```bash
pnpm dlx skills add rafa-ochoa/r8stack
```

</details>

<details>
<summary>Claude Code plugin without Node.js</summary>

Send these commands one at a time in Claude Code.

```text
/plugin marketplace add rafa-ochoa/r8stack
```

```text
/plugin install r8stack@r8stack
```

The plugin adds a prefix. Try this in Claude Code.

```text
/r8stack:verified-delivery Review this.
Do not edit files.
```

</details>

## Reference

[Setup and troubleshooting](docs/getting-started.md) · [CLI](docs/cli.md) · [Evidence and limits](docs/evaluations/README.md) · [Changelog](CHANGELOG.md)

[Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)

---

I’m [Rafa Ochoa](https://ochoa.app), the creator of r8stack. I help engineering teams ship faster and with more confidence as they adopt AI coding tools.

I work with your team on a real change, from the first prompt to release. Together we identify where reviews slow down, which decisions need human judgment and what to automate so the next change takes less rework.

[rafa@ochoa.app](mailto:rafa@ochoa.app)

<a href="https://github.com/rafa-ochoa/r8stack"><img src="docs/assets/r8stack.svg" width="115" alt="r8stack on GitHub"></a>
