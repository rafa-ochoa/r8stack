# Architecture audit with before and after reports

Tracking: PER-398. Status: implemented, local only. Companion: [architecture feasibility gate](architecture-feasibility.md).

An architecture review written by an agent tends to read well and prove nothing. This audit measures the code first (imports, sizes, effects, which tests import what), turns each finding into a card with file and line references, and writes every proposed refactor as a hypothesis with the test that would validate or refute it. It never edits code.

```bash
node bin/r8stack.ts architecture [src bin scripts test] [--validations validations.json] [--out .r8stack/architecture] [--json]
```

Code: [`src/architecture-audit.ts`](../../src/architecture-audit.ts). Output: `report.json` (`r8stack-architecture/v1`), `report.md` (Mermaid diagrams) and `report.html` (static, no scripts, inline SVG before/after diagrams).

## What a card holds

| Field | Meaning |
| --- | --- |
| `kind` | `cycle` (import loop), `hub` (one module imports many), `shallow` (tiny module with one caller and no test), `test-seam` (hard-wired process, clock, network or environment effects in a module no test imports) |
| `severity` | A runtime cycle is high; a loop that closes only through `import type` is medium (erased at run time, costs reading and type-checking, not correctness) |
| `findings` | Measured facts, each with a path and line |
| `rationale` | Why it matters for change cost or testability |
| `hypothesis` | The proposed change, alternatives (including leaving it), the expected outcome, and a validation: `unvalidated` until a named test runs, then `validated` or `refuted` with evidence |
| `diagram` | Before and after edges |

## Run on this repository (2026-12-10, on 7c3b04c)

97 modules, 225 imports, 6 cards:

| Card | Finding | Hypothesis | Status |
| --- | --- | --- | --- |
| Hub: `bin/r8stack.ts` | Imports 32 modules, 862 lines; every new command edits it | Split by job into command modules behind the same entry point | Unvalidated: it is the owner's call whether one entry file is worth the merge conflicts |
| Test seam: `bin/r8stack.ts` | Process, clock, environment and file effects; tests run it only through the process | Pass effects in, keep command logic in `src/` | Unvalidated |
| Cycle: 6 frontend modules | `frontend-check.ts` imports design, explore, markdown, motion and states; they import its types back (types only) | Move the shared types into a types-only module | **Validated** (below) |
| Test seam: `scripts/measure-verification-feedback.mjs` | Spawns processes and writes files; no test imports it | Export the measurement logic and test it with a fake runner | Unvalidated |

Two more cards pointed at `src/architecture-audit.ts` and `src/feasibility.ts` before their tests existed (the effect patterns in the audit's own source matched); they disappear once a test imports the module, which is the expected behaviour of the rule.

### The validated hypothesis

[`architecture-audit/frontend-types.patch`](architecture-audit/frontend-types.patch) moves `FRONTEND_FORMAT`, `Viewport`, `PageConfig`, `FindingKind`, `Finding`, `CheckOutcome`, `FrontendReport` and `StatechartEvent` into a new types-only module (`frontend-types.ts` in `src`) and re-exports them, so no import path changes. In a throwaway copy: the audit reports no cycle, `tsc --noEmit --strict` is clean, and the tests of every module in the loop (frontend-check, visual-history, demo, fidelity, dashboard, receipt-summary, shadow-mode) pass 71/71 with nothing skipped, in real Chromium. `test/architecture-audit.test.mjs` re-applies the patch to a temporary copy on every run. The result is recorded in [`validations.json`](architecture-audit/validations.json); `--validations` puts it on the card.

The patch is **not applied**: the cycle is types-only, so it costs reading time, not correctness, and applying it is the owner's decision.

## Compared with an upstream approach

A popular open-source skill pack asks an agent to explore the code base with sub-agents, write an HTML report with before and after diagrams and a strength per recommendation, then question the owner about the chosen change. The report format and the "deepen shallow modules" lens are good. What it lacks is measurement and validation: findings come from reading, not from a graph with line numbers, and recommendations stay recommendations. Here the facts are computed, every proposal carries the test that would validate it, and a refuted hypothesis is recorded as refuted.

## Limits

- Static imports only: dynamic loading by computed path is invisible.
- Size and export counts measure size, not complexity; a hub may be the right design.
- A test that runs the command line counts as testing through the process, not as importing the module.
- Thresholds (15 imports for a hub, 40 lines for a shallow module) are defaults, not research.
