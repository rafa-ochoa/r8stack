# Prototype-to-production fidelity

Tracking: PER-357. Status: implemented as `r8stack fidelity`; proven on a faithful and a drifted implementation of the example prototype; not yet used on a product.

## Scope and existing work

| Need | Reused |
| --- | --- |
| Which prototype counts | The decision record from the [prototyping workflow](prototyping-workflow.md) (PER-355): only an approved variant is compared |
| States and interactions | The prototype's URL state controls; steps use the same click and key-press shape as statecharts |
| Accessibility, responsive layout, reduced motion, motion cost, design tokens | `r8stack frontend` on the implementation, with the [design contract](design-contract.md) and the [motion gate](motion-quality.md) |
| Evidence handling | Local pages only, screenshots as artifacts, a JSON report like the other commands |

What was missing was the comparison itself.

## How it works

`r8stack fidelity --config fidelity.json` ([example](../../examples/prototypes/trip-stops/fidelity.json)):

1. Reads the prototype record. If no variant is approved, the run is **skipped** (exit 2) with the decision status as the reason; nothing is compared against an unapproved design.
2. For each viewport and state, opens the prototype (`{variant}` and `{state}` filled into its URL) and the implementation in fresh browser contexts with reduced motion, runs the state's steps on both (`"@start"` means the `start` element's selector on each side), and takes a full-page screenshot of each.
3. Compares each named element. Elements can differ in markup: the config maps a prototype selector to an implementation selector, and can limit an element to the states where it exists.

| Rule | Fails when |
| --- | --- |
| `fidelity:missing` | The element is visible in the prototype but absent or hidden in the implementation |
| `fidelity:prototype-missing` | The selector finds nothing visible in the prototype (the config is wrong) |
| `fidelity:geometry` | x, y, width or height differ by more than `tolerance_px` (default 2) |
| `fidelity:style` | A listed computed style differs (default: color, background color, font size and weight, corner radius) |
| `fidelity:text` | With `compare_text: true`, the element's text differs |

4. A difference that matches a recorded deviation (element, property or `*`, optionally one viewport or state, and a reason of at least ten characters) is listed under `accepted` with its reason instead of failing. Exit 0 when nothing unaccepted remains, 1 otherwise.

## Evidence

The faithful implementation ([`trip-faithful.html`](../../test/fixtures/fidelity/trip-faithful.html)) renders the same screen as prototype variant A with different markup and class names. The drifted one ([`trip-drifted.html`](../../test/fixtures/fidelity/trip-drifted.html)) changes the title size, recolors and rounds the start button, drops the error state's retry button and uses different confirmation text.

`node --test test/fidelity.test.mjs` (4 tests):

- the faithful implementation passes all 32 comparisons (six elements across empty, loading, loaded, error and a "started" state reached by clicking start, at 320 px and 1280 px), with both screenshots per state;
- the drifted implementation fails on both viewports; once the title change is recorded as a deviation, exactly these remain: the missing retry button, the start button's color and radius, and in the started state its width and text;
- a proposed (unapproved) prototype is skipped, never passed.

## Limitations

- **Only named elements are compared.** Anything not listed can drift unnoticed; the screenshots are there for a person to catch it.
- **One change cascades.** A taller title moves every element below it, so one cause shows up as several `y` findings. Fix or record from the top down.
- No pixel diff. Comparing images reliably across fonts and anti-aliasing needs an image library, which r8stack avoids; geometry and computed styles carry the deterministic part.
- Animations are compared at rest (reduced motion). Motion fidelity is reviewed with the motion gate's start, middle and end frames.
- The prototype must stay runnable until the comparison is done; archiving it ends the check.

## Verdict

**Pass** for comparing the approved prototype with the implementation across viewports, states and interactions, with documented deviations and screenshots, gated on approval. **Open:** first use on a product screen.
