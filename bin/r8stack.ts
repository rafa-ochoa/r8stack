#!/usr/bin/env node
// r8stack command line. Run `r8stack help` for the full list of commands.
// Exit codes: 0 passed / ready, 1 failed, 2 incomplete or stale, 3 usage or configuration error,
// 4 skipped (agent-run without authorization, credentials or CLI).

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { assessEvidence, sha256 } from '../src/evidence.ts';
import type { EvidenceReceipt } from '../src/evidence.ts';
import { detectInterruption, nextAction, validateDeliveryState } from '../src/next-action.ts';
import type { DeliveryState } from '../src/next-action.ts';
import { linkFlows } from '../src/feature-map-link.ts';
import { comparePair, runAgentCase, runId, validateSpec } from '../src/agent-adapters.ts';
import type { AgentRunSpec } from '../src/agent-adapters.ts';
import { buildSummary } from '../src/receipt-summary.ts';
import { assessMergeRisk, isTestPath, reassess, renderMergeRisk } from '../src/merge-risk.ts';
import type { Finding, MergeRiskAssessment, RollbackPlan } from '../src/merge-risk.ts';
import { buildReviewPacket } from '../src/review-packet.ts';
import { assessTrust } from '../src/verification-trust.ts';
import { AGENTS, SUPPORT, hookSettings, missingHooks, runHook, validateHooksConfig } from '../src/lifecycle-hooks.ts';
import type { Agent, HookMoment } from '../src/lifecycle-hooks.ts';
import type { PolicyApproval } from '../src/verification-trust.ts';
import type { PacketInput } from '../src/review-packet.ts';
import type { AcceptanceMap, AuthorNotes } from '../src/receipt-summary.ts';
import { collectDashboard, renderDashboardHtml } from '../src/dashboard.ts';
import { runFrontendChecks, validateFrontendConfig, writeFrontendReport } from '../src/frontend-check.ts';
import type { FrontendConfig, FrontendReport } from '../src/frontend-check.ts';
import { checkProvenance } from '../src/provenance.ts';
import type { ProvenanceManifest } from '../src/provenance.ts';
import { readDemoConfig, runDemo, validateDemoConfig, writeDemoReport } from '../src/demo.ts';
import { checkFidelity, validateFidelityConfig, writeFidelityReport } from '../src/fidelity.ts';
import type { FidelityConfig } from '../src/fidelity.ts';
import { approvedVariant, validatePrototypeRecord } from '../src/prototype-record.ts';
import type { PrototypeRecord } from '../src/prototype-record.ts';
import { proveRegression, validateProofConfig, writeProofRecord } from '../src/regression-proof.ts';
import type { ProofConfig } from '../src/regression-proof.ts';
import { listMutants, readStrykerReport } from '../src/stryker.ts';
import { proposeConfigFor } from '../src/init-config.ts';
import { runDoctor } from '../src/doctor.ts';
import { LockHeldError, loadConfig, readGitState, readLock, runVerification } from '../src/runner.ts';
import { gitFields } from '../src/git-paths.ts';
import { buildReviewReport, globToRegExp, readAuthors, readChangedFiles, readRevision, renderReviewMarkdown, validateReviewConfig } from '../src/review-triggers.ts';
import type { ReviewConfig, RiskAcceptance } from '../src/review-triggers.ts';
import { runSmokeChecks } from '../src/deployment-smoke.ts';
import type { SmokeConfig } from '../src/deployment-smoke.ts';
import { assessRegistry } from '../src/invariants.ts';
import type { InvariantRegistry } from '../src/invariants.ts';
import { runShadow } from '../src/shadow-mode.ts';
import { mineFeedback, validateFeedback } from '../src/review-mining.ts';
import { planReview } from '../src/guardrail-review.ts';
import { captureDecision, draftsFromGit } from '../src/decisions.ts';
import { captureVisualHistory } from '../src/visual-history.ts';
import { buildContextBundle } from '../src/context-bundle.ts';
import { auditContext, renderAudit } from '../src/context-audit.ts';
import { evaluatePilot, measureDecisionNotes, validatePilotLog } from '../src/doc-pilot.ts';
import type { PilotLog } from '../src/doc-pilot.ts';
import { compareContexts, renderComparison } from '../src/context-compare.ts';
import type { TasksFile } from '../src/context-compare.ts';
import { buildIndex, findDecisions, readThemes, revalidate, writeIndex } from '../src/decision-index.ts';
import type { GuardrailSignal } from '../src/decision-index.ts';
import type { ContextRequest } from '../src/context-bundle.ts';
import type { VisualConfig } from '../src/visual-history.ts';
import type { DecisionDraft } from '../src/decisions.ts';
import type { Observation } from '../src/guardrail-review.ts';
import type { ShadowRecord } from '../src/shadow-mode.ts';
import type { FeedbackFile } from '../src/review-mining.ts';
import { assessDrift, collectChanges, readApprovedIntent } from '../src/intent-drift.ts';
import type { CurrentSpec } from '../src/intent-drift.ts';
import type { AiReviewObservation } from '../src/shadow-mode.ts';
import { reviewDiff } from '../src/maintainability-review.ts';
import { shadowMergeRisk } from '../src/merge-risk.ts';
import type { LabeledMergeCase, MergeRiskPolicy } from '../src/merge-risk.ts';
import type { FileSize } from '../src/maintainability-review.ts';
import { assessRequirements, capabilitiesNeedingProof, preliminaryReview, toIntentRecord } from '../src/requirements.ts';
import type { RequirementsRecord } from '../src/requirements.ts';
import { CONTRACT_FILE, approvalProblems, checkContract, contractHash, discoverRoutes, onPath, pathsChangedSince, proposeContract, readContractAt, validateContract } from '../src/contract.ts';
import type { Contract, FeasibilityResult } from '../src/contract.ts';
import type { ProgressEvent } from '../src/runner.ts';
import { auditModules, collectModules, renderArchitectureHtml, renderArchitectureMarkdown } from '../src/architecture-audit.ts';
import type { Validation } from '../src/architecture-audit.ts';
import { renderContractHtml, renderGuardrailReviewHtml, renderMaintainabilityHtml, renderMergeRiskHtml } from '../src/report-pages.ts';
import { assessFeasibility, renderFeasibilityCard, renderFeasibilityHtml, renderFeasibilityMarkdown } from '../src/feasibility.ts';
import type { FeasibilityRecord } from '../src/feasibility.ts';

const usage = `Usage: r8stack <command> [options]

Start here (docs/getting-started.md):
  r8stack doctor [--json]
  r8stack init   [--config r8stack.verify.json] [--force] [--dry-run] [--json]
  r8stack verify [--config r8stack.verify.json] [--check <id>]... [--flow <feature-map flow id>]... [--out .r8stack/evidence] [--json]
  r8stack assess [--receipt .r8stack/evidence/receipt.json] [--require <id>]... [--require-criterion <id>]... [--max-age-ms <n>]
                 [--trusted-base <ref> [--config r8stack.verify.json] [--approval <policy-approvals.json>] [--author <id>]...] [--json]
  r8stack next   [--receipt .r8stack/evidence/receipt.json] [--state <delivery-state.json>] [--details] [--json]
  r8stack summary [--receipt <path>] [--baseline <receipt>] [--proof <proof.json>]... [--acceptance <acceptance.json>]
                  [--frontend <frontend-report.json>] [--notes <notes.json>] [--head <sha>] [--require <id>]...
                  [--artifact-base-url <url>] [--merge-risk <assessment.json>] [--format markdown|text] [--html <page.html>] [--json]
  r8stack proof  --config <proof.json> [--out .r8stack/proof] [--json]

More commands (docs/cli.md groups them by job):
  r8stack flows  --feature-map <feature-map.json> [--config r8stack.verify.json] [--receipt <path>] [--json]
  r8stack mutants --report <stryker mutation.json> [--status Survived]... [--json]
  r8stack agent-run --spec <agent-run.json> [--allow-paid-run] [--out .r8stack/agent-runs]
  r8stack agent-pair --baseline <agent-run.json> --candidate <agent-run.json>
  r8stack frontend --config <frontend.json> [--out .r8stack/frontend] [--json]
  r8stack review --base <ref> [--head HEAD] [--config r8stack.review.json] [--acceptance <file>] [--author <id>]... [--json]
  r8stack merge-risk --base <ref> [--head HEAD] [--config r8stack.review.json] [--receipt <path>] [--findings <file>] [--rollback <file>]
                  [--previous <assessment.json>] [--shared <glob>]... [--out <assessment.json>] [--format markdown|text] [--html <page.html>] [--json]
  r8stack review-packet --base <ref> --requirements <requirements.json> [--head HEAD] [--receipt <path>] [--out <packet.json>]
  r8stack hooks  --agent claude-code|codex [--config r8stack.verify.json] [--settings <agent hook file>] [--json]
  r8stack hook   after-edit|task-complete|session-end --agent claude-code|codex [--config r8stack.verify.json]  (reads the hook input on stdin)
  r8stack smoke  --config <smoke.json> [--approved <sha>] [--out .r8stack/deployment] [--json]
  r8stack dashboard [--dir .r8stack] [--receipt <path>]... [--comparison <file>]... [--head <sha>] [--out .r8stack/dashboard/index.html] [--json]
  r8stack provenance --manifest <provenance.json> [--package package.json] [--json]
  r8stack prototype --record <prototype.json> [--json]
  r8stack fidelity --config <fidelity.json> [--out .r8stack/fidelity] [--json]
  r8stack demo --config <demo.json> [--out .r8stack/demos] [--json]
  r8stack invariants --registry <invariants.json> [--json]
  r8stack clarify --record <requirements.json> [--previous <approved requirements.json>] [--intent-out <intent.json> --base <sha>] [--json]
  r8stack contract init    [--contract r8stack.contract.json] [--feature-map <file>] [--requirements <file>] [--dry-run] [--force] [--json]
  r8stack contract check   [--contract r8stack.contract.json] --base <ref> [--head HEAD] [--receipt <path>]... [--feasibility <report.json>]...
                           [--registry <invariants.json>] [--review-config r8stack.review.json] [--html <page.html>] [--json]
  r8stack contract approve --by <person> [--contract r8stack.contract.json]
  r8stack architecture [<dir>...] [--validations <validations.json>] [--out .r8stack/architecture] [--json]
  r8stack feasibility --record <feasibility.json> [--requirements <requirements.json>] [--out .r8stack/feasibility] [--format markdown|text] [--json]
  r8stack drift --intent <intent.json> [--base <sha>] [--head <rev>] [--spec <current-ticket.json>] [--json]
  r8stack mine --feedback <feedback.json> [--names <a,b>] [--json]
  r8stack review-guardrails --registry <invariants.json> [--observations <file>] [--shadow <record.json>]... [--feedback <feedback.json>] [--html <page.html>] [--json]
  r8stack decision (--from <draft.json>... | --git <range> --project <name>) [--dir docs/decisions] [--json]
  r8stack visual --config <visual.json> [--out .r8stack/visual] [--receipt <receipt.json>] [--pr <number>] [--allow-dirty] [--json]
  r8stack context --request <request.json> [--out .r8stack/context] [--json]
  r8stack doc-pilot (--log <pilot-log.json> | --decisions <dir> --since <date> --until <date>) [--json]
  r8stack context-audit [--dir .] [--out .r8stack/context-audit] [--json]
  r8stack context-compare --tasks <pinned-tasks.json> [--out .r8stack/context-compare] [--json]
  r8stack decision-index --source <project>=<dir>... --themes <themes.json> [--registry <invariants.json>] [--feedback <feedback.json>] [--out <dir>]
  r8stack decision-find --source <project>=<dir>... --themes <themes.json> [--theme <id>] [--since <date>] [--until <date>] [--project <name>]
                  [--capability <id>] [--environment <id>] [--at <date>] [--json]
  r8stack shadow --registry <invariants.json> --rule <id> [--ai-review <observations.json>] [--out .r8stack/shadow] [--json]
  r8stack maintainability (--base <ref> [--head <rev>] | --diff <file.diff>) [--html <page.html>] [--json]
  r8stack merge-risk --cases <cases.json> --policy <policy.json> [--config r8stack.review.json] [--json]   (policy in shadow mode)`;

