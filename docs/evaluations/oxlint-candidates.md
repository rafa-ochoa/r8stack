# Oxlint rules as anti-slop guardrail candidates

Tracking: PER-397. Status: evaluated in shadow mode, advisory, nothing blocks.

Generated code repeats a few objectively detectable defects: `any` used to get past the type checker, a type error silenced without a reason, a lint disable that names no rule, code left unused after an edit, and assertions that do not change a type. A linter finds these in milliseconds and with no model tokens. This evaluation asks which Oxlint rules can carry them, measured the same way as every other candidate: [shadow mode](shadow-mode.md) over labeled fixtures, then this repository's own code.

## Upstream checked

A public Oxlint preset published under Apache-2.0 (version 0.2.0, last commit 2026-11-23, Oxlint `^1.94.0`) was read in full before choosing rules. It extends a community preset, turns every enabled rule into an error, keeps Oxlint's category defaults off, bans `@ts-ignore`, requires a description on `@ts-expect-error`, and enables the type-aware `no-unsafe-*` family. An MIT-licensed set of custom Oxlint plugin rules with a similar aim was also read; its own README now points to that preset, which adopted most of its rules. Neither is vendored here: r8stack only references Oxlint rule names, which belong to Oxlint (MIT).

Versions measured: Oxlint 1.97.0, type-aware backend 7.1.0-rc.3 (a release candidate).

## What r8stack already has

r8stack has no ESLint, no `tsc` step and no AST checker of its own. Its TypeScript runs through Node's type stripping, so no type is ever checked. The closest existing checks are the pattern-based [guardrail pilot](repository-audit.md#guardrail-pilot-on-fixtures) (import boundaries, effect cleanup, a deprecated call with a shrinking baseline) and the dependency-free checkers in `examples/guardrails/checks/`. `r8stack init` already proposes a product's own `lint` and `typecheck` scripts as checks. Nothing here overlaps with the rules below, and no existing test was removed or weakened.

## Candidates

Each candidate is a registry entry in [`examples/guardrails/invariants.json`](../../examples/guardrails/invariants.json) with `status: shadow`, `severity: advisory` and no promotion gate. The verifier is [`examples/guardrails/checks/oxlint-rule.mjs`](../../examples/guardrails/checks/oxlint-rule.mjs): it runs one rule, with a config of its own that turns every other rule and category off, and returns exit 0 (clean), 1 (violation) or 3 (Oxlint missing or unusable, which shadow mode counts as a verifier error).

| Candidate | Oxlint rule | Defect | Needs types |
| --- | --- | --- | --- |
| `code.no-explicit-any` | `typescript/no-explicit-any` | unsafe `any` | no |
| `code.ts-suppression-needs-reason` | `typescript/ban-ts-comment` (`@ts-expect-error` allowed with a description) | unjustified suppression | no |
| `code.no-blanket-lint-disable` | `unicorn/no-abusive-eslint-disable` | unjustified suppression | no |
| `code.no-unused-declarations` | `eslint/no-unused-vars` (`ignoreRestSiblings`) | redundant code | no |
| `code.no-unnecessary-type-assertion` | `typescript/no-unnecessary-type-assertion` | redundant code | yes |

Every candidate has three violating and three clean fixtures in `examples/guardrails/fixtures/oxlint/`. The clean ones are the near misses a careless check gets wrong: `any` in a comment or a string literal, a reasoned `@ts-expect-error`, prose that mentions a directive, a named-rule disable, an unused callback position, `as const`, and an assertion from `unknown`.

## Measured on 2026-12-10

Shadow runs, Linux, Node 22.23:

| Candidate | TP | FP | FN | TN | Runtime (6 or 7 files) | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| `code.no-explicit-any` | 3 | 0 | 0 | 3 | 509 ms | `needs-approved-thresholds` |
| `code.ts-suppression-needs-reason` | 3 | 0 | 0 | 3 | 486 ms | `needs-approved-thresholds` |
| `code.no-blanket-lint-disable` | 3 | 0 | 0 | 3 | 499 ms | `needs-approved-thresholds` |
| `code.no-unused-declarations` v1 | 3 | **1** | 0 | 3 | 593 ms | `needs-approved-thresholds` |
| `code.no-unused-declarations` v2 | 3 | 0 | 0 | 4 | 583 ms | `needs-approved-thresholds` |
| `code.no-unnecessary-type-assertion` | 3 | 0 | 0 | 3 | 916 ms | `needs-approved-thresholds` |

