# Verification receipt for the CLI and pull requests

Tracking: PER-263. Status: implemented for terminal (Markdown and plain text) and pull-request job summaries; verified on a fixture pull request. Developer measurements are open.

`r8stack summary` turns an [evidence receipt](evidence-schema.md) into a short, advisory receipt. It can also take regression proofs, a base-branch receipt, an acceptance map, a frontend report and author notes. Every input is optional except the receipt; without one the verdict is `missing`.

```bash
pnpm exec r8stack verify
pnpm exec r8stack summary \
  --baseline base-receipt.json --proof .r8stack/proof/proof.json \
  --acceptance acceptance.json --frontend .r8stack/frontend/report.json \
  --notes notes.json --require tests
pnpm exec r8stack summary --format text   # terminal, no tables or HTML
pnpm exec r8stack summary --json          # machine-readable only
```

From a clone, replace `pnpm exec r8stack` with `node bin/r8stack.ts`.

Exit codes: 0 verified, 1 failed or blocked, 2 incomplete, stale, missing or invalid.

## What the receipt shows

1. **Verdict card, bound to the exact head SHA:** one line with outcome, revision and next action. Outcomes are `verified`, `failed`, `blocked`, `incomplete`, `stale`, `missing` and `invalid`. There is no score or percentage.
2. **Checks:** status, reason, duration and an artifact link with its SHA-256 prefix. With a base receipt, each check is marked `new: passes on base`, `also failing on base` or `fixed: fails on base`.
3. **Acceptance criteria:** each criterion links to check ids and proof names. Its status comes only from those results: `met`, `FAILED`, `unverified` (no linked evidence, not run, skipped, or stale) or `needs human review` (a criterion marked `manual`, such as visual quality). An author cannot mark a criterion as met.
4. **Regression proof:** classification and the working → broken → restored phases. A proof from another revision is labelled `earlier evidence`.
5. **Frontend checks:** blocking (deterministic) findings, findings for human review (heuristic), statecharts checked, and screenshot and trace artifacts. The report counts as evidence for this revision only when its SHA-256 is a check artifact in the current receipt.
6. **Deployment:** if the receipt has a deployment record, its observed status, environment and whether the deployed revision is this one.
7. **Why not verified, and known gaps:** reasons, skipped or inconclusive checks, required checks that never ran, and frontend rules that were skipped.
8. **Author notes:** intent, decisions, risk, rollback and follow-up go in a collapsed section labelled *not verified by r8stack*. They never change the verdict.
9. **Boundary:** every receipt ends with "Advisory evidence. It does not approve, merge or deploy anything; a person decides."
10. **Machine block:** `r8stack-receipt-summary/v1` JSON, embedded as an HTML comment, so a PR comment or job summary carries both.

## Rules that keep it honest

- A receipt for another SHA is `stale`. A missing receipt is `missing`. A receipt whose artifacts no longer match their hashes, or that contains a secret-like value, is `invalid`, and its content is not rendered.
- The verdict is never green while a blocking finding is unresolved (`blocked`), while a linked acceptance criterion lacks passing evidence, or while the frontend report is not bound to the revision (`incomplete`).
- Text that comes from people or tools (reasons, notes, criteria, findings) is redacted for secret-like values and cannot close the machine block. An acceptance map that contains a secret-like value is rejected.
- Nothing is invented: no scores, no delays, no "confidence" numbers.

## Acceptance map format

```json
{
  "format": "r8stack-acceptance/v1",
  "criteria": [
    { "id": "AC1", "text": "Cart total equals price times quantity", "checks": ["tests"], "proofs": ["cart total multiplies price by quantity"] },
    { "id": "AC2", "text": "Totals read clearly at a glance", "manual": true }
  ]
}
```

## Presentation language

The receipt uses a quiet, data-first style. It puts the revision-bound verdict and next action first, then the evidence, then gaps. Details stay in linked artifacts. The repository already has a visual contract for this (the [mobile UX standard](../mobile-ux-standard.md) and the receipt rules above), so a separate `DESIGN.md` is not needed.

Terminal and pull-request surfaces compared with a dashboard (PER-327):

- **Terminal (`--format text`):** verdict on the first line and next action on the second. No tables, no HTML, read in order, so it works with screen readers and narrow terminals. The fixture renders in about 125 ms (three local runs: 138, 124 and 125 ms), so proof is on screen as soon as verification ends.
- **Pull request (Markdown):** the same content in the job summary, where the reviewer already is. Tables scroll sideways on a phone; the verdict card above them does not.
- **Dashboard:** answers history across many runs, not "is this change proven?". It stays deferred (see [dashboard](dashboard.md)).

