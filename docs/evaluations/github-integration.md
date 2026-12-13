# Packaging the CLI and opt-in GitHub Actions integration

Tracking: PER-262. Status: CLI installable with pnpm from a local package or a git reference; composite action steps run end to end locally; risk-based human review triggers and opt-in post-deployment smoke checks implemented and tested locally; not yet run on GitHub; nothing published to a registry.

## Install

The source is TypeScript run by Node's built-in type stripping. Node refuses to strip types inside `node_modules`, so the package ships JavaScript: `pnpm build` (`scripts/build.mjs`) emits `dist/` with Node's own `module.stripTypeScriptTypes`, so there is no build dependency. `package.json` points the `r8stack` binary at `dist/bin/r8stack.js`, and `prepare` runs the build, so a git install builds itself.

Inside a repository with an `r8stack.verify.json`:

```bash
pnpm add -D github:rafa-ochoa/r8stack#<reviewed-sha>
pnpm exec r8stack verify && pnpm exec r8stack summary
```

From a clone, without installing: `node bin/r8stack.ts verify` (Node 22.18 or later).

`package.json` stays `"private": true`, so `pnpm publish` refuses. Publishing to a registry is a separate owner decision; installing from git or a packed tarball does not need it.

## GitHub Actions

[`action.yml`](../../action.yml) is a composite action. GitHub downloads action files outside `node_modules`, so the TypeScript entry point runs directly. It:

1. checks for Node.js 22.18 or later;
2. on pull requests, reads `r8stack.verify.json` **from the base branch** (`config-source: base`, the default), so a pull request cannot add commands to the allowlist it is verified with;
3. runs the allowlisted checks for the checked-out revision, writes the [receipt](verification-receipt.md) to the job summary, and uploads logs and the receipt as the `r8stack-evidence` artifact (14-day retention);
4. is **advisory**: `fail-on: never` by default. `failed` or `incomplete` make the job fail, which is still only a check result; merging stays a human decision.

[`examples/github-actions/r8stack-verify.yml`](../../examples/github-actions/r8stack-verify.yml) shows the opt-in workflow:

- `on: pull_request` only, never `pull_request_target` or `workflow_run`, so fork PRs get a read-only token and no secrets;
- `permissions: contents: read` and nothing else; the receipt goes to the job summary, so no `pull-requests: write` is needed;
- `persist-credentials: false` on checkout;
- checks out `github.event.pull_request.head.sha`, so the receipt's revision is the PR head a reviewer sees, not GitHub's temporary merge commit;
- every action pinned to a full commit SHA (checkout v4.2.2, setup-node v4.1.0, upload-artifact v4.6.2, verified with `git ls-remote`), and the r8stack action itself pinned to a reviewed revision.

## Human review triggers by risk

`r8stack review --base <ref>` and the action (when the base branch has an `r8stack.review.json`) classify every changed file of a change into risk categories and say who has to review which files. [`examples/review/r8stack.review.json`](../../examples/review/r8stack.review.json) is a starting point.

- **Categories:** the config must define `auth`, `privacy`, `security`, `migrations`, `concurrency` and `architecture`; validation fails if one is missing. A file triggers a category by path glob or by a pattern in its added lines (for example `DROP TABLE` or `getSession()`). Content patterns skip `low_risk` files, so documentation that mentions `DROP TABLE` does not trigger `migrations`; path globs always apply.
- **Unknown risk escalates.** A changed file that matches no category and no `low_risk` glob becomes `unknown` and goes to `unknown_owner`. There is no silent default to low risk.
- **Targeted diff review:** each triggered category lists only its own files, so the owner reads those diffs instead of the whole change.
- **Risk owner and explicit acceptance:** every category names a person as owner; an agent identity (from `agents`, or any `[bot]` login) is rejected as owner. A recorded acceptance ([example](../../examples/review/acceptance.json)) counts only when it is for the reviewed revision, comes from that category's owner, gives a reason and a time, and was not made by an agent or by anyone who authored or committed the change. Rejected acceptances stay visible with the reason. **An agent cannot approve its own exception.**
- **Trusted from the base branch.** Like the allowlist, the action reads the review config from the base branch; a pull request that edits or empties `r8stack.review.json` is itself flagged for `security` review and cannot switch off the triggers it causes.
- **Advisory.** Triggers never fail the job and never approve anything. Every report ends with: merging still needs human approval. In CI the acceptance is the owner's approving review on GitHub (for example through CODEOWNERS and branch protection); the acceptance file is for local and recorded use, because text in a pull request cannot prove who wrote it.

## Post-deployment smoke checks and revision matching

`r8stack smoke --config <smoke.json> [--approved <sha>]` is opt-in and run by a person or a workflow after a deployment someone already approved ([example](../../examples/deployment/smoke.json)).

- It reads the revision the deployment reports (plain text or a JSON field) and compares it with the approved revision (default: `HEAD`). A different revision **fails**; an unreadable one is **inconclusive**, never a pass.
- It sends plain `GET` requests only. The config rejects headers, methods, bodies, credentials in URLs and plain `http` to anything but localhost, so it cannot carry a secret or change state.
- It writes a `deployment` receipt in the [r8stack-evidence/v1](evidence-schema.md) format, validated before it is written, with each response saved as a hashed artifact (secret-like values redacted). `succeeded` requires a matching revision, every page passing and a recorded `deployment_id`.
- **No production mutation and no automatic remediation.** It never rolls back, redeploys or retries a deployment; the receipt says so and a person decides.