const defaultOut = '.r8stack/evidence';

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const { values, positionals } = parseArgs({
    args: rest,
    options: {
      config: { type: 'string' },
      check: { type: 'string', multiple: true },
      flow: { type: 'string', multiple: true },
      state: { type: 'string' },
      details: { type: 'boolean' },
      'feature-map': { type: 'string' },
      out: { type: 'string' },
      receipt: { type: 'string', multiple: true },
      comparison: { type: 'string', multiple: true },
      dir: { type: 'string' },
      require: { type: 'string', multiple: true },
      'require-criterion': { type: 'string', multiple: true },
      'max-age-ms': { type: 'string' },
      json: { type: 'boolean' },
      spec: { type: 'string' },
      baseline: { type: 'string' },
      proof: { type: 'string', multiple: true },
      report: { type: 'string' },
      status: { type: 'string', multiple: true },
      shadow: { type: 'string', multiple: true },
      observations: { type: 'string' },
      head: { type: 'string' },
      'artifact-base-url': { type: 'string' },
      acceptance: { type: 'string' },
      frontend: { type: 'string' },
      notes: { type: 'string' },
      format: { type: 'string' },
      html: { type: 'string' },
      'allow-paid-run': { type: 'boolean' },
      base: { type: 'string' },
      author: { type: 'string', multiple: true },
      approved: { type: 'string' },
      candidate: { type: 'string' },
      manifest: { type: 'string' },
      record: { type: 'string' },
      package: { type: 'string' },
      registry: { type: 'string' },
      rule: { type: 'string' },
      intent: { type: 'string' },
      previous: { type: 'string' },
      contract: { type: 'string' },
      requirements: { type: 'string' },
      feasibility: { type: 'string', multiple: true },
      'review-config': { type: 'string' },
      by: { type: 'string' },
      validations: { type: 'string' },
      'intent-out': { type: 'string' },
      feedback: { type: 'string' },
      from: { type: 'string', multiple: true },
      git: { type: 'string' },
      project: { type: 'string' },
      pr: { type: 'string' },
      request: { type: 'string' },
      source: { type: 'string', multiple: true },
      themes: { type: 'string' },
      theme: { type: 'string' },
      since: { type: 'string' },
      until: { type: 'string' },
      tasks: { type: 'string' },
      log: { type: 'string' },
      decisions: { type: 'string' },
      capability: { type: 'string' },
      environment: { type: 'string' },
      at: { type: 'string' },
      'allow-dirty': { type: 'boolean' },
      names: { type: 'string' },
      'ai-review': { type: 'string' },
      diff: { type: 'string' },
      cases: { type: 'string' },
      policy: { type: 'string' },
      force: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'merge-risk': { type: 'string' },
      findings: { type: 'string' },
      rollback: { type: 'string' },
      'trusted-base': { type: 'string' },
      agent: { type: 'string' },
      settings: { type: 'string' },
      approval: { type: 'string' },
      shared: { type: 'string', multiple: true },
      help: { type: 'boolean' }
    },
    allowPositionals: command === 'contract' || command === 'architecture' || command === 'hook'
  });
  const cwd = process.cwd();
  if (command === undefined || values.help || command === 'help' || command === '--help' || command === '-h') { console.log(usage); return command === undefined ? 3 : 0; }

  if (command === 'doctor') {
    const { loadPlaywright } = await import('../src/frontend-check.ts');
    const playwright = loadPlaywright();
    // Loading the package is not enough: its browser may not be installed.
    let browserLaunch: string | null | undefined;
    if (playwright !== null) {
      try {
        const browser = await playwright.chromium.launch({ timeout: 30_000 });
        await browser.close();
        browserLaunch = null;
      } catch (error) {
        browserLaunch = (error as Error).message;
      }
    }
    const report = await runDoctor({ cwd, playwrightAvailable: playwright !== null, browserLaunch });
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      const mark = { ok: 'ok      ', missing: 'MISSING ', optional: 'optional', partial: 'partial ' } as const;
      for (const check of report.checks) console.log(`${mark[check.status]} ${check.detail}${check.fix ? `\n         -> ${check.fix}` : ''}`);
      console.log(report.ready ? 'ready: run r8stack verify' : 'not ready: fix the MISSING lines first');
    }
    return report.ready ? 0 : 3;
  }

  if (command === 'init') {
    const target = resolve(values.config ?? 'r8stack.verify.json');
    const proposal = await proposeConfigFor(cwd);
    if (values.json) { console.log(JSON.stringify(proposal, null, 2)); return proposal.config === null ? 3 : 0; }
    for (const note of proposal.notes) console.error(`- ${note}`);
    if (proposal.config === null) return 3;
    const text = `${JSON.stringify(proposal.config, null, 2)}\n`;
    if (values['dry-run']) { console.log(text.trimEnd()); return 0; }
    if (existsSync(target) && !values.force) { console.error(`${target} already exists; nothing written (use --force to replace it, or --dry-run to compare)`); return 3; }
    await writeFile(target, text);
    console.error(`wrote ${target}`);
    // Receipts and logs go to .r8stack/. Left untracked, they would make the
    // tree dirty and every later receipt incomplete, so init ignores them.
    const ignored = spawnSync('git', ['check-ignore', '-q', '.r8stack/evidence/receipt.json'], { cwd });
    if (ignored.status === 1) {
      const gitignore = join(cwd, '.gitignore');
      const current = existsSync(gitignore) ? await readFile(gitignore, 'utf8') : '';
      await writeFile(gitignore, `${current}${current === '' || current.endsWith('\n') ? '' : '\n'}.r8stack/\n`);
      console.error(`added .r8stack/ to ${gitignore} (r8stack writes receipts and logs there)`);
    }
    console.error('Next: review the commands, commit the config (and .gitignore), then run: r8stack verify\nA receipt describes a commit, so verify reports incomplete while files are uncommitted.');
    return 0;
  }

  if (command === 'verify') {
    const configFile = values.config ?? 'r8stack.verify.json';
    const config = await loadConfig(resolve(configFile));
    const progress = values.json ? undefined : printProgress;
    let run;
    try {
      run = await runVerification({ cwd, config, only: values.check, flows: values.flow, outputDir: values.out ?? defaultOut, onProgress: progress, handleSignals: true, configPath: configFile });
    } catch (error) {
      if (!(error instanceof LockHeldError)) throw error;
      console.error(`r8stack: ${error.message}`);
      return 2;
    }
    const { receipt, receiptPath } = run;
    const assessment = await assessEvidence(receipt, { currentRevision: receipt.revision, currentDirty: receipt.dirty });
    if (values.json) console.log(JSON.stringify({ receipt: receiptPath, assessment }, null, 2));
    else console.error(`receipt: ${receiptPath}\nverdict: ${assessment.verdict}${assessment.reasons.length ? `\n- ${assessment.reasons.join('\n- ')}` : ''}`);
    return exitCode(assessment.verdict);
  }

  if (command === 'assess' || command === 'next') {
    const receiptPath = resolve(values.receipt?.[0] ?? join(defaultOut, 'receipt.json'));
    const receipt = await readJsonOrNull(receiptPath) as EvidenceReceipt | null;
    const git = readGitState(cwd);
    const currentDirty = git.dirtyPaths.length > 0;
    const maxAgeMs = values['max-age-ms'] === undefined ? undefined : Number(values['max-age-ms']);
    const assessment = await assessEvidence(receipt, { currentRevision: git.revision, currentDirty, requiredChecks: values.require, requiredCriteria: values['require-criterion'], maxAgeMs, artifactRoot: receipt === null ? undefined : join(receiptPath, '..') });
    if (command === 'assess' && values['trusted-base'] !== undefined) {
      const trustedBase = readRevision(cwd, values['trusted-base']);
      const approvals = values.approval === undefined ? [] : (JSON.parse(await readFile(resolve(values.approval), 'utf8')) as { approvals: PolicyApproval[] }).approvals;
      const authors = receipt === null ? [] : [...readAuthors(cwd, trustedBase, receipt.revision), ...(values.author ?? [])];
      const trust = await assessTrust(receipt, { cwd, trustedBase, configPath: values.config ?? 'r8stack.verify.json', approvals, authors, evidence: assessment });
      if (values.json) console.log(JSON.stringify({ ...assessment, trust }, null, 2));
      else {
        console.log(`state: ${assessment.state}\nverdict: ${trust.verdict === 'blocked' ? 'blocked' : assessment.verdict}${[...assessment.violations, ...assessment.reasons, ...trust.reasons].map(line => `\n- ${line}`).join('')}`);
        console.log(`trust: ${trust.verdict} against ${trustedBase.slice(0, 12)} (${trust.required_checks.length} required check(s)${trust.policy_changes.length ? `, policy changes: ${trust.policy_changes.join(', ')}` : ''})`);
      }
      if (trust.verdict === 'blocked') return 2;
      return assessment.state === 'current' ? exitCode(assessment.verdict) : 2;
    }
    if (command === 'assess') {
      if (values.json) console.log(JSON.stringify(assessment, null, 2));
      else {
        console.log(`state: ${assessment.state}\nverdict: ${assessment.verdict}${[...assessment.violations, ...assessment.reasons].map(line => `\n- ${line}`).join('')}`);
        for (const criterion of assessment.criteria ?? []) console.log(`criterion ${criterion.id}: ${criterion.status}`);
        if (assessment.deployment) console.log(`deployment: ${assessment.deployment.status} (${assessment.deployment.verdict})${assessment.deployment.reasons.map(line => `\n- ${line}`).join('')}`);
      }
      return assessment.state === 'current' ? exitCode(assessment.verdict) : 2;
    }
    const evidenceDir = join(receiptPath, '..');
    const events = await readFile(join(evidenceDir, 'events.jsonl'), 'utf8').catch(() => null);
    let delivery: DeliveryState | null = null;
    if (values.state !== undefined) {
      const parsed = await readJsonOrNull(resolve(values.state));
      const violations = validateDeliveryState(parsed);
      if (violations.length > 0) throw new Error(`invalid delivery state:\n- ${violations.join('\n- ')}`);
      delivery = parsed as DeliveryState;
    }
    const lock = await readLock(evidenceDir);
    const action = nextAction(assessment, receipt, { interruption: detectInterruption(events, git.revision), currentDirty, currentRevision: git.revision, delivery, lock });
    if (values.json) console.log(JSON.stringify(action, null, 2));
    else {
      // Concise by default: one verified next action. Details on demand.
      console.log(`next: ${action.action} [${action.control}] ${action.summary}`);
      if (values.details) console.log(`${action.details.map(line => `- ${line}`).join('\n')}${action.details.length ? '\n' : ''}outcome: ${action.outcome}\nkey: ${action.key}`);
      else if (action.details.length > 0) console.log(`(${action.details.length} detail(s): --details)`);
      console.log(`Always needs owner approval: ${action.approval_required_for.join(', ')}`);
    }
    return action.outcome === 'ready-for-review' ? 0 : action.outcome === 'recoverable' || action.outcome === 'waiting' ? 2 : 1;
  }

  if (command === 'flows') {
    if (values['feature-map'] === undefined) throw new Error('flows needs --feature-map <feature-map.json>');
    const featureMap = JSON.parse(await readFile(resolve(values['feature-map']), 'utf8'));
    const config = await loadConfig(resolve(values.config ?? 'r8stack.verify.json'));
    const receiptPath = resolve(values.receipt?.[0] ?? join(defaultOut, 'receipt.json'));
    const receipt = await readJsonOrNull(receiptPath) as EvidenceReceipt | null;
    const git = readGitState(cwd);
    const assessment = await assessEvidence(receipt, { currentRevision: git.revision, currentDirty: git.dirtyPaths.length > 0, artifactRoot: receipt === null ? undefined : join(receiptPath, '..') });
    const report = linkFlows(featureMap, config, receipt, assessment);
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      for (const flow of report.flows) console.log(`${flow.status.padEnd(15)} ${flow.id} (${flow.criticality})${flow.checks.length ? `: ${flow.checks.map(check => `${check.id}=${check.status}`).join(', ')}` : ''}`);
      for (const violation of report.violations) console.log(`config: ${violation}`);
      console.log(`verdict: ${report.verdict}`);
    }
    return report.verdict === 'verified' ? 0 : report.verdict === 'failed' ? 1 : 2;
  }

  if (command === 'proof') {
    if (values.config === undefined) throw new Error('proof needs --config <proof.json>');
    const config = JSON.parse(await readFile(resolve(values.config), 'utf8')) as ProofConfig;
    const violations = validateProofConfig(config);
    if (violations.length > 0) throw new Error(`invalid proof config:\n- ${violations.join('\n- ')}`);
    const outputDir = values.out ?? '.r8stack/proof';
    if (!values.json) console.error(`r8stack proof: ${config.name} (working → broken → restored in disposable worktrees)`);
    const record = await proveRegression(cwd, config, outputDir);
    const recordPath = await writeProofRecord(record, outputDir);
    if (values.json) console.log(JSON.stringify(record, null, 2));
    else {
      if (record.stryker) console.error(`stryker mutant ${record.stryker.mutant} (${record.stryker.mutator}, ${record.stryker.file}): Stryker said ${record.stryker.status}`);
      for (const run of record.runs) console.error(`${run.phase.padEnd(8)} ${run.variant ? `"${run.variant}" ` : ''}${run.result.status}${run.intended_failure_observed === undefined ? '' : run.intended_failure_observed ? ' (intended assertion)' : ' (not the intended assertion)'} in ${(run.result.duration_ms / 1000).toFixed(1)}s`);
      console.error(`result: ${record.classification}: ${record.reason}\nrecord: ${recordPath}`);
      if (record.stryker?.agrees === false) console.error(record.stryker.status === 'Killed' ? 'note: Stryker counted this mutant as killed, but not by the intended assertion; read the broken run log' : `note: Stryker said ${record.stryker.status}; the tests changed since the report or Stryker ran another command, so rerun Stryker to refresh it`);
      if (!record.cleanup.worktrees_removed || !record.cleanup.original_checkout_unchanged) console.error('warning: cleanup incomplete; inspect git worktree list and git status');
    }
    return record.classification === 'caught' ? 0 : record.classification === 'missed' ? 1 : 2;
  }

  if (command === 'mutants') {
    if (values.report === undefined) throw new Error('mutants needs --report <mutation.json> (Stryker json reporter)');
    const mutants = listMutants(await readStrykerReport(resolve(values.report)), values.status);
    if (values.json) console.log(JSON.stringify(mutants, null, 2));
    else {
      for (const mutant of mutants) console.log(`${mutant.id.padStart(5)} ${mutant.status.padEnd(9)} ${mutant.file}:${mutant.line} ${mutant.mutator} -> ${JSON.stringify(mutant.replacement.length > 60 ? `${mutant.replacement.slice(0, 57)}...` : mutant.replacement)}`);
      console.error(`${mutants.length} mutant(s). Prove one with a proof config whose defect is { "kind": "stryker", "report": "${values.report}", "mutant": "<id>" }.`);
    }
    return 0;
  }

  if (command === 'agent-run') {
    if (values.spec === undefined) throw new Error('agent-run needs --spec <agent-run.json>');
    const spec = JSON.parse(await readFile(resolve(values.spec), 'utf8')) as AgentRunSpec;
    const violations = validateSpec(spec);
    if (violations.length > 0) throw new Error(`invalid agent run spec:\n- ${violations.join('\n- ')}`);
    const outputDir = values.out ?? '.r8stack/agent-runs';
    console.error(`planned: 1 ${spec.agent} run, model ${spec.model}, timeout ${spec.budget.timeout_ms} ms${spec.budget.max_usd !== undefined ? `, max $${spec.budget.max_usd}` : ''}`);
    const record = await runAgentCase(spec, { outputDir, allowPaidRun: values['allow-paid-run'] === true });
    const recordPath = join(resolve(outputDir), `${runId(spec)}.json`);
    await writeFile(recordPath, `${JSON.stringify(record, null, 2)}\n`);
    console.error(`status: ${record.status}\nreason: ${record.reason}\nrecord: ${recordPath}`);
    return record.status === 'complete' ? 0 : record.status === 'skipped' ? 4 : 2;
  }

  if (command === 'agent-pair') {
    // Checks a baseline/candidate pair before any paid run: valid specs and
    // exactly one changed variable. Runs nothing.
    if (values.baseline === undefined || values.candidate === undefined) throw new Error('agent-pair needs --baseline <agent-run.json> --candidate <agent-run.json>');
    const [baseline, candidate] = await Promise.all([values.baseline, values.candidate].map(async path => JSON.parse(await readFile(resolve(path), 'utf8')) as AgentRunSpec));
    const violations = [...validateSpec(baseline).map(v => `baseline: ${v}`), ...validateSpec(candidate).map(v => `candidate: ${v}`)];
    const pair = violations.length === 0 ? comparePair(baseline, candidate) : { changed: [], violations: [] };
    const all = [...violations, ...pair.violations];
    if (values.json) console.log(JSON.stringify({ changed: pair.changed, violations: all }, null, 2));
    else console.error(all.length === 0 ? `pair ok: only ${pair.changed[0]} changes` : `pair invalid:\n- ${all.join('\n- ')}`);
    return all.length === 0 ? 0 : 1;
  }

  if (command === 'summary') {
    const format = values.format ?? 'markdown';
    if (format !== 'markdown' && format !== 'text') throw new Error('--format must be markdown or text');
    const receiptPath = resolve(values.receipt?.[0] ?? join(defaultOut, 'receipt.json'));
    const receipt = await readJsonOrNull(receiptPath) as EvidenceReceipt | null;
    const baselineReceipt = values.baseline === undefined ? undefined : await readJsonOrNull(resolve(values.baseline)) as EvidenceReceipt | null;
    const proofs = await Promise.all((values.proof ?? []).map(async path => JSON.parse(await readFile(resolve(path), 'utf8'))));
    const acceptance = values.acceptance === undefined ? undefined : JSON.parse(await readFile(resolve(values.acceptance), 'utf8')) as AcceptanceMap;
    const frontend = values.frontend === undefined ? undefined : await readFile(resolve(values.frontend)).then(content => ({ report: JSON.parse(content.toString('utf8')) as FrontendReport, sha256: sha256(content) }));
    const authorNotes = values.notes === undefined ? undefined : JSON.parse(await readFile(resolve(values.notes), 'utf8')) as AuthorNotes;
    const headSha = values.head ?? readGitState(cwd).revision;
    const mergeRisk = values['merge-risk'] === undefined ? undefined : JSON.parse(await readFile(resolve(values['merge-risk']), 'utf8')) as MergeRiskAssessment;
    const summary = await buildSummary({ headSha, receipt, baselineReceipt, proofs, acceptance, frontend, authorNotes, mergeRisk, artifactBaseUrl: values['artifact-base-url'], artifactRoot: receipt === null ? undefined : dirname(receiptPath), requiredChecks: values.require });
    await writeHtml(values.html, summary.html);
    console.log(values.json ? JSON.stringify(summary.machine, null, 2) : format === 'text' ? summary.text : summary.markdown);
    return summary.verdict === 'verified' ? 0 : summary.verdict === 'failed' || summary.verdict === 'blocked' ? 1 : 2;
  }

  if (command === 'frontend') {
    if (values.config === undefined) throw new Error('frontend needs --config <frontend.json>');
    const configPath = resolve(values.config);
    const config = JSON.parse(await readFile(configPath, 'utf8')) as FrontendConfig;
    const violations = validateFrontendConfig(config);
    if (violations.length > 0) throw new Error(`invalid frontend config:\n- ${violations.join('\n- ')}`);
    const outputDir = values.out ?? '.r8stack/frontend';
    const report = await runFrontendChecks(config, { outputDir, baseDir: cwd });
    const reportPath = await writeFrontendReport(report, outputDir);
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      for (const check of report.checks.filter(item => item.status === 'skipped')) console.error(`skipped ${check.rule}: ${check.reason}`);
      for (const finding of report.findings) console.error(`${finding.kind === 'deterministic' ? 'FAIL' : 'review'} ${finding.page}@${finding.viewport} ${finding.rule}: ${finding.message}${finding.selector ? ` (${finding.selector})` : ''}`);
      console.error(`verdict: ${report.verdict} (${report.deterministic_findings} deterministic, ${report.heuristic_findings} for human review)\nreport: ${reportPath}`);
    }
    return report.verdict === 'passed' ? 0 : report.verdict === 'failed' ? 1 : 2;
  }

  if (command === 'review') {
    if (values.base === undefined) throw new Error('review needs --base <ref> (the branch the change will merge into)');
    const config = JSON.parse(await readFile(resolve(values.config ?? 'r8stack.review.json'), 'utf8')) as ReviewConfig;
    const violations = validateReviewConfig(config);
    if (violations.length > 0) throw new Error(`invalid review config:\n- ${violations.join('\n- ')}`);
    const head = readRevision(cwd, values.head ?? 'HEAD');
    const base = readRevision(cwd, values.base);
    const acceptanceFile = values.acceptance === undefined ? undefined : JSON.parse(await readFile(resolve(values.acceptance), 'utf8')) as { acceptances?: RiskAcceptance[] };
    const report = buildReviewReport({
      files: readChangedFiles(cwd, base, head), config, base, head,
      authors: [...readAuthors(cwd, base, head), ...(values.author ?? [])],
      acceptances: acceptanceFile?.acceptances ?? []
    });
    console.log(values.json ? JSON.stringify(report, null, 2) : renderReviewMarkdown(report));
    return report.outcome === 'human-review-required' ? 2 : 0;
  }

  // merge-risk with --cases runs the PER-393 policy in shadow mode over labeled cases;
  // without it, it assesses the current change on five dimensions (PER-326).
  if (command === 'merge-risk' && values.cases !== undefined) {
    if (values.policy === undefined) throw new Error('merge-risk --cases needs --policy <policy.json>');
    const read = async (path: string) => JSON.parse(await readFile(resolve(path), 'utf8'));
    const cases = (await read(values.cases)).cases as LabeledMergeCase[];
    const record = shadowMergeRisk(cases, await read(values.policy) as MergeRiskPolicy, await read(values.config ?? 'r8stack.review.json') as ReviewConfig);
    if (values.json) console.log(JSON.stringify(record, null, 2));
    else {
      for (const item of record.cases) console.log(`${item.agrees ? 'ok      ' : 'MISMATCH'} ${item.label.padEnd(5)} → ${item.outcome.padEnd(24)} ${item.id}${item.reasons.length > 0 ? `: ${item.reasons[0]}` : ''}`);
      console.log(`advisory shadow run, ${record.cases.length} cases: unsafe approvals ${record.unsafe_approvals.length} (rate ${record.unsafe_approval_rate ?? 'n/a'}), false escalations ${record.false_escalations.length} (rate ${record.false_escalation_rate ?? 'n/a'})\ndecision: ${record.decision}: ${record.decision_reason}\nThis never merges; the best outcome is ready for a human decision.`);
    }
    return 0;
  }

  if (command === 'merge-risk') {
    if (values.base === undefined) throw new Error('merge-risk needs --base <ref> (the branch the change will merge into)');
    const format = values.format ?? 'markdown';
    if (format !== 'markdown' && format !== 'text') throw new Error('--format must be markdown or text');
    const config = JSON.parse(await readFile(resolve(values.config ?? 'r8stack.review.json'), 'utf8')) as ReviewConfig;
    const violations = validateReviewConfig(config);
    if (violations.length > 0) throw new Error(`invalid review config:\n- ${violations.join('\n- ')}`);
    const head = readRevision(cwd, values.head ?? 'HEAD');
    const base = readRevision(cwd, values.base);
    const changed = readChangedFiles(cwd, base, head);
    const authors = [...readAuthors(cwd, base, head), ...(values.author ?? [])];
    const review = buildReviewReport({ files: changed, config, base, head, authors });
    const numstat = gitFields(cwd, ['diff', '--numstat', '--no-renames', `${base}...${head}`]);
    // With -z each record is "added<TAB>removed<TAB>path"; the path is raw and may itself hold a tab.
    const rows = numstat.ok ? numstat.fields.map(record => { const [added, removed, ...path] = record.split('\t'); return [added, removed, path.join('\t')]; }) : null;
    const sharedGlobs = (values.shared ?? []).map(globToRegExp);
    const diff = rows === null ? null : {
      files: rows.map(row => row[2]),
      added_lines: rows.reduce((sum, row) => sum + (Number(row[0]) || 0), 0),
      removed_lines: rows.reduce((sum, row) => sum + (Number(row[1]) || 0), 0),
      test_added_lines: rows.filter(row => isTestPath(row[2])).reduce((sum, row) => sum + (Number(row[0]) || 0), 0),
      test_removed_lines: rows.filter(row => isTestPath(row[2])).reduce((sum, row) => sum + (Number(row[1]) || 0), 0),
      shared_paths_touched: rows.map(row => row[2]).filter(path => sharedGlobs.some(glob => glob.test(path)))
    };
    const receiptPath = resolve(values.receipt?.[0] ?? join(defaultOut, 'receipt.json'));
    const receipt = await readJsonOrNull(receiptPath) as EvidenceReceipt | null;
    const git = readGitState(cwd);
    const evidence = await assessEvidence(receipt, { currentRevision: head, currentDirty: head === git.revision && git.dirtyPaths.length > 0, artifactRoot: receipt === null ? undefined : dirname(receiptPath) });
    const findings = values.findings === undefined ? [] : (JSON.parse(await readFile(resolve(values.findings), 'utf8')) as { findings: Finding[] }).findings;
    const rollback = values.rollback === undefined ? null : JSON.parse(await readFile(resolve(values.rollback), 'utf8')) as RollbackPlan;
    const input = { revision: head, base, scope: values.project ?? 'this change', review, diff, evidence: { state: evidence.state, verdict: evidence.verdict }, findings, rollback, assessed_by: 'r8stack' };
    const previous = values.previous === undefined ? null : JSON.parse(await readFile(resolve(values.previous), 'utf8')) as MergeRiskAssessment;
    const assessment = previous === null ? assessMergeRisk(input) : reassess(previous, input);
    if (values.out !== undefined) { await mkdir(dirname(resolve(values.out)), { recursive: true }); await writeFile(resolve(values.out), `${JSON.stringify(assessment, null, 2)}\n`); }
    const card = renderMergeRisk(assessment);
    await writeHtml(values.html, renderMergeRiskHtml(assessment));
    console.log(values.json ? JSON.stringify(assessment, null, 2) : format === 'text' ? card.text : card.markdown);
    return assessment.route === 'advisory-eligible' ? 0 : assessment.route === 'human-review' ? 2 : 1;
  }

  if (command === 'review-packet') {
    if (values.base === undefined || values.requirements === undefined) throw new Error('review-packet needs --base <ref> and --requirements <requirements.json>');
    const head = readRevision(cwd, values.head ?? 'HEAD');
    const base = readRevision(cwd, values.base);
    const requirementsFile = JSON.parse(await readFile(resolve(values.requirements), 'utf8')) as Pick<PacketInput, 'requirements' | 'implementer'>;
    const diff = spawnSync('git', ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', `${base}...${head}`], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (diff.status !== 0) throw new Error(`git diff failed: ${diff.stderr.trim()}`);
    const receiptPath = resolve(values.receipt?.[0] ?? join(defaultOut, 'receipt.json'));
    const receipt = await readJsonOrNull(receiptPath) as EvidenceReceipt | null;
    const evidence = receipt === null ? null : (await buildSummary({ headSha: head, receipt, artifactRoot: dirname(receiptPath) })).machine;
    const { packet, problems } = buildReviewPacket({ requirements: requirementsFile.requirements, implementer: requirementsFile.implementer, revision: head, base, diff: diff.stdout, evidence });
    if (packet === null) { console.error(`no packet:\n- ${problems.join('\n- ')}`); return 1; }
    const text = `${JSON.stringify(packet, null, 2)}\n`;
    if (values.out !== undefined) { await mkdir(dirname(resolve(values.out)), { recursive: true }); await writeFile(resolve(values.out), text); console.error(`wrote ${values.out}${packet.excluded.length ? ` (left out on purpose: ${packet.excluded.join(', ')})` : ''}`); }
    else console.log(text.trimEnd());
    return 0;
  }

  if (command === 'hooks' || command === 'hook') {
    const agent = values.agent as Agent;
    if (!(AGENTS as readonly string[]).includes(agent)) throw new Error(`${command} needs --agent ${AGENTS.join('|')}`);
    const config = await loadConfig(resolve(values.config ?? 'r8stack.verify.json'));
    const violations = validateHooksConfig(config.hooks, config);
    if (violations.length > 0) throw new Error(`invalid hooks config:\n- ${violations.join('\n- ')}`);
    if (command === 'hooks') {
      const settings = hookSettings(agent);
      const installed = values.settings === undefined ? null : await readJsonOrNull(resolve(values.settings));
      const missing = values.settings === undefined ? null : missingHooks(agent, installed);
      if (values.json) { console.log(JSON.stringify({ agent, support: SUPPORT[agent], settings, missing }, null, 2)); return missing !== null && missing.length > 0 ? 2 : 0; }
      for (const [moment, support] of Object.entries(SUPPORT[agent])) console.log(`${moment}: ${support.supported ? `${support.event}${support.matcher ? ` (${support.matcher})` : ''}, blocks: ${support.blocks}` : `not supported - ${support.note}`}`);
      console.log(`\nAdd to ${agent === 'codex' ? '.codex/hooks.json' : '.claude/settings.json'} (r8stack does not edit it for you):\n${JSON.stringify(settings, null, 2)}`);
      if (missing !== null) console.log(missing.length === 0 ? '\ninstalled: both hooks found' : `\nmissing in ${values.settings}: ${missing.join(', ')}. Until they are added, run r8stack verify before handoff.`);
      return missing !== null && missing.length > 0 ? 2 : 0;
    }
    const moment = positionals[0] as HookMoment;
    if (!['after-edit', 'task-complete', 'session-end'].includes(moment)) throw new Error('hook needs after-edit, task-complete or session-end');
    const stdin = await new Promise<string>(resolveInput => { let data = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => { data += chunk; }); process.stdin.on('end', () => resolveInput(data)); });
    let input: Record<string, unknown> = {};
    try { input = stdin.trim() === '' ? {} : JSON.parse(stdin); } catch { console.error('r8stack: hook input is not JSON; nothing checked'); return 0; }
    const outcome = await runHook(moment, agent, input, config, cwd);
    if (outcome.stdout) console.log(outcome.stdout);
    if (outcome.stderr) console.error(outcome.stderr);
    return outcome.exit;
  }

  if (command === 'smoke') {
    if (values.config === undefined) throw new Error('smoke needs --config <smoke.json>');
    const config = JSON.parse(await readFile(resolve(values.config), 'utf8')) as SmokeConfig;
    const approvedRevision = values.approved ?? readGitState(cwd).revision;
    const { deployment, path } = await runSmokeChecks(config, { approvedRevision, outputDir: values.out ?? '.r8stack/deployment' });
    if (values.json) console.log(JSON.stringify(deployment, null, 2));
    else {
      for (const check of deployment.smoke_checks) console.error(`${check.id}: ${check.status}${check.reason ? ` (${check.reason})` : ''}`);
      console.error(`deployment: ${deployment.status} (approved ${approvedRevision.slice(0, 12)}, deployed ${deployment.deployed_revision?.slice(0, 12) ?? 'not matched'})\nreceipt: ${path}\nNo rollback or remediation was attempted.`);
    }
    return deployment.status === 'succeeded' ? 0 : deployment.status === 'failed' ? 1 : 2;
  }

  if (command === 'dashboard') {
    // Read-only: reads local r8stack files and writes one static HTML page. No server, no network.
    let head: string | null = values.head ?? null;
    if (head === null) { try { head = readGitState(cwd).revision; } catch { head = null; } }
    const out = resolve(values.out ?? '.r8stack/dashboard/index.html');
    const model = await collectDashboard({ dir: values.dir ?? '.r8stack', head, receipts: values.receipt, comparisons: values.comparison, linkBase: dirname(out) });
    if (values.json) { console.log(JSON.stringify(model, null, 2)); return 0; }
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, renderDashboardHtml(model));
    const measured = model.metrics.filter(metric => metric.status === 'measured').length;
    console.error(`state: ${model.state}${model.state_reasons.map(reason => `\n- ${reason}`).join('')}\nmetrics: ${measured} of ${model.metrics.length} measured\npage: ${out} (open it in a browser; nothing is uploaded)`);
    return 0;
  }

  if (command === 'provenance') {
    if (values.manifest === undefined) throw new Error('provenance needs --manifest <provenance.json>');
    const manifest = JSON.parse(await readFile(resolve(values.manifest), 'utf8')) as ProvenanceManifest;
    const packageJson = await readJsonOrNull(resolve(values.package ?? 'package.json')) as Record<string, any> | null;
    const report = checkProvenance(manifest, { packageJson });
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      if (packageJson === null) console.error('no package.json read: installed dependencies were not compared with the manifest');
      for (const finding of report.findings) console.error(`${finding.kind === 'deterministic' ? 'FAIL' : 'review'} ${finding.component} ${finding.rule}: ${finding.message}`);
      console.error(`verdict: ${report.verdict} (${report.components} component(s) declared)`);
    }
    return report.verdict === 'passed' ? 0 : 1;
  }

  if (command === 'prototype') {
    if (values.record === undefined) throw new Error('prototype needs --record <prototype.json>');
    const record = JSON.parse(await readFile(resolve(values.record), 'utf8')) as PrototypeRecord;
    const violations = validatePrototypeRecord(record);
    const approved = violations.length === 0 ? approvedVariant(record) : null;
    if (values.json) console.log(JSON.stringify({ valid: violations.length === 0, violations, approved_variant: approved }, null, 2));
    else if (violations.length > 0) console.error(`invalid prototype record:\n- ${violations.join('\n- ')}`);
    else console.error(approved === null ? `valid; decision ${record.decision.status}: no variant approved for production yet` : `valid; variant ${approved} approved by ${record.decision.approved_by} on ${record.decision.approved_at}`);
    return violations.length > 0 ? 3 : approved === null ? 2 : 0;
  }

  if (command === 'fidelity') {
    if (values.config === undefined) throw new Error('fidelity needs --config <fidelity.json>');
    const config = JSON.parse(await readFile(resolve(values.config), 'utf8')) as FidelityConfig;
    const violations = validateFidelityConfig(config);
    if (violations.length > 0) throw new Error(`invalid fidelity config:\n- ${violations.join('\n- ')}`);
    const outputDir = values.out ?? '.r8stack/fidelity';
    const report = await checkFidelity(config, { outputDir, baseDir: cwd });
    const reportPath = await writeFidelityReport(report, outputDir);
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      if (report.verdict === 'skipped') console.error(`skipped: ${report.reason}`);
      for (const finding of report.findings) console.error(`FAIL ${finding.state}@${finding.viewport} ${finding.rule}: ${finding.message}`);
      for (const accepted of report.accepted) console.error(`accepted ${accepted.state}@${accepted.viewport} ${accepted.message}: ${accepted.reason}`);
      console.error(`verdict: ${report.verdict} (variant ${report.variant ?? 'none'}, ${report.compared} comparisons, ${report.accepted.length} documented deviations)\nreport: ${reportPath}`);
    }
    return report.verdict === 'passed' ? 0 : report.verdict === 'failed' ? 1 : 2;
  }

  if (command === 'demo') {
    if (values.config === undefined) throw new Error('demo needs --config <demo.json>');
    const config = await readDemoConfig(values.config);
    const violations = validateDemoConfig(config);
    if (violations.length > 0) throw new Error(`invalid demo config:\n- ${violations.join('\n- ')}`);
    const outputDir = values.out ?? '.r8stack/demos';
    const report = await runDemo(config, { outputDir, baseDir: cwd });
    const reportPath = await writeDemoReport(report, outputDir);
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      if (report.verdict === 'skipped') console.error(`skipped: ${report.reason}`);
      for (const finding of report.findings) console.error(`FAIL step ${finding.step} ${finding.rule}: ${finding.message}`);
      console.error(`verdict: ${report.verdict} (${report.frames.length} frames, ${report.runs} replays)\nstoryboard: ${join(outputDir, `${report.id}-storyboard.md`)}\nreport: ${reportPath}`);
    }
    return report.verdict === 'passed' ? 0 : report.verdict === 'failed' ? 1 : 2;
  }

  if (command === 'invariants') {
    if (values.registry === undefined) throw new Error('invariants needs --registry <invariants.json>');
    const registry = JSON.parse(await readFile(resolve(values.registry), 'utf8')) as InvariantRegistry;
    const assessment = assessRegistry(registry);
    if (values.json) console.log(JSON.stringify(assessment, null, 2));
    else {
      const lines = [
        ...assessment.violations.map(line => `invalid: ${line}`),
        ...assessment.conflicts.map(item => `${item.kind}: ${item.detail}`),
        ...assessment.overdue_reviews.map(line => `review overdue: ${line}`),
        ...assessment.expired_exceptions.map(line => `exception expired: ${line}`)
      ];
      console.log(`${registry.rules?.length ?? 0} rule(s), ${assessment.active_exceptions.length} active exception(s)${lines.map(line => `\n- ${line}`).join('')}`);
    }
    if (assessment.violations.length > 0) return 1;
    return assessment.conflicts.length + assessment.overdue_reviews.length + assessment.expired_exceptions.length > 0 ? 2 : 0;
  }

  if (command === 'clarify') {
    if (values.record === undefined) throw new Error('clarify needs --record <requirements.json>');
    const record = JSON.parse(await readFile(resolve(values.record), 'utf8')) as RequirementsRecord;
    const previous = values.previous === undefined ? undefined : JSON.parse(await readFile(resolve(values.previous), 'utf8')) as RequirementsRecord;
    const assessment = assessRequirements(record, { previous });
    const ready = assessment.outcome === 'ready' || assessment.outcome === 'escalate';
    const handoff = ready ? {
      feasibility: capabilitiesNeedingProof(record).map(cap => cap.id),
      review: preliminaryReview(record)
    } : null;
    if (values['intent-out'] !== undefined) {
      if (!ready) throw new Error(`no intent record written: the refinement is ${assessment.outcome}, not approved and answered`);
      if (values.base === undefined || !/^[0-9a-f]{40}$/.test(values.base)) throw new Error('--intent-out needs --base <40-character SHA the intent is approved against>');
      const target = resolve(values['intent-out']);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, `${JSON.stringify(toIntentRecord(record, values.base), null, 2)}\n`);
    }
    if (values.json) console.log(JSON.stringify({ ...assessment, handoff }, null, 2));
    else {
      const lines = [`${assessment.ticket ?? 'record'}: ${assessment.outcome}`];
      for (const violation of assessment.violations) lines.push(`- invalid: ${violation}`);
      if (assessment.next_question !== null) {
        const q = assessment.next_question;
        lines.push(`next question (${assessment.open_questions} open, one at a time): ${q.question}`, `  why it matters: ${q.why}`, `  options: ${q.options.join(' | ')}`, `  recommended: ${q.recommended} (a proposal; the owner decides)`);
      }
      for (const item of assessment.escalations) lines.push(`- escalate: ${item}`);
      for (const note of assessment.notes) lines.push(`- ${note}`);
      if (handoff !== null) {
        lines.push(`hand-off: feasibility gate for ${handoff.feasibility.length === 0 ? 'nothing' : handoff.feasibility.join(', ')}; preliminary review ${handoff.review.mode} (${handoff.review.reasons.join('; ')})`);
        if (values['intent-out'] !== undefined) lines.push(`intent record: ${values['intent-out']} (check it later with r8stack drift)`);
      }
      console.log(lines.join('\n'));
    }
    return assessment.outcome === 'ready' || assessment.outcome === 'skipped' ? 0 : assessment.outcome === 'invalid' ? 1 : 2;
  }

  if (command === 'contract') {
    const sub = positionals[0];
    const contractPath = resolve(values.contract ?? CONTRACT_FILE);
    const verifyConfig = await readJsonOrNull(resolve(values.config ?? 'r8stack.verify.json')) as any;
    if (sub === 'init') {
      const packageJson = await readJsonOrNull(join(cwd, 'package.json')) as Record<string, any> | null;
      const previous = await readJsonOrNull(contractPath) as Contract | null;
      if (previous !== null && !values.force && !values['dry-run']) { console.error(`${contractPath} already exists; nothing written (--dry-run to compare, --force to write the next version)`); return 3; }
      const proposal = proposeContract({
        project: typeof packageJson?.name === 'string' ? packageJson.name : relative(dirname(cwd), cwd),
        packageJson,
        verifyConfig,
        routes: await discoverRoutes(cwd),
        featureMap: values['feature-map'] === undefined ? null : JSON.parse(await readFile(resolve(values['feature-map']), 'utf8')),
        requirements: values.requirements === undefined ? null : JSON.parse(await readFile(resolve(values.requirements), 'utf8')),
        previous,
        files: name => existsSync(join(cwd, name)),
        onPath
      });
      if (values.json) { console.log(JSON.stringify(proposal, null, 2)); return proposal.problems.length > 0 ? 1 : 0; }
      for (const problem of proposal.problems) console.error(`- problem: ${problem}`);
      for (const note of proposal.notes) console.error(`- ${note}`);
      const text = `${JSON.stringify(proposal.contract, null, 2)}\n`;
      if (values['dry-run']) console.log(text.trimEnd());
      else { await writeFile(contractPath, text); console.error(`wrote ${contractPath} (version ${proposal.contract.version}, not approved)`); }
      return proposal.problems.length > 0 ? 1 : 0;
    }
    if (sub === 'approve') {
      // Approval records who approved which exact content. It refuses agent
      // identities and agent sessions; a person runs it after reading the file.
      if (values.by === undefined) throw new Error('contract approve needs --by <the person approving>');
      const agentSession = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'CODEX_CI'].find(name => process.env[name] !== undefined);
      if (agentSession !== undefined) { console.error(`refused: this looks like an agent session (${agentSession} is set). A person approves the contract from their own terminal.`); return 3; }
      const contract = JSON.parse(await readFile(contractPath, 'utf8')) as Contract;
      const violations = validateContract({ ...contract, approved: undefined }, { verifyConfig: verifyConfig ?? undefined });
      if (violations.length > 0) { console.error(`not approved, the contract is invalid:\n- ${violations.join('\n- ')}`); return 1; }
      const approved = { ...contract, approved: { by: values.by, at: new Date().toISOString(), sha256: contractHash(contract) } };
      const projectAgents = ((await readJsonOrNull(resolve(values['review-config'] ?? 'r8stack.review.json'))) as ReviewConfig | null)?.agents ?? [];
      const problems = approvalProblems(approved as Contract, [], projectAgents);
      if (problems.length > 0) { console.error(`refused: ${problems.join('; ')}`); return 3; }
      await writeFile(contractPath, `${JSON.stringify(approved, null, 2)}\n`);
      console.error(`approved version ${contract.version} (${approved.approved.sha256.slice(0, 12)}) by ${values.by}`);
      return 0;
    }
    if (sub === 'check') {
      if (values.base === undefined) throw new Error('contract check needs --base <ref of the target branch>');
      const headRef = values.head ?? 'HEAD';
      const headRevision = readRevision(cwd, headRef);
      const baseRevision = readRevision(cwd, values.base);
      const path = relative(cwd, contractPath);
      const receipts = [];
      for (const file of values.receipt ?? [join(defaultOut, 'receipt.json')]) {
        const value = await readJsonOrNull(resolve(file));
        if (value !== null) receipts.push(value as EvidenceReceipt);
      }
      const feasibility: FeasibilityResult[] = [];
      for (const file of values.feasibility ?? []) {
        const report = JSON.parse(await readFile(resolve(file), 'utf8'));
        // An invalid report, one whose intent is not approved, or one with no
        // recommended alternative proves nothing.
        const usable = (report.violations ?? []).length === 0 && report.intent?.approved === true && typeof report.decision?.recommendation === 'string';
        for (const item of report.capabilities ?? []) feasibility.push({ capability: item.id, gate: usable || (item.gate !== 'PASS' && item.gate !== 'EXCEPTED') ? item.gate : 'INCONCLUSIVE', revision: report.revision, evaluated_at: typeof report.evaluated_at === 'string' ? report.evaluated_at : null });
      }
      const reviewConfig = await readJsonOrNull(resolve(values['review-config'] ?? 'r8stack.review.json')) as ReviewConfig | null;
      // What counts as passing is judged with the base branch's verify config,
      // read from git: a change cannot loosen the commands that judge it.
      const configPath = relative(cwd, resolve(values.config ?? 'r8stack.verify.json')).split('\\').join('/');
      const configAt = (revision: string) => {
        const shown = spawnSync('git', ['show', `${revision}:${configPath}`], { cwd, encoding: 'utf8' });
        if (shown.status !== 0) return null;
        try { return JSON.parse(shown.stdout); } catch { return null; }
      };
      const judgingConfig = configAt(baseRevision) ?? configAt(headRevision) ?? { version: 1, checks: [] };
      const result = checkContract({
        head: readContractAt(cwd, headRevision, path),
        base: readContractAt(cwd, baseRevision, path),
        headRevision,
        receipts,
        verifyConfig: judgingConfig,
        changedFiles: readChangedFiles(cwd, baseRevision, headRevision),
        changedSince: revision => pathsChangedSince(cwd, revision, headRevision),
        authors: readAuthors(cwd, baseRevision, headRevision),
        reviewConfig,
        registry: values.registry === undefined ? null : JSON.parse(await readFile(resolve(values.registry), 'utf8')),
        feasibility
      });
      await writeHtml(values.html, renderContractHtml(result));
      if (values.json) console.log(JSON.stringify(result, null, 2));
      else {
        const lines = [`contract ${result.contract.source === 'none' ? 'missing' : `v${result.contract.version} (${result.contract.source}${result.contract.approved ? ', approved' : ', NOT approved'})`}: ${result.outcome}`,
          `risk lane: ${result.lane}${result.lane_reasons.length > 0 ? ` (${result.lane_reasons.slice(0, 3).join('; ')}${result.lane_reasons.length > 3 ? '; ...' : ''})` : ''}; human approval ${result.human_approval}`];
        for (const cap of result.capabilities) lines.push(`- ${cap.gate.padEnd(14)} ${cap.id} [${cap.criticality}] ${cap.environments.map(env => `${env.id}: ${env.status}`).join(', ')}`);
        for (const blocker of result.blockers) lines.push(`  blocker: ${blocker}`);
        for (const violation of result.violations) lines.push(`  invalid: ${violation}`);
        console.log(lines.join('\n'));
      }
      return result.outcome === 'PASS' ? 0 : result.outcome === 'BLOCKED' ? 1 : 2;
    }
    throw new Error('contract needs a subcommand: init, check or approve');
  }

  if (command === 'architecture') {
    // Read-only: proposes refactors as hypotheses, never edits the code.
    const directories = positionals.length > 0 ? positionals : ['src', 'bin', 'scripts', 'test'].filter(dir => existsSync(join(cwd, dir)));
    const validations = values.validations === undefined ? [] : JSON.parse(await readFile(resolve(values.validations), 'utf8')).validations as Validation[];
    let revision: string | null = null;
    try { revision = readRevision(cwd, 'HEAD'); } catch { revision = null; }
    const report = auditModules(await collectModules(cwd, directories), relative(cwd, cwd) || '.', { validations, revision });
    const outDir = resolve(values.out ?? '.r8stack/architecture');
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    await writeFile(join(outDir, 'report.md'), renderArchitectureMarkdown(report));
    await writeFile(join(outDir, 'report.html'), renderArchitectureHtml(report));
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log([`${report.modules} modules, ${report.edges} imports, ${report.cards.length} card(s); report: ${relative(cwd, join(outDir, 'report.html'))}`,
        ...report.cards.map(item => `- ${item.severity.padEnd(6)} ${item.kind.padEnd(9)} ${item.title} [hypothesis ${item.hypothesis.validation.status}]`)].join('\n'));
    }
    return 0;
  }

  if (command === 'feasibility') {
    if (values.record === undefined) throw new Error('feasibility needs --record <feasibility.json>');
    if (values.format !== undefined && values.format !== 'markdown' && values.format !== 'text') throw new Error('--format must be markdown or text');
    const record = JSON.parse(await readFile(resolve(values.record), 'utf8')) as FeasibilityRecord;
    const requirementsPath = resolve(values.requirements ?? record.requirements);
    const requirements = JSON.parse(await readFile(requirementsPath, 'utf8')) as RequirementsRecord;
    let revision: string | null = null;
    try { revision = readRevision(cwd, 'HEAD'); } catch { revision = null; }
    const report = assessFeasibility(record, requirements, { revision });
    const outDir = resolve(values.out ?? '.r8stack/feasibility');
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    await writeFile(join(outDir, 'report.md'), renderFeasibilityMarkdown(report, record, requirements));
    await writeFile(join(outDir, 'report.html'), renderFeasibilityHtml(report, record, requirements));
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else if (values.format !== undefined) { const card = renderFeasibilityCard(report, record); process.stdout.write(values.format === 'text' ? card.text : card.markdown); }
    else {
      const lines = [`${record.ticket}: production ${report.decision.production}${report.decision.recommendation ? ` (recommended ${report.decision.recommendation})` : ', no recommendation yet'}; report: ${relative(cwd, join(outDir, 'report.html'))}`];
      if (!report.intent.approved) lines.push(`intent not approved${report.intent.open_questions.length > 0 ? `: open ${report.intent.open_questions.join(', ')}` : ''}`);
      for (const alternative of report.alternatives) lines.push(`- ${alternative.alternative}: ${alternative.gate}, production ${alternative.production}${alternative.blocking.length > 0 ? ` (${alternative.blocking.join('; ')})` : ''}`);
      if (report.decision.blocked_scope.length > 0) lines.push(`blocked for production: ${report.decision.blocked_scope.join(', ')}`, `allowed now: ${report.decision.allowed_now.join('; ')}`);
      for (const violation of report.violations) lines.push(`invalid: ${violation}`);
      console.log(lines.join('\n'));
    }
    if (report.violations.length > 0) return 1;
    return report.decision.production === 'allowed' ? 0 : 2;
  }

  if (command === 'drift') {
    if (values.intent === undefined) throw new Error('drift needs --intent <path to the committed intent record>');
    const head = values.head ?? 'HEAD';
    const intentPath = values.intent.replace(/^\.\//, '');
    const atHead = readApprovedIntent(cwd, intentPath, head, head).head;
    const base = values.base ?? atHead?.base_revision;
    if (base === undefined) throw new Error(`no intent record at ${intentPath} in ${head}, and no --base given`);
    const { approved, head: headRecord } = readApprovedIntent(cwd, intentPath, base, head);
    if (approved === null) throw new Error(`no approved intent record at ${intentPath} between ${base.slice(0, 12)} and ${head}`);
    const spec = values.spec === undefined ? null : JSON.parse(await readFile(resolve(values.spec), 'utf8')) as CurrentSpec;
    const { changedFiles, testChanges } = collectChanges(cwd, base, head);
    const existing = (path: string) => spawnSync('git', ['cat-file', '-e', `${head}:${path}`], { cwd }).status === 0;
    const assessment = assessDrift({ approved, head: headRecord, currentSpec: spec, changedFiles, testChanges, existingPaths: existing, intentPath });
    if (values.json) console.log(JSON.stringify(assessment, null, 2));
    else console.log(`${assessment.ticket}: ${assessment.verdict} (${changedFiles.length} changed file(s) since ${base.slice(0, 12)})${assessment.findings.map(item => `\n- ${item.severity} ${item.kind} ${item.subject}: ${item.detail}`).join('')}`);
    return assessment.verdict === 'aligned' ? 0 : assessment.verdict === 'drift' ? 1 : 2;
  }

  if (command === 'mine') {
    if (values.feedback === undefined) throw new Error('mine needs --feedback <feedback.json>');
    const file = JSON.parse(await readFile(resolve(values.feedback), 'utf8')) as FeedbackFile;
    const violations = validateFeedback(file);
    if (violations.length > 0) throw new Error(`invalid feedback file:\n- ${violations.join('\n- ')}`);
    const report = mineFeedback(file, { names: values.names?.split(',').map(name => name.trim()).filter(Boolean) });
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      const c = report.coverage;
      console.log(`coverage: ${c.analyzed} of ${c.available} item(s) analyzed${c.truncated ? ` (${c.truncated} oldest beyond the limit)` : ''}, ${c.labeled} labeled, ${c.unlabeled} unlabeled, ${c.from ?? '-'} to ${c.to ?? '-'}`);
      console.log(`by source: ${JSON.stringify(c.by_source)}\nby class: ${JSON.stringify(c.by_class)}`);
      if (report.instruction_like.length) console.log(`instruction-like text treated as data: ${report.instruction_like.join(', ')}`);
      report.candidates.forEach((item, index) => console.log(`${index + 1}. ${item.root_cause}: score ${item.score} (seen ${item.frequency}, severity ${item.severity}, feasibility ${item.feasibility}) [proposed, needs owner approval]`));
    }
    return 0;
  }

  if (command === 'review-guardrails') {
    if (values.registry === undefined) throw new Error('review-guardrails needs --registry <invariants.json>');
    const registry = JSON.parse(await readFile(resolve(values.registry), 'utf8')) as InvariantRegistry;
    const observationsFile = values.observations === undefined ? null : JSON.parse(await readFile(resolve(values.observations), 'utf8'));
    const shadow = await Promise.all((values.shadow ?? []).map(async path => JSON.parse(await readFile(resolve(path), 'utf8')) as ShadowRecord));
    const candidates = values.feedback === undefined ? [] : mineFeedback(JSON.parse(await readFile(resolve(values.feedback), 'utf8')) as FeedbackFile).candidates;
    const agenda = planReview({ registry, observations: (observationsFile?.observations ?? []) as Observation[], shadow, candidates }, { now: new Date() });
    await writeHtml(values.html, renderGuardrailReviewHtml(agenda));
    if (values.json) console.log(JSON.stringify(agenda, null, 2));
    else {
      console.log(`guardrail review ${agenda.period.from.slice(0, 10)} to ${agenda.period.to.slice(0, 10)}: ${agenda.proposals.length} proposal(s), each needs owner review`);
      for (const [id, m] of Object.entries(agenda.metrics)) if (m.hits + m.false_positives + m.missed_regressions + m.deferred_risks > 0) console.log(`  ${id}: ${m.hits} hit(s), ${m.false_positives} false positive(s), ${m.missed_regressions} missed, ${m.deferred_risks} deferred`);
      for (const item of agenda.proposals) console.log(`- ${item.action} ${item.rule}: ${item.reason}${item.owner ? ` (owner: ${item.owner})` : ' (owner to assign)'}`);
    }
    return 0;
  }

  if (command === 'decision') {
    const drafts: DecisionDraft[] = [];
    for (const path of values.from ?? []) drafts.push(JSON.parse(await readFile(resolve(path), 'utf8')) as DecisionDraft);
    if (values.git !== undefined) {
      if (values.project === undefined) throw new Error('decision --git needs --project <name>');
      drafts.push(...draftsFromGit(cwd, values.git, values.project));
    }
    if (drafts.length === 0) throw new Error('decision needs --from <draft.json> or --git <range> with Decision: trailers');
    const results = [];
    for (const draft of drafts) results.push(await captureDecision(draft, resolve(values.dir ?? 'docs/decisions')));
    if (values.json) console.log(JSON.stringify(results, null, 2));
    else for (const item of results) console.log(`${item.result.padEnd(9)} ${item.id} ${item.path}`);
    return 0;
  }

  if (command === 'visual') {
    if (values.config === undefined) throw new Error('visual needs --config <visual.json>');
    const config = JSON.parse(await readFile(resolve(values.config), 'utf8')) as VisualConfig;
    const result = await captureVisualHistory(config, { cwd, outputDir: values.out ?? '.r8stack/visual', pr: values.pr ?? null, receiptPath: values.receipt?.[0], allowDirty: values['allow-dirty'] === true });
    if (values.json) console.log(JSON.stringify({ status: result.status, reason: result.reason, outcomes: result.outcomes, dropped: result.dropped, history: result.historyPath }, null, 2));
    else {
      if (result.reason) console.error(`skipped: ${result.reason}`);
      for (const item of result.outcomes) console.error(`${item.result.padEnd(14)} ${item.checkpoint}@${item.viewport}${item.difference === null ? '' : ` (difference ${item.difference})`}${item.detail ? `: ${item.detail}` : ''}`);
      console.error(`${result.history.entries.length} capture(s) kept, ${result.dropped} dropped by retention\nhistory: ${result.historyPath}`);
    }
    return result.status === 'skipped' ? 2 : result.outcomes.some(item => item.result === 'error') ? 1 : 0;
  }

  if (command === 'context') {
    if (values.request === undefined) throw new Error('context needs --request <request.json>');
    const request = JSON.parse(await readFile(resolve(values.request), 'utf8')) as ContextRequest;
    const bundle = await buildContextBundle(request, { cwd, currentRevision: readGitState(cwd).revision });
    const outputDir = resolve(values.out ?? '.r8stack/context');
    await mkdir(outputDir, { recursive: true });
    const base = join(outputDir, request.task);
    await writeFile(`${base}.md`, bundle.markdown);
    const { markdown: _markdown, ...manifest } = bundle;
    await writeFile(`${base}.json`, `${JSON.stringify(manifest, null, 2)}\n`);
    if (values.json) console.log(JSON.stringify(manifest, null, 2));
    else console.error(`${bundle.items.length} item(s), ${bundle.omitted.length} left out, ${bundle.conflicts.length} conflict(s); ${bundle.size.bytes} bytes (about ${bundle.size.approx_tokens} tokens, budget ${bundle.size.budget_bytes})\ndraft to review and edit: ${base}.md`);
    return 0;
  }

  if (command === 'doc-pilot') {
    if (values.decisions !== undefined) {
      if (values.since === undefined || values.until === undefined) throw new Error('doc-pilot --decisions needs --since <date> and --until <date> (the snapshot week)');
      const counts = await measureDecisionNotes(resolve(values.decisions), { from: values.since, to: values.until });
      if (values.json) console.log(JSON.stringify(counts, null, 2));
      else {
        console.log(`captured ${counts.captured}, duplicates ${counts.duplicates}, storage ${counts.storage_bytes} bytes (${values.since} to ${values.until})`);
        for (const item of counts.duplicate_of) console.log(`duplicate by ${item.by}: ${relative(cwd, item.note)} repeats ${relative(cwd, item.same_as)}`);
        console.log('still yours to fill: material_decisions, manual_minutes, retrieval_queries, retrieval_useful and the review fields');
      }
      return 0;
    }
    if (values.log === undefined) throw new Error('doc-pilot needs --log <pilot-log.json>, or --decisions <dir> with --since and --until');
    const log = JSON.parse(await readFile(resolve(values.log), 'utf8')) as PilotLog;
    const violations = validatePilotLog(log);
    if (violations.length > 0) { console.error(`invalid pilot log:\n- ${violations.join('\n- ')}`); return 3; }
    const results = evaluatePilot(log);
    if (values.json) console.log(JSON.stringify(results, null, 2));
    else for (const item of results) console.log(`${item.project} week ${item.week}: ${item.verdict} (${item.reasons.join('; ')})`);
    return results.some(item => item.verdict === 'stop') ? 1 : 0;
  }

  if (command === 'context-audit') {
    const audit = await auditContext(resolve(values.dir ?? '.'));
    const outputDir = resolve(values.out ?? '.r8stack/context-audit');
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, 'audit.json'), `${JSON.stringify(audit, null, 2)}\n`);
    await writeFile(join(outputDir, 'audit.md'), renderAudit(audit));
    if (values.json) console.log(JSON.stringify(audit, null, 2));
    else {
      const count = (kind: string) => audit.findings.filter(item => item.kind === kind).length;
      console.error(`every session: ${audit.totals.always_bytes} bytes (about ${audit.totals.always_tokens} tokens); when needed: ${audit.totals.on_demand_bytes} bytes`);
      console.error(`${count('contradiction')} contradiction(s), ${count('stale-reference')} stale reference(s), ${count('duplicate')} duplicate(s), ${count('boilerplate')} boilerplate; ${audit.removable.bytes} unprotected bytes could go after review`);
      console.error(`advisory, nothing changed: ${join(outputDir, 'audit.md')}`);
    }
    return 0;
  }

  if (command === 'context-compare') {
    if (values.tasks === undefined) throw new Error('context-compare needs --tasks <pinned-tasks.json>');
    const result = await compareContexts(JSON.parse(await readFile(resolve(values.tasks), 'utf8')) as TasksFile, { cwd });
    const outputDir = resolve(values.out ?? '.r8stack/context-compare');
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, 'comparison.json'), `${JSON.stringify(result, null, 2)}\n`);
    await writeFile(join(outputDir, 'comparison.md'), renderComparison(result));
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else console.log(renderComparison(result));
    return result.verdict === 'scoped-keeps-everything' ? 0 : 1;
  }

  if (command === 'decision-index' || command === 'decision-find') {
    if (values.source === undefined || values.themes === undefined) throw new Error(`${command} needs --source <project>=<dir> and --themes <themes.json>`);
    const sources = values.source.map(entry => {
      const at = entry.indexOf('=');
      if (at < 1) throw new Error(`--source must be <project>=<dir>, got ${entry}`);
      return { project: entry.slice(0, at), dir: resolve(entry.slice(at + 1)) };
    });
    const signals: GuardrailSignal[] = [];
    if (values.registry !== undefined) {
      const registry = JSON.parse(await readFile(resolve(values.registry), 'utf8')) as InvariantRegistry;
      for (const rule of registry.rules) signals.push({ id: rule.id, project: values.project ?? sources[0].project, kind: 'rule', summary: `${rule.intent} (${rule.status}, ${rule.severity})`, provenance: rule.provenance.map(item => item.ref) });
    }
    if (values.feedback !== undefined) {
      for (const item of mineFeedback(JSON.parse(await readFile(resolve(values.feedback), 'utf8')) as FeedbackFile).candidates) signals.push({ id: item.root_cause, project: item.projects.join(', '), kind: 'candidate', summary: `Seen ${item.frequency} time(s), score ${item.score}, proposed.`, provenance: item.provenance });
    }
    const index = await buildIndex(sources, await readThemes(resolve(values.themes)), signals);
    if (command === 'decision-index') {
      const files = await writeIndex(index, resolve(values.out ?? sources[0].dir), values.at);
      console.error(`${index.decisions.length} decision(s) from ${sources.length} project(s), ${index.themes.length} theme(s), ${index.uncurated_tags.length} uncurated tag(s)\n${files.join('\n')}`);
      return 0;
    }
    // A capability and a target environment together ask the question that
    // comes before an architecture choice: can production work rely on it here?
    if (values.capability !== undefined && values.environment !== undefined && values.theme === undefined && values.since === undefined && values.until === undefined && values.project === undefined) {
      const result = revalidate(index, values.capability, values.environment, values.at);
      if (values.json) console.log(JSON.stringify(result, null, 2));
      else {
        console.log(`${result.capability} in ${result.environment} as of ${result.at}: ${result.verdict}`);
        for (const reason of result.reasons) console.log(`- ${reason}`);
        for (const item of result.records) console.log(`${item.date} ${item.project} ${item.record} ${item.title} [${item.status}, ${item.scope}; ${item.evidence.status}]\n  ${relative(cwd, item.path)}${item.alternatives.map(line => `\n  rejected: ${line}`).join('')}`);
      }
      return result.records.length === 0 ? 2 : result.verdict === 'proven' ? 0 : 1;
    }
    const found = findDecisions(index, { theme: values.theme, from: values.since, to: values.until, project: values.project, capability: values.capability, environment: values.environment, at: values.at });
    if (values.json) console.log(JSON.stringify(found, null, 2));
    else for (const item of found) console.log(`${item.date} ${item.project} ${item.title} [${item.status}, ${item.scope}${item.record === 'decision' ? '' : `; ${item.record}, ${item.evidence.status}`}]\n  ${relative(cwd, item.path)}${item.alternatives.map(line => `\n  rejected: ${line}`).join('')}`);
    return found.length > 0 ? 0 : 2;
  }

  if (command === 'shadow') {
    if (values.registry === undefined || values.rule === undefined) throw new Error('shadow needs --registry <invariants.json> and --rule <id>');
    const registry = JSON.parse(await readFile(resolve(values.registry), 'utf8')) as InvariantRegistry;
    const rule = registry.rules?.find(item => item.id === values.rule);
    if (rule === undefined) throw new Error(`rule ${values.rule} is not in the registry`);
    const aiReview = values['ai-review'] === undefined ? undefined : JSON.parse(await readFile(resolve(values['ai-review']), 'utf8')) as AiReviewObservation[];
    const record = await runShadow(rule, { cwd, aiReview });
    const outputDir = resolve(values.out ?? '.r8stack/shadow');
    await mkdir(outputDir, { recursive: true });
    const recordPath = join(outputDir, `${rule.id}.json`);
    await writeFile(recordPath, `${JSON.stringify(record, null, 2)}\n`);
    if (values.json) console.log(JSON.stringify(record, null, 2));
    else {
      for (const item of record.fixtures) console.error(`${item.label === item.predicted ? 'ok      ' : item.predicted === 'error' ? 'error   ' : 'MISMATCH'} ${item.label.padEnd(9)} → ${item.predicted.padEnd(9)} ${item.path} (${item.duration_ms} ms)`);
      const c = record.confusion;
      console.error(`advisory shadow run of ${rule.id} v${rule.version}: ${record.status}${record.reason ? ` (${record.reason})` : ''}`);
      console.error(`TP ${c.true_positive} FP ${c.false_positive} FN ${c.false_negative} TN ${c.true_negative} errors ${c.errors}; false positive rate ${record.false_positive_rate ?? 'n/a'}, false negative rate ${record.false_negative_rate ?? 'n/a'}; ${record.runtime_ms.total} ms; check tokens 0, AI review tokens ${record.tokens.ai_review ?? 'not recorded'}`);
      if (record.ai_review) console.error(`AI review agreement: ${record.ai_review.agree}/${record.ai_review.compared}`);
      console.error(`decision: ${record.decision}: ${record.decision_reason}\nrecord: ${recordPath}`);
    }
    return record.status === 'complete' && record.confusion.errors === 0 ? 0 : 2;
  }

  if (command === 'maintainability') {
    let diffText: string;
    const sizes: Record<string, FileSize> = {};
    if (values.diff !== undefined) diffText = await readFile(resolve(values.diff), 'utf8');
    else if (values.base !== undefined) {
      const range = values.head === undefined ? [values.base] : [values.base, values.head];
      const git = (args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
      const diff = git(['-c', 'core.quotePath=false', 'diff', '--no-color', '--unified=3', ...range]);
      if (diff.status !== 0) throw new Error(`git diff failed: ${diff.stderr.trim()}`);
      diffText = diff.stdout;
      const lineCount = (rev: string | undefined, path: string): number => {
        if (rev === undefined) { const file = spawnSync('wc', ['-l', path], { cwd, encoding: 'utf8' }); return file.status === 0 ? Number.parseInt(file.stdout, 10) : 0; }
        const shown = git(['show', `${rev}:${path}`]);
        return shown.status === 0 ? shown.stdout.split('\n').length - 1 : 0;
      };
      for (const record of gitFields(cwd, ['diff', '--numstat', '--no-renames', ...range]).fields) {
        const path = record.split('\t').slice(2).join('\t');
        sizes[path] = { before: lineCount(values.base, path), after: lineCount(values.head, path) };
      }
    } else throw new Error('maintainability needs --base <ref> or --diff <file.diff>');
    const report = reviewDiff(diffText, sizes);
    await writeHtml(values.html, renderMaintainabilityHtml(report));
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else {
      for (const item of report.signals) console.log(`${item.file}:${item.line} ${item.criterion}: ${item.why}\n  ${item.excerpt}\n  suggestion: ${item.suggestion}`);
      console.log(`${report.signals.length} advisory signal(s) in ${report.files} file(s), +${report.added_lines}/-${report.removed_lines}; nothing here blocks: validate each signal before acting on it.`);
    }
    return 0;
  }

  console.error(`unknown command: ${command}\n${usage}`);
  return 3;
}

