# Evidence-driven content

Tracking: PER-346. Status: three demos recorded from real runs; post drafts written; **nothing published**. Publishing needs the owner's approval of each post.

## The rule

Every piece of content shows something that actually ran. Each demo follows the same arc:

1. **The agent says it is done.**
2. **An r8stack gate catches the problem**, with its real output.
3. **The fixed version verifies**, with its real output.

No fabricated benchmarks, no invented percentages, no "10x". A number in a post must appear in a transcript below or in an [evaluation record](../evaluations/README.md). Captions on screen recordings go through the claim check in [`r8stack demo`](../evaluations/product-demos.md).

## Reproduce

```bash
node scripts/content-demos.mjs
```

It copies [`examples/content/sample-shop`](../../examples/content/sample-shop/README.md) (a two-file shop, a test, a checkout page) into a temporary folder, makes it a git repository, runs each demo with this repository's CLI and writes the transcripts here. Only the temporary folder is replaced by `<sample>`; commit hashes and timings change on every run. `node --test test/content-demos.test.mjs` runs the same demos and checks each arc's exit codes.

## The three demos

| Demo | The agent says | The gate | Caught | Verified | Transcript |
| --- | --- | --- | --- | --- | --- |
| Stale receipt | "Tests pass" after editing past its last check | `r8stack assess` | `state: stale`, exit 2: the receipt is for an older revision | Re-verify: `state: current`, `verdict: passed` | [stale-receipt.txt](transcripts/stale-receipt.txt) |
| A test that protects nothing | "The total is covered by a test" | `r8stack proof` | `missed`, exit 1: the test passes against a deliberately broken `total()` | Strengthened test: `caught`, exit 0 | [weak-test.txt](transcripts/weak-test.txt) |
| Layout shift | "The checkout page looks fine" after adding a banner | `r8stack frontend` | `layout-shift` fails on desktop and mobile (0.016 and 0.021 against a 0.01 budget in the recorded run) | Space reserved for the banner: `verdict: passed` | [layout-shift.txt](transcripts/layout-shift.txt) |

Each is short enough for a 30 to 60 second terminal recording: run the script, or type the commands from the transcript in a copy of the sample shop.

## Pipeline

1. A real behavior worth showing exists in an evaluation record (not a planned feature).
2. A demo in `scripts/content-demos.mjs` reproduces it on the sample shop; the test pins its arc.
3. Transcripts are regenerated and committed with the change.
4. Drafts quote the transcript; every number is traced to it.
5. The owner approves the post text and the channel. Only then is anything posted, by the owner.
6. Results are measured weekly as described in [content measurement](measurement.md), without telemetry.

## Drafts

[Post drafts](drafts.md) for LinkedIn and GitHub, one pair per demo. Drafts, not approved.