## Evaluated, not built

| Item | Verdict | Why |
| --- | --- | --- |
| Risk tiers and one-way/two-way decisions | **Go, already in place** | `verified-delivery`'s risk-and-release reference classifies by blast radius and reversibility and requires human approval for high risk. The review triggers above add the per-file routing; no second policy. |
| Human approval for every merge and deploy | **Go, enforced by design** | No command approves, merges or deploys; every report and receipt says merging needs a person. |
| Feature flags, isolated credentials, least privilege | **Go for the action, no-go for more** | The workflow already runs with `contents: read`, no secrets and no persisted credentials. Managing feature flags or deployment credentials belongs to each product's platform; r8stack only records evidence. Flags do not make destructive migrations reversible, so `migrations` always triggers review. |
| Rollback and tested backup restoration | **No-go to automate** | A restore proves something only in a disposable environment with real backups, which r8stack cannot reach or create safely. The review acceptance for `migrations` should cite a restore tested that way ([example](../../examples/review/acceptance.json)). |
| Release-triggered exploratory testing | **No-go for now** | The building blocks exist (seeded exploration and property checks from PER-261, regression proof from PER-259). The PER-261 pilot ran 52 seeded explorations (894 actions) on three products and confirmed one crash; reproduction was exact with the seed, and the heuristic findings needed a person to confirm. Running it after each release needs an isolated copy of the released environment per product, which none of the pilots has; until one does, run `r8stack frontend` against a preview by hand. Cost and false-positive rate should be recorded from those runs before automating. |

## Evidence

`node --test test/github-action.test.mjs` (7 tests) builds a fixture origin and pull-request branch and proves: the allowlist is read from the base branch and a PR-added command never runs; failures are advisory by default and fail the job only with `fail-on: failed`; a base branch without an allowlist stops with an explanation; inputs are validated; the example workflow is `pull_request`-only, read-only, uses no secrets, does not persist credentials, checks out the PR head and pins every action; the composite action pins its dependencies and uses no secrets. The seventh test runs the bash steps of `action.yml` itself, the way the runner does (input defaults and `runner.temp` expanded, `GITHUB_ACTION_PATH`, `GITHUB_BASE_REF` and `GITHUB_STEP_SUMMARY` set), in a pull-request checkout, and checks the job summary and the receipt for the PR head.

`node --test test/review-triggers.test.mjs` (13 tests) checks that the example config covers every required category, that configs without a category, owner or unknown owner fail, that agents cannot be owners, that each category triggers by path or added content and lists only its files, that unmatched files escalate as unknown, that acceptances count only from the owner for the current revision and never from an agent or the author, and, in a fixture repository with a bare origin, that the action reads the triggers from the base branch even when the pull request empties them, stays advisory, and that `r8stack review` exits 2 when a person must review.

`node --test test/deployment-smoke.test.mjs` (6 tests) runs a local HTTP server and checks: the config refuses headers, methods, credentials and remote plain http; only `GET` without credentials is sent; a matching revision with passing pages gives a valid `succeeded` receipt; a different revision fails and records what was observed; a failing page fails; an unreadable revision or a missing deployment id is inconclusive; a slow page times out.

`node --test test/build.test.mjs` (2 tests) builds `dist/` and runs it with type stripping turned off, and checks that the package exposes only the built entry point. Manually verified on 2026-12-05: `pnpm pack`, then `pnpm add -D` of the tarball in a fixture repository; `pnpm exec r8stack verify` ran from `node_modules` and passed. `action.yml` and both workflows parse as YAML.

## Limitations

- **Not run on GitHub.** Its bash steps run locally as the runner would, but GitHub's own expression evaluation, the `upload-artifact` step and a real pull-request event are only exercised by a run on GitHub, which needs a push. The first real run should be on a test pull request.
- **Git install not exercised.** `pnpm add github:…` runs `prepare` to build; it was verified with a packed tarball, not with a GitHub reference, because the branch is not pushed.
- **Untrusted PR code still runs.** With `pull_request`, fork code runs with a read-only token and no secrets, as in any CI. Base-branch allowlisting limits *which* commands run, not what the PR's tests do.
- **Large outputs** are capped at 5 MB per check by the runner.
- **Review triggers are pattern based.** A path or content pattern can miss a risky change that looks ordinary, or flag a harmless one. Unknown files escalate, but a file that matches a `low_risk` glob does not; keep that list short. The patterns in the example are a starting point, not a tested taxonomy.
- **Smoke checks are not run against a real deployment yet.** They are tested against a local server only; the first run should be on a preview deployment that exposes its commit SHA.

## Verdict

**Pass** for least privilege, isolated untrusted PRs, a fixture repository that installs and runs, advisory checks with visible failures and skips, and human merge approval. **Pass** for installing with pnpm (built JavaScript, no dependencies). **Pass** for risk-based human review triggers with risk owners, explicit acceptance that an agent or the author cannot give, and unknown risk escalated. **Pass** for opt-in post-deployment smoke checks with revision matching and no mutation. **Go** on the strategy's terms: evidence a person reviews, human approval for every merge and deploy, nothing published or deployed by r8stack. Publishing to a registry stays off (`private: true`) until the owner decides. **Pending, needs GitHub:** a first run on a real pull request and a `pnpm add github:…` install from the pushed branch.
