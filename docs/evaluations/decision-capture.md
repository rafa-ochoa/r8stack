# Automatic project memory and decision capture

Tracking: PER-382. Status: implemented, local only; three real decisions from this repository captured.

Decisions get lost in commit messages, ticket threads and agent sessions. Decision capture writes each material decision as one Markdown note with YAML front matter, readable in Obsidian or any editor, at the moment a task finishes.

```bash
# From a draft written at task completion (by the agent or a person)
node bin/r8stack.ts decision --from decision.json [--dir docs/decisions]
# From commit trailers in a range
node bin/r8stack.ts decision --git main..HEAD --project r8stack [--dir docs/decisions]
```

Code: [`src/decisions.ts`](../../src/decisions.ts). Format: `r8stack-decision/v1`. Notes: [`docs/decisions/`](../decisions/2026-12-06-pilot-products-stay-named-in-the-public-repository.md).

## What a note records

Title, date, status (`proposed`, `approved`, `superseded`), context, the decision, rationale, rejected alternatives with the reason for each, uncertainty, sources (commit, Linear ticket, session, document or review) and approval (who and when, or "not approved yet"). Optional: themes (written as Obsidian tags), scope (`reusable` or `project-specific`), owner, follow-up ticket and the note it supersedes.

Pre-merge review disagreements use `kind: review-disposition` with a disposition (`fixed`, `accepted-risk`, `deferred`, `human-review`), an owner, and a follow-up ticket when deferred.

## Rules

- **Only material decisions.** A decision with no rejected alternative is refused. A review disposition is always material.
- **Approval is explicit.** An `approved` decision needs who and when. Accepting a risk needs a recorded approval. A deferred finding needs a follow-up ticket.
- **Idempotent.** The id is a hash of the project, the title and the sorted source references. The same input renders the same bytes, so a rerun reports `unchanged` and writes nothing. Rewording the rationale or correcting the date updates the same note instead of adding a second one.
- **No secrets or contact data.** Secrets are redacted with the shared redaction patterns; emails, international phone numbers and handles are removed. Commit ids and dates are left intact. The approver's name is kept as written, because approval must stay traceable; the notes in this repository write "repository owner".
- **Write-only.** Capture creates or updates notes. It never edits, archives or deletes tickets, and never rewrites product copy.

## At task completion

Two ways, both without separate documentation work:

1. The agent finishing a task writes a draft JSON (as in [`examples/decisions/`](../../examples/decisions/product-names-in-public-repo.json)) and runs `decision --from`.
2. The final commit carries trailers, and `decision --git <range>` collects them:

```text
Decision: Export runs as a background job
Rationale: Large histories time out in the request.
Alternative: Stream the CSV in the request -- times out above 10k rows
Uncertainty: Queue cost at scale is unmeasured.
Ticket: PER-123
Approved-by: <person>
```

Without `Approved-by` the note is `proposed`.

## Real decisions captured

From this repository's own work, with the drafts in `examples/decisions/` and the notes in `docs/decisions/`:

| Note | Status | Sources |
| --- | --- | --- |
| Pilot products stay named in the public repository | approved by the owner | frontend pilot record, owner thread |
| Repository docs do not cite video sources, and a check enforces it | approved by the owner (the rule) | PER-395, guardrail maintenance record, owner thread |
| The invariant registry indexes enforceable-guardrails checks instead of enforcing policy | proposed, not approved | PER-392, invariant registry record |

A second run over the same drafts reported `unchanged` for all three.

## Evidence

`node --test test/decisions.test.mjs` (5 tests): the committed notes are byte for byte what capture renders from the drafts; non-material decisions, approved decisions without approval, risk acceptance without approval and deferrals without follow-up are refused; reruns are unchanged and a reworded rationale updates the same file; emails, handles, phone numbers and tokens are removed while dates and commit ids survive; trailers in a disposable git repository produce one approved decision with two alternatives and a Linear source, and the command creates it once and then reports it unchanged.

## Limits

- Deciding what is material is still judgment. The tool refuses decisions without alternatives, but it cannot tell a trivial choice with a made-up alternative from a real one.
- Linear and sessions are linked by reference; the tool does not read them. A session's decision reaches a note only if the agent or person writes the draft.
- Personal-data removal covers contact data, not names in free text. A reviewer still reads the note.

## Verdict

**Pass:** one real task produces a traceable decision note (three, in fact); reruns are idempotent; secrets and personal contact data are excluded; review dispositions with owner, follow-up and approval for accepted risk; capture at task completion from a draft or commit trailers.
