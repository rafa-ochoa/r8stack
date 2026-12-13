# Project verification contract

Tracking: PER-396. Status: implemented, local only.

Receipts say what ran on one commit. They do not say what a project must prove before a change is done: which capabilities, in which environments, by which evidence, how fresh. The contract is that list, per project, opt-in, versioned, and approved by a person. Checking a change against it gives PASS, BLOCKED or INCONCLUSIVE, and missing or stale proof is never a pass.

```bash
node bin/r8stack.ts contract init [--feature-map feature-map.json] [--requirements requirements/PER-123.json] [--dry-run]
node bin/r8stack.ts contract approve --by "<your name>"         # a person, from their own terminal
node bin/r8stack.ts contract check --base origin/main [--receipt <path>]... [--feasibility <report.json>]... [--registry <invariants.json>]
```

Code: [`src/contract.ts`](../../src/contract.ts). Example: [`examples/contract/`](../../examples/contract/README.md).

## What it adds, and what it reuses

| Need | Reused | Added |
| --- | --- | --- |
| What ran, on which commit, with which exit status | `r8stack-evidence/v1` receipts from `r8stack verify` | Nothing: proofs point at receipt checks, criteria and smoke checks |
| Which commands may run | `r8stack.verify.json` | The contract names check ids; a receipt that ran a different command for an id is `mismatched` |
| Rules that always hold | The invariant registry | `invariant:<id>` counts only when the rule is enforced and its command ran as a receipt check |
| Which files are risky | `r8stack.review.json` categories | `category_lanes` maps categories to low, medium, high lanes; `critical_paths` force high |
| Task acceptance criteria | The refinement record and the intent record | Capabilities carry their criterion ids |
| Platform behaviour before code | The feasibility gate | `feasibility:<capability>` proof, required for a critical capability with a candidate architecture. A PASS must name its revision and its `evaluated_at` date; it goes stale past the capability's `max_age_days` or when an `invalidate_on` path changes. When several reports disagree, the newest decides; if none is clearly newest, the proof is inconclusive |

## The contract

`r8stack-contract/v1` in `r8stack.contract.json`:

- `version`: an integer; every approved change publishes the next one.
- `checks`, `routes`, `journeys`: what `contract init` found (verify config or package.json scripts, Next.js `app/` and `pages/`, HTML files, frontend config pages, feature-map flows, refinement records).
- `capabilities`: id, criticality (`critical`, `standard`, `optional`), target environments (each `supported` or `unsupported` with a reason), acceptance criterion ids, candidate architecture, proofs (optionally per environment), provenance, and freshness: a maximum age and the paths whose change invalidates the proof. A ui capability carries experience criteria (primary action, feedback, accessibility, stable layout, and loading/error/empty states and recovery only when it waits on something), each tied to a proof; other surfaces may not.
- `risk.lanes`: required checks, rollback evidence and human approval per lane. High always needs human approval and rollback evidence; no lane may drop a test or security check.
- `compatibility`: other repositories that depend on this one, the proof that they still work, and how to recover.
- `exceptions`: scoped to a capability (and optionally one environment), approved by a person, expiring within 90 days. An excepted environment reads `excepted`, never `passed`.
- `approved`: who approved and the SHA-256 of the exact content.

## Checking a change

1. **Which contract governs.** The head contract counts only when its approval matches its content, was not recorded by an agent and, when the change edits the contract, not by an author of the change. Otherwise the base branch's contract is used and the change is BLOCKED. Check commands are compared with the base branch's `r8stack.verify.json` (read from git, not the working tree), so changing a check's command in the same change leaves that check `mismatched`. Within the good-faith limits below, an implementer cannot loosen the policy to pass its own change. Deleting the contract is blocked the same way. `human_approval: required` is reported but does not by itself change the outcome; a person still approves every merge.
2. **Lane.** From the review categories of the changed files and the critical paths. Required checks and rollback evidence must pass at the head revision.
3. **Capabilities.** Per environment: `passed`, `failed`, `stale`, `untested`, `inconclusive`, `mismatched`, `unsupported` or `excepted`. Agent-reported or dirty-tree receipts are `inconclusive`. A proof from an earlier commit still counts when none of the capability's `invalidate_on` paths changed since and it is younger than `max_age_days` (scoped invalidation): an unrelated change does not throw away good evidence.
4. **Gate.** A critical capability not proven in every supported environment is BLOCKED; a standard or optional one is INCONCLUSIVE. Unsupported environments are not untested.

The result is the same whatever agent runs it: the test runs `contract check` with no agent, under Claude Code's environment variables and under Codex's, and compares the output byte for byte. `contract approve` is the one place that looks at the environment: it refuses to run in an agent session.

## Compared with an upstream approach

A popular open-source skill pack generates a project-local verification skill: instructions to launch the app, check health, drive the changed feature, capture evidence and clean up, plus a feature map, and a maintenance skill that keeps them current. That is the right idea for how to drive an app; it stays instructions an agent follows. The contract is the other half: data a tool checks, independent of any agent, that decides when proof is missing or stale and who may change the rules. They fit together: the instructions produce receipts, the contract judges them.

## Limits

- `contract approve` refusing agent sessions is a speed bump, not security: someone can unset the variables. The real control is that an approval by a change's author does not count for a contract that change edits, and that the reviewed base contract governs otherwise. Approval is good faith, not authentication: `approved.by` is a name in JSON, and an agent that writes the file directly, under a person's name, is not detected. Commit authorship does not close that gap in a repository where agents commit under the owner's name. Real authentication would need signed approval commits checked against keys the owner lists; that is not built. Agent identities are refused by one check, `looksLikeAgent` (agent words, `DEFAULT_AGENTS` and the project's `agents`), wherever a person must approve, own or answer.
- Route discovery covers Next.js, plain HTML and the frontend config; other routers need routes added by hand.
- Lanes trust `r8stack.review.json`; without one, any change is at least medium.
- No project uses a contract yet; the example and the tests are the only runs.
