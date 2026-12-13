# Local-first quality and efficiency dashboard

Tracking: PER-327. Status: **read-only prototype built and tested on sanitized fixtures. Go/no-go for a supported feature is still open: it needs real workflow data and feedback from people who use it.** No hosted service, telemetry or Mods.

## Use

```bash
pnpm exec r8stack dashboard                       # reads .r8stack/, writes .r8stack/dashboard/index.html
pnpm exec r8stack dashboard --comparison docs/evaluations/skill-revisions/judgment-led-delivery-comparison.json
pnpm exec r8stack dashboard --receipt old-runs/receipt-1.json --receipt old-runs/receipt-2.json
pnpm exec r8stack dashboard --json                # prints the model, writes nothing
```

Open the page in a browser. It has no scripts and a Content-Security-Policy of `default-src 'none'`, so it cannot load or send anything. The command reads files and writes only the page (or nothing, with `--json`). Code: `src/dashboard.ts`. Tests: `test/dashboard.test.mjs`. Fixtures: `test/fixtures/dashboard/loaded/` (invented values, no project data).

## Data sources (all local files r8stack already writes)

| Source | Produced by | Gives |
| --- | --- | --- |
| `.r8stack/evidence/receipt.json` (plus any `--receipt`) | `r8stack verify` | Check outcomes per revision |
| `.r8stack/evidence/events.jsonl` | `r8stack verify` | `first_feedback_ms` and total time per finished run |
| `.r8stack/proof/*.json` | `r8stack proof` | Caught, missed, inconclusive, untestable |
| `.r8stack/frontend/*.json` | `r8stack frontend` | Rules run or skipped; heuristic findings waiting for review |
| `.r8stack/agent-runs/*.json` | `r8stack agent-run` | Tokens, turns, cost and where the cost figure came from |
| `--comparison <file>` | `scripts/evaluate-skill.mjs` | Baseline/candidate outcome per case and verdict |

Receipts go through the same `assessEvidence` check as `r8stack assess`. A receipt it rejects (bad structure, secret-like values) is listed as "not counted" and never enters a denominator. Files with the wrong format or invalid JSON are treated the same way.

## Metric grain and denominators

| Metric | Grain | Numerator / denominator | Today |
| --- | --- | --- | --- |
| Verified revisions | Revision (newest receipt per revision) | Passed on a clean tree / revisions with a valid receipt | Measured |
| Regressions caught | Proof | Caught / proofs run | Measured |
| Regressions missed | Proof | Missed / proofs run | Measured |
| False positives | Finding | Rejected by a reviewer with evidence / findings reviewed | Not measured: no reviewer verdicts recorded |
| Inconclusive or skipped | Check | Skipped + inconclusive / receipt checks + frontend rules | Measured |
| Time to proof | Verification run | Median time to first result and to verdict, with range | Measured |
| Owner interventions | Agent run | Owner messages needed / agent runs | Not measured: not in agent-run records |
| Measured usage | Agent run | Runs that reported tokens / agent runs; totals only over reporting runs | Measured |
| Cost, observed (billed) | Agent run | Sum over runs with a billed figure | Measured when present |
| Cost, estimated | Agent run | Sum over runs with a client-side estimate | Measured when present |

Observed and estimated cost are separate rows and are never added together. A run without a figure stays out of the sum and is counted in the note ("1 of 2 run(s) reported no cost").

Review metrics, defined so a pilot can fill them, all "not measured" today: review time (per change), escaped defects / changes merged, reverts within 30 days / changes merged, actionable findings / findings reported, guardrail blocks overridden / guardrail blocks, review token cost (observed and estimated apart), and runs stopped for an owner decision / agent runs. Counts alone do not show cause, and figures reported by vendors are hypotheses, not r8stack results.

Rules: "not measured" instead of a number; no composite score and no savings figure; every value links to the file it came from; the page shows the age of the newest receipt and whether it matches `HEAD`.

## States

| State | When | Tested |
| --- | --- | --- |
| Empty | No r8stack files | Every metric "not measured" |
| Error | A file is unreadable, invalid JSON, the wrong format, or a rejected receipt | File listed as not counted, left out of every denominator |
| Stale | Newest receipt is for another revision or a dirty tree | Banner and freshness line name both revisions |
| Partial | No receipt, proof or agent-run record | Missing sources named; their metrics "not measured" |
| Loaded | All three present and current | Values match the fixtures |

## Checks on the page itself

- Secret redaction: every rendered string goes through `redact` and HTML escaping; a test plants a GitHub token and a bearer token and checks neither appears.
- Accessibility: one `h1`, `lang`, every header cell has a scope, scrollable tables are named and focusable, a status banner with `role="status"`, light and dark color schemes. `r8stack frontend` runs on the empty, loaded, stale and error pages at 320 px and 1280 px with zero findings; with axe-core installed (tried locally, not a repo dependency) axe also reports nothing.
- Responsive: tables stack into labelled rows below 720 px; no horizontal overflow at 320 px.
- Local persistence boundary: a test hashes the source folder before and after and checks that only the page was written. A browser test records every request: only the page itself loads.

## First run on real data (2026-12-10)

`r8stack verify` on this repository (380 tests and the skill evaluation check, 229.5 s, clean tree), one regression proof (`examples/regression-proof/frame-forward.proof.json`, caught), then `r8stack dashboard` on the resulting `.r8stack/`. The page was in the partial state (no agent-run records) with 5 of 17 metrics measured: verified revisions 1 of 1, regressions caught 1 of 1, missed 0 of 1, inconclusive or skipped 0 of 2, and time to proof.

The real data found a defect the fixtures hid: time to first result showed 0.0 s. The runner's `first_feedback_ms` is the time to its first progress line, which is written at once; the fixtures had set it by hand to a plausible value. The page now takes the first result from the first finished check in the event log (229.4 s here, since the test check runs first) and a test covers that case. One local run in one repository is not the validation the ticket asks for: whether the page changes a decision still needs the pilot below.

## What is still open

- **Validation with real workflow data and user feedback** (ticket criterion 4). The fixtures prove the page handles each state; they say nothing about whether it changes a decision. Today there are a handful of local runs and no pilot repository.
- **Go/no-go for a supported feature.** Deferred until that validation. The prototype stays a local command, not enabled by default.

## Gate to decide

After a pilot repository has at least four weeks of receipts and proofs, run `r8stack dashboard` there, ask the people who use it whether it changed a decision they made (and which), and compare with the terminal receipt alone. Go if it changes decisions that the receipt summary does not; otherwise keep the receipt summary and drop the page.
