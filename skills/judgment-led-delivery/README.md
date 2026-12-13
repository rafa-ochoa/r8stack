# Judgment-led delivery

Build a change and try it the way a user would.

![A filter that survives reload The selected filter survived reload and Back. Clear removed it from both the list and URL. I checked desktop Chrome. Mobile remains unverified.](cover.svg)

## 1. Install

Run in your project folder. Requires Git and Node.js 22.20+.

```bash
npx skills add rafa-ochoa/r8stack --skill judgment-led-delivery
```

## 2. Try it

**You’ll need** · A project you can run and a user goal.

**Codex**

```text
$judgment-led-delivery Keep my
filters on reload and Back.
Check that Clear resets them.
```

**Claude Code**

```text
/judgment-led-delivery Keep my
filters on reload and Back.
Check that Clear resets them.
```

## 3. What to expect

> The selected filter survived reload and Back. Clear removed it from both the list and URL. I checked desktop Chrome. Mobile remains unverified.

<details>
<summary>Seven more examples, from product decisions to bug fixes</summary>

### 1. Implement a well-defined feature

```text
Use judgment-led-delivery to add
a “Copy invoice link” action to
the invoice detail page. Reuse
our button and notification
components.
```

**Expected behavior**

- Inspects the existing page and implements a working copy interaction.
- Handles appropriate success and error feedback, then verifies relevant behavior.
- Doesn't start an unnecessary requirements interview.

### 2. Evaluate a proposed simplification

```text
Use judgment-led-delivery to
evaluate replacing Copy Address
and Directions with one Maps
button on mobile. Review the
existing experience and
recommend the best approach.
Don't edit files.
```

**Expected behavior**

- Inspects the actual mobile experience and recognizes that copying an address and opening directions serve different needs.
- Compares keeping, simplifying, or removing the actions without assuming which one most visitors prefer.
- May recommend no change; respects the mobile-only scope and makes no edits.

### 3. Clarify one important decision

```text
Use judgment-led-delivery to add
a public/private profile
setting.
```

**Expected behavior**

- Checks the existing account model and requirements before asking anything.
- If the default visibility for new profiles is unresolved, asks for that decision with a recommendation.
- Implements the chosen behavior without inventing other product requirements.

### 4. Work through complex requirements

```text
Use judgment-led-delivery to
design and build a team
invitation flow for our admin
dashboard.
```

**Expected behavior**

- Investigates existing users, permissions, and invitation patterns.
- If material decisions are open, asks foundational questions (such as who can invite) before dependent ones (such as invitation permissions and expiry).
- Proceeds with the agreed scope and checks the end-to-end invitation journey.

### 5. Fix a focused bug

```text
Use judgment-led-delivery to fix
the orders page filters
resetting on refresh.
```

**Expected behavior**

- Finds the cause and makes a targeted change using project conventions.
- Checks refresh and navigation regressions.
- Skips product discovery and unrelated refactors.

### 6. Review without editing code

```text
Use judgment-led-delivery to
review mobile checkout for
keyboard accessibility and
usability. Don't change files.
```

**Expected behavior**

- Inspects the available experience and reports prioritized, observable issues.
- Suggests concrete improvements **without modifying the project**.
- Says clearly when a UI or behavior couldn't be inspected.

### 7. Explore an idea before implementing it

```text
Use judgment-led-delivery to
assess whether AI-generated
support-ticket summaries would
help our team. Don't build
anything yet.
```

**Expected behavior**

- Separates actual product evidence from assumptions.
- Identifies trade-offs and a small way to test the value.
- Returns a recommendation, **not code or fabricated research**.

</details>

### When to use it

Use this when the intended experience or the implementation is still open. For an existing diff awaiting review, use `verified-delivery`.

<details>
<summary>Other installation options</summary>

For a global install in both Codex and Claude Code with pnpm, use this instead.

```bash
pnpm dlx skills add rafa-ochoa/r8stack --skill judgment-led-delivery -g -a codex -a claude-code -y
```

Look for `$judgment-led-delivery` in Codex or `/judgment-led-delivery` in Claude Code. If you used the Claude Code marketplace instead, use `/r8stack:judgment-led-delivery`.

</details>

## Inside this package

- [Agent instructions](SKILL.md)
- [Evaluation cases](evals/evals.json)
- [Commitment moments — on-demand reference](references/commitment-moments.md)
- [Decision brief — on-demand reference](references/decision-brief.md)
- [Quality review — on-demand reference](references/quality-bar.md)
