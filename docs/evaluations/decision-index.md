# Decision timeline and cross-project learning index

Tracking: PER-385. Status: implemented, local only. Retrieval across projects is tested with constructed projects next to this repository's real notes, and was run once on real decisions of the three pilot products, kept private (see Evidence).

```bash
node bin/r8stack.ts decision-index --source r8stack=docs/decisions [--source <project>=<dir>]... \
  --themes docs/decisions/themes.json [--registry examples/guardrails/invariants.json] [--feedback <feedback.json>] [--out docs/decisions]
node bin/r8stack.ts decision-find --source r8stack=docs/decisions --themes docs/decisions/themes.json \
  [--theme publication] [--since 2026-12-01] [--until 2026-12-31] [--project r8stack] [--json]
# before an architecture choice: can production work rely on this capability here?
node bin/r8stack.ts decision-find --source recording-app-example=examples/learning/recording-app-example \
  --source photo-app-example=examples/learning/photo-app-example --themes examples/learning/themes.json \
  --capability recording-lifecycle --environment ios-safari-pwa [--at 2026-12-10] [--json]
```

Code: [`src/decision-index.ts`](../../src/decision-index.ts). Output for this repository: [timeline](../decisions/timeline.md) and [themes](../decisions/themes.md).

## How it works

- **Originals stay where they are.** The index reads the [decision notes](decision-capture.md) of each project in place, through the same front-matter reader the [context bundles](context-bundles.md) use. The timeline and the thematic index contain dates, titles, statuses and links; no note text is copied. Notes marked private are left out.
- **Timeline:** every project's decisions, oldest first, with project, status, scope and themes.
- **Themes are curated by a person** in a themes file (`r8stack-themes/v1`): each theme has a slug, a title, a description and the note tags it gathers. Tags that no theme maps are listed under "Tags without a curated theme" for the person to place; the index never invents a theme. The [themes file for this repository](../decisions/themes.json) is a first draft for the owner to edit.
- **Reusable patterns apart from project constraints.** Within each theme, decisions with `scope: reusable` and `scope: project-specific` are listed separately.
- **Recurring feedback and guardrails by theme.** With `--registry` and `--feedback`, registry rules and [mined candidates](review-mining.md) that a theme names under `guardrails` are listed in that theme with their project and provenance.
- **Retrieval:** `decision-find` filters by theme, date range, project and status, and returns each decision with its rejected alternatives, read from the original note.

## Architecture learning and revalidation

A note can record more than a choice. The optional `record` field says what it is:

| Record | What it holds | Needs |
| --- | --- | --- |
| `decision` (default) | A choice with rejected alternatives | At least one alternative |
| `adr` | An architecture choice | Alternatives, `capabilities` and target `environments` |
| `capability-proof` | A minimal isolated proof that a capability works | `capabilities`, `environments`, `evidence.observed_at` and `evidence.expires_at` |
| `platform-limitation` | Something a platform does not allow | `capabilities`, `environments`, `evidence.observed_at` |
| `exception` | Approved permission to go ahead without proof | Recorded human approval and `expires_at` |

Evidence can also carry `invalidated_by` (what made it stop holding). Rules:

- **Prior success is not universal proof.** A proof counts only for the environments it was observed in. Asked about another environment, it comes back marked `other-environment` with "revalidate before relying on it".
- **Evidence expires.** A proof past `evidence.expires_at` comes back `expired`; an invalidated one comes back `invalidated`. Both stay in the history.
- **An exception is never proof.** It is listed as `active-exception` until it expires, and its reason says so.
- **Project constraints stay attached to their project.** Each record keeps its project and scope.

With both `--capability` and `--environment`, `decision-find` answers the question that comes before an architecture choice. Verdicts: `blocked` (an approved limitation is current), `proven` (a current proof in that environment), `unproven` (anything else, including a limitation nobody approved, which is listed as one to confirm). Exit codes: 0 proven, 1 blocked or unproven, 2 nothing found. `decision-index` also writes `capabilities.md`, a table per capability, when any note names one.

The [example notes](../../examples/learning/) are an illustrative fixture modeled on the recording lifecycle question in PER-398 (what happens to a recording when the person leaves the app or locks the screen). They are not records of a real product. Asked about `recording-lifecycle` on `ios-safari-pwa`, the command returns the ADR with its two rejected alternatives, the Android proof marked `other-environment`, an invalidated proof, the iOS limitation, and the exception, with the verdict `blocked`. On `android-chrome-pwa` the verdict is `proven` until the proof expires. Output: [capabilities.md](../../examples/learning/capabilities.md).

## Evidence

`node --test test/decision-index.test.mjs` (5 tests):

- The committed timeline is exactly what the index renders from the committed notes.
- Across three projects (this repository's three real notes and two constructed projects with four notes, one of them private), the timeline is chronological and leaves out the private note; "publication" decisions from November and December come from two projects, each with its alternatives read from the original; "evidence" decisions before October return the one expected; an unknown theme is refused; an unmapped tag waits for curation.
- The written index links to the originals with relative paths, lists reusable and project-specific decisions apart, lists a guardrail candidate under its theme with provenance, and contains no note bodies or private titles.
- Themes need a slug, a title, a description and tags.
- The command returns this repository's two guardrail-themed decisions with their alternatives.

Architecture learning (5 more tests in the same file): the recording lifecycle retrieval above, including expiry of the proof and of the exception on later dates and an expired proof from a second project; validation of what each record kind needs; the committed `capabilities.md` and timeline match what the index renders; the command's verdicts and exit codes; an unapproved limitation does not block.

**Pilot products, real decisions (private).** On 2026-12-10 eight decisions of Mempo, Flama and Alineo were captured from the owner's product notes as decision notes, outside this repository, and indexed with this repository's notes: 11 decisions from 4 projects. Retrieval by theme and date returned the monetization decisions of the three products from November and December with their rejected alternatives, Mempo's architecture decision by theme and project, and a hosting limitation that one product recorded came back, marked unconfirmed, when asked about taking payments on that host. The notes and the output stay private.

## Not done

- **Pilot projects keep no notes of their own yet.** The private notes were captured once from product documents; keeping them current inside each product is the [documentation pilot](documentation-pilot.md) (PER-386).
- **Theme curation.** The themes file is a draft; the owner decides the themes.

## Verdict

**Pass:** chronological history and a curated thematic index in portable Markdown, originals preserved, reusable patterns apart from project constraints, recurring feedback and guardrails by theme, retrieval of a decision with its alternatives by date and theme across the pilot projects, and capability proofs, limitations and exceptions indexed by capability and target environment with expiry and invalidation.
