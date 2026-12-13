# Revision-bound visual history

Tracking: PER-383. Status: implemented, local only; demonstrated on one feature.

Screenshots taken at the right moments show how a feature evolved and what a reviewer actually saw. Screenshots taken everywhere become noise and storage cost. Visual history captures only declared checkpoints and keeps only captures that differ.

```bash
node bin/r8stack.ts visual --config examples/visual/settings-dialog.visual.json \
  [--out .r8stack/visual] [--receipt .r8stack/evidence/receipt.json] [--pr 12] [--allow-dirty]
```

Code: [`src/visual-history.ts`](../../src/visual-history.ts). Example: [`examples/visual/settings-dialog.visual.json`](../../examples/visual/settings-dialog.visual.json).

## Checkpoints, not the desktop

A config (`r8stack-visual/v1`) names the feature, the ticket, the viewports and the checkpoints. Each checkpoint is a meaningful UI state: a local page (`file:` or localhost; other URLs are rejected), the viewports to capture, optional clicks, fills or waits that reach the state, the acceptance criterion it shows (`AC-1`), and optionally a video recording of the interaction. Captures are page screenshots in a headless browser with reduced motion, animations disabled and the caret hidden. Nothing outside the page is captured.

## What each kept capture records

Checkpoint, criterion, viewport, route, the exact commit, whether that commit was clean (`revision_bound`), ticket, pull request, time, the image (stored once under its SHA-256), its size, a 32×32 grayscale signature, the validation receipt for the same revision with its verdict and whether it is `current` or `stale`, an optional video, and `evidence_kind: visual`.

`history.md` lists each checkpoint's captures by revision. It says plainly that these are visual evidence of how a state looked, not proof that behavior is correct; behavior is proven by tests, [regression proof](regression-proof.md) and the [evidence receipt](evidence-schema.md).

## Deduplication, retention and budget

- A capture identical to the previous one for the same checkpoint and viewport is `unchanged` and not stored.
- A capture whose signature differs by less than `near_duplicate_threshold` (default 0.005, the mean grayscale difference from 0 to 1) is a `near-duplicate` and not stored.
- Retention keeps the first capture of each checkpoint and viewport (the "before") and the latest ones up to `max_entries_per_checkpoint` (default 10), then drops the oldest others until the images fit `max_total_bytes` (default 50 MB). Images no longer referenced are deleted.
- An uncommitted working tree is refused, so captures stay bound to a revision. `--allow-dirty` captures anyway and marks the entry as not revision-bound.

## Demonstration on one feature

`node --test test/visual-history.test.mjs` builds a feature (an upgrade button and its confirmation) in a disposable git repository and walks it through five commits:

| Step | Result |
| --- | --- |
| First revision, with a passing receipt for that revision and PR 12 | Two captures kept (before and after the click), receipt `current` |
| Same revision again | Both `unchanged`, nothing stored |
| The button's color changes | Both kept as the new "after", the old receipt now `stale` |
| A markup-only change | Both `unchanged` |
| An imperceptible color tweak, with a threshold of 0.05 | Both `near-duplicate`, not stored |
| Checkout of the first revision into a clean store | Same image hashes as the first capture: the history is reproducible |
| An uncommitted edit | Refused; with `--allow-dirty`, kept and marked not revision-bound |

The history ends with 4 captures and 4 image files. On the example config, two runs at the same revision produce 4 kept captures (about 79 KB in total) and then 4 `unchanged`.

## Evidence

`node --test test/visual-history.test.mjs` (5 tests): config validation (criterion, local URL, known viewports); the walkthrough above; retention by count and by byte budget keeping first captures; signature difference; the command on the example config.

## Limits

- The near-duplicate signature is coarse on purpose. A real but small change, such as a one-word label edit, can fall under the threshold and not be kept. Lower the threshold for text-heavy states.
- Reproducibility holds on the same machine and browser build. Fonts and rendering differ between machines, so hashes from another environment will not match.
- Video needs Playwright's video support on the machine; when it is unavailable the capture is kept without video.
- Linking a capture to a PR depends on passing `--pr`; nothing reads GitHub.

## Verdict

**Pass:** before and after captures at declared checkpoints with route, viewport, commit, PR, ticket, criterion and validation result; deduplication, retention and storage budget; visual evidence kept apart from behavioral proof; a reproducible visual history for one feature; no desktop capture.