function printProgress(event: ProgressEvent): void {
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  if (event.type === 'lock-reclaimed') console.error(`r8stack verify: a previous run${event.previous_pid === null ? '' : ` (pid ${event.previous_pid})`} ended without finishing; its partial results are discarded`);
  if (event.type === 'run-start') console.error(`r8stack verify: ${event.total} check(s) at ${event.revision.slice(0, 12)}${event.dirty ? ' (dirty tree: receipt will not be revision-bound)' : ''}`);
  if (event.type === 'check-start') console.error(`[${event.index}/${event.total}] ${event.id}: running`);
  if (event.type === 'check-heartbeat') console.error(`[${event.index}/${event.total}] ${event.id}: still running (${seconds(event.elapsed_ms)})`);
  if (event.type === 'check-finish') console.error(`[${event.index}/${event.total}] ${event.id}: ${event.status} in ${seconds(event.elapsed_ms)}`);
  if (event.type === 'run-finish') console.error(`done in ${seconds(event.elapsed_ms)}`);
}

function exitCode(verdict: string): number {
  return verdict === 'passed' ? 0 : verdict === 'failed' ? 1 : 2;
}

// --html <file>: the same report as a static page (no scripts, works offline).
async function writeHtml(path: string | undefined, html: string): Promise<void> {
  if (path === undefined) return;
  await mkdir(dirname(resolve(path)), { recursive: true });
  await writeFile(resolve(path), html);
  console.error(`page: ${path}`);
}

async function readJsonOrNull(filePath: string): Promise<unknown> {
  try { return JSON.parse(await readFile(filePath, 'utf8')); } catch { return null; }
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
  console.error(`r8stack: ${error.message}`);
  process.exitCode = 3;
});
