# Evaluations and roadmap records

Each document records what was built or decided for one roadmap ticket, the evidence observed, its limitations, and an explicit verdict. Planning lives in the project's strategy page and Linear; these records keep the executable evidence next to the code.

| Ticket | Record | Verdict |
| --- | --- | --- |
| PER-255 | [Repository and skill-contract audit](repository-audit.md) | Pass (re-audited 2026-12-06); no-go for a catalog; guardrail pilot on fixtures |
| PER-257 | [Revision-bound evidence schema](evidence-schema.md) | Pass; go for the runner |
| PER-258 | [Local verification CLI and next action](verification-cli.md) | Pass, except agent-measured token savings (needs paid runs); read-only next action, no orchestrator |
| PER-259 | [Working/broken/restored regression proof](regression-proof.md) | Pass; reuses Stryker reports, checks valid variants; two real missed → caught results |
| PER-260 | [Defect corpus and benchmark protocol](benchmark-protocol.md) | Corpus and oracles pass (15/15 caught, 0/6 false positives); agent arms not run, blocked on paid-run authorization |
| PER-264 | [Claude Code and Codex execution adapters](agent-adapters.md) | Implementation pass; real runs need owner authorization |
| PER-263 | [Verification receipt for the CLI and pull requests](verification-receipt.md) | Pass on a fixture PR; developer measurements open |
| PER-262 | [Packaging the CLI and opt-in GitHub Actions integration](github-integration.md) | Pass locally: pnpm install, action, risk review triggers, smoke checks; first GitHub run pending |
| PER-261 | [Frontend quality verification](frontend-quality.md) | Behavioral checks piloted on three products and tested with public fixtures |
| PER-349 | [Design contract and component provenance](design-contract.md) | Pass on fixtures; product pilot open |
| PER-356 | [Motion quality gate](motion-quality.md) | Pass on fixtures; product pilot open |
| PER-355 | [Interactive design prototyping workflow](prototyping-workflow.md) | Pass on the example; real product question open |
| PER-357 | [Prototype-to-production fidelity](prototype-fidelity.md) | Pass on fixtures; product use open |
| PER-358 | [Code-driven product demos](product-demos.md) | Pass on fixtures; no product demo recorded or published |
| PER-372 | [Landing copy and visual consistency audit](landing-copy-audit.md) | Audit done; copy proposed, not applied (waits on PER-265) |
| PER-346 | [Evidence-driven content](../content/README.md) | Three demos recorded from real runs; drafts not approved or published |
| PER-347 | [Content measurement](../content/measurement.md) | Weekly report and tag convention ready; no telemetry; installs not observable |
| PER-271 | [Mobile UX standard](../mobile-ux-standard.md) | Pilot completed on two mobile widths |
| PER-324 | [Opt-in delivery-flow orchestration](delivery-flow-orchestration.md) | Executor built and tested, not shipped; orchestration comparison done, agent-level comparison blocked on paid runs |
| PER-325 | [Evidence-backed case studies](case-studies.md) | Three drafts reproduced; publication waits for owner approval |
| PER-326 | [Risk-based independent and multi-model review](independent-review.md) | Harness and rules implemented; comparison blocked on paid runs; no-go for a new mode |
| PER-327 | [Local-first quality and efficiency dashboard](dashboard.md) | Read-only prototype built and tested on fixtures; go/no-go waits for pilot data and user feedback |
| PER-253 | [Product Experience Engineering skill](product-experience-skill.md) | No-go for an eighth skill |
| PER-392 | [Versioned invariant registry and ownership](invariant-registry.md) | Pass |
| PER-393 | [Review findings to deterministic checks through shadow mode](shadow-mode.md) | Pass; AI review compared (37/37 agree, 0 vs 75,955 tokens); merge-risk policy in shadow (0 unsafe approvals); owner thresholds open |
| PER-394 | [Intent and acceptance-criteria drift before merge](intent-drift.md) | Pass |
| PER-391 | [Mining review feedback for recurring guardrails](review-mining.md) | Tooling pass; Mempo pull request audit done privately (942 items, 18 proposed candidates); tracker comments sampled; owner approval pending |
| PER-399 | [Targeted anti-slop and maintainability review criteria](maintainability-review.md) | Six criteria with evidence rules; benchmark 8/8 seeded, 0/8 valid flagged; skill unchanged (inconclusive) |
| PER-397 | [Oxlint rules as anti-slop guardrail candidates](oxlint-candidates.md) | Five rules measured in shadow mode; one false positive found and fixed; nothing blocks |
| PER-395 | [Continuous guardrail maintenance and feedback loop](guardrail-maintenance.md) | Pass; one lifecycle demonstrated |
| PER-382 | [Automatic project memory and decision capture](decision-capture.md) | Pass; three real decisions captured |
| PER-383 | [Revision-bound visual history](visual-history.md) | Pass; demonstrated on one feature |
| PER-384 | [Task-scoped context bundles for coding agents](context-bundles.md) | Partial; with/without agent comparison needs paid-run authorization |
| PER-385 | [Decision timeline and cross-project learning index](decision-index.md) | Implementation pass; pilot projects have no notes yet |
| PER-386 | [Validating automatic documentation: pilot protocol](documentation-pilot.md) | Protocol ready; 8-week pilot not started |
| PER-400 | [Requirement refinement before implementation](requirement-refinement.md) | Pass on examples; no real ticket refined yet |
| PER-396 | [Project verification contract](verification-contract.md) | Pass on the example and a git fixture; no project uses a contract yet |
| PER-398 | [Architecture audit](architecture-audit.md), [feasibility gate](architecture-feasibility.md) | Audit pass, one hypothesis validated on this repository; gate pass on the recording example; real-device proof and owner answer open |
| PER-380 | [Community verification challenge](../community/verification-challenge.md) | Drafts for approval; nothing published |
| Skills | [Skill revisions through skill-engineering](skill-revisions.md) | Ladder not applied; commitment moments applied, owner to confirm |
