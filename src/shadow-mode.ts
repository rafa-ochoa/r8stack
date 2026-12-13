// Shadow mode for candidate guardrails (format r8stack-shadow/v1).
// A candidate check runs against labeled fixtures and, when available, the
// recorded findings of an existing AI review of the same files. The result is
// advisory: it never fails a build, and it never promotes a rule. It only says
// whether the rule meets thresholds that a person approved in the registry.

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { InvariantRule } from './invariants.ts';

export const SHADOW_FORMAT = 'r8stack-shadow/v1';

export type FixtureLabel = 'violation' | 'clean';
export type Prediction = 'violation' | 'clean' | 'error';

export interface LabeledFixture { path: string; label: FixtureLabel }
export interface AiReviewObservation { path: string; flagged: boolean; tokens?: number }

export interface FixtureOutcome {
  path: string;
  label: FixtureLabel;
  predicted: Prediction;
  duration_ms: number;
  detail: string;
  ai_flagged?: boolean;
}

export interface Confusion { true_positive: number; false_positive: number; false_negative: number; true_negative: number; errors: number }

export type PromotionDecision = 'eligible-for-owner-approval' | 'keep-in-shadow' | 'needs-approved-thresholds' | 'insufficient-fixtures' | 'verifier-unavailable';

export interface ShadowRecord {
  format: typeof SHADOW_FORMAT;
  rule: { id: string; version: number; status: string };
  verifier: string;
  status: 'complete' | 'skipped';
  reason?: string;
  fixtures: FixtureOutcome[];
  confusion: Confusion;
  false_positive_rate: number | null;
  false_negative_rate: number | null;
  runtime_ms: { total: number; per_fixture_max: number };
  tokens: { deterministic: 0; ai_review: number | null };
  ai_review?: { compared: number; agree: number; check_only: string[]; ai_only: string[] };
  decision: PromotionDecision;
  decision_reason: string;
  created_at: string;
}

export interface ShadowOptions {
  cwd: string;
  fixtures?: LabeledFixture[];
  aiReview?: AiReviewObservation[];
  timeoutMs?: number;
  // Injected by tests and by the frontend verifier; returns the prediction for one file.
  runVerifier?: (rule: InvariantRule, fixture: LabeledFixture) => Promise<{ predicted: Prediction; detail: string }>;
}

// Negative fixtures violate the rule; positive fixtures satisfy it.
export function fixturesFromRule(rule: InvariantRule): LabeledFixture[] {
  return [
    ...rule.fixtures.negative.map(path => ({ path, label: 'violation' as const })),
    ...rule.fixtures.positive.map(path => ({ path, label: 'clean' as const }))
  ];
}

export async function runShadow(rule: InvariantRule, options: ShadowOptions): Promise<ShadowRecord> {
  const fixtures = options.fixtures ?? fixturesFromRule(rule);
  const base = { format: SHADOW_FORMAT as typeof SHADOW_FORMAT, rule: { id: rule.id, version: rule.version, status: rule.status }, verifier: describeVerifier(rule), created_at: new Date().toISOString() };
  const verifier = options.runVerifier ?? defaultVerifier(options);
  if (rule.verifier.kind === 'manual-review' && options.runVerifier === undefined) {
    return finish({ ...base, status: 'skipped', reason: 'manual review has no executable verifier to shadow' }, [], rule, options.aiReview);
  }
  if (rule.verifier.kind === 'frontend-rule' && options.runVerifier === undefined) {
    const { loadPlaywright } = await import('./frontend-check.ts');
    if (loadPlaywright() === null) return finish({ ...base, status: 'skipped', reason: 'Playwright is not installed, so the frontend rule cannot run' }, [], rule, options.aiReview);
  }
  const outcomes: FixtureOutcome[] = [];
  for (const fixture of fixtures) {
    const started = performance.now();
    const { predicted, detail } = await verifier(rule, fixture);
    outcomes.push({ path: fixture.path, label: fixture.label, predicted, detail, duration_ms: Math.round(performance.now() - started) });
  }
  return finish({ ...base, status: 'complete' }, outcomes, rule, options.aiReview);
}

function finish(base: Pick<ShadowRecord, 'format' | 'rule' | 'verifier' | 'created_at' | 'status'> & { reason?: string }, outcomes: FixtureOutcome[], rule: InvariantRule, aiReview?: AiReviewObservation[]): ShadowRecord {
  const confusion: Confusion = { true_positive: 0, false_positive: 0, false_negative: 0, true_negative: 0, errors: 0 };
  for (const item of outcomes) {
    if (item.predicted === 'error') confusion.errors++;
    else if (item.label === 'violation') confusion[item.predicted === 'violation' ? 'true_positive' : 'false_negative']++;
    else confusion[item.predicted === 'violation' ? 'false_positive' : 'true_negative']++;
  }
  const ratio = (part: number, whole: number) => whole === 0 ? null : Math.round((part / whole) * 1000) / 1000;
  const falsePositiveRate = ratio(confusion.false_positive, confusion.false_positive + confusion.true_negative);
  const falseNegativeRate = ratio(confusion.false_negative, confusion.false_negative + confusion.true_positive);

  let comparison: ShadowRecord['ai_review'];
  let aiTokens: number | null = null;
  if (aiReview !== undefined) {
    const byPath = new Map(aiReview.map(item => [item.path, item]));
    const compared = outcomes.filter(item => byPath.has(item.path) && item.predicted !== 'error');
    for (const item of compared) item.ai_flagged = byPath.get(item.path)!.flagged;
    comparison = {
      compared: compared.length,
      agree: compared.filter(item => (item.predicted === 'violation') === item.ai_flagged).length,
      check_only: compared.filter(item => item.predicted === 'violation' && !item.ai_flagged).map(item => item.path),
      ai_only: compared.filter(item => item.predicted === 'clean' && item.ai_flagged).map(item => item.path)
    };
    aiTokens = aiReview.every(item => typeof item.tokens === 'number') ? aiReview.reduce((sum, item) => sum + (item.tokens ?? 0), 0) : null;
  }

  const record: ShadowRecord = {
    ...base,
    fixtures: outcomes,
    confusion,
    false_positive_rate: falsePositiveRate,
    false_negative_rate: falseNegativeRate,
    runtime_ms: { total: outcomes.reduce((sum, item) => sum + item.duration_ms, 0), per_fixture_max: Math.max(0, ...outcomes.map(item => item.duration_ms)) },
    tokens: { deterministic: 0, ai_review: aiTokens },
    ...(comparison === undefined ? {} : { ai_review: comparison }),
    decision: 'keep-in-shadow',
    decision_reason: ''
  };
  const { decision, reason } = promotionDecision(rule, record);
  record.decision = decision;
  record.decision_reason = reason;
  return record;
}

