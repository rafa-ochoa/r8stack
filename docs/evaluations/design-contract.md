# Design contract and component provenance

Tracking: PER-349. Status: implemented in the frontend checks and a new `r8stack provenance` command; proven on seeded fixtures; not yet piloted on a product.

## Scope and existing work

This extends what already exists instead of adding a parallel audit. Nothing here depends on a local, unversioned design skill: every rule lives in this repository and runs from the CLI.

| Already covered | Where |
| --- | --- |
| Reduced motion, keyboard reachability, focus indicator, layout shift, overflow, runtime errors, axe (when installed) | [Frontend checks](frontend-quality.md) (PER-261) |
| Touch targets, text size, viewport meta, nested cards and gradients as manual items | [Mobile UX standard](../mobile-ux-standard.md) (PER-271) |
| Motion with motion allowed: frame cost, shift while animating, layout-property animation | [Motion quality gate](motion-quality.md) (PER-356) |
| Where these results would be shown across runs | [Dashboard design](dashboard.md) (PER-327), deferred |

New in this change: a declared token contract, composition signals, a provenance manifest for outside components, and a readable report with severity and next actions.

## Design tokens: deterministic when the project declares them

A frontend config can carry a `design` section ([example](../../examples/design/frontend-design.json)):

```json
"design": {
  "tokens": { "colors": ["#1b1b1f", "#fbfaf7"], "radii": [8, "50%"], "spacing": [8, 16, 24], "font_sizes": [16, 24] },
  "exceptions": [{ "selector": ".badge-brand", "properties": ["background-color"], "reason": "Partner badge uses the partner's brand color by contract." }],
  "composition": true
}
```

- The tokens are copied from the project's `DESIGN.md` or token file. r8stack does not parse `DESIGN.md`; the config is the machine-readable copy, reviewed with it.
- For every visible element, computed text color (where the element has its own text), background color, border color, corner radii, padding, flex or grid gaps and font size are compared with the declared values. An off-token value is a **deterministic** `design-token` finding: it is measured against a contract the project wrote, not against taste. Findings name the value, how many elements use it and one example selector.
- **Exceptions** need a selector and a written reason (at least ten characters), optionally limited to some properties. The report counts how many elements an exception covered, so exceptions stay visible.
- Margins are not checked: browsers compute centering margins as pixel values, which would produce noise.

## Composition: signals for a person

With `composition: true`, two **heuristic** findings are reported. They never fail the verdict:

| Rule | Signal |
| --- | --- |
| `nested-cards` | A card-like box (radius plus shadow or full border) inside another card-like box |
| `decorative-gradient` | A gradient background, which needs a reason to stay |

Whether a hero, a card grid or a gradient adds value, and whether the page keeps the product's identity and approved flows, is a human decision. The checks only point at where to look.

## Component provenance

`r8stack provenance --manifest <provenance.json> [--package package.json]` validates a manifest of outside UI code ([example](../../examples/design/provenance.json)). It reads local files only; it never fetches a registry, installs or buys anything.

| Rule | Fails when |
| --- | --- |
| `provenance:license` | License missing or not in `allowed_licenses` (default MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC) |
| `provenance:version` | No pinned version or commit |
| `provenance:attribution` | Attribution requirement not stated, or required without a recorded location |
| `provenance:justification` | No functional reason (what it does that the existing component base does not) or no visual reason (how it is adapted to the product's tokens) |
| `provenance:paid` | A paid component without a recorded owner approval |
| `provenance:files` | Copied code without the files it lives in |
| `provenance:maintenance` | No `maintenance.checked_at` date (fails); a check older than `max_review_age_days` (review) |
| `provenance:undeclared` | A dependency matching `watch` (for example `@radix-ui/*`) is installed without an entry |
| `provenance:reference-has-code` | An entry marked as inspiration only lists files |

Entries of kind `reference` record inspiration with no code; they need only a source. Libraries seen in talks or lists are references to evaluate, never approved dependencies.

## Readable report

`r8stack frontend` now writes `frontend-report.md` next to `frontend-report.json`: blocking and review findings in separate tables with severity, page and viewport, evidence, the next action for the rule, and a link to the screenshot; then every check that was not measured and why. The JSON stays the source of truth.

## Manual review that stays manual

Copy review (who benefits, what happens, why it matters; no invented claims), the purpose of each motion, identity, and subjective approval stay with a person. A delivery that touches UI records: revision, changed surfaces, before and after screenshots at a mobile and a desktop width, keyboard and reduced-motion results, accessibility and layout-stability results, a performance comparison, the copy review and the provenance report. Where a check does not apply, the record says why. A screenshot alone never proves design quality.

## Evidence

Fixtures: [`design-ok.html`](../../test/fixtures/frontend/design-ok.html) (only tokens plus one excepted partner badge) and [`design-generic.html`](../../test/fixtures/frontend/design-generic.html) (gradient hero, nested cards, 12 px radius, 13 px padding, an undeclared surface color).

- **Before:** with the existing checks only, both fixtures produce no findings on desktop or mobile. Nothing caught the generic template.
- **After:** `node --test test/frontend-check.test.mjs` proves the generic fixture fails with exactly three off-token values (background color, radius, padding) and two review signals (gradient hero, nested card), the on-token fixture passes, the exception is counted, and removing the exception makes the partner color fail.
- `node --test test/provenance.test.mjs` (5 tests) proves the example manifest passes and each gap above is reported with the right severity, including an undeclared watched dependency.
- The markdown report is checked for severity, evidence, next action, artifact link and the not-measured list.

## Limitations

- Tokens are compared by computed value. Two tokens with the same value cannot be told apart, and a correct value set by hand instead of through the token passes.
- Contrast is only measured through axe when the project installs it; WCAG 2.2 AA is otherwise a manual item.
- Composition heuristics are coarse; they find nested boxes and gradients, not "generic" design.
- Provenance is self-declared. The validator checks that the record is complete and consistent with `package.json`; it does not verify a license against the source.
- Not piloted on a product yet. The per-product tickets (Mempo, Alineo, Flama) are where the token copies and before/after screenshots belong.

## Verdict

**Pass** for a deterministic token contract with justified exceptions, composition signals for human review, a provenance validator that never installs or buys, and a readable report, each proven on seeded fixtures with a recorded before and after. **Open:** a pilot on a real product screen with its own tokens.
