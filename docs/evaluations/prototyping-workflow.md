# Interactive design prototyping workflow

Tracking: PER-355. Status: workflow defined, decision record validated by `r8stack prototype`, example prototype checked on every variant and state.

## Scope and existing work

Nothing new is needed to test a prototype: it is a local page, so the [frontend checks](frontend-quality.md), the [design contract](design-contract.md), the [motion gate](motion-quality.md) and statecharts already apply. This change adds the parts that were missing: a decision record with at most three variants and a recorded approval, a pattern for state controls, and an example. Comparing the approved prototype with the shipped screen is [prototype fidelity](prototype-fidelity.md) (PER-357).

## The workflow

1. **Question and references.** Write the one question the prototype answers and the references the variants respond to (the current screen, a guideline, a user observation), each with what was taken from it.
2. **Up to three variants.** Each has a one-line summary and a hypothesis: what it bets on. More than three is rejected; it usually means the question is too wide.
3. **Isolation.** Prototypes live in their own folder (for example `prototypes/<feature>/`), use synthetic fixture data, reuse the product's tokens and components, and are never imported by production code or deployed. The checks block requests to anything but the local page, so a prototype cannot reach a production service.
4. **State controls.** Every state the screen can be in (for example empty, loading, loaded, error) is reachable from the URL (`?variant=b&state=error`) and from a review panel. `controls=0` hides the panel for checks and screenshots. The URL is the shareable link to a variant in a state.
5. **Validate before review.** Run `r8stack frontend` on each variant and state at a small mobile width (320 px) and a desktop width, with the product's design tokens, a zero layout-shift budget where the product requires it, and the motion gate on states that animate. Add a statechart for interactions such as opening a sheet.
6. **Approval by a person.** The reviewer picks a variant and the record gets `approved_by`, `approved_at` and the reason. `r8stack prototype --record prototype.json` exits 0 only for a valid record with an approved variant, 2 while the decision is still proposed or rejected, and 3 for an invalid record.
7. **Production.** Only the approved variant is implemented, then compared with the prototype by `r8stack fidelity` (PER-357). Prototype folders are removed or archived once the screen ships.

## Decision record

```json
{
  "version": 1,
  "feature": "trip-stops",
  "question": "Should the stops list or the start action come first on the trip screen?",
  "references": [{ "kind": "product", "note": "Current trip screen: the start action is easy to miss." }],
  "variants": [
    { "id": "a", "summary": "List first, one primary action under it", "hypothesis": "People check the stops before starting." }
  ],
  "states": ["empty", "loading", "loaded", "error"],
  "decision": { "status": "approved", "variant": "a", "approved_by": "…", "approved_at": "2026-12-06", "reason": "…" }
}
```

## Example

[`examples/prototypes/trip-stops/`](../../examples/prototypes/trip-stops/index.html) has three variants (list first, action first, timeline), four states and a review panel built from native radio buttons, with its [decision record](../../examples/prototypes/trip-stops/prototype.json). The decision in the example is illustrative, not a real approval.

## Evidence

`node --test test/prototype.test.mjs` (4 tests):

- the example record is valid; four variants, a variant without a hypothesis, no references, an approval without an approver and an approval of an unknown variant are rejected; a proposed decision approves nothing;
- all three variants in the loaded state, and variant A empty, loading and error, plus the page with the review panel visible, pass the frontend checks at 320 px and 1280 px with the design tokens, composition signals and a zero shift budget. The motion gate on the loading state reports the pulsing skeleton as a review signal when motion is allowed; under reduced motion the pulse stops, so there is no reduced-motion finding.

Running the checks on the example exposed two false positives in r8stack itself, now fixed and covered by a new fixture ([`radio-group.html`](../../test/fixtures/frontend/radio-group.html)):

- **Radio groups:** Tab enters a named radio group once and arrow keys move inside it, but `keyboard-reachability` counted every radio as a separate stop and failed the page ("2 of 4 focusable controls were not reached by Tab" before; no finding after).
- **Labelled controls:** a native radio is 13 px, but its wrapping label is the tap target. `touch-target-size` now measures the label box when the label is larger; an unlabelled small radio is still flagged.

The prototype's own first draft also failed the design contract (the browser's default legend padding, and the radios' circular radius, which is now declared as a `50%` token).

## Limitations

- The record is a file. It shows who approved and when, but it is not signed; anyone with write access could edit it.
- There is no side-by-side review screen; reviewers switch variants with the panel or the URL.
- The example is not a product screen, and native platform surfaces such as lock-screen live activities cannot be prototyped or checked in a browser.
- Performance is checked through frame cost and Lighthouse (when installed); a prototype's performance says little about the shipped screen.

## Verdict

**Pass** for a reference-driven workflow with at most three variants, URL and panel state controls, isolation rules, checks on every variant and state, and production gated on a recorded human approval. **Open:** use it on a real product question.
