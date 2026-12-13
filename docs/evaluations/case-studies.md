# Evidence-backed case studies

Tracking: PER-325. Status: **three drafts written from reproduced evidence; publication waits for the owner's approval.**

## Pilot evidence (2026-12-11)

Private drafts cover Mempo, Flama and Alineo. Two historical fixes had independent regression tests. Two additional findings were reproduced during local checks. Product revisions, symptoms, commands and artifacts stay in the private records.

The historical fixes predate these checks. The evidence supports reproduction and test evaluation only. It does not establish that r8stack prevented a release or reduced engineering time.

## Why these are case studies, not benchmarks

Each case is one defect in one product, chosen after the fact, with no control group and one run per state. They show that a regression test catches a defect and that the open tools reproduce it; they do not show that r8stack causes better outcomes. That question belongs to the controlled benchmark (PER-260).

## Inputs for PER-260 and PER-265

- **PER-260, benchmark corpus:** the three closed or reproducible cases are candidates for sanitized fixtures, each with a known broken revision, a failing check and a passing fix. They enter the corpus only with `publication.permission` set per case by the owner.
- **PER-265, positioning:** the evidence supports "reproduces product defects at an exact revision and proves the fix with working/broken/restored runs". It does not support claims of saved time or fewer defects.

## Still open

- Owner review of individual drafts, follow-up checks and any future publication.

## Procedure

For each product, in this order (Mempo, Flama, Alineo):

1. Select a candidate with objective evidence and record the intended outcome privately.
2. Reproduce it at an exact revision in a private workspace. If it cannot be reproduced, record that and pick another.
3. Gather evidence with the open tools:
   - `r8stack proof` for the fix's regression test (working → broken → restored);
   - `r8stack frontend` for layout shift, overflow and runtime errors before and after;
   - `r8stack verify` receipts for the fix revision.
4. Record measurements only where comparable data exists (rework, time, recurrence). Absent data is written as "unavailable"; no retroactive attribution to r8stack.
5. Write the draft privately with the template below. Sanitize: no customer data, private URLs, transcripts or proprietary code beyond a minimal excerpt the owner approves.
6. Owner review and explicit approval before anything is published. Approved cases may also enter the benchmark corpus with `publication.permission: granted` (PER-260).

## Template

```markdown
# <Product>: <one-line outcome>

- Revision(s): <exact SHAs, or "private; available on request">
- User impact: <what users experienced, observed how>
- Baseline: <how it was caught or missed before>
- Skill(s) used: <which r8stack skill or command, and how>
- Root cause: <one paragraph>
- Commands and evidence: <commands run, receipts, traces, screenshots>
- Proof: <working/broken/restored result, or guardrail rejects-unsafe/accepts-valid result>
- Measured outcome: <rework, time, regressions, or "unavailable">
- Limits and gaps: <what this does not show; why it is a case study, not a causal benchmark>
```

## Verdict

The private drafts have reproducible evidence. Individual publication still requires owner approval.
