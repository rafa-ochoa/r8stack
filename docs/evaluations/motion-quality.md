# Motion quality gate

Tracking: PER-356. Status: implemented as an optional `motion` section of the frontend checks; proven on seeded fixtures; not yet piloted on a product.

## Scope and existing work

The ticket asks to extend the existing design quality gate rather than duplicate it. That gate is a local skill outside this repository, and r8stack does not depend on unversioned local skills (see [design contract](design-contract.md)). The versioned equivalent is the [frontend checks](frontend-quality.md), so this change extends them:

| Criterion | Already covered | Added here |
| --- | --- | --- |
| Reduced motion | `reduced-motion` flags long or endless animation under `prefers-reduced-motion: reduce` | — |
| Keyboard access | `keyboard-reachability`, `focus-indicator`, statecharts for dialogs and sheets | — |
| Layout stability | `layout-shift` after load, under reduced motion only | `motion:layout-shift` while animating with motion allowed |
| Frame performance | Lighthouse scores when installed (load only) | `motion:frames`: long animation frames during the motion |
| Purposeful transitions | Manual | `motion:layout-property` and `motion:infinite` signals, plus start, middle and end screenshots for the reviewer |

The base checks deliberately request reduced motion, so before this change they never observed the motion most users see.

## How it runs

```json
"motion": { "trigger": { "click": "#open" }, "observe_ms": 1500, "long_frame_ms": 50, "max_long_frames": 0 }
```

For each configured page and viewport, a fresh browser context loads the page with motion allowed, waits `settle_ms`, starts observing, fires the optional trigger (one click or key press, the same event shape as statecharts), and observes for `observe_ms`. Load-time shifts and frames are left to the base checks.

| Rule | Kind | Measured |
| --- | --- | --- |
| `motion:frames` | Deterministic | Long animation frames (the browser's Long Animation Frames API, 50 ms or more of main-thread work in one frame) above `max_long_frames` (default 0) |
| `motion:layout-shift` | Deterministic | Layout shift without recent input during the observation, above `layout_shift_threshold` |
| `motion:runtime-errors` | Deterministic | Uncaught exceptions while animating |
| `motion:layout-property` | Heuristic | A running animation or transition on `width`, `height`, `top`, `left`, margins, padding and similar layout properties |
| `motion:infinite` | Heuristic | An endless animation with motion allowed; keep it only if it tells the user something, such as real progress |

Screenshots `<page>-<viewport>-motion-start.png`, `-middle.png` and `-end.png` are written for every observation and linked from `frontend-report.md`. A person judges from them, and from the product's motion rules, whether each transition has a purpose. If the browser does not report long animation frames, `motion:frames` is reported as not measured, never as passed.

## Evidence

Fixtures: [`motion-ok.html`](../../test/fixtures/frontend/motion-ok.html), a sheet that slides in with `transform` and `opacity` and turns its transition off under reduced motion; [`motion-janky.html`](../../test/fixtures/frontend/motion-janky.html), a click that runs about 90 ms of script per frame, expands a banner by animating `height` (starting after the input window, so it counts as layout shift) and leaves an endless pulse running.

- **Before:** with the base checks only (and a zero layout-shift budget), both fixtures have no deterministic findings on desktop or mobile, and `motion` is reported as skipped.
- **After:** `node --test test/frontend-check.test.mjs` proves the janky fixture fails with `motion:frames` (7 long frames locally, the longest about 100 ms) and `motion:layout-shift` (about 0.005 to 0.007), and is flagged for the `height` animation and the endless pulse; the purposeful fixture has no findings; start, middle and end screenshots are recorded.

## Limitations

- **Shifts during the input window are not counted.** Following the layout-shift standard, shifts within 500 ms of a click or key press count as expected. An input-triggered `height` animation shows up as `motion:layout-property`, not as a failure. Animations that start later, or without input, are measured.
- **Frame cost is measured in headless Chromium on the machine running the check**, not on a mid-range phone. Treat counts as relative between revisions on the same machine, not as device numbers.
- Compositor-only jank (dropped frames with an idle main thread) is not reported by the Long Animation Frames API.
- One trigger per run. Multi-step transitions belong in statecharts or the project's own Playwright tests.
- Native app motion, such as live activities on a phone's lock screen, is outside a browser check.
- Not piloted on a product yet.

## Verdict

**Pass** for extending the versioned frontend checks with a motion gate: frame cost and shift while animating are deterministic, layout-property animation and endless loops are signals for review, and every observation leaves visual evidence, with before and after proven on fixtures. **Open:** a pilot on a product transition and a device-class baseline.
