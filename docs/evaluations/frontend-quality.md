# Frontend quality verification

Tracking: PER-261. Status: implemented with Playwright as an optional dependency; axe-core and Lighthouse used when installed in the target project; seeded exploratory, property-based and statechart checks piloted on Flama, Alineo and Mempo on 2026-12-05 and re-run on Flama and Alineo on 2026-12-11; public fixtures demonstrate regression tests with a working/broken/restored proof.

`node bin/r8stack.ts frontend --config <frontend.json>` loads local pages (localhost or `file:` only; production URLs are rejected) at each configured viewport with `prefers-reduced-motion: reduce`, and writes `frontend-report.json` plus a full-page screenshot and a Playwright trace per page and viewport. Exit codes: `0` no deterministic findings, `1` deterministic findings, `2` skipped. It can be listed as a check in `r8stack.verify.json`, so its result lands in the [evidence receipt](evidence-schema.md) like any other command.

Every browser context r8stack opens (base checks, behavior, data states, motion, screenshot history, fidelity and demos) allows only the page's own origin, compared exactly, plus `file:`, `data:` and `blob:`; everything else is aborted. Redirects are followed one step at a time, so a redirect to another origin is aborted too, and service workers are blocked because their requests would bypass this rule. Each page must name screen sizes the config has, so a run never passes without opening a page. A blocked outside request can log a console error; list it in `ignore_errors` if it is expected.

## Deterministic versus heuristic

**Deterministic** findings are measurements against a stated threshold. They fail the verdict:

| Rule | What is measured |
| --- | --- |
| `runtime-errors` | Uncaught exceptions and `console.error` during load and settle |
| `horizontal-overflow` | Document wider than the viewport, with the outermost offending elements |
| `layout-shift` | Cumulative layout shift (no recent input) above `layout_shift_threshold` (default 0.1) |
| `keyboard-reachability` | Visible, enabled native controls that Tab never reaches (a named radio group counts as one stop) |
| `axe:<rule>` | axe-core violations, when `axe-core` is installed |
| `page-load` | The page could not be loaded or inspected |

**Heuristic** findings need a person. They are reported but never fail the verdict:

| Rule | Signal |
| --- | --- |
| `keyboard-reachability` | Elements with `onclick` or `role="button"` that cannot receive focus |
| `touch-target-size` | Mobile controls smaller than `min_touch_target_px` (default 44), measured on the wrapping label when it is larger; spacing and inline-text exceptions need judgment |
| `reduced-motion` | Long or infinite animations still running under reduced motion |
| `focus-indicator` | A keyboard-focused control with no outline or shadow |
| `small-text` | Text below 12 px on a mobile viewport |

A declared design contract adds the deterministic `design-token` rule and the heuristic `nested-cards` and `decorative-gradient` signals; see [design contract](design-contract.md). Every run also writes a readable `frontend-report.md`. The optional `motion` section observes motion with reduced motion off; see [motion quality gate](motion-quality.md).

On mobile viewports `viewport-meta` (no `width=device-width` viewport tag) is also deterministic. The [mobile UX standard](../mobile-ux-standard.md) maps these rules to its items.

A skeleton or spinner never counts as responsiveness: no perceived-speed metric is computed.

## Behavioral checks

Optional config sections run against a product served locally ([example](../../examples/frontend/behavior.json)). Requests to any host other than the page's own local origin are blocked, so these runs never reach production services. `ignore_errors` lists regular expressions for console errors that only exist outside the real host (for example a hosting provider's analytics script that a local server cannot serve).

