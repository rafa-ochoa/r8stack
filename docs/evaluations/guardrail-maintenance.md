# Continuous guardrail maintenance and feedback loop

Tracking: PER-395. Status: implemented, local only; one full lifecycle demonstrated.

Guardrails decay: some start blocking good work, some miss what they were meant to catch, some protect against risks that are gone. A periodic review keeps them honest. It proposes changes; it never makes them.

```bash
node bin/r8stack.ts review-guardrails --registry examples/guardrails/invariants.json \
  [--observations observations.json] [--shadow .r8stack/shadow/<rule>.json]... [--feedback feedback.json]
```

Code: [`src/guardrail-review.ts`](../../src/guardrail-review.ts).

## The review

Once a month, or after an incident, the owner of the registry runs the review over the last 30 days. Inputs:

- The [invariant registry](invariant-registry.md).
- Field observations (`r8stack-guardrail-observations/v1`): for each rule, `hit`, `false-positive`, `missed-regression` or `deferred-risk`, with a date and a reference (pull request, bug, risk).
- [Shadow mode](shadow-mode.md) records for rules still in shadow.
- [Mined candidates](review-mining.md) from new review feedback.

Output: per-rule metrics for the period (hits, false positives, missed regressions, deferred risks, false positive rate) and proposals. Each proposal has an action, the rule, a reason, provenance and the rule's owner, and needs review:

| Action | Proposed when |
| --- | --- |
| `add` | A mined candidate is not in the registry yet. The owner is assigned on approval. |
| `revise` | The false positive rate is above the rule's approved threshold (or 0.2 without one), a regression got past the rule, or a shadow run is within thresholds or still failing them. |
| `rollback` | A blocking rule's false positive rate is above its threshold. The reason repeats the approved rollback. |
| `retire` | An enforced rule has matched nothing for 180 days (since its last hit, or since approval if it never matched). |
| `review` | The rule's `review_by` date has passed. |
| `resolve-exception` | An exception expired. Remove it, or change the rule. |
| `review-deferred-risk` | A deferred risk is older than 90 days. |

`applyProposal` is the only path from a proposal to the registry. It requires an approver who is a person (agent and bot names are rejected), a date, and a tracked follow-up such as a ticket. It returns a new registry, bumps the rule's version and appends the approval and follow-up to the rule's provenance. Rollback sets the severity to advisory; retirement sets the status to `retired` and keeps the rule for history. Nothing is promoted automatically.

## One complete lifecycle

The test `one feedback-to-rule lifecycle` runs this with the real pilot data and real checks:

1. **Feedback:** the owner's correction "never cite video creators or talks as sources in repository docs" is mined as candidate `video-sources-in-docs` (PER-391).
2. **Add:** the review proposes adding it. A bot approval and an approval without a follow-up are refused. With an approval and follow-up `PER-395`, it enters the registry as `docs.no-video-sources` in shadow, with the command verifier [`no-video-sources.mjs`](../../examples/guardrails/checks/no-video-sources.mjs) and six fixtures ([`examples/guardrails/fixtures/no-video-sources/`](../../examples/guardrails/fixtures/no-video-sources/clean-other-link.txt)).
3. **Shadow:** 3 true positives, 3 true negatives, 0 false positives or negatives. Decision: needs approved thresholds.
4. **Enforce:** the owner approves thresholds and a rollback; the next shadow run is eligible; the review proposes enforcement; the owner enforces it as blocking (version 3).
5. **Metrics and rollback:** field reports show 1 hit and 2 false positives in the period (rate 0.667, above 0.1). The review proposes a rollback and a revision, citing the two reports. The approved rollback makes the rule advisory, version 4, with follow-up `PER-395-follow-up` recorded.

The same check also ran on this repository: it found one real violation, a video cited in [`skills/judgment-led-delivery/README.md`](../../skills/judgment-led-delivery/README.md). That citation is removed in this change, and a test now runs the check over every tracked Markdown file (57 files, clean).

## Evidence

`node --test test/guardrail-review.test.mjs` (5 tests): the lifecycle above; the review flags a missed regression, an idle rule, an overdue review, an expired exception and an old deferred risk, all needing review and with no additions when there are no candidates; retirement through approval keeps the rule; the repository's Markdown cites no video sources; the command prints the agenda.

## Limits

- Observations are recorded by people or tools outside r8stack; nothing collects them automatically yet.
- Thresholds such as 0.2, 180 days and 90 days are defaults for a small team; each can be changed per review.
- The lifecycle's field reports are simulated in the test. Real false-positive reports need the rule running in a product.

## Verdict

**Pass:** periodic review of new findings, missed regressions, false positives, stale rules and deferred risks; proposals with provenance and owner; human approval and tracked follow-up before any policy change; one complete feedback-to-rule lifecycle with metrics and rollback; no autonomous promotion.
