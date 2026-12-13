# Project verification contract example

`r8stack.contract.json` is what `r8stack contract init` proposes and a person then edits and approves, for an imagined reading app with a CSV export and a voice recorder. It is not approved, on purpose: `r8stack contract approve --by <person>` records an approval, and it refuses to run inside an agent session.

What it shows:

- `CAP-EXPORT-CSV` is a ui capability, so it carries experience criteria (primary action, feedback, loading/error/empty states, recovery, accessibility, stable layout), each tied to a check.
- `CAP-RECORD-BACKGROUND` has a candidate architecture, so it needs the feasibility gate's proof before code, and one environment is declared unsupported (reported as unsupported, not untested).
- The high lane requires every check, rollback evidence and human approval. The low lane keeps the tests: no lane can drop them.

`r8stack.verify.json` here is the matching allowlist of checks.
