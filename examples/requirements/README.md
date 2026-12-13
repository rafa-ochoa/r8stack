# Requirement refinement examples

Records in the `r8stack-requirements/v1` format, one per kind of task. `r8stack clarify --record <file>` reads one and says what happens next.

| File | Task | Outcome |
| --- | --- | --- |
| `recording-lifecycle.json` | Ambiguous: recording in an installed web app when the phone locks | `needs-answer`: asks Q-LOCK first (it can force a native app) with its recommended default |
| `export-csv.json` | Well specified: a CSV export, one question already answered, approved | `ready`: hands the criteria to `r8stack drift` and a preliminary review mode to independent review |
| `copy-fix.json` | Trivial: a typo | `skipped`, with the reason recorded |

The data is illustrative, not taken from a real product: the recording questions are open on purpose, and nobody approved a default.
