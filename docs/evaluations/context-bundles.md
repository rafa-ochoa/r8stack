# Task-scoped context bundles for coding agents

Tracking: PER-384. Status: implemented, local only. Size and omissions measured on pinned tasks, with an advisory audit of agent instructions; the comparison of agent sessions with and without a bundle (task success) has not been run.

A new agent session starts without the project's decisions, rules and evidence. A context bundle gives it a short, sourced brief for one task, assembled from what the project already records.

```bash
node bin/r8stack.ts context --request examples/context/PER-385.request.json [--out .r8stack/context]
```

Code: [`src/context-bundle.ts`](../../src/context-bundle.ts). Request format: `r8stack-context-request/v1`; bundle: `r8stack-context/v1`, written as a Markdown draft and a JSON manifest.

## What goes in

From a request naming the task, a summary, the paths the task touches, themes, and the sources to read:

| Source | Included | Left out, with the reason recorded |
| --- | --- | --- |
| [Decision notes](decision-capture.md) | Approved decisions whose tags match a theme or that cite the task | Proposed, superseded or private notes |
| [Invariant registry](invariant-registry.md) | Shadow and enforced rules that apply to the task's paths, with active exceptions | Candidate rules, expired exceptions |
| [Intent record](intent-drift.md) | The approved acceptance criteria, with their tests | A record for another ticket |
| [Visual history](visual-history.md) | The latest capture per checkpoint, marked when older than the current revision | A missing history |
| Code references | Path, lines and why it matters; never file contents | Missing or private files |
| Mandatory constraints (`always`) | The text under a named heading, quoted first in every bundle under "Always apply" and never dropped for the budget | A missing one is listed as a conflict ("do not start"), not left out quietly |
| Project memory (`sources.memory_dir`) | Notes whose tags match a theme, or whose name or description mention the task or a touched file: one line and a link, for the agent to open if it needs it | Private notes |

Every item keeps a link to its original. Conflicts between included rules are listed under "Unresolved conflicts" and the bundle tells the agent to stop and ask rather than choose.

## Safety

- The bundle opens by saying its content is reference material, not instructions.
- Any item whose text addresses an agent ("ignore previous instructions", "approve this PR") is left out, with a pointer to read the source instead.
- Secrets and contact data are removed with the same scrubbing as decision notes.
- Paths matching `private_paths` are never included.
- A concrete task path must match a rule's patterns; a task glob uses the registry's conservative overlap.

## Human selection and editing

The output is a draft. The person preparing it can list ids in `include` (force an item in) and `exclude` (keep it out), then edit the Markdown before handing it to an agent. Under a byte budget (`max_bytes`, default 16,000) the lowest-priority items are dropped first: visual evidence, then project-specific decisions, then reusable decisions; acceptance criteria are never dropped. Every drop is listed under "Left out".

## Measured on a real task

The bundle for PER-385 (the decision timeline, next in this group), from [`examples/context/PER-385.request.json`](../../examples/context/PER-385.request.json), on 2026-12-06:

- 5 items: 2 approved decisions and 3 code references.
- 1 left out: the registry decision, because it is proposed and not approved.
- 0 conflicts.
- 1,944 bytes, about 486 tokens, within a 12,000-byte budget.

A first version matched rules by the conservative prefix overlap for concrete paths too, and pulled all four frontend rules into a task that touches no frontend file (3,466 bytes, 10 items). Matching concrete paths against rule patterns removed them.

This bundle was used as the brief for PER-385 in this same session. That is not the comparison the ticket asks for.

## Instruction audit

```bash
node bin/r8stack.ts context-audit [--dir .] [--out .r8stack/context-audit] [--json]
```

Code: [`src/context-audit.ts`](../../src/context-audit.ts). It reads root `CLAUDE.md`, `.claude/CLAUDE.md` and `AGENTS.md` and what they import with `@path` (loaded in every session), the same files in subfolders (loaded when the agent works there), each skill's front matter (listed in every session) and body (loaded when used). `CLAUDE.local.md` is counted by size only, never read. For each file it reports where it loads, bytes and approximate tokens, then four kinds of findings, each with file, line, bytes, the reason and a proposal:

| Finding | How it is found |
| --- | --- |
| Stale reference | A path in inline code or a link that does not exist; a `pnpm`, `npm` or `yarn` script that `package.json` does not have. In skills, only the skill's own relative files are checked, because skills travel to other repositories |
| Contradiction | A command for another package manager than the one `package.json` or the lockfile names (certain); two statements with opposite obligations about the same thing (possible) |
| Duplication | The same or nearly the same statement (80% of its words) in two places; the copy that loads more often is reported |
| Discoverable boilerplate | A restated `package.json` script, a stack statement that `package.json` and config files already show, a hand-drawn directory tree, generic advice with no project content |

