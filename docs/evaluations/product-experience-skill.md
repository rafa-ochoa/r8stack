# Product Experience Engineering skill

Tracking: PER-253. Status: **evaluated; no-go for an eighth skill.** Discovery only; no skill created or installed.

## Existing coverage

| Proposed area | Already covered by |
| --- | --- |
| Memorable first meaningful win, honest outcome | `judgment-led-delivery` (decide the smallest useful outcome; check the actual experience; report honestly) |
| Truthful processing status, no fake progress or delays | `judgment-led-delivery` quality bar; the CLI's own "progress shows only real state" rule (PER-258) |
| Recovery with preserved data, next-action clarity | `judgment-led-delivery` refine step; [mobile UX standard](../mobile-ux-standard.md) item 10 |
| Playwright validation, reduced motion, layout stability | [frontend checks](frontend-quality.md) |
| Accessibility and performance guardrails | frontend checks (axe when installed); Lighthouse not integrated |
| Activation, conversion and retention measurement | Not covered; product analytics, not engineering assurance |
| Trust and commitment audit (reversibility, pricing transparency, effort justification) | Partly `judgment-led-delivery`; not a dedicated checklist |

## Alternatives

1. **New `product-experience-engineering` skill.** Adds a trigger that overlaps `judgment-led-delivery` on most user-facing work, which risks routing conflicts, and pulls the catalog toward growth and monetization advice, away from the independent-verification thesis.
2. **Extend `judgment-led-delivery` with a reference** (for example `references/commitment-moments.md`) for trust and commitment points. Smallest change; must go through `skill-engineering` with fixed evaluations.
3. **Keep it outside the catalog** as a consulting checklist (Product Experience Audit), using the open frontend checks for the deterministic parts.

## Recommendation

**No-go** for an eighth skill. If the owner wants the capability, pursue option 2 later: write fixed evaluation cases for commitment moments (pricing step, irreversible action, long processing), run baseline/candidate through the adapters, and promote only with evidence. The consulting checklist (option 3) can be tested in pilots without touching the catalog. The proposed weights (25/20/15/10/10/10/10) remain hypotheses; no composite trust score and no assumed conversion uplift.

## Pilot candidates (when permitted)

Mempo story reveal and print preview, Flama shutter interaction, Alineo alignment confirmation, and r8stack's own first proven regression (already demonstrated: the PER-259 missed → caught proof).

## Verdict

**No-go** for a new skill; **deferred** option to extend `judgment-led-delivery` through `skill-engineering`. Separate implementation tickets only if the owner approves.
