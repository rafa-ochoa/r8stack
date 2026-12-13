# Content measurement

Tracking: PER-347. Status: weekly report script and tag convention ready; no real snapshot taken yet (the repository's traffic needs the owner's GitHub access and the repository is not promoted yet).

## Principles

- **No telemetry.** The CLI and the skills never send anything anywhere; a test (`test/content-report.test.mjs`) fails if `bin/`, `src/` or `scripts/` gain a network call. Measurement uses only what GitHub already reports to the repository owner, in aggregate.
- **Separate measures.** Views, clones, stars, forks and installs are reported side by side and never combined into a funnel or conversion rate.
- **Installs are not observable today.** Skills install through a third-party installer and the CLI installs from git; neither reports installs to the owner. The report says "not observable" unless an `installs.json` names a real source and date. Installs are never estimated from clones or stars.

## Tagging links

GitHub traffic reports the path that was viewed and the referring site, but not query strings, so `?utm_source=…` tags would be invisible. Instead, **each post links to its own landing path**:

| Post | Landing path |
| --- | --- |
| Stale receipt | `docs/content/transcripts/stale-receipt.txt` |
| A test that protects nothing | `docs/content/transcripts/weak-test.txt` |
| Layout shift | `docs/content/transcripts/layout-shift.txt` |

Use the same path for the LinkedIn and GitHub version of a post only if the channels can be told apart by referrer (linkedin.com versus github.com). Record every published link in the snapshot's `links.json`. If a website with analytics exists later, query tags can be added there, with a consent banner and aggregate reports only.

## Weekly snapshot

GitHub keeps traffic for 14 days, so save it once a week, outside this repository (for example in a private folder named by date):

```bash
mkdir -p ~/r8stack-metrics/2026-12-13 && cd ~/r8stack-metrics/2026-12-13
gh api repos/rafa-ochoa/r8stack > repo.json
gh api repos/rafa-ochoa/r8stack/traffic/views > views.json
gh api repos/rafa-ochoa/r8stack/traffic/clones > clones.json
gh api repos/rafa-ochoa/r8stack/traffic/popular/referrers > referrers.json
gh api repos/rafa-ochoa/r8stack/traffic/popular/paths > paths.json
```

Then write `links.json` (posts published so far) and run the report from a clone:

```bash
node scripts/content-report.mjs --data ~/r8stack-metrics/2026-12-13 --previous ~/r8stack-metrics/2026-12-06 > report.md
```

The report covers the last seven days of views and clones, the star change since the previous snapshot, referrers, documentation pages among the top paths, each post's landing path, and the limitations below. It makes no network request itself.

## Limitations (printed in every report)

- Traffic covers 14 days and only the top 10 referrers and paths; a post outside the top 10 shows as "not in top 10", never as zero.
- Daily unique counts cannot be added into weekly uniques, so weekly uniques are not shown.
- Referrers depend on the browser; many apps and shorteners send none.
- Views and clones include the owner, bots and CI; clones are not installs.
- Correlation only: a rise after a post does not prove the post caused it.

## Evidence

`node --test test/content-report.test.mjs` (4 tests) runs the report on two saved fixture snapshots ([`test/fixtures/content-report/`](../../test/fixtures/content-report/week-2/repo.json)): seven-day views and clones are summed correctly (47 and 9), the star change is +3, installs read "not observable", a post whose landing path is missing from the top paths shows "not in top 10", installs appear only with a named source, and no source file in `bin/`, `src/` or `scripts/` makes a network call.

## Verdict

**Ready to use** once posts go out: the tag convention, the snapshot commands and the report are in place, with no telemetry. **Open:** the first real snapshot, which needs the repository to be promoted and the owner to run the commands above.
