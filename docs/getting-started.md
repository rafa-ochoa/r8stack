# Getting started

A skill gives your coding agent instructions for a task. You can try your first review without cloning r8stack or installing its CLI.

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
$verified-delivery Review this.
List gaps. Do not edit files.
```

**Claude Code**

```text
/verified-delivery Review this.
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

Changed the code? Run the review again.

## Prerequisites

If the installer won’t start, check these versions in your terminal.

```bash
node --version
npx --version
git --version
```

- **Command missing?** Install [Node.js](https://nodejs.org/en/download) or [Git](https://git-scm.com/downloads), then reopen your terminal.
- **No Node.js?** Use the Claude Code plugin below.
- **Using pnpm?** Follow the [pnpm setup guide](https://pnpm.io/installation) if needed.

## Other installation options

Choose one method to avoid duplicates.

**Claude Code and Codex together** (needs Node.js 22.20 or later):

```bash
pnpm dlx skills add rafa-ochoa/r8stack -g -a codex -a claude-code -y
```

The skills land in `~/.agents/skills`, which Codex reads, and are linked into `~/.claude/skills`, which Claude Code reads. `-g` installs them for every project on your machine.

**Claude Code only, without Node.js.** Inside Claude Code, run:

```text
/plugin marketplace add rafa-ochoa/r8stack
```

```text
/plugin install r8stack@r8stack
```

Try the plugin in Claude Code.

```text
/r8stack:verified-delivery Review this.
Do not edit files.
```

**For a whole team.** Run the global pnpm command without `-g` at the root of your repository:

```bash
pnpm dlx skills add rafa-ochoa/r8stack -a codex -a claude-code -y
```

It writes `.agents/skills/`, `.claude/skills/` (links to the first folder) and `skills-lock.json`. Commit all three, and everyone who opens the repository in Claude Code or Codex has the same skills at the same version.

## Read the result

- **Ready for review** — the checks cover the requested change.
- **Not ready** — a confirmed problem blocks review.
- **Verification incomplete** — a check is missing or inconclusive.

You decide when to merge.

## Choose a skill

| You want to... | Use |
| --- | --- |
| Build or fix something a user sees | `judgment-led-delivery` |
| Know whether a finished change is really ready for review | `verified-delivery` |
| Be sure a test fails when its bug comes back | `verify-regression-tests` |
| Stop the same mistake from happening again | `enforceable-guardrails` |
| Make the agent faster or cheaper without losing checks | `efficient-execution` |
| Decide whether a skill itself should change | `skill-engineering` |
| Run the stages one after another with handoffs | `delivery-flow` |

Most days you only need the first two.

## Make it the default in your project

Skills load when a task matches, but you can make the habit explicit. Add these lines to your project's `AGENTS.md` (read by Codex) or `CLAUDE.md` (read by Claude Code):

```markdown
## Delivery
- For user-facing changes, use the judgment-led-delivery skill.
- Before saying a change is done, use the verified-delivery skill and lead with its verdict.
- Never merge, deploy or publish without my explicit approval.
```

## Optional demos

With Git, Node.js 22.18+ and pnpm, you can watch r8stack catch three real problems in a small sample shop: a "tests pass" claim made after the code changed, a test that would not notice its bug, and a layout shift. It runs in a throwaway copy and changes nothing:

```bash
git clone https://github.com/rafa-ochoa/r8stack.git && cd r8stack && pnpm run try
```

The third demo needs Playwright; without it, it says so and skips.

## Optional CLI

Use this path to record checks against a Git commit. Start in a clean Git project with a `package.json` and a working test script. You need pnpm and Node.js 22.18+.

Review the [pinned CLI version](https://github.com/rafa-ochoa/r8stack/tree/2cbb4f818d4042474419dcd26f93915978f40ac1) before installing it.

```bash
pnpm add -D github:rafa-ochoa/r8stack#2cbb4f818d4042474419dcd26f93915978f40ac1
pnpm exec r8stack init
```

Read `r8stack.verify.json` and keep only commands you trust. Review the staged files.

```bash
git add package.json pnpm-lock.yaml r8stack.verify.json .gitignore
git diff --cached
```

Commit only if the staged changes are the ones you want.

```bash
git commit -m "Add r8stack checks"
```

Run the checks and read the summary.

```bash
pnpm exec r8stack verify
pnpm exec r8stack summary
```

Uncommitted changes give an incomplete result. After editing the code, run `pnpm exec r8stack assess` to check whether the recorded result still applies.

### Optional checks

Only add optional tools in a project where you can change dependencies.

**Browser checks**

```bash
pnpm add -D playwright
pnpm exec playwright install chromium
```

**Accessibility checks** · Requires the browser tools above.

```bash
pnpm add -D axe-core
```

**Lint checks**

```bash
pnpm add -D oxlint
```

**Check your setup**

```bash
pnpm exec r8stack doctor
```

If Chromium fails to start, repeat the browser setup. Check marketplace skills in Claude Code itself.

For a project without `package.json`, write `r8stack.verify.json` by hand:

```json
{
  "version": 1,
  "checks": [
    { "id": "tests", "command": ["make", "test"], "timeout_ms": 600000 }
  ]
}
```

Each command is a list of words, run without a shell, so pipes and `&&` are not allowed.

## Update and remove

For a project install, run from the same folder. Select only the skills you want to update or remove if prompted. Updates can include other repositories.

```bash
npx skills update
```

To remove just the starter skill from the project, use this separate command.

```bash
npx skills remove verified-delivery
```

For a global pnpm install, update all global skills with this command.

```bash
pnpm dlx skills update -g -y
```

To uninstall all seven global r8stack skills, use this command.

```bash
pnpm dlx skills remove delivery-flow efficient-execution enforceable-guardrails judgment-led-delivery skill-engineering verified-delivery verify-regression-tests -g -y
```

`update` also updates skills you installed from other repositories. For the Claude Code plugin, use `/plugin` and choose update or uninstall.

## What it costs

The agent reads short descriptions to choose a skill. Full instructions load when it uses that skill.

## Limits, said plainly

- The skills guide the agent you already use; they do not run it, and they cannot force it. The CLI receipt is what you can check independently.
- There is no published benchmark yet, so r8stack makes no claim of fewer bugs or saved time. See the [evaluation records](evaluations/README.md) for what has been measured.
- Nothing is sent anywhere: no telemetry, no account.

---

<a href="https://github.com/rafa-ochoa/r8stack"><img src="assets/r8stack.svg" width="115" alt="r8stack on GitHub"></a>
