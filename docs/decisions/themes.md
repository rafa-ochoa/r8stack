# Decisions and guardrails by theme

Themes are curated by a person in the themes file. Reusable patterns are listed apart from project-specific constraints. Links point to the original notes.

## What the public repository may contain

Limits on names, sources and material in the public repository.

### Reusable patterns

- None yet

### Project-specific constraints

- 2026-12-06 · r8stack · [Pilot products stay named in the public repository](2026-12-06-pilot-products-stay-named-in-the-public-repository.md) (approved)
- 2026-12-06 · r8stack · [Repository docs do not cite video sources, and a check enforces it](2026-12-06-repository-docs-do-not-cite-video-sources-and-a-check-enforc.md) (approved)

### Recurring feedback and guardrails

- candidate `docs-package-manager-not-pnpm` (r8stack): Seen 1 time(s), score 6, proposed. Provenance: owner-correction:a2aa8bd1f8c1
- candidate `video-sources-in-docs` (r8stack): Seen 1 time(s), score 6, proposed. Provenance: owner-correction:d899d45cdfe8
- candidate `competitor-names-in-repo` (r8stack): Seen 1 time(s), score 4, proposed. Provenance: owner-correction:2f3a10357dfb

## Guardrails and their lifecycle

How checks are proposed, measured, enforced and retired.

### Reusable patterns

- 2026-12-06 · r8stack · [The invariant registry indexes enforceable-guardrails checks instead of enforcing policy](2026-12-06-the-invariant-registry-indexes-enforceable-guardrails-checks.md) (proposed)

### Project-specific constraints

- 2026-12-06 · r8stack · [Repository docs do not cite video sources, and a check enforces it](2026-12-06-repository-docs-do-not-cite-video-sources-and-a-check-enforc.md) (approved)

### Recurring feedback and guardrails

- rule `frontend.no-horizontal-overflow` (r8stack): No page scrolls sideways at a supported viewport; wide content scrolls inside its own container. (enforced, blocking) Provenance: docs/mobile-ux-standard.md, docs/evaluations/frontend-quality.md
- rule `frontend.no-positive-tabindex` (r8stack): No element sets a positive tabindex; focus follows the document order. (shadow, advisory) Provenance: PER-393
- candidate `evidence-not-revision-checked` (r8stack): Seen 2 time(s), score 12, proposed. Provenance: audit-finding:f3eb38ff5238, audit-finding:1f86594427cb

## Evidence and proof

What counts as evidence, and for which revision.

### Reusable patterns

- None yet

### Project-specific constraints

- 2026-12-06 · r8stack · [Pilot products stay named in the public repository](2026-12-06-pilot-products-stay-named-in-the-public-repository.md) (approved)

### Recurring feedback and guardrails

- candidate `claimed-proof-not-automated` (r8stack): Seen 2 time(s), score 8, proposed. Provenance: audit-finding:e5d73ad99071, audit-finding:3492facfe427
