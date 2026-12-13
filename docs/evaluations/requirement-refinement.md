# Requirement refinement before implementation

Tracking: PER-400. Status: implemented, local only.

A material change built on a guessed requirement fails late: the code is written, the tests pass, and then a phone locks during a recording and nobody had decided what should happen. Refinement asks the owner the questions that change the architecture before any code, one at a time, each with a recommended default, and records the answers and the approval. Trivial changes skip it, with the reason written down.

```bash
node bin/r8stack.ts clarify --record requirements/PER-123.json
node bin/r8stack.ts clarify --record requirements/PER-123.json --previous <last approved copy> --intent-out intent/PER-123.json --base <sha>
```

Code: [`src/requirements.ts`](../../src/requirements.ts). Examples: [`examples/requirements/`](../../examples/requirements/README.md).

## When it runs

| `change.kind` | Refinement |
| --- | --- |
| `new-product`, `architecture-change`, `platform-change`, `new-critical-requirement` | Required: journeys, capabilities, questions, risk, approval |
| `trivial` | Skipped. `change.rationale` must say why, and the record may not carry a must-have capability: a "trivial" change that adds a critical requirement is invalid |

## The record

`r8stack-requirements/v1`, committed next to the work (for example `requirements/<ticket>.json`):

- `inspected`: what the agent read in the repository first (path and finding). Facts are the agent's job; a question the repository answers never reaches the owner.
- `journeys`: the user journeys, with stable ids (`J-RECORD`) and whether each is critical.
- `capabilities`: stable ids (`CAP-RECORD-BACKGROUND`), explicit or implicit, `must`, `should` or `optional`, the journeys they serve, target platforms (OS, device, browser, how it is installed), normal, lifecycle and failure scenarios, measurable acceptance criteria (each with how a check observes it), a person as owner, the evidence kinds that can prove them, and whether feasibility is known. A must-have needs a failure scenario and more than documentation as evidence; vague criteria ("fast", "intuitive", "as needed") are rejected.
- `compatibility`: what existing data, clients and versions must keep working, or "none" with the reason.
- `questions`: one decision each, with why it matters, at least two options, and a recommended default. A default is a proposal: an open question cannot carry an answer, and only a person (never an agent) can record one.
- `risk`: blast radius, behavioural complexity, potential damage, reversibility, evidence gaps, and the review triggers it hits.
- `approved`: who approved the record and when. Only a person.
- `amendments`: the only way a requirement can shrink. Removing a capability, lowering its criticality or dropping a criterion without an approved amendment is a silent downgrade, and `--previous` reports it.

## What `clarify` answers

| Outcome | Meaning | Exit |
| --- | --- | --- |
| `skipped` | Trivial change; the reason is printed | 0 |
| `needs-answer` | Prints the next question only: irreversible decisions first, then must-have capabilities | 2 |
| `needs-approval` | Every question is answered; the owner approves the record | 2 |
| `escalate` | Approved, but a must-have capability has unknown feasibility, the change is irreversible, or a risk level is unknown: go to the feasibility gate, not to code | 2 |
| `ready` | Approved, answered, feasible | 0 |
| `invalid` | The record breaks a rule above | 1 |

A capability with more than five acceptance criteria gets a note to split it into units that can each be verified on their own.

## Hand-offs

Refinement adds no new format downstream:

- **Drift**: `--intent-out` writes an `r8stack-intent/v1` record from the approved intent and the criteria of the must and should capabilities (`CAP-….AC-…` ids), so `r8stack drift` later compares the branch with what was approved. It refuses to write one from an unapproved record.
- **Feasibility gate**: capabilities with unknown feasibility or that need real-device proof are listed for `r8stack feasibility` ([architecture feasibility](architecture-feasibility.md)).
- **Independent review**: the recorded risk becomes review triggers for [independent review](independent-review.md); irreversibility adds `one-way-change`, unknown feasibility adds `unknown-risk`, and the preliminary review mode is printed.
- **Contract**: `r8stack contract init --requirements <record>` turns the capabilities into contract capabilities ([verification contract](verification-contract.md)).

## Demonstrated

The tests in [`test/requirements.test.mjs`](../../test/requirements.test.mjs) run the three examples:

- Ambiguous (recording in an installed web app when the phone locks): `needs-answer`, asks the irreversible question first with `stop-and-save` recommended; after an answer the next question comes up; an answer recorded by an agent is invalid; once answered and approved it escalates to the feasibility gate and to human-escalation review.
- Well specified (CSV export, approved): `ready`, a valid intent record, fresh-context review.
- Trivial (a typo): `skipped` with its reason.

## Compared with an upstream interview skill

A popular open-source interview skill asks every question whose prerequisites are settled in one numbered round, with a recommended answer each, looks facts up itself, and ends when the user confirms shared understanding. Kept: looking facts up before asking, a recommended answer per question, never acting before confirmation. Changed: one question per turn (the ticket asks for it, and it keeps an irreversible decision from being buried in a list), a written record instead of a conversation, a trivial-change bypass, and approval that a tool can check.

## Limits

- The tool checks the record, not the conversation: an agent could still ask badly worded questions. The `delivery-flow` skill's clarify step is where the asking happens.
- Whether a capability is "must" is the owner's call; the tool only stops it from shrinking silently.
- No measurement yet of how often refinement changes an architecture decision; that needs real tickets.
