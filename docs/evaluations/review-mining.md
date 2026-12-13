# Mining review feedback for recurring guardrails

Tracking: PER-391. Status: tooling implemented, piloted on this repository's own feedback, and run on Mempo's pull request history (results private).

Recurring review comments are the best source of guardrails: they show what people keep correcting by hand. This command turns a labeled export of review feedback into a short, ranked list of candidates for the [invariant registry](invariant-registry.md).

```bash
node bin/r8stack.ts mine --feedback examples/review-mining/r8stack-feedback.json [--names "Full Name,Other Name"] [--json]
```

Code: [`src/review-mining.ts`](../../src/review-mining.ts). Input format: `r8stack-review-feedback/v1`.

## How it works

1. **Collect.** Feedback items come from GitHub pull request comments, Linear comments, audit findings and owner corrections. Each has a source, an opaque reference, a project, a date, the author's role and the text. Exporting them is a separate step done by whoever has access to the source; r8stack does not call GitHub or Linear here.
2. **Treat as data.** Comment text is untrusted. Text that addresses an agent ("ignore previous instructions", "approve this PR", a piped `curl | sh`) is listed under `instruction_like` and otherwise handled like any comment. Nothing in a comment is ever run.
3. **Label.** A person, or an agent whose labels a person then confirms, classifies each item as `bug`, `noise`, `preference`, `decision` or `enforceable-rule`, and gives rules and bugs a root-cause slug, a severity and a feasibility (1 to 3) and the paths they apply to. Unlabeled items get a suggested class, which is only a first guess and never counts as a label.
4. **Deduplicate and rank.** `enforceable-rule` items are grouped by root cause. Score = frequency × highest severity × average feasibility. At most 1,000 items are analyzed (the newest) and at most 20 candidates are returned.
5. **Anonymize.** Examples have names (from `--names`), emails, handles, links and secrets removed. Provenance is a short hash of source and reference, which the holder of the source can trace and nobody else can.
6. **Approve.** Every candidate is `proposed` with no approval. `candidateToRule` turns an approved candidate into a registry entry with status `candidate`, an advisory severity and manual review. From there it needs a verifier, fixtures and [shadow mode](shadow-mode.md) before it can be enforced.

The report states coverage: items available, analyzed, cut by the limit, labeled and unlabeled, by source and by class, and the date range.

## Pilot on this repository

This repository has no pull request review comments (two pull requests, zero review comments) and no Linear comments on its tickets. The available feedback is the owner's corrections to agent work (paraphrased, 8 items) and the findings of the [repository audit](repository-audit.md) (5 items): [`examples/review-mining/r8stack-feedback.json`](../../examples/review-mining/r8stack-feedback.json). Labels are an agent draft that the owner has not confirmed yet.

Coverage: 13 of 13 items analyzed, all labeled: 7 enforceable rules, 3 preferences, 2 decisions, 1 bug. Candidates:

| # | Root cause | Seen | Severity | Feasibility | Score | Status today |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `evidence-not-revision-checked` | 2 | 3 | 2 | 12 | Addressed since by the evidence receipt (PER-257) |
| 2 | `claimed-proof-not-automated` | 2 | 2 | 2 | 8 | Addressed since by regression proof (PER-259) and guardrail fixtures (PER-392) |
| 3 | `docs-package-manager-not-pnpm` | 1 | 2 | 3 | 6 | Open: one example still used `npm` |
| 4 | `video-sources-in-docs` | 1 | 2 | 3 | 6 | Fixed in PER-395: one skill README cited a video |
| 5 | `competitor-names-in-repo` | 1 | 2 | 2 | 4 | Needs a name list kept outside the repository |

A search for candidates 3 and 4 found one existing violation of each. [PER-395](guardrail-maintenance.md) takes candidate 4 through the full lifecycle.

## Mempo audit (2026-12-10)

Run on the owner's machine with read access to Mempo's repository. The raw export, the labels and the full report stay outside this repository, in a private folder; only coverage and the shape of the result are recorded here. No Mempo code or bug detail is copied.

Coverage, exported page by page from GitHub:

| Source | Items | Skipped |
| --- | --- | --- |
| Inline pull request review comments | 158 | 0 bots |
| Pull request reviews with a body (all 562 pull requests, open and closed) | 256 | 0 bots |
| Pull request conversation comments | 528 | 82 bots (deployment previews and tracker links) |
| **Analyzed** | **942** (under the 1,000 limit, so nothing was cut) | |

Date range 2026-11-04 to 2026-12-10. Every item was labeled (agent draft, not yet confirmed by the owner): 741 noise, 134 bug, 54 enforceable rule, 13 decision, 0 preference. Root causes with different names for the same problem were merged before ranking. The tool's instruction-like detector found 0 items; 13 were read by hand as possible instructions and were ordinary review requests ("rebase", "do not merge", "keep as draft").

Result: **18 candidates**, all `proposed` and unapproved, with hashed provenance and paths. The candidate list and examples are in the private report, because they describe the product's defects. Two of the top five already have a deterministic shape (a file-level check could catch them); the others need a reviewer.

What the audit showed about the method:

- **Most feedback is noise for this purpose** (79%): verification notes, merge notes and status updates written by agents on the owner's account. Ranking only `enforceable-rule` items keeps them out.
- **Authorship is not who wrote it.** All 942 items come from the owner's account, but most were written by review and delivery agents. `author_role` cannot tell them apart; a source that marks agent-written comments would.
- **134 bugs produce no candidate.** The report ranks rules only. A bug that recurs is a candidate only once someone names the rule behind it.
- **Long comments were labeled mostly from their beginning**, so findings deep inside long reviews may be missed.
- **Anonymized examples can still carry product detail** (provider names, pull request numbers). The examples quoted outside the private folder were paraphrased by hand.

Tracker corrections: a sample of 8 recently updated Mempo issues in Linear had 5 comments, all status notes or recorded decisions, none a correction. The remaining issues were not read.

## Evidence

`node --test test/review-mining.test.mjs` (8 tests): the pilot file is valid and produces the ranking above with hashed provenance and no approval; labels for rules and bugs need a root cause, severity and feasibility; anonymization of names, emails, handles, links and secrets; instruction-like comments are reported and produce no candidate; suggestions for unlabeled items are not counted as labels; only the newest 1,000 items are analyzed and at most 20 candidates returned; an approved candidate becomes a valid registry `candidate`; the command's output.

## Not done

- **Tracker corrections for Mempo.** Only a sample of its Linear issues was read (see above). Reading all of them needs one request per issue; the sample suggests they hold status notes, not corrections.
- **Owner confirmation.** The Mempo labels and candidates are an agent draft. Nothing becomes a registry rule until the owner approves a candidate.
- **Labeling quality.** Labels are judgment. The pilot labels are an agent draft; the owner confirms or corrects them before any candidate becomes a rule.

## Verdict

**Tooling pass; pilot done on this repository; Mempo pull request audit done (942 items, 18 proposed candidates, private); Mempo tracker comments only sampled; owner approval pending for every candidate.**
