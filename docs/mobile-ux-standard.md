# Mobile UX standard

Tracking: PER-271. Status: standard documented; the measurable parts, including loading, error and empty states, are automated in the [frontend checks](evaluations/frontend-quality.md); the rest is a manual review list. Piloted on a real product screen on 2026-12-06.

This standard applies to task screens in mobile web apps. It extends frontend quality verification instead of duplicating it: run `node bin/r8stack.ts frontend` with mobile viewports (for example 390×844 and 320×640, `"mobile": true`) and review the heuristic findings with this list.

## The standard

1. **One primary purpose per task screen**, with one dominant action. Secondary controls are fine when they serve the same task; this is not a ban on them.
2. **Stable navigation**: the same destinations in the same place across screens; no layout that moves while the user reads or taps.
3. **Touch targets** at least 44×44 CSS px where practical. Inline links in running text and controls with enough spacing are legitimate exceptions (WCAG 2.2 sets 24 px as the AA minimum, with spacing exceptions).
4. **Accessible alternatives to gestures**: every swipe, long-press or drag has a visible control that does the same thing.
5. **Contextual sheets** for short, related choices instead of navigating away; the sheet can be dismissed and keeps the user's place.
6. **Readable typography**: body text around 16 px; nothing essential below 12 px; content reflows at 320 px without horizontal scrolling.
7. **No unnecessary nested cards**: group by task with whitespace, not boxes inside boxes.
8. **Safe areas**: content and fixed controls stay clear of notches and home indicators (`env(safe-area-inset-*)`).
9. **Reduced motion**: long or looping animation stops or simplifies under `prefers-reduced-motion: reduce`.
10. **Loading, error and empty states** exist for every data-driven view. Loading shows truthful progress; errors say what happened and how to recover without losing input; empty states say what to do next.
11. **Progressive disclosure and plain labels**: show what the task needs now, reveal detail on demand, label actions with verbs the user would say.

## What is automated and what is not

| Item | Check | Kind |
| --- | --- | --- |
| Viewport meta with `width=device-width` | `viewport-meta` | Deterministic (fails) |
| Reflow without horizontal scroll | `horizontal-overflow` | Deterministic |
| Layout stability while reading | `layout-shift` | Deterministic |
| Keyboard and switch access to controls | `keyboard-reachability`, `focus-indicator` | Deterministic / heuristic |
| Runtime errors | `runtime-errors` | Deterministic |
| Touch target size | `touch-target-size` | Heuristic (exceptions need judgment) |
| Readable text size | `small-text` (below 12 px) | Heuristic |
| Reduced motion | `reduced-motion` | Heuristic |
| One purpose and dominant action, stable navigation, gesture alternatives, sheets, nested cards, safe areas, plain labels, progressive disclosure, cognitive load | — | **Manual review** |
| Loading, error and empty states, and recovery from an error | `data_states`: the view's data request is intercepted to force each state (`state-loading`, `state-error`, `state-empty`, `state-recovery`), plus `horizontal-overflow` in each state | Deterministic once configured; `data-states` is reported as skipped, never passed, when no state is configured |
| Whether a loading message is truthful, an error message is helpful, an empty state says what to do next | — | **Manual review** (the check proves the state exists, not that its words are good) |

Heuristics are never treated as deterministic failures. A manual exception is recorded in the review with its reason (for example, "inline link in body copy, 20 px tall, spacing ≥ 24 px").

## Configuring the state checks

Name the request the view depends on, the selector each state shows, and, for views whose request starts on input, the actions that start it. Requests to other hosts are aborted and the named request is answered locally, so nothing reaches production:

```json
"data_states": [{
  "id": "place-search",
  "page": "search",
  "request": "**/api/places?**",
  "actions": [{ "fill": "input[type=search]", "text": "Lake Tahoe" }],
  "ready":   { "visible": "button:has-text(\"Lake Tahoe\")", "body": "{\"results\":[...]}" },
  "loading": { "visible": "text=Searching…" },
  "error":   { "visible": "[role=alert]", "status": 503, "recover": [{ "click": "input[type=search]" }, { "press": "Enter" }] },
  "empty":   { "visible": "text=No places found", "body": "{\"results\":[]}" }
}]
```

`recover` is a selector to click, or a list of actions. It runs after the backend is made healthy again, and the ready view must come back; a recovery that only works after the user retypes their input is a finding. Check every state at the representative mobile widths (320 and 390 px at least).

## Evidence

Seeded fixtures in [`test/fixtures/frontend/`](../test/fixtures/frontend/no-viewport-meta.html) and `node --test test/frontend-check.test.mjs` prove: a page without a viewport meta fails on mobile; 10 px fine print is flagged for review; a control with its focus outline removed is flagged on desktop and mobile; a 20 px button is flagged as a small touch target; valid variants produce no findings. Before this change, the frontend checks had no viewport-meta, small-text or focus-indicator rules; after it, the three seeded defects are reported and the existing valid fixtures still pass.

The state checks are proven the same way, on fixtures served from a local HTTP server: a complete orders view (`states-ok`) passes loading, error with retry, empty and ready on mobile; a view with no loading indicator, a swallowed error and a silent empty list (`states-missing`) fails `state-loading`, `state-error` and `state-empty`; a view whose error message overflows a phone and has no retry (`states-error-no-recovery`) fails `horizontal-overflow` in the error state and `state-recovery`; a search field (`states-search`) passes when Enter retries a failed search and fails `state-recovery` when the only action available does nothing. Before this change, none of these states could be checked without writing project-specific tests.

## Limitations

- Safe-area handling cannot be measured in desktop Chromium; it needs a device or a simulator with insets.
- Touch emulation does not use Playwright's `isMobile` (see the frontend record), so mobile-only browser behavior such as zoom on input focus is not exercised.
- The state checks prove a state appears; they do not judge its wording. That stays in the manual review.
- Server-rendered states (data fetched before the HTML is sent) cannot be forced by intercepting browser requests; those need the project's own test fixtures.

## Pilot on a real screen (2026-12-06)

A local build of Flama exercised loading, error, empty, ready and recovery checks at 320×640 and 393×852. Product findings stay private.

## Verdict

The standard covers measurable states and recovery. Manual review still determines whether the experience meets user needs.