| Section | What it does | Finding carries |
| --- | --- | --- |
| `explore` | Seeded exploratory testing: random but reproducible clicks on the page's own controls and Tab, Escape, Enter and arrow keys, checking after each step for runtime errors, horizontal overflow and layout shift without recent input | seed, step and the full action sequence to reproduce |
| `properties` | Property-based testing: for sampled viewport widths and text scales (applied before first paint, like a browser text-size setting), the page loads with no runtime error, overflow or shift. A failure is shrunk to the boundary width | the minimal failing width and the passing neighbour |
| `statecharts` | Declared states (a visible selector, optional hidden selectors) and transitions. Checks every transition reaches its target, forbidden events leave the state unchanged (invalid transitions), a reload in a state lands where the chart says (interruption; `after_reload` may list several acceptable states), `repeat_safe` transitions survive an immediate second input (race), transitions with `fail_requests` reach their error state while matching local requests answer 503 and the declared way out recovers (failure, retry and recovery; if no request matched, the failure was never injected and the transition is reported, not counted), and every state is reachable. A transition must end in a different state than it starts (an input that must change nothing goes under `forbidden`), and a reload event is written `reload: true`. Events are a click, a key, a reload or a wait (`wait_ms`, for jobs that finish on their own). Layout shift is measured from the event on, so a shift during load stays a base-check finding. A readable copy of each chart (a Mermaid state diagram plus one plain sentence per rule) is written next to the report as `statechart-<id>.md` | the transition and what was observed |
| `data_states` | Loading, error and empty states for a data-driven view (PER-271): the view's data request is held open, failed with an HTTP status, or answered empty, after optional `actions` (fill, click, press) that start it. If specified, the plan and its viewport list must be nonempty. Every selected viewport must be enabled on the page. A state counts only after its request matches. Counts for repeated IDs add up across pages. Each state's selector must become visible, with no horizontal overflow; with `error.recover`, the ready view must come back once the backend recovers. Service workers are blocked and other hosts aborted. See the [mobile UX standard](../mobile-ux-standard.md#configuring-the-state-checks) | the state, the selector that never appeared, and the request pattern |
| `lighthouse` | Runs Lighthouse with the Playwright Chromium when `lighthouse` is installed in the target project. Scores are recorded; only `min_scores` produce findings | category and score |

When a section is not configured, or Lighthouse is not installed, the check is reported as `skipped`, never passed.

## Evidence

Seeded defects and valid variants live in [`test/fixtures/frontend/`](../../test/fixtures/frontend/valid.html). `node --test test/frontend-check.test.mjs` (13 tests, about three minutes) proves:

- valid variants (`valid`, `reserved-space` — a late banner in reserved space, `reduced-motion` — an animation disabled by the media query) produce **no findings** and record screenshots and traces;
- seeded deterministic defects (`overflow`, `runtime-error`, `layout-shift`) are detected on **both** desktop and mobile;
- heuristic signals (`keyboard` — a clickable `div`, `small-targets` — a 20 px button, `motion` — an infinite spinner) are reported separately and leave the verdict passing;
- seeded exploration finds a crash that needs three clicks (`explore-crash`), reproducibly with the same seed, and reports nothing on the valid page;
- the viewport property shrinks a fixed-width overflow (`narrow-overflow`) to its exact boundary width;
- statecharts catch a missed Escape transition and a double-click race (`dialog-bugs`), and the correct dialog (`dialog-ok`) passes all five checks;
- Lighthouse is reported as skipped when not installed;
- loading, error and empty states (`states-*`, served from a local HTTP server) pass on a complete view and fail on missing states, an overflowing error, and an error with no working retry.

`node --test test/frontend-regressions.test.mjs` (7 tests, about a minute) adds behavioral regressions:

- **Processing flow** (`processing-poll-ok`, `processing-poll-bugs`): a synthetic long-running job (queued, running, succeeded, failed), served by a fake job API inside the test. The chart has four states, four transitions, one forbidden input and one interruption rule. The correct page passes all six checks. The broken page has three seeded defects (a second quick press starts a second job, a reload forgets the running job, Retry does nothing) and each is reported once, with nothing else. Its happy path (press, wait, transcript) passes, so a single happy-path browser test would have missed all three.
- **Frame demo opened on its own** (`frame-forward`, `frame-forward-fixed`): Seeded exploration finds the stack overflow and reports the seed and the click sequence; the guarded version survives the same exploration.
- **Map credit control under reduced motion** (`reduced-motion-collapse`, `reduced-motion-collapse-fixed`): The base checks report a layout shift with a zero budget; the version that is compact from the first paint passes.

The public fixtures have [working, broken and restored proofs](#regression-proofs).

## Pilot on Flama, Alineo and Mempo (2026-12-05)

The pilot exercised local production builds on three products. Product findings and identifying artifacts stay private. See the public fixtures below for repeatable measurements.

## Processing flow, regression proof and cost (2026-12-10)

The first pass at the processing flow and the first sanitized proof. The 2026-12-11 sections below extend both: a server-backed processing flow (`processing-poll-*`) and browser-level proofs of both pilot defects.

**Processing flow model.** `test/fixtures/frontend/processing-ok.html` is a synthetic processing flow with four states, idle, processing, then ready or failed, with retry. Two buttons stand in for the backend, and the job survives a reload through the URL. `processing-bugs.html` plants three defects: a reload loses the job, Escape cancels work in progress, and a double-click on retry toggles it off again. The statechart check reports all three on the buggy page and nothing on the correct one (6 transitions checked). It covers retry, an interruption (reload), a race (double-click) and recovery (retry after failure).

**Regression proof.** Run the standalone fixture with `node bin/r8stack.ts proof --config examples/regression-proof/frame-forward.proof.json`.

**Behavior checks against the base checks, on the seeded pages (desktop only, one run each):**

| Page | Base checks: findings, time | With behavior checks: findings, time |
| --- | --- | --- |
| explore-crash | 0, 0.9 s | 1, 23.7 s |
| narrow-overflow | 0, 0.5 s | 1, 6.5 s |
| dialog-bugs | 0, 0.5 s | 2, 6.7 s |
| processing-bugs | 0, 0.5 s | 3, 8.8 s |
| valid | 0, 0.6 s | 0, 36.1 s |
| processing-ok | 0, 0.5 s | 0, 11.6 s |

The behavior checks found every planted defect with no false finding on the correct pages, at about 10 to 60 times the time. They stay opt-in per page, for flows where a broken state costs the user work.

## Re-run on Flama and Alineo (2026-12-11)

The second pilot covered seven pages at four widths, 84 seeded runs, 40 property samples and 12 statechart checks. Individual findings remain private.

## Cost and defect detection against conventional checks

Same machine, the seeded fixtures, one browser at a time:

| Defect | Conventional check (load at fixed desktop and mobile widths) | Behavioral check | Time |
| --- | --- | --- | --- |
| Crash after three clicks | Missed (2 s) | Seeded exploration: caught | 25 s |
| Frame demo recursion | Missed (2 s) | Seeded exploration: caught | 7 s |
| Overflow only between two widths | Missed (2 s) | Property-based: caught, shrunk to the boundary width | 16 s |
| Credit control shift under reduced motion | Caught (2 s) | not needed | — |
| Double start, lost job on reload, dead Retry | A happy-path browser test passes | Statechart: all three caught | 15 s for the six checks |

Behavioral checks cost 3 to 12 times the time of a page load check and catch defects that page loads and happy paths do not reach. On the products, exploration and properties took most of a 12-minute run per product, which is why they belong in a local or nightly run and not on every push.

A dedicated open-source property-based testing tool for web UIs (MIT licence, a Rust binary with an npm wrapper and its own managed Chromium) was evaluated on the same fixtures and on the two products. With its default properties (uncaught exceptions, console errors, HTTP errors) it found the frame-demo recursion on the real product in about one second and the three-click crash in about one second, faster than r8stack's seeded exploration. It has no layout-shift or overflow property by default, so it missed the overflow and the reduced-motion shift within a minute each, and stopped at once on the map planner with "no actions available". Custom specifications imported as its package documentation shows failed to load in the evaluated version (three import forms tried), so the layout invariants could not be added. **No-go for adoption now:** it does not reuse Playwright or the project's tests, and r8stack's invariants could not be expressed in it. Worth re-evaluating as an optional crash-hunting pass when custom specifications load.

**Formal specification (TLA+ or Lean): not justified for these flows.** The charts here have two to four states and one server job; executable statecharts in a real browser already check every transition, and a model would still need a separate check that the product matches it. It becomes worth considering for multi-writer or offline synchronization, where interleavings cannot be enumerated by hand. None of the piloted flows has that today.

## Regression proofs

Run with `node bin/r8stack.ts proof --config <config>` at the PER-261 commit before this record was added (`168967a`, on the PER-261 working branch before it was integrated; in this history that code is `e868607`, which differs only in documentation, evaluation records and fixture names). Both proofs were re-run on the integrated branch on 2026-12-11 with the same result, caught. Each defect patch changes only the fixed fixture; the test file and the checker are `fixed_paths`, so the proof cannot weaken them.

| Proof | Working (2 runs) → broken → restored | Result |
| --- | --- | --- |
| [Frame demo recursion](../../examples/regression-proof/frame-forward-explore.proof.json): the guard is removed ([patch](../../examples/regression-proof/frame-forward-unguarded.patch)) | pass, pass → **fail at the intended assertion** → pass (52 s in total) | **caught** |
| [Credit control under reduced motion](../../examples/regression-proof/credit-collapses-late.proof.json): the control starts expanded and collapses after load ([patch](../../examples/regression-proof/credit-collapses-late.patch)) | pass, pass → **fail at the intended assertion** → pass (7 s in total) | **caught** |

The module-level proof of the same recursion from 2026-12-10 (`frame-forward.proof.json`, no browser needed) stays as well, so the recursion is caught even where Playwright is not installed. Both runs removed their worktrees and left the original checkout unchanged. Both proofs need Playwright. The proof links the repository's `node_modules` into its worktrees so an installed Playwright is found there; where it is not installed at all, the tests skip and the proof reports `inconclusive` (a run with no passing test, or a broken run that passed with skipped tests, never counts as `missed`).

## Experience quality: what is automated and what needs a person (2026-12-11)

The ticket's experience-quality extension asks to audit meaningful feedback, stable navigation, progressive disclosure, truthful loading states and content freshness, and to test keyboard, reduced motion, layout stability, error recovery and platform conventions, keeping automated evidence apart from human review. These are treated as UX hypotheses to check on each product, not as a validated scoring model: there is no composite score and no mandatory haptics. Nothing new was built for this; the existing contracts already carry it, and this table says where. The private design quality gate and its human approval are unchanged.

| Area | Automated evidence (proven on seeded fixtures) | What a person still judges |
| --- | --- | --- |
| Meaningful feedback after an action | Statecharts: the declared state is reached after each event, and a second quick input starts nothing twice (`processing-poll-bugs`, `dialog-bugs`) | Whether the feedback says the right thing at the right moment |
| Stable, familiar navigation | `layout-shift` (zero budget), `motion:layout-shift`, statecharts for dialogs and sheets | Same destinations in the same place across screens ([mobile UX standard](../mobile-ux-standard.md) item 2) |
| Contextual progressive disclosure | Statecharts check that a dialog or sheet opens and closes as declared, Escape included (`dialog-bugs`); `keyboard-reachability` checks its controls are Tab stops | Whether the right detail is hidden and the labels are plain |
| Truthful loading states | `data_states`: a held request must show the loading state; a failed one the error; an empty answer the empty state | Whether the progress shown is real; a skeleton that stays up while content is late is not yet measured (time to real content is not separated from time to the first skeleton) |
| Useful content freshness | None | Whether the content shown is current enough for the task |
| Keyboard | `keyboard-reachability`, `focus-indicator` (heuristic) | Logical order |
| Reduced motion | `reduced-motion` (heuristic), base checks run with reduced motion, and the reduced-motion shift proof above | Whether the reduced version still explains the change |
| Error recovery | `data_states` with `error.recover`; statecharts with `fail_requests` and a way out (`processing-poll-bugs` catches a dead Retry) | Whether the error says what happened and keeps the user's input |
| Platform conventions | `viewport-meta`, `touch-target-size` (heuristic), safe areas and gestures are manual | Conventions of the target platform |

Accessibility and performance measurements (axe, Lighthouse) are reported as numbers in the check report; design judgments stay in the review, never mixed into a pass.

## Not done, and why

- **Explicit user flows** (click, type, navigate) are not scripted by the config yet; the checks cover page states after load, and `data_states.actions` (fill, click, press) only to start a data request. Flow steps should reuse the project's own Playwright tests, run through the verification runner, rather than a second flow language.
- **Statecharts are hand-written.** They are not generated from the product's code, and a chart only checks what it declares. Failure injection covers local requests only (503); a timeout or a slow network is not simulated.
- **Exploration does not fill forms** or follow flows that need sign-in; signed-in screens were not explored.
- **Pilot scope.** The second pilot covered two products. Public fixtures test the CLI independently of any product fix.
- **Perceived loading is not measured apart from real loading.** A skeleton that hides slow content passes `data_states` as long as the loading state exists; time to real content would need a per-view content selector.
- **Dynamic content:** pages settle for a fixed time (`settle_ms`, default 1 s). Content arriving later is not measured.

## Verdict

Against the strategy's P1 frontend acceptance (seeded defects detected, valid variants accepted, traces and screenshots attached, no blanket guarantees): **go**.

- **Pass:** base checks; seeded exploratory, property-based and statechart testing, each proven on seeded defects and valid variants and run on real products; statecharts with invalid transitions, interruption, retry, race and recovery, with a readable copy for the person who owns the flow; public regression tests with a working/broken/restored proof; cost and detection compared with conventional checks; Lighthouse when installed.
- **No-go:** adopting the evaluated property-based tool now, and formal specification for these flows.
- **Open, outside this ticket:** form filling and signed-in screens, and fixing the two defects inside the products.
