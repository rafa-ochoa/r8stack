# Fixture pull request for the verification receipt

A made-up change ("fix the cart total") at head `c0ffee0000000000000000000000000000000263`, used by `test/receipt-summary.test.mjs` to run `r8stack summary` end to end.

- `evidence/receipt.json`: runner receipt for the head SHA, with three passing checks. Its artifacts (`tests.log`, `types.log`, `frontend-report.json`) sit next to it and match their recorded SHA-256, so the receipt is checked against real files.
- `baseline-receipt.json`: base-branch receipt where `types` fails, so the head shows it as fixed.
- `proof.json`: a working → broken → restored regression proof for the head.
- `acceptance.json`: three criteria: one linked to a check and a proof, one to the frontend check, one that needs human judgment.
- `frontend-report-blocking.json`: the same frontend report with one blocking finding; it is not a receipt artifact, so it is also unbound.
- `notes.json`: author intent, decisions, risk, rollback and follow-up, rendered as unverified notes.

Nothing here comes from a real project. Regenerate hashes if you edit an artifact, or the tamper test will (correctly) call the receipt invalid.
