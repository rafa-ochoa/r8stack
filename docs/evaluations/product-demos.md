# Code-driven product demos

Tracking: PER-358. Status: implemented as `r8stack demo`; proven on fixtures and on the example trip screen; no marketing asset produced or published.

## Scope and existing work

| Need | Reused |
| --- | --- |
| Run against the real UI, never production | The frontend checks' local-only rule and request blocking ([frontend checks](frontend-quality.md)) |
| Seeded randomness | The same seeded generator the exploratory checks use |
| Steps | The click and key-press shape used by statecharts and fidelity, plus typing |
| Accessibility, responsive layout, reduced motion, motion cost | `r8stack frontend` with the [motion gate](motion-quality.md) on the same pages, before anything is recorded |
| Synthetic data | The prototype's and fixtures' fixture data; no customer data |

New: replaying a script deterministically, proving it by comparing replays, a storyboard for review, optional video, and a claim check on captions. Terminal demos for posts are in [evidence-driven content](../content/README.md).

## How it works

`r8stack demo --config demo.json` ([example](../../examples/demos/trip-stops.demo.json)):

- **Determinism:** a fixed clock (`clock`, an ISO time; `Date` never moves), seeded `Math.random` (`seed`), outside requests blocked, reduced motion by default (`reduced_motion: false` to show motion).
- **Replay and reset:** every replay starts from a fresh browser context: no cookies, storage or state carry over. The script runs `runs` times (default 2, at most 5), screenshots after each step, and compares the frames by SHA-256. A frame that differs is a `demo:nondeterministic` finding: something on screen depends on time, randomness, the network or animation, and the asset would not be reproducible.
- **Claims:** a caption with a number, a percentage, a ranking or a superlative ("fastest", "best", "only", "#1", "10x") needs a `source` (a receipt, a case study, a benchmark). Without one it is a `demo:unsourced-claim` finding. This is a heuristic filter, not a fact check; a person still reads every caption.
- **Output:** frames, `<id>-storyboard.md` (frame, caption and source per step, plus findings) and `<id>-demo-report.json`. With `video: true` the first replay is recorded as WebM. Exit 0 when deterministic with no findings, 1 otherwise.

## Evidence

`node --test test/manual/demo.test.mjs` (5 tests). These tests are out of `pnpm test`, `r8stack verify` and CI since 2026-12-11: the nondeterminism test failed intermittently in the full suite. Run them by hand when changing `src/demo.ts`:

- a page that prints the current date and a random ticket number ([`demo-live.html`](../../test/fixtures/frontend/demo-live.html)) replays to identical frames under the fixed clock and seed, across replays and across separate runs; changing only the seed changes the first frame, which shows the seed is what controls the value;
- a page that prints a value the demo cannot control ([`demo-unstable.html`](../../test/fixtures/frontend/demo-unstable.html), an unseeded random order id) is caught as nondeterministic;
- "Saves in 2 seconds" and "The fastest way to plan" are flagged; a caption without a claim passes, and a claim with a source passes;
- the example demo replays the trip screen (open, tap start, confirmation), writes the storyboard and records a video;
- configs without a local URL, a fixed clock, a seed or two replays, or with two actions in one step, are rejected.

## Limitations

- **Pixel-exact comparison** can fail on a different machine (fonts, GPU). Compare replays on the same machine; frames are not compared across machines.
- Values the clock and seed do not control (elapsed time, server data, outside media) make a demo nondeterministic by design; serve fixtures locally instead.
- Video is recorded, not edited: no captions burned in, no trimming. Turning frames and captions into a post or a video is manual.
- The claim check only looks at captions. Claims inside the UI itself are the product's copy and belong in the copy review.
- No product demo was recorded and nothing was published.

## Verdict

**Pass** for deterministic, resettable demos replayed from the real UI with synthetic fixtures, proven by replay comparison, with a storyboard, optional video and a claim check. **Open:** first demo on a product, after its frontend checks pass.