Whether developers find a proof faster this way than in a dashboard is a hypothesis until it is measured with people.

## Evidence

`node --test test/receipt-summary.test.mjs` (22 tests):

- Verified summary with artifact links, proof phases and the advisory boundary, and no score.
- Stale, missing and invalid receipts, including a receipt with a secret that is not rendered.
- New, existing and fixed failures against a base receipt. Skipped and missing required checks as gaps.
- Earlier-revision proofs labelled. Author narrative separated and unable to change a failing verdict.
- Acceptance criteria derived from checks and proofs: met, failed, unverified (unlinked or stale) and needs human review. An unlinked criterion keeps the verdict incomplete; a manual one does not. Invalid or secret-carrying maps rejected.
- A blocking frontend finding turns a passing receipt into `blocked`. An unbound frontend report keeps it `incomplete`.
- Deployment rendered as observed, with a revision mismatch flagged.
- Author notes redacted and unable to close the machine block.
- Text output: verdict first, no tables or HTML.
- **Fixture pull request** ([`test/fixtures/receipt-pr`](../../test/fixtures/receipt-pr/README.md)) through the CLI: verified for its head SHA with every criterion mapped; a mismatched SHA is `stale` (exit 2); a missing receipt is `missing`; a log changed after the run makes the receipt `invalid`; a blocking frontend finding makes it `blocked` (exit 1).

## Not done, and why

- **Time to first proof, review task success and repeat use with developers.** These need representative developers using real pull requests, and this ticket does not contact anyone. The runner records `first_feedback_ms` and each proof's durations, so measurement can start at the first pilot. Repeat adoption stays a hypothesis until observed.
- **Posting as a PR comment.** The opt-in action (PER-262) writes the receipt to the job summary with read-only permissions. A comment would need `pull-requests: write`, which the current least-privilege design avoids.
- **Run on GitHub.** The action's steps run locally as the runner would, but no real pull request has run it yet (needs a push, which the owner has not approved).
- **Linked requirement / ADR and affected primitives.** This repository has no ADR index or primitive catalog (see the [audit](repository-audit.md)). The acceptance map covers requirements; ADRs and decisions stay as author notes.
- **Visual recap beyond links.** Screenshots and traces are linked, not embedded, because job summaries cannot show artifacts inline.

## Verdict

**Pass** for every criterion that can be checked without developers: revision-bound, generated only from observed results, rejects a mismatched SHA, missing and tampered evidence on a fixture PR, no secrets, acceptance matrix derived from evidence, never green with unresolved blocking findings, narrative kept apart from evidence, text and Markdown output, reuses the PER-257 schema, the PER-258 next action and the PER-262 action, advisory only. **Open:** measuring time to first proof and review success with representative developers, and a first run on a real GitHub pull request.

## Feasibility receipt

Added 2026-12-10 for the ticket's feasibility-receipt criterion, then folded into the feasibility gate of PER-398 so there is one record format and one gate ([`src/feasibility.ts`](../../src/feasibility.ts), [architecture feasibility](architecture-feasibility.md), example [`examples/feasibility/recording-lifecycle.feasibility.json`](../../examples/feasibility/recording-lifecycle.feasibility.json)).

`r8stack feasibility --record <file> --format markdown|text` prints the short card that travels with a receipt; without `--format` the command writes the full JSON, Markdown and HTML report. The card shows:

- **One gate per capability**, for the recommended alternative (or the best one when there is no recommendation yet): proven, unproven, BLOCKED, excepted (an exception is never a proof) or not applicable, each with the first reason.
- **Documentation claims apart from device evidence.** A documented API is availability, not behaviour; it never turns a capability into proven, and a proof from a desktop browser or emulator cannot prove device lifecycle behaviour.
- **Stale proofs do not count**: a proof recorded against other requirements, other dependency versions or another OS major version is listed with the reason.
- **No confidence score.** A proof with a `confidence` or `score` field is rejected.
- **What is allowed now**: research and isolated prototypes stay allowed while production work on the blocked capabilities is not.

Exit 0 when production is allowed for the recommended alternative, 2 while it is blocked, 1 for an invalid record.