// Never promotes. Says whether the measured result is inside thresholds that a
// person approved; the owner still edits the registry to enforce or block.
export function promotionDecision(rule: InvariantRule, record: Pick<ShadowRecord, 'status' | 'confusion' | 'false_positive_rate' | 'false_negative_rate' | 'fixtures'>): { decision: PromotionDecision; reason: string } {
  if (record.status === 'skipped') return { decision: 'verifier-unavailable', reason: 'the verifier did not run' };
  if (record.confusion.errors > 0) return { decision: 'keep-in-shadow', reason: `${record.confusion.errors} fixture(s) made the verifier error` };
  const gate = rule.promotion;
  if (gate === undefined) return { decision: 'needs-approved-thresholds', reason: 'the registry has no owner-approved thresholds and rollback for this rule' };
  const violations = record.fixtures.filter(item => item.label === 'violation').length;
  const clean = record.fixtures.length - violations;
  if (record.fixtures.length < gate.min_fixtures || violations === 0 || clean === 0) return { decision: 'insufficient-fixtures', reason: `${violations} violating and ${clean} clean fixture(s); the gate needs ${gate.min_fixtures} with both kinds` };
  const fp = record.false_positive_rate ?? 0;
  const fn = record.false_negative_rate ?? 0;
  if (fp > gate.max_false_positive_rate || fn > gate.max_false_negative_rate) return { decision: 'keep-in-shadow', reason: `false positive rate ${fp} (max ${gate.max_false_positive_rate}), false negative rate ${fn} (max ${gate.max_false_negative_rate})` };
  return { decision: 'eligible-for-owner-approval', reason: `within approved thresholds on ${record.fixtures.length} fixtures; rollback: ${gate.rollback}` };
}

function describeVerifier(rule: InvariantRule): string {
  if (rule.verifier.kind === 'command') return `command: ${(rule.verifier.command ?? []).join(' ')}`;
  return `${rule.verifier.kind}: ${rule.verifier.ref ?? ''}`;
}

function defaultVerifier(options: ShadowOptions) {
  return async (rule: InvariantRule, fixture: LabeledFixture): Promise<{ predicted: Prediction; detail: string }> => {
    if (rule.verifier.kind === 'command') return runCommandVerifier(rule.verifier.command ?? [], fixture.path, options.cwd, options.timeoutMs ?? 30_000);
    if (rule.verifier.kind === 'frontend-rule') return runFrontendVerifier(rule.verifier.ref ?? '', fixture.path, options.cwd);
    return { predicted: 'error', detail: 'no executable verifier' };
  };
}

// Exit 0 clean, exit 1 violation, anything else an error. No shell; `{file}`
// in the argument array is replaced by the fixture path.
export function runCommandVerifier(command: string[], file: string, cwd: string, timeoutMs: number): { predicted: Prediction; detail: string } {
  const args = command.map(part => part.replaceAll('{file}', file));
  const { NODE_TEST_CONTEXT: _ignored, ...env } = process.env;
  const result = spawnSync(args[0], args.slice(1), { cwd, env, shell: false, encoding: 'utf8', timeout: timeoutMs });
  const detail = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().slice(0, 2000);
  if (result.error !== undefined) return { predicted: 'error', detail: result.error.message };
  if (result.status === 0) return { predicted: 'clean', detail };
  if (result.status === 1) return { predicted: 'violation', detail };
  return { predicted: 'error', detail: `exit ${result.status}${result.signal ? ` (${result.signal})` : ''}: ${detail}` };
}

async function runFrontendVerifier(ruleName: string, file: string, cwd: string): Promise<{ predicted: Prediction; detail: string }> {
  const { defaultViewports, runFrontendChecks } = await import('./frontend-check.ts');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const outputDir = await mkdtemp(join(tmpdir(), 'r8stack-shadow-'));
  try {
    const viewports = [...defaultViewports, { name: 'small-mobile', width: 320, height: 640, mobile: true }];
    const report = await runFrontendChecks({ version: 1, viewports, pages: [{ id: 'fixture', url: pathToFileURL(resolve(cwd, file)).href }] }, { outputDir, baseDir: cwd });
    const hits = report.findings.filter(item => item.rule === ruleName);
    return hits.length > 0 ? { predicted: 'violation', detail: hits.map(item => `${item.viewport}: ${item.message}`).join('; ') } : { predicted: 'clean', detail: `no ${ruleName} finding` };
  } catch (error) {
    return { predicted: 'error', detail: (error as Error).message };
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}