About 80 ms per fixture is process start; the rules themselves are faster. Model tokens: 0 for every check.

**This repository's code** (`src`, `bin`, `scripts`, tests and checkers, about 15,600 lines), the four syntactic rules together: **62 ms**, 154 findings.

- `no-unused-vars` v1: one finding, and it was a false positive: `src/frontend-design.ts` drops a field with `({ seen, ...violation }) => violation`. It became the fourth clean fixture, and version 2 of the rule sets `ignoreRestSiblings`, which removes it. This is the loop shadow mode exists for: a false positive on real code found before anything blocked.
- `no-explicit-any`: 153 findings in 31 files. A sample of 12, read by hand: 11 were actionable (`any` on parsed JSON in validators, `catch (error: any)`, `Record<string, any>`), where `unknown` plus narrowing gives the same behavior with a checked boundary. 1 was defensible: a Playwright `page` typed `any` because Playwright is an optional dependency with no types installed. So the rule is precise, but this repository is far from passing it, and it could only ever block new code.
- `ban-ts-comment` and `no-abusive-eslint-disable`: no findings; r8stack has no suppressions today.

The type-aware rule was not run on this repository: there is no `tsconfig.json`, and without type information the type-aware rules have nothing reliable to check. Running the whole upstream preset on this repository produced 5,195 findings, most of them type-aware `no-unsafe-*` reports that follow from the existing `any` values. That is the "blanket migration" the ticket rules out.

## Unsupported or left out

- **Custom JS plugin rules** (the plugin rule set's `no-unknown-parameters`, `no-widen-then-assert`, readable-spacing and similar) need Oxlint's JavaScript plugin support and a vendored copy, and several encode one team's taste (spacing, banning `typeof`, banning module mocks). Not candidates; at most a product could pick one later through the same shadow loop.
- **Type-aware rules in general** need a `tsconfig.json`, the type-aware backend (a release candidate) and, in a sandbox, `OXLINT_TSGOLINT_PATH` pointing at it. Measured only on fixtures.
- **Style rules in the preset** (`curly`, `array-type`, `no-console`, `numeric-separators-style`) are not defects; not candidates.
- **Unused disable directives** are reported by Oxlint's `--report-unused-disable-directives` flag, not by a rule, so the per-rule checker cannot measure them.

## Running it

Oxlint is not a dependency of r8stack. Where it is installed (`pnpm add -D oxlint`, or `R8STACK_OXLINT=/path/to/oxlint`):

```bash
node bin/r8stack.ts shadow --registry examples/guardrails/invariants.json --rule code.no-explicit-any
R8STACK_OXLINT_TYPE_AWARE=1 node bin/r8stack.ts shadow --registry examples/guardrails/invariants.json --rule code.no-unnecessary-type-assertion
```

`node --test test/oxlint-candidates.test.mjs` (5 tests): the five entries are advisory shadow rules with enough fixtures and a valid registry; without Oxlint the checker exits 3 and the rule stays in shadow; the checker rejects missing arguments; with Oxlint installed, every syntactic candidate gets 3 of 3 violations and no false positive; and version 1 of the unused-code rule flags the rest-sibling fixture while version 2 does not. The last two are skipped where Oxlint is not installed, which includes this repository's CI; the numbers above come from a local run with Oxlint installed.

## Recommendation

- Adopt nothing as blocking. For a product that already lints, the three suppression and unused-code rules are cheap and precise on fixtures and on real code; `no-explicit-any` is precise but needs a "new code only" scope (a baseline that only shrinks) before it could block anything.
- Before any of them blocks a product's CI, the owner records thresholds, a rollback and the approval in the registry's promotion gate, after a shadow run on that product's own history (Mempo first).
- r8stack itself: no change to its CI. Replacing its validator `any` values with `unknown` is a separate cleanup, not part of this ticket.
