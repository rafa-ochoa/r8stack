// Local, read-only quality and efficiency dashboard (PER-327 prototype).
// Reads the files r8stack already writes under .r8stack/ (receipts, run events,
// regression proofs, frontend reports, agent-run records) and skill comparison
// files, computes metrics with an explicit grain and denominator, and renders
// one static HTML page. No server, no script, no network, no telemetry, no
// composite score: a metric without a source says "not measured". The only
// file it writes is the page itself.

import { readdir, readFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { assessEvidence } from './evidence.ts';
import type { EvidenceReceipt } from './evidence.ts';
import { redact } from './redact.ts';
import { bar, callout, details, hero, page, tiles, type Tone } from './report-kit.ts';
import { AGENT_RUN_FORMAT } from './agent-adapters.ts';
import { FRONTEND_FORMAT } from './frontend-check.ts';
import { PROOF_FORMAT } from './regression-proof.ts';

export const DASHBOARD_FORMAT = 'r8stack-dashboard/v1';

export type SourceKind = 'receipt' | 'events' | 'proof' | 'frontend' | 'agent-run' | 'comparison';
export type DashboardState = 'empty' | 'error' | 'stale' | 'partial' | 'loaded';
export type MetricStatus = 'measured' | 'not-measured';

export interface SourceFile {
  kind: SourceKind;
  path: string;
  status: 'ok' | 'invalid';
  problem?: string;
  created_at?: string;
  revision?: string;
}

export interface Metric {
  id: string;
  label: string;
  grain: string;
  definition: string;
  status: MetricStatus;
  numerator: number | null;
  denominator: number | null;
  display: string;
  breakdown?: Record<string, number | string>;
  note?: string;
  basis?: 'observed' | 'estimated';
  sources: string[];
}

export interface Comparison {
  skill: string;
  baseline_revision: string;
  candidate_revision: string;
  verdict: string;
  regressions: number;
  cases: { id: string; baseline: string; candidate: string }[];
  source: string;
}

export interface DashboardModel {
  format: typeof DASHBOARD_FORMAT;
  generated_at: string;
  head: string | null;
  state: DashboardState;
  state_reasons: string[];
  freshness: { newest_receipt_at: string | null; newest_receipt_revision: string | null; matches_head: boolean | null; age_ms: number | null };
  metrics: Metric[];
  comparisons: Comparison[];
  sources: SourceFile[];
  read_only: true;
  network: 'none';
}

export interface CollectOptions {
  dir: string;
  head: string | null;
  comparisons?: string[];
  receipts?: string[];
  now?: Date;
  linkBase?: string;
}

interface Loaded<T> { file: SourceFile; value: T | null }

const sha = /^[0-9a-f]{40}$/;

export async function collectDashboard(options: CollectOptions): Promise<DashboardModel> {
  const now = options.now ?? new Date();
  const dir = resolve(options.dir);
  const linkBase = resolve(options.linkBase ?? process.cwd());
  const display = (path: string) => relative(linkBase, path) || basename(path);
  const sources: SourceFile[] = [];

  async function load<T>(kind: SourceKind, path: string, check: (value: any) => string | null): Promise<Loaded<T> | null> {
    let text: string;
    try { text = await readFile(path, 'utf8'); } catch (error: any) {
      if (error?.code === 'ENOENT') return null;
      const file: SourceFile = { kind, path: display(path), status: 'invalid', problem: 'unreadable file' };
      sources.push(file);
      return { file, value: null };
    }
    let value: any;
    try { value = JSON.parse(text); } catch {
      const file: SourceFile = { kind, path: display(path), status: 'invalid', problem: 'not valid JSON' };
      sources.push(file);
      return { file, value: null };
    }
    const problem = check(value);
    const file: SourceFile = { kind, path: display(path), status: problem === null ? 'ok' : 'invalid', ...(problem === null ? {} : { problem }) };
    if (problem === null) {
      if (typeof value.created_at === 'string') file.created_at = value.created_at;
      const revision = value.revision ?? value.working_revision ?? value.candidate_revision;
      if (typeof revision === 'string') file.revision = revision;
    }
    sources.push(file);
    return { file, value: problem === null ? value as T : null };
  }

  // Receipts: the runner's default output plus any receipts kept from earlier runs.
  const receiptPaths = unique([join(dir, 'evidence', 'receipt.json'), ...(options.receipts ?? []).map(path => resolve(path))]);
  const receipts: { receipt: EvidenceReceipt; file: SourceFile; verdict: string; dirty: boolean }[] = [];
  for (const path of receiptPaths) {
    const loaded = await load<EvidenceReceipt>('receipt', path, value => value?.format === 'r8stack-evidence/v1' ? null : 'not an r8stack-evidence/v1 receipt');
    if (loaded?.value == null) continue;
    // Structural and secret checks come from the same assessment the CLI uses;
    // a receipt it rejects is listed as invalid and never counted.
    const assessment = await assessEvidence(loaded.value, { currentRevision: loaded.value.revision, currentDirty: loaded.value.dirty });
    if (assessment.state === 'invalid') {
      loaded.file.status = 'invalid';
      loaded.file.problem = assessment.violations[0] ?? 'invalid receipt';
      continue;
    }
    receipts.push({ receipt: loaded.value, file: loaded.file, verdict: assessment.verdict, dirty: loaded.value.dirty });
  }

  const runs: { first_feedback_ms: number; elapsed_ms: number; source: string }[] = [];
  const eventsPath = join(dir, 'evidence', 'events.jsonl');
  const eventsText = await readFile(eventsPath, 'utf8').catch(() => null);
  if (eventsText !== null) {
    let bad = 0;
    // The runner's first_feedback_ms is its first progress line, written
    // at once. The first result is the first finished check of the run.
    let runStart: number | null = null;
    let firstFinish: number | null = null;
    for (const line of eventsText.split('\n')) {
      if (line.trim() === '') continue;
      try {
        const event = JSON.parse(line);
        const at = Date.parse(event?.at);
        if (event?.type === 'run-start') { runStart = Number.isFinite(at) ? at : null; firstFinish = null; }
        if (event?.type === 'check-finish' && firstFinish === null && Number.isFinite(at)) firstFinish = at;
        if (event?.type === 'run-finish' && Number.isFinite(event.elapsed_ms)) {
          const firstResult = runStart !== null && firstFinish !== null ? Math.max(0, firstFinish - runStart) : event.elapsed_ms;
          runs.push({ first_feedback_ms: firstResult, elapsed_ms: event.elapsed_ms, source: display(eventsPath) });
          runStart = null; firstFinish = null;
        }
      } catch { bad += 1; }
    }
    sources.push({ kind: 'events', path: display(eventsPath), status: bad === 0 ? 'ok' : 'invalid', ...(bad === 0 ? {} : { problem: `${bad} line(s) are not valid JSON` }) });
  }

  const proofs: { value: any; source: string }[] = [];
  for (const path of await jsonFiles(join(dir, 'proof'))) {
    const loaded = await load<any>('proof', path, value => value?.format === PROOF_FORMAT && ['caught', 'missed', 'inconclusive', 'untestable'].includes(value.classification) ? null : 'not an r8stack regression proof record');
    if (loaded?.value != null) proofs.push({ value: loaded.value, source: loaded.file.path });
  }

  const frontends: { value: any; source: string }[] = [];
  for (const path of await jsonFiles(join(dir, 'frontend'))) {
    const loaded = await load<any>('frontend', path, value => value?.format === FRONTEND_FORMAT && Array.isArray(value.findings) && Array.isArray(value.checks) ? null : 'not an r8stack frontend report');
    if (loaded?.value != null) frontends.push({ value: loaded.value, source: loaded.file.path });
  }

  const agentRuns: { value: any; source: string }[] = [];
  for (const path of await jsonFiles(join(dir, 'agent-runs'))) {
    const loaded = await load<any>('agent-run', path, value => value?.format === AGENT_RUN_FORMAT && typeof value.usage === 'object' && value.usage !== null ? null : 'not an r8stack agent-run record');
    if (loaded?.value != null) agentRuns.push({ value: loaded.value, source: loaded.file.path });
  }

  const comparisons: Comparison[] = [];
  for (const path of (options.comparisons ?? []).map(item => resolve(item))) {
    const loaded = await load<any>('comparison', path, value => value?.format === 'r8stack-skill-evaluation/v1' && typeof value.baseline === 'object' && typeof value.candidate === 'object' ? null : 'not an r8stack-skill-evaluation/v1 comparison');
    if (loaded === null) {
      sources.push({ kind: 'comparison', path: display(path), status: 'invalid', problem: 'file not found' });
      continue;
    }
    if (loaded.value == null) continue;
    const value = loaded.value;
    const ids = unique([...Object.keys(value.baseline), ...Object.keys(value.candidate)]).sort((a, b) => Number(a) - Number(b));
    comparisons.push({
      skill: String(value.skill), baseline_revision: String(value.baseline_revision), candidate_revision: String(value.candidate_revision),
      verdict: String(value.verdict), regressions: Array.isArray(value.regressions) ? value.regressions.length : 0,
      cases: ids.map(id => ({ id, baseline: String(value.baseline[id] ?? 'not run'), candidate: String(value.candidate[id] ?? 'not run') })),
      source: loaded.file.path
    });
  }

  const metrics = buildMetrics({ receipts, runs, proofs, frontends, agentRuns });

  // Freshness and page state.
  const newest = [...receipts].sort((a, b) => Date.parse(b.receipt.created_at) - Date.parse(a.receipt.created_at))[0];
  const head = options.head !== null && sha.test(options.head) ? options.head : null;
  const freshness = {
    newest_receipt_at: newest?.receipt.created_at ?? null,
    newest_receipt_revision: newest?.receipt.revision ?? null,
    matches_head: newest === undefined || head === null ? null : newest.receipt.revision === head && !newest.dirty,
    age_ms: newest === undefined ? null : Math.max(0, now.getTime() - Date.parse(newest.receipt.created_at))
  };
  const invalid = sources.filter(source => source.status === 'invalid');
  const okKinds = new Set(sources.filter(source => source.status === 'ok').map(source => source.kind));
  const reasons: string[] = [];
  let state: DashboardState;
  if (sources.length === 0) {
    state = 'empty';
    reasons.push(`No r8stack files found under ${display(dir)}. Run r8stack verify, proof, frontend or agent-run first; nothing is estimated in their place.`);
  } else if (invalid.length > 0) {
    state = 'error';
    for (const source of invalid) reasons.push(`${source.path}: ${source.problem}. It is not counted.`);
  } else if (freshness.matches_head === false) {
    state = 'stale';
    reasons.push(`Newest receipt is for ${short(freshness.newest_receipt_revision)}${newest?.dirty ? ' (dirty tree)' : ''}, not the current revision ${short(head)}. Run r8stack verify before relying on it.`);
  } else if (!okKinds.has('receipt') || !okKinds.has('proof') || !okKinds.has('agent-run')) {
    state = 'partial';
    const missing = [['receipt', 'verification receipt'], ['proof', 'regression proof'], ['agent-run', 'agent-run record']].filter(([kind]) => !okKinds.has(kind as SourceKind)).map(([, label]) => label);
    reasons.push(`Missing source(s): ${missing.join(', ')}. Metrics that need them show "not measured".`);
  } else {
    state = 'loaded';
  }
  if (head === null) reasons.push('Current revision unknown (no Git repository or --head); freshness against HEAD is not checked.');

  return { format: DASHBOARD_FORMAT, generated_at: now.toISOString(), head, state, state_reasons: reasons, freshness, metrics, comparisons, sources, read_only: true, network: 'none' };
}

interface MetricInput {
  receipts: { receipt: EvidenceReceipt; file: SourceFile; verdict: string; dirty: boolean }[];
  runs: { first_feedback_ms: number; elapsed_ms: number; source: string }[];
  proofs: { value: any; source: string }[];
  frontends: { value: any; source: string }[];
  agentRuns: { value: any; source: string }[];
}

const notMeasured = (id: string, label: string, grain: string, definition: string, note: string): Metric =>
  ({ id, label, grain, definition, status: 'not-measured', numerator: null, denominator: null, display: 'not measured', note, sources: [] });

function ratio(id: string, label: string, grain: string, definition: string, numerator: number, denominator: number, sources: string[], extra: Partial<Metric> = {}): Metric {
  if (denominator === 0) return { ...notMeasured(id, label, grain, definition, extra.note ?? 'No records of this kind yet.'), ...extra, status: 'not-measured', display: 'not measured', sources };
  return { id, label, grain, definition, status: 'measured', numerator, denominator, display: `${numerator} of ${denominator}`, sources, ...extra };
}

export function buildMetrics(input: MetricInput): Metric[] {
  const metrics: Metric[] = [];

  // Verified outcomes, one per revision: a later receipt for the same revision replaces an earlier one.
  const byRevision = new Map<string, MetricInput['receipts'][number]>();
  for (const item of input.receipts) {
    const previous = byRevision.get(item.receipt.revision);
    if (previous === undefined || Date.parse(item.receipt.created_at) > Date.parse(previous.receipt.created_at)) byRevision.set(item.receipt.revision, item);
  }
  const revisions = [...byRevision.values()];
  metrics.push(ratio('verified-revisions', 'Verified revisions', 'revision',
    'Revisions whose newest receipt passed on a clean tree / revisions with a valid receipt.',
    revisions.filter(item => item.verdict === 'passed' && !item.dirty).length, revisions.length, revisions.map(item => item.file.path),
    { breakdown: { failed: revisions.filter(item => item.verdict === 'failed').length, incomplete: revisions.filter(item => item.verdict === 'incomplete').length, 'dirty tree': revisions.filter(item => item.dirty).length } }));

  const proofCounts = { caught: 0, missed: 0, inconclusive: 0, untestable: 0 } as Record<string, number>;
  for (const proof of input.proofs) proofCounts[proof.value.classification] += 1;
  metrics.push(ratio('regressions-caught', 'Regressions caught', 'regression proof',
    'Proofs where the test failed on the broken revision with the intended assertion and passed on working and restored / proofs run.',
    proofCounts.caught, input.proofs.length, input.proofs.map(proof => proof.source), { breakdown: proofCounts }));
  metrics.push(ratio('regressions-missed', 'Regressions missed', 'regression proof',
    'Proofs where the test still passed on the broken revision / proofs run.', proofCounts.missed, input.proofs.length, input.proofs.map(proof => proof.source)));

  const heuristic = input.frontends.reduce((sum, report) => sum + report.value.findings.filter((finding: any) => finding.kind === 'heuristic').length, 0);
  metrics.push(notMeasured('false-positives', 'False positives', 'finding',
    'Findings a reviewer rejected with evidence / findings reviewed.',
    heuristic > 0 ? `${heuristic} heuristic finding(s) are waiting for review; no reviewer verdicts are recorded yet.` : 'No source records reviewer verdicts on findings yet.'));

  const checks = revisions.flatMap(item => item.receipt.checks);
  const gaps = checks.filter(check => check.status === 'skipped' || check.status === 'inconclusive');
  const frontendSkipped = input.frontends.reduce((sum, report) => sum + report.value.checks.filter((check: any) => check.status === 'skipped').length, 0);
  const frontendRules = input.frontends.reduce((sum, report) => sum + report.value.checks.length, 0);
  metrics.push(ratio('inconclusive-or-skipped', 'Inconclusive or skipped', 'check',
    'Skipped + inconclusive checks / checks recorded (receipt checks on each revision\'s newest receipt, plus frontend rules).',
    gaps.length + frontendSkipped, checks.length + frontendRules,
    [...revisions.map(item => item.file.path), ...input.frontends.map(report => report.source)],
    { breakdown: { 'receipt skipped': gaps.filter(check => check.status === 'skipped').length, 'receipt inconclusive': gaps.filter(check => check.status === 'inconclusive').length, 'frontend rules skipped': frontendSkipped } }));

  if (input.runs.length === 0) {
    metrics.push(notMeasured('time-to-proof', 'Time to proof', 'verification run', 'Median time to first check result and to final verdict, with range, over finished runs.', 'No finished run recorded in events.jsonl.'));
  } else {
    const first = input.runs.map(run => run.first_feedback_ms);
    const total = input.runs.map(run => run.elapsed_ms);
    metrics.push({ id: 'time-to-proof', label: 'Time to proof', grain: 'verification run', definition: 'Median time to first check result and to final verdict, with range, over finished runs.',
      status: 'measured', numerator: null, denominator: input.runs.length,
      display: `first result ${seconds(median(first))}, verdict ${seconds(median(total))} (median of ${input.runs.length})`,
      breakdown: { 'verdict min': seconds(Math.min(...total)), 'verdict max': seconds(Math.max(...total)) }, sources: unique(input.runs.map(run => run.source)) });
  }

  metrics.push(notMeasured('interventions', 'Owner interventions', 'agent run', 'Owner messages needed to finish / agent runs.', 'Agent-run records do not capture owner messages yet.'));

  const runs = input.agentRuns.map(item => item.value);
  const runSources = input.agentRuns.map(item => item.source);
  const withTokens = runs.filter(run => Number.isFinite(run.usage.input_tokens) && Number.isFinite(run.usage.output_tokens));
  metrics.push(ratio('measured-usage', 'Measured usage', 'agent run', 'Runs that reported input and output tokens / agent runs. Totals are summed only over reporting runs.',
    withTokens.length, runs.length, runSources,
    withTokens.length === 0 ? { note: runs.length > 0 ? 'No run reported tokens.' : 'No agent-run records yet.' } : { breakdown: {
      'input tokens': withTokens.reduce((sum, run) => sum + run.usage.input_tokens, 0),
      'output tokens': withTokens.reduce((sum, run) => sum + run.usage.output_tokens, 0),
      turns: runs.filter(run => Number.isFinite(run.usage.turns)).reduce((sum, run) => sum + run.usage.turns, 0)
    } }));

  // Cost: observed (billed) and estimated are never added together.
  const costed = runs.filter(run => Number.isFinite(run.usage.cost_usd));
  const estimated = costed.filter(run => /estimate/i.test(String(run.usage.cost_source)));
  const observed = costed.filter(run => !/estimate/i.test(String(run.usage.cost_source)));
  for (const [id, label, list, basis] of [['cost-observed', 'Cost, observed (billed)', observed, 'observed'], ['cost-estimated', 'Cost, estimated by the agent client', estimated, 'estimated']] as const) {
    if (list.length === 0) metrics.push({ ...notMeasured(id, label, 'agent run', 'Sum of reported USD over runs that reported it; runs without a figure are listed, not filled in.', runs.length > 0 ? `${runs.length - costed.length} of ${runs.length} run(s) reported no cost.` : 'No agent-run records yet.'), basis, sources: runSources });
    else metrics.push({ id, label, grain: 'agent run', definition: 'Sum of reported USD over runs that reported it; runs without a figure are listed, not filled in.', status: 'measured', numerator: list.length, denominator: runs.length,
      display: `$${list.reduce((sum, run) => sum + run.usage.cost_usd, 0).toFixed(2)} over ${list.length} of ${runs.length} run(s)`, basis, sources: runSources });
  }

  // Review metrics defined now so a pilot can fill them; no source records them yet.
  for (const [id, label, grain, definition] of [
    ['review-time', 'Review time', 'change', 'Time from review requested to decision, median and range per change.'],
    ['escaped-defects', 'Escaped defects', 'change', 'Defects found after merge traced to a change / changes merged.'],
    ['reverts', 'Reverts', 'change', 'Changes reverted within 30 days / changes merged.'],
    ['actionable-findings', 'Actionable findings', 'finding', 'Findings that led to a code change / findings reported.'],
    ['guardrail-false-positives', 'Guardrail false positives', 'guardrail block', 'Blocks the owner overrode as wrong / guardrail blocks.'],
    ['review-token-cost', 'Review token cost', 'review', 'Tokens spent by automated review / reviews, observed and estimated kept apart.'],
    ['human-escalations', 'Human escalations', 'agent run', 'Runs that stopped for an owner decision / agent runs.']
  ] as const) metrics.push(notMeasured(id, label, grain, definition, 'Defined for a pilot; no local source records it yet. Counts alone do not show cause.'));

  return metrics;
}

// ---------- HTML ----------

export function renderDashboardHtml(model: DashboardModel): string {
  const e = (value: unknown) => escapeHtml(redact(String(value)));
  const stateLabel: Record<DashboardState, string> = { empty: 'No data yet', error: 'Some files could not be read', stale: 'Evidence is stale', partial: 'Partial data', loaded: 'All sources present' };
  const measured = model.metrics.filter(metric => metric.status === 'measured').length;
  const fresh = model.freshness;
  const freshness = fresh.newest_receipt_at === null
    ? 'No receipt found.'
    : `Newest receipt ${e(fresh.newest_receipt_at)} (${e(age(fresh.age_ms))} old) for <code>${e(short(fresh.newest_receipt_revision))}</code>; ${fresh.matches_head === null ? 'current revision unknown' : fresh.matches_head ? 'matches the current revision' : `does <strong>not</strong> match the current revision <code>${e(short(model.head))}</code>`}.`;

  const link = (path: string) => `<a href="${escapeHtml(encodeURI(path))}">${e(path)}</a>`;
  const metricRows = model.metrics.map(metric => `<tr class="${metric.status}">
<th scope="row">${e(metric.label)}${metric.basis ? ` <span class="tag">${e(metric.basis)}</span>` : ''}</th>
<td data-label="Value">${metric.status === 'measured' ? e(metric.display) : '<span class="nm">not measured</span>'}${metric.breakdown ? `<ul class="bd">${Object.entries(metric.breakdown).map(([key, value]) => `<li>${e(key)}: ${e(value)}</li>`).join('')}</ul>` : ''}${metric.note ? `<p class="note">${e(metric.note)}</p>` : ''}</td>
<td data-label="Grain">${e(metric.grain)}</td>
<td data-label="Definition">${e(metric.definition)}</td>
<td data-label="Evidence">${metric.sources.length === 0 ? '—' : unique(metric.sources).map(link).join('<br>')}</td>
</tr>`).join('\n');

  const comparisons = model.comparisons.length === 0
    ? '<p>No baseline/candidate comparison loaded. Pass <code>--comparison &lt;file&gt;</code> with output from <code>scripts/evaluate-skill.mjs</code>.</p>'
    : model.comparisons.map(item => `<div class="scroll" role="region" aria-label="${e(item.skill)} comparison table, scrollable" tabindex="0"><table class="stack-table">
<caption>${e(item.skill)}: baseline <code>${e(short(item.baseline_revision))}</code> vs candidate <code>${e(short(item.candidate_revision))}</code>. Verdict: <strong>${e(item.verdict)}</strong>, ${e(item.regressions)} regression(s). Source: ${link(item.source)}</caption>
<thead><tr><th scope="col">Case</th><th scope="col">Baseline</th><th scope="col">Candidate</th></tr></thead>
<tbody>${item.cases.map(row => `<tr><th scope="row">${e(row.id)}</th><td>${e(row.baseline)}</td><td${row.baseline !== row.candidate ? ' class="diff"' : ''}>${e(row.candidate)}${row.baseline !== row.candidate ? ' <span class="tag">changed</span>' : ''}</td></tr>`).join('')}</tbody>
</table></div>`).join('\n');

  const sourceRows = model.sources.length === 0 ? '<tr><td colspan="4">None</td></tr>' : model.sources.map(source => `<tr><th scope="row">${link(source.path)}</th><td data-label="Kind">${e(source.kind)}</td><td data-label="Status">${source.status === 'ok' ? 'read' : `<strong>not counted</strong>: ${e(source.problem ?? '')}`}</td><td data-label="Created · revision">${e(source.created_at ?? '—')}${source.revision ? ` · <code>${e(short(source.revision))}</code>` : ''}</td></tr>`).join('\n');

  const stateTone: Record<DashboardState, Tone> = { loaded: 'pass', partial: 'warn', stale: 'warn', empty: 'none', error: 'block' };
  const headline = hero({
    tone: stateTone[model.state],
    kicker: 'r8stack local dashboard',
    verdict: stateLabel[model.state],
    sub: `${measured} of ${model.metrics.length} metrics measured; the rest say "not measured" instead of a number.`,
    facts: [['Generated:', model.generated_at.slice(0, 16).replace('T', ' ')], ['Revision:', short(model.head)]]
  });
  const numbered = model.metrics.filter(metric => metric.status === 'measured' && metric.numerator !== null && metric.denominator !== null).slice(0, 6);
  const extraStyle = `
.stack-table{border-collapse:collapse;width:100%;font-size:.92rem}
.stack-table caption{text-align:left;padding:6px 0}
.stack-table th,.stack-table td{text-align:left;vertical-align:top;border-bottom:1px solid var(--line);padding:9px 8px;overflow-wrap:break-word}
.stack-table thead th{border-bottom:2px solid var(--line-strong);font-size:.8rem;color:var(--muted)}
.metrics th[scope="col"]:nth-child(3),.metrics td[data-label="Grain"]{min-width:7.5em}
tr.measured th[scope="row"]{border-left:4px solid var(--pass-solid);padding-left:10px}
tr.not-measured th[scope="row"]{border-left:4px solid var(--line-strong);padding-left:10px}
.nm{font-style:italic;color:var(--muted)}.note{margin:4px 0 0;color:var(--muted);font-size:.875rem}
.bd{margin:4px 0 0;padding-left:18px;font-size:.875rem}.tag{display:inline-block;border:1px solid currentColor;border-radius:4px;padding:0 4px;font-size:.8rem}
td.diff{background:var(--warn-tint);color:var(--warn-ink)}
@media (max-width:720px){
.stack thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.stack tr,.stack th,.stack td{display:block}
.stack tr{border-bottom:2px solid var(--line);padding:8px 0}
.stack td,.stack th{border:0;padding:2px 0}
td a,th a{display:inline-block;min-height:44px;padding:10px 0}
.stack td[data-label]::before{content:attr(data-label) ": ";font-weight:600}}`;
  const body = `${headline}
<p class="muted small">Read-only: built from local files, with no server, no scripts, no network requests, nothing uploaded. Advisory only; it does not approve, merge or deploy anything.</p>
${model.state_reasons.length ? callout(stateTone[model.state], `<ul>${model.state_reasons.map(reason => `<li>${e(reason)}</li>`).join('')}</ul>`) : ''}
<section class="card" aria-labelledby="state-h">
<h2 id="state-h">Status</h2>
${bar([{ tone: 'pass', count: measured, label: 'measured' }, { tone: 'none', count: model.metrics.length - measured, label: 'not measured' }], 'metrics')}
<p>${freshness}</p>
</section>
${numbered.length > 0 ? tiles(numbered.map(metric => ({ value: metric.numerator!, of: metric.denominator!, label: `${metric.label} (per ${metric.grain})` }))) : ''}
<section class="card" aria-labelledby="metrics-h">
<h2 id="metrics-h">Metrics</h2>
<p class="muted small">Each value shows its grain and denominator. There is no combined score and no savings figure. Observed and estimated costs are separate rows.</p>
<div class="scroll" role="region" aria-label="Metrics table, scrollable" tabindex="0"><table class="stack-table metrics stack">
<thead><tr><th scope="col">Metric</th><th scope="col">Value</th><th scope="col">Grain</th><th scope="col">Definition</th><th scope="col">Evidence</th></tr></thead>
<tbody>
${metricRows}
</tbody>
</table></div>
</section>
<section class="card" aria-labelledby="cmp-h">
<h2 id="cmp-h">Baseline and candidate</h2>
${comparisons}
</section>
<section class="card" aria-labelledby="src-h">
<h2 id="src-h">Sources and freshness</h2>
${details('Files read', `<div class="scroll" role="region" aria-label="Source files table, scrollable" tabindex="0"><table class="stack-table stack">
<thead><tr><th scope="col">File</th><th scope="col">Kind</th><th scope="col">Status</th><th scope="col">Created · revision</th></tr></thead>
<tbody>
${sourceRows}
</tbody>
</table></div>`, model.sources.length)}
</section>`;
  return page({ title: 'r8stack local dashboard', body, extraStyle, revision: model.head, generatedAt: model.generated_at });
}

// ---------- helpers ----------

async function jsonFiles(dir: string): Promise<string[]> {
  try { return (await readdir(dir)).filter(name => name.endsWith('.json')).sort().map(name => join(dir, name)); } catch { return []; }
}

function unique<T>(items: T[]): T[] { return [...new Set(items)]; }

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function seconds(ms: number): string { return `${(ms / 1000).toFixed(1)} s`; }

function short(revision: string | null | undefined): string { return revision ? revision.slice(0, 12) : 'unknown'; }

function age(ms: number | null): string {
  if (ms === null) return 'unknown';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
