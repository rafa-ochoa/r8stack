# Feasibility example: recording with the screen locked

For the refinement record [`../requirements/recording-lifecycle.json`](../requirements/recording-lifecycle.json): can an installed web app keep or save a long recording when the phone locks, or does it need a native app?

```bash
node bin/r8stack.ts feasibility --record examples/feasibility/recording-lifecycle.feasibility.json --out .r8stack/feasibility
```

- [`recording-lifecycle.feasibility.json`](recording-lifecycle.feasibility.json): two alternatives (installed web app, native apps), dated documentation, two proofs and a proposed ADR.
- [`proofs/recording-lifecycle-browser.mjs`](proofs/recording-lifecycle-browser.mjs): the proof that was run, in headless Chromium with a fake microphone. It needs Playwright (`pnpm add -D playwright`, or `NODE_PATH` pointing at a global install).
- [`proofs/runs/2026-12-10-chromium-linux.json`](proofs/runs/2026-12-10-chromium-linux.json): its output.

Today the gate says production is blocked: the question of what should happen when the screen locks is still open. The proof ran on a desktop browser, so it cannot prove phone behaviour; a real-device run is the next step. See [architecture feasibility](../../docs/evaluations/architecture-feasibility.md).
