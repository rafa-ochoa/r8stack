# Landing copy and visual consistency audit

Tracking: PER-372. Status: audit done; one documentation guard added. Audited at revision `80985e2`. **Update 2026-12-06:** the README was rewritten for first-time readers along the lines proposed below, with a different first line ("Know what your coding agent actually checked."), on a local branch awaiting the owner's review. The PER-265 tagline is still not used.

## Scope and existing work

r8stack has no website. Its public landing is the repository README on GitHub, plus the skill READMEs and the SVG diagrams they show. That is what was audited. The ticket's café item (actual experience, verified claims) concerns another product with its own site and does not apply to this repository.

## Copy: what the first screen says today

| Line | Observation |
| --- | --- |
| "An engineering system for AI agents: judgment, enforceable guardrails, real verification, and measured learning." | Lists four abstract nouns. It does not say who it is for or what changes for them. |
| "`r8stack` is deliberately not a software factory that auto-publishes work…" | Opens by saying what it is not. The boundary is a real benefit (nothing ships without you) but reads as a disclaimer. |
| "Seven focused skills help coding agents build useful changes, establish real evidence, prevent repeated failures, and stop safely." | The clearest line on the page; it is third. |
| Paragraph on the comparison runner and adapters | Internal status (what has and has not been run against a paid model) on the first screen. Accurate, but it belongs further down. |
| Install command | First appears in "Install the collection", about 100 lines down. A first-time reader has no next step on the first screen. |
| Node versions | The skills installer needs Node.js 22.20 or later; the CLI says 22.18 or later. Both are true but read as a contradiction when side by side. |
| Proof | The page states capabilities but links no result. Real results exist: a working → broken → restored proof that first showed a test missing a stale-revision bug and then proved the strengthened test catches it, receipts that reject stale evidence, and a frontend pilot that found one crash and one layout-shift defect in two of the owner's products. |

## Proposed first screen (not applied)

> **r8stack makes AI coding agents show their work.**
>
> For developers who let an agent change their code. Before you review, the agent hands you a receipt tied to the exact revision: which checks ran, what passed, what was skipped. It can prove that a named test fails when its bug comes back. It stops before merging, deploying or publishing unless you say so.
>
> ```bash
> pnpm dlx skills add rafa-ochoa/r8stack -g -a codex -a claude-code -y
> ```
>
> Seven skills for Codex, Claude Code and compatible agents. Install all of them, or one that fits.
>
> **What it has shown so far:** a regression proof that showed a test still passing on broken code, then proved the strengthened test fails ([record](regression-proof.md)); receipts that refuse stale or dirty-tree evidence ([record](evidence-schema.md)); frontend checks that found a crash and a layout shift in two real products ([record](frontend-quality.md)). No benchmark yet, so no claim of fewer defects or saved time.

If the owner approves the PER-265 tagline, it can replace the first line; the rest does not depend on it. Every sentence above is backed by a record in this folder.

## FAQ, only where the repository supports the answer

- **Does r8stack run my agent?** No. The skills guide the agent you already use. Opt-in adapters can run one fixed evaluation case, and stay off unless you allow a paid run.
- **Will it merge, deploy or publish?** Never without your explicit approval; a passing check is not permission.
- **What does it need?** Node.js 22.20 or later for the skills installer, 22.18 or later for the CLI. No dependencies; Playwright is optional for frontend checks.
- **Does it prove my code is correct?** No. It records what was checked for one revision and whether named tests catch their bugs. Gaps stay visible.
- **Is there a benchmark?** Not yet ([protocol](benchmark-protocol.md)). Until there is, there are no comparative claims.

## Visual consistency

Measured on the 14 SVGs (7 diagrams, 7 skill covers) with a script reading their source:

| Check | Result |
| --- | --- |
| Shared palette | 45 distinct colors in total; 18 appear in at least 70% of files (the same dark backgrounds, card fills, text grays and accent purple, teal, blue and pink). Consistent. |
| Text contrast | Lowest text color against its card fill is 6.9:1 (purple label on the learning-loop card); most are above 7.5:1. Passes WCAG AA, and AAA for most. |
| Titles and alt text | Every SVG has a `<title>`; every image in the README and docs has alt text, and the README's alt texts describe the diagram's content. |
| Motion | All static: no animation or script. Nothing to reduce. |
| Weight | 35.8 KB for all seven diagrams; the README's main diagram is 5.8 KB. |
| Text size on a phone | GitHub shows images at the content width, about 358 px on a 390 px phone. The 1200-wide covers and diagrams then render their smallest text at 4.2 to 5.1 px; the README's main diagram (880 wide) at 8.1 px. On desktop (about 830 px) the smallest text is 9.7 to 21.7 px. |

Recommendations: keep the diagrams as supplements and keep every fact they show in the text next to them (true today: the skill table and lists repeat it); for a future redesign, use an 880-wide canvas with at least 30 px text for anything a phone reader must read, and add a phone-sized crop of the main diagram if mobile readers matter.

## Validation

- **Added guard:** `node --test test/installation-docs.test.mjs` now fails if any image in a Markdown file lacks descriptive alt text, or any SVG lacks a `<title>` or contains animation or script. It passes on the current repository.
- Before and after for copy is the table above against the proposal; nothing was changed in the README, so there is no rendered after. Design tokens and performance are unaffected.

## Limitations

- GitHub's rendering was not captured; widths are GitHub's published layout measured from the SVG sources, not screenshots.
- Contrast was computed against each text's nearest card fill, not against the gradient behind cards, which is darker and only raises contrast.
- The proposed copy has not been read by anyone in the target audience.

## Verdict

**Audit complete; copy proposed, not applied** pending the owner's positioning decision in PER-265. Visuals are consistent and accessible on desktop; small diagram text on phones is the main visual gap, mitigated because the text carries the same content.
