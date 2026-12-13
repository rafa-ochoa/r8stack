# Validating automatic documentation: pilot protocol

Tracking: PER-386. Status: protocol, metrics, stop/iterate criteria and the commands to fill and read the weekly log ready; the pilot has not started. It runs for 8 weeks in Mempo, Flama and Alineo.

The documentation tools ([decision capture](decision-capture.md), [visual history](visual-history.md), [context bundles](context-bundles.md), [decision index](decision-index.md)) are only worth keeping if they save effort and get used. This pilot measures that against the current way of working, and decides in advance what result means stop.

Code: [`src/doc-pilot.ts`](../../src/doc-pilot.ts). Log template: [`examples/doc-pilot/pilot-log.template.json`](../../examples/doc-pilot/pilot-log.template.json).

## Design

- **Products:** Mempo, Flama and Alineo, with their normal work. No new tasks are created for the pilot.
- **Baseline (2 weeks before):** for each product, the current workflow: decisions written down, minutes spent documenting, review minutes, actionable review findings, false positives and missed defects.
- **Pilot (8 weeks):** decisions are captured at task completion (draft or commit trailers), visual history only for features with UI checkpoints, context bundles when starting a task, and the index when looking something up.
- **No new app and no notifications.** Everything is the CLI and Markdown in each repository. Nothing pings anyone; the owner fills one weekly snapshot per product.

## Weekly snapshot

Per product and week: material decisions made (judged by the owner), notes captured, duplicates among them, minutes spent on documentation by hand, retrieval attempts and how many were useful, storage used, review minutes, actionable findings, false positives, missed defects, and cost in dollars.

### Fewer counts by hand

The weekly snapshot is itself manual effort, which the pilot measures against the baseline. Three of its counts come from the notes, not from memory:

```bash
node bin/r8stack.ts doc-pilot --decisions <product>/docs/decisions --since 2027-01-04 --until 2027-01-10 [--json]
node bin/r8stack.ts doc-pilot --log <pilot-log.json> [--json]   # verdicts at weeks 2, 4 and 8
```

The first prints `captured` (notes dated in the week), `duplicates` (same title as an earlier note, or the same sources on the same day; a note that supersedes the earlier one is not a copy) with which note each repeats, and `storage_bytes`. The owner still fills what only a person can judge: material decisions, minutes, retrieval attempts and whether they helped, and the review fields. The second validates the log and prints each checkpoint's verdict with its reasons; exit code 1 when any checkpoint says stop.

A first trial on eight real decisions of the three products, captured privately for the [decision index](decision-index.md), counted two duplicates that were not: two decisions recorded on one product page, and a decision that replaced an earlier one. Same sources now count only on the same day, and a replacement never counts.

## Measures at weeks 2, 4 and 8

| Measure | Definition |
| --- | --- |
| Capture coverage | (captured − duplicates) ÷ material decisions, cumulative |
| Duplicate rate | duplicates ÷ captured |
| Manual effort | documentation minutes per week, against the baseline |
| Retrieval usefulness | useful retrievals ÷ attempts |
| Storage growth | bytes per week |
| Review effort and quality | review minutes per week against the baseline; actionable findings, false positives and missed defects; cost |

## Stop and iterate criteria, fixed before the pilot

| Result | When |
| --- | --- |
| **Stop** | Coverage below 0.5 at week 4 or later; manual effort above the baseline at any checkpoint; retrieval usefulness below 0.3 at week 8 |
| **Iterate** | Duplicate rate above 0.1; storage growth above 25 MB per week; coverage below 0.8; usefulness below 0.5; no retrieval attempt by week 4 |
| **Continue** | None of the above |
| **Insufficient data** | The checkpoint week has no snapshot, or no material decisions yet |

The thresholds can be changed before the pilot starts, not during it. Review measures are reported next to the verdict for comparison with the baseline; they do not drive it, because the pilot is about documentation.

## Evidence

`node --test test/doc-pilot.test.mjs` (7 tests): the measured counts (a same-day copy and a same-title copy count; a second decision from one page and a replacement do not); the command evaluates the template and measures this repository's December notes; the template for the three products is valid and reports insufficient data before the pilot; a pilot meeting every target continues at all three checkpoints, with effort and review compared with the baseline; low coverage at week 4, more manual effort than before and useless retrieval at week 8 each stop it; duplicates, storage growth and no retrieval attempts lead to iterate; inconsistent counts are rejected.

## Not done

- **The pilot itself.** It needs 2 weeks of baseline and 8 weeks of use in the three products, and the owner's weekly snapshots. Results will be added here at weeks 2, 4 and 8.

## Verdict

**Ready to run; no results yet.**