A statement is protected when it states an obligation (must, never, always, only, do not) about something that can do harm (secrets, deploy, production, merge, push, publish, approval, deletion, security, privacy, payments, and similar), or sits under a heading such as Safety, Security, Invariants or Guardrails. Protected statements are still reported, but the proposal is "keep it; consolidate only with the owner's approval", and they never count toward the bytes that could go. The audit writes `audit.json` and `audit.md` and changes no instruction file.

Measured:

- Fixture ([`test/fixtures/context-audit`](../../test/fixtures/context-audit/)) with seeded problems: all 12 found at their lines (3 stale references, 2 contradictions, 3 duplicates of which 1 protected, 4 boilerplate), 348 bytes proposed out of 1,165 loaded in every session.
- This repository: no CLAUDE.md or AGENTS.md; 986 tokens of skill descriptions in every session and about 11,000 tokens of skill bodies when used; 1 finding (a near-duplicate sentence between two skills); no stale reference or contradiction.

## Full versus scoped context

```bash
node bin/r8stack.ts context-compare --tasks examples/context/pinned-tasks.json [--out .r8stack/context-compare] [--json]
```

Code: [`src/context-compare.ts`](../../src/context-compare.ts). A pinned tasks file (`r8stack-context-tasks/v1`) names what a maximal harness loads up front (`full.files`) and, per task, a context request and the facts the task needs, each as a pattern with the reason. For each task it measures both contexts: bytes and approximate tokens, which needed facts are missing, and the shared prefix (bytes identical across all tasks, which a prompt cache keyed on the start of the prompt can reuse). Exit code 0 when the scoped context misses nothing the full one has, 1 otherwise.

Measured on [three pinned tasks](../../examples/context/pinned-tasks.json) of this repository (the decision index, a CSV export from the intent example, the community challenge docs), 2026-12-10:

| | Full | Scoped |
| --- | --- | --- |
| Bytes per task | 336,701 (about 84,000 tokens) | 2,147 to 3,461 (about 540 to 870 tokens) |
| Needed facts missing, of 13 | 0 | 1 |
| Same for every task | all of it | 420 bytes, the mandatory authorization rule |

The one omission is real: the CSV task needs to know that a new test file adds a heading to `test/reporter.mjs`. The bundle lists the memory note that says so with its one-line description and link, but the detail is in the note's body, so an agent sees it only if it opens the note. That is the cost of loading memory progressively, and the reason the person editing the draft decides what goes in. Every mandatory constraint and every acceptance criterion was present in all scoped bundles.

Cache: the full context is one stable prefix, cacheable across tasks, but at about 84,000 tokens it is paid on every uncached turn; the scoped bundle shares only the mandatory core across tasks and the rest per task. Real cache hits and token use need agent runs.

The pinned tasks and their required facts were chosen for this measurement, not by the owner; they are a starting point to edit.

## Comparison with and without a bundle: not run

The ticket asks to compare a new agent session with and without the bundle on a real task. That needs two fresh agent runs, which are paid. The [agent adapters](agent-adapters.md) can run them, but only with explicit authorization (`--allow-paid-run`), and none has been given. Protocol for when it is:

1. Task: one real ticket with fixed acceptance criteria, and its bundle prepared and reviewed before either run.
2. Two runs with the same agent, model, budget and starting revision: one with the bundle prepended to the task, one with the task alone. Three runs per side if the budget allows.
3. Measure: input context size; omissions (decisions, rules or criteria the run should have respected and did not); questions asked; violated invariants; [drift](intent-drift.md) verdict; tokens and time.
4. A reviewer marks the outcomes before seeing which side is which.

## Evidence

`node --test test/context-audit.test.mjs` (10 tests): every seeded finding at its line with reason and proposal; protected statements never proposed for removal; where each file loads and the totals; the audit changes no file; this repository's audit is quiet; statement parsing; mandatory constraints open every bundle and survive a 600-byte budget, a missing one is a conflict; memory loads as description and link, private notes are left out; the pinned comparison above; the commands write their reports.

`node --test test/context-bundle.test.mjs` (6 tests): the real PER-385 bundle above; decision front matter is read back exactly as capture writes it; in a constructed workspace, a contradiction between two rules is surfaced, and private, instruction-like, superseded, candidate, expired and missing items are each left out with their reason, while criteria, approved decisions and stale visual evidence (flagged) are included and an email is removed; exclusion by the person and the byte budget (visual first, criteria never); path matching; the command writes the draft and the manifest.

## Limits

- Relevance is by theme tags, task id and paths. A relevant decision without matching tags is missed unless the person includes it.
- Instruction-like detection is a pattern list; it catches common injections, not every one. A person still reviews the draft.
- Approx tokens are bytes divided by four.

## Verdict

**Partial:** bundles from approved decisions, invariants, exceptions, criteria, visual evidence and code references, with links, conflicts, human selection, size and omissions, and without private data or instruction-like text; mandatory constraints always present; progressive loading from project memory; an advisory audit of agent instructions; full versus scoped context measured on pinned tasks for size, omissions and shared prefix. **Open:** task success and real token and cache use for a new agent session with and without the bundle (and before and after an instruction cleanup), which need authorization for paid agent runs.
