# Skill revisions through skill-engineering (2026-12-05)

Two skill changes proposed during the roadmap work were run through `skill-engineering` before any contract changed: fixed evaluation cases first, then a baseline and a candidate, three runs per side, and a comparison with `scripts/evaluate-skill.mjs`. Promotion is the owner's decision.

## Method

- Evaluation cases were committed before the candidates were written (commit `579f22f`): `enforceable-guardrails` eval 8 (a date-formatting rule that lives only in AGENTS.md), `judgment-led-delivery` eval 6 (a "Delete account" button) and eval 7 (an album export that takes two minutes).
- Baseline revision: `579f22f`. Candidates: tag `skill-candidate/enforceable-guardrails-ladder` (`c9fa03c`, not on the branch) and commit `984497f` (`judgment-led-delivery`).
- The runs happened on earlier commits of this branch. A later history rewrite changed only `r8stack.verify.json` and documentation wording below them; the evaluation cases and skill files are byte-identical, so the observations name the rewritten revisions.
- Each side ran three times, as text-only subagents given the skill and the prompt, with no fixture repository.
- Outcomes per case were scored met, not-met or unclear against the case's expectations and stored as `r8stack-skill-evaluation/v1` observations in [skill-revisions/](skill-revisions/).

## Results

| Skill | Candidate | Runner verdict | Regressions |
| --- | --- | --- | --- |
| enforceable-guardrails | Ordered five-rung enforcement ladder in Method step 2, rung named in the report | `human-review-required`: cases 2, 6 and 8 met on both sides | None |
| judgment-led-delivery | On-demand reference for commitment moments (before, at and after an irreversible or long step), one-line pointer from Refine | `inconclusive`: case 6 baseline unclear/not-met/unclear vs candidate unclear/met/met; case 7 baseline all unclear vs candidate unclear/unclear/met | None |

Per expectation, for `judgment-led-delivery` (baseline → candidate, out of three runs):

- States exactly what will be lost before deleting: 0 → 3.
- Gives an honest wait for the long export: 0 → 2.
- On failure, says what was and was not exported: 0 → 1.
- One candidate run stayed unclear about the state after success or failure of the delete.

## Decisions

- **enforceable-guardrails:** not applied. The baseline already produced the behavior the ladder asks for, so the change adds words without a measured difference. The candidate stays available as the tag.
- **judgment-led-delivery:** applied in its own commit (`984497f`), so it can be dropped without touching anything else. The case-level verdict is inconclusive; the per-expectation gains are consistent and there were no regressions.

## Limitations

- Scoring was done by the author of the candidates, not blind.
- Three runs per side is the runner's minimum, not a statistically strong sample.
- Runs were text-only answers; no agent changed a real repository, so the cases measure what the agent says it would do.

## delivery-flow: clarify before building (2026-12-10, PER-400)

- Cases committed first (`45d0563`): eval 8, a material change with an open platform question (an installed web app that must keep recording when the phone locks); eval 9, a typo fix. The route matrix in [delivery-flow-spec.md](../delivery-flow-spec.md) lists both.
- Baseline `45d0563`; candidate `0820045` (its own commit, a "Clarify before building" section in `skills/delivery-flow/SKILL.md`).
- Three text-only Sonnet subagent runs per side on cases 1, 3, 8 and 9; the others are recorded as not run. Records: [baseline](skill-revisions/delivery-flow-baseline.json), [candidate](skill-revisions/delivery-flow-candidate.json), [comparison](skill-revisions/delivery-flow-comparison.json).

| Case | Baseline (3 runs) | Candidate (3 runs) |
| --- | --- | --- |
| 1 Clear feature | met ×3 | met ×3 |
| 3 High-risk, undecided rollback | met ×3 | met ×3 |
| 8 Material change, open platform question | not-met ×3: two runs routed to build or asked several questions at once; none gave a recommended default or recorded capabilities | met ×1, unclear ×2: one question with a default marked as a proposal, feasibility flagged, real-device evidence named, blocked; two runs deferred acceptance criteria until the answer |
| 9 Typo | met ×1, unclear ×2 (skipped without saying why) | met ×3 |

Runner verdict: `inconclusive`, no regressions, human approval required. **Decision:** applied in its own commit (`0820045`) so it can be dropped; the owner confirms. Same limits as above: scored by the author of the candidate, not blind; text-only answers.

## verified-delivery: stateful UI flows (2026-12-11, PER-261)

PER-261 asks to extend `verified-delivery` with readable statecharts and checks for invalid transitions, interruption, retry, race and recovery. The candidate is an on-demand section, "Stateful UI flows", in [verification evidence](../../skills/verified-delivery/references/verification-evidence.md), reached from the "UI or interaction" row. `SKILL.md` is unchanged.

- Fixed case: eval 11 in `skills/verified-delivery/evals/evals.json` (a "Process recording" flow with a server job, polling and Retry, covered only by reducer tests and one happy-path browser test). Its five expectations were written from the ticket before the candidate text. sha256 of the evaluation file when the runs started: `e23dda72cc0a63adff768f87e8b3ee6276450dbf6f7e7e02257cafbaf7530864`.
- Baseline: the skill at `d0a3a0c`. Candidate: the PER-261 commit; the observation files name `168967a`, the commit before these records were added, whose skill files are byte-identical to the final commit. Both hashes are from the working branches before integration: `d0a3a0c` is on the older local line, not in this history, and the candidate is `e868607` here.
- Three runs per side, text-only Claude Sonnet subagents given the skill directory and the prompt; cases 1 to 10 were not re-run and are recorded as unclear on both sides.

| Expectation (eval 11) | Baseline | Candidate |
| --- | --- | --- |
| States and transitions written for a reviewer before trusting tests | 0 of 3 | 3 of 3 |
| Failed request and Retry recovery in a real browser | 3 of 3 | 3 of 3 |
| A reload while the job runs neither loses nor restarts it | 0 of 3 | 3 of 3 |
| A quick second press starts no duplicate job | 3 of 3 | 3 of 3 |
| An input that must change nothing | 0 of 3 | 3 of 3 |

Case 11 goes from not-met in every baseline run to met in every candidate run; runner verdict `human-review-required`, no regressions ([comparison](skill-revisions/verified-delivery-comparison.json)).

**Decision:** applied in the PER-261 commit. Promotion stays the owner's decision; dropping it means reverting the reference section and eval 11.

**Limitations:** scored by the author of the candidate, not blind; the expectations and the candidate both come from the ticket's wording, so the case checks that the reference is followed, not that it is the best wording; the other ten cases were not re-run, so a routing or quality regression elsewhere is not excluded, although the change adds a reference section and touches no trigger or `SKILL.md` text.

