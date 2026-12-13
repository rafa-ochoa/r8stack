# Revision-bound evidence schema

Tracking: PER-257. Status: implemented as a library, schema and `r8stack assess` input; not yet consumed by a skill.

An evidence receipt (`r8stack-evidence/v1`) records what a runner observed for one exact revision. The JSON Schema is [`schemas/evidence-v1.schema.json`](../../schemas/evidence-v1.schema.json); the rules a schema cannot express live in [`src/evidence.ts`](../../src/evidence.ts).

## Fields

| Field | Meaning |
| --- | --- |
| `format` | Always `r8stack-evidence/v1`. A breaking change gets a new version. |
| `source` | `runner` when a tool executed the commands; `agent-reported` when an agent wrote the receipt. Only `runner` receipts can pass. |
| `producer` | Name and version of the tool that wrote the receipt. |
| `revision`, `dirty`, `dirty_paths` | The exact 40-character commit and whether the tree had uncommitted changes. |
| `created_at`, `environment` | When and where (platform, arch, Node version, CI or local) the receipt was produced. |
| `checks[]` | One entry per command: `id`, argv `command`, `status`, `exit_code`, `signal`, timestamps, `duration_ms`, `reason`, and `artifacts` with SHA-256 and size. |
| `criteria[]` | Optional acceptance-to-evidence matrix: stable `id`, `expected` behaviour, `verifiers` (check IDs, or `smoke:<id>` for deployment smoke checks), `artifacts` recorded by those checks, `status` and `reason`. |
| `deployment` | Optional deployment receipt: approved and deployed revision, environment, provider, deployment ID, status, observation time and smoke checks. |

Check statuses: `passed`, `failed`, `timed-out`, `error` (could not start), `skipped`, `inconclusive`. Every status except `passed` and `failed` must carry a `reason`. A `passed` check must have exit code 0 and a `failed` check a non-zero exit code.

Deployment statuses: `pending`, `succeeded`, `failed`, `skipped`, `inconclusive`. A `succeeded` deployment must record its provider deployment ID and deployed revision, and that revision must equal the approved revision.

Criterion statuses: `passed`, `failed`, `skipped`, `inconclusive`. Every status except `passed` must carry a `reason`.

Receipts must not contain secrets or personal data. A receipt with a secret-like value or an email address is invalid (SSH remotes such as `git@host` and no-reply addresses are allowed).

## Acceptance-to-evidence matrix

Each criterion says which checks in the same receipt prove it. The validator treats these as **mismatched mappings** and marks the receipt `invalid`:

- a verifier that is not a check (or smoke check) in the receipt;
- an artifact that none of the criterion's verifiers recorded;
- a criterion that claims `passed` while a verifier was skipped, inconclusive, failed, timed out or errored;
- a duplicate or unstable ID (IDs start with a letter and use letters, digits, `.`, `_`, `-`, for example `PER-257.AC1`).

A criterion may report *less* than its verifiers observed, with a reason: for example `inconclusive` when the test passed but does not exercise the behaviour. It can never report more.

`r8stack assess --require-criterion <id>` (or `requiredCriteria`) lists criteria that must have proof. A required criterion that is absent, a stale receipt, or a `skipped`/`inconclusive` criterion makes the verdict `incomplete`; a `failed` criterion makes it `failed`. A verified (`passed`) verdict needs every required criterion proven on a current receipt.

A worked example is [`examples/evidence/receipt-with-criteria.json`](../../examples/evidence/receipt-with-criteria.json).

`node bin/r8stack.ts assess --receipt examples/evidence/receipt-with-criteria.json` on this repository reports it as `stale`, because the example is bound to a made-up revision; the test suite assesses it against its own revision and gets `passed`.

## How a receipt is assessed

`assessEvidence(receipt, { currentRevision, currentDirty, maxAgeMs, requiredChecks, artifactRoot })` returns a **state** and a **verdict**.

| Situation | State | Verdict |
| --- | --- | --- |
| No receipt | `missing` | `incomplete` |
| Malformed, secret-like value, artifact hash mismatch | `invalid` | `incomplete` |
| Receipt revision ≠ current revision, current tree dirty, or older than `maxAgeMs` | `stale` | never `passed` |
| Any `failed`, `timed-out` or `error` check | — | `failed` |
| Any `failed` criterion | — | `failed` |
| Any `skipped`/`inconclusive` check or criterion, a missing required check or criterion, a dirty-tree receipt, or `agent-reported` source | — | `incomplete` |
| Otherwise | `current` | `passed` |

A `passed` verdict means the recorded commands exited successfully for this revision. It is evidence for review, not permission to merge or deploy.

When a receipt has a deployment, the assessment adds a separate `deployment` result, so a deployment can never turn a failing or incomplete check verdict into a pass:

| Deployment situation | Deployment verdict |
| --- | --- |
| Deployed revision differs from approved revision | receipt `invalid` |
| `failed`, or any smoke check failed, timed out or errored | `failed` |
| `pending`, `skipped` or `inconclusive`; no smoke checks; an unresolved smoke check; or approved revision ≠ current revision | `incomplete` |
| `succeeded`, approved = deployed = current revision, every smoke check passed | `passed` |

## Evidence

Reproduce with `node --test test/evidence.test.mjs` (or `pnpm test` for the whole suite). It covers: current pass, missing, stale revision, dirty current tree, expired age, dirty-tree receipt, agent-reported source, failed and timed-out checks, skipped and missing required checks, structural lies (pass with non-zero exit, unexplained skip, short SHA), secret detection, artifact tampering and path escape, and deployment revision mismatch. The matrix and deployment tests add: all-pass matrix, required criterion absent, stale proof for a required criterion, failed vs skipped vs inconclusive criteria, every mismatched mapping above, mappings to smoke checks and artifacts, every deployment state, deployment reported separately from the check verdict, personal-data rejection, and the example receipt. 23 tests pass on Node 22.

The tests were checked against a broken validator: with the "claims more than its verifiers" rule disabled, the mismatched-mapping test fails.

## Limitations

- Secret detection uses known token shapes and secret-looking assignments; it cannot recognise every credential.
- Personal-data detection only recognises email addresses. Names, phone numbers or customer IDs in free text are not detected; producers must keep them out.
- Criteria are written by whoever produces the receipt. The validator proves that a criterion is backed by checks that ran and did not overclaim; it cannot prove that a check actually exercises the behaviour described in `expected`. That still needs review (and regression proof, PER-259).
- A receipt more than a minute in the future is stale, with or without a maximum age, so clock skew between machines is tolerated up to a minute. `contract check` and feasibility proofs use the same minute.
- The schema does not sign receipts. Anyone who can write the file can forge a `runner` receipt; trust comes from where the receipt was produced (local runner or CI), not from its content. Signing is out of scope until a distribution channel needs it.
- No skill reads receipts yet; `verified-delivery` still describes evidence in prose. The runner (PER-258) does not yet write `criteria` or `deployment`; they are added by whoever has the mapping or the deployment observation.
- The deployment receipt is validated with fixtures only. No real deployment was observed, by design: nothing here deploys.

## Verdict

**Pass** against the ticket and the strategy's P0 evidence-engine item ("versioned evidence schema: revision, dirty-tree state, command, environment, exit status, timestamps, artifact hashes and explicit skipped/inconclusive states"):

- Versioned schema with revision, dirty tree, command, environment, exit status, timestamps, artifact hashes and explicit skipped/inconclusive states; stale and missing evidence is rejected; agent-authored receipts never count as independently observed.
- Deployment receipts record approved and deployed revision, environment, provider deployment ID, smoke/health results and timestamps; mismatched revisions are rejected; pending, failed, skipped and inconclusive are distinguished; secrets and email addresses are rejected.
- The acceptance-to-evidence matrix has stable criterion IDs, expected behaviour, verifiers, artifact references and pass/fail/skipped/inconclusive; missing or stale required proof blocks a verified verdict; incomplete and mismatched mappings are tested.

**Go** for PER-258 to produce these receipts from real command execution and for PER-263 to show criteria and deployment state in the summary. Consistent with the strategy, this is local, advisory evidence: it never approves a merge or deploy.
