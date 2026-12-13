// Static HTML pages for the reports that used to exist only as text:
// the verification receipt, the merge-risk card, the contract check, the
// maintainability review and the guardrail review.
//
// Each page reads a result that its command already computed and adds no
// judgment of its own. Layout and rules come from report-kit.ts: the verdict
// first and large, numbers that say what they count, details folded.

import type { ContractCheck, EnvironmentStatus } from './contract.ts';
import type { ReviewAgenda } from './guardrail-review.ts';
import type { MaintainabilityReport } from './maintainability-review.ts';
import { dimensionLabel, MAX_ASSESSMENT_ROUNDS } from './merge-risk.ts';
import type { Level, MergeRiskAssessment, MergeRoute } from './merge-risk.ts';
import { bar, callout, chips, details, esc, footer, hero, levelMeter, next, page, pill, plural, rows, section, tiles, type Tone } from './report-kit.ts';

// ---------------------------------------------------------------------------
// Merge risk

const routeView: Record<MergeRoute, { tone: Tone; verdict: string }> = {
  'advisory-eligible': { tone: 'pass', verdict: 'Ready for a person to decide' },
  'human-review': { tone: 'warn', verdict: 'Needs a reviewer' },
  blocked: { tone: 'block', verdict: 'Do not merge yet' }
};
const levelView: Record<Level, { filled: number; tone: Tone; label: string }> = {
  low: { filled: 1, tone: 'pass', label: 'low' },
  medium: { filled: 2, tone: 'warn', label: 'medium' },
  high: { filled: 3, tone: 'block', label: 'high' },
  unknown: { filled: 3, tone: 'block', label: 'unknown' }
};

// The five risk dimensions as level meters. Shared by the merge-risk page and
// the receipt page, so the two never disagree.
export function mergeRiskSection(assessment: MergeRiskAssessment, options: { title?: string } = {}): string {
  const view = routeView[assessment.route];
  const levels = `<ul class="levels">${assessment.dimensions.map(rating => {
    const level = levelView[rating.level];
    return `<li class="level"><span class="name">${esc(dimensionLabel[rating.dimension])}</span>${levelMeter(level.filled, level.tone, level.label)}<span class="why">${esc(rating.rationale)}</span></li>`;
  }).join('')}</ul>`;
  const before = assessment.required_before_merge.length === 0 ? '' : `<h3 style="margin-top:16px">Before merge</h3><ul>${assessment.required_before_merge.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`;
  const findings = assessment.unresolved_findings.length === 0 ? '' : `<h3 style="margin-top:16px">Unresolved findings</h3>${rows(assessment.unresolved_findings.map(finding => ({ tone: finding.severity === 'blocking' ? 'block' : 'warn', label: finding.severity, title: `<strong>${esc(finding.id)}</strong>`, note: esc(finding.summary) })))}`;
  const meta = `<dl class="kv small"><dt>Route</dt><dd>${pill(view.tone, view.verdict)} <span class="muted">${esc(assessment.route_reason)}</span></dd><dt>Reviewers</dt><dd>${chips(assessment.required_reviewers)}</dd><dt>Rollback</dt><dd>${assessment.rollback === null ? pill('warn', 'none recorded') : `${esc(assessment.rollback.steps)} ${pill(assessment.rollback.tested ? 'pass' : 'warn', assessment.rollback.tested ? 'exercised' : 'not exercised')}`}</dd></dl>`;
  const mitigations = assessment.mitigations.length === 0 ? '' : details('Ways to lower the risk', `<ul class="small">${assessment.mitigations.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`, assessment.mitigations.length);
  return section(options.title ?? 'Risk by dimension', `${levels}${before}${findings}${meta}${mitigations}`, { intro: 'Five separate ratings, never added into one score. An unknown rating counts as high.' });
}

export function renderMergeRiskHtml(assessment: MergeRiskAssessment): string {
  const view = routeView[assessment.route];
  const highs = assessment.dimensions.filter(rating => rating.level === 'high' || rating.level === 'unknown').length;
  const body = [
    hero({
      tone: view.tone,
      kicker: 'Merge risk (advisory)',
      verdict: view.verdict,
      sub: assessment.route_reason,
      facts: [['Revision:', assessment.revision.slice(0, 12)], ['Scope:', assessment.scope], ['Round:', `${assessment.round} of ${MAX_ASSESSMENT_ROUNDS}`]]
    }),
    next(assessment.next_action),
    tiles([
      { value: highs, of: assessment.dimensions.length, label: 'dimensions rated high or unknown', tone: highs > 0 ? 'block' : 'pass' },
      { value: assessment.required_before_merge.length, label: 'things to do before merge', tone: assessment.required_before_merge.length > 0 ? 'warn' : 'pass' },
      { value: assessment.unresolved_findings.filter(finding => finding.severity === 'blocking').length, label: 'blocking findings open', tone: assessment.unresolved_findings.some(finding => finding.severity === 'blocking') ? 'block' : 'pass' },
      { value: assessment.required_reviewers.length, label: 'reviewers required' }
    ]),
    assessment.violations.length > 0 ? callout('block', `<strong>Input problems</strong><ul>${assessment.violations.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`) : '',
    mergeRiskSection(assessment),
    footer('Advisory: eligibility is not authorization. A person approves every merge.')
  ].filter(Boolean).join('\n');
  return page({ title: `Merge risk ${assessment.revision.slice(0, 12)}: ${view.verdict}`, body, revision: assessment.revision });
}

// ---------------------------------------------------------------------------
// Verification receipt (the pull request summary as a page)

export interface ReceiptView {
  verdict: 'verified' | 'failed' | 'blocked' | 'incomplete' | 'stale' | 'missing' | 'invalid';
  headline: string;
  revision: string;
  next: string;
  why: string[];
  environment: string | null;
  checks: Array<{ id: string; status: string; result: string; seconds: string; artifact: string }>;
  base: { revision: string; new_failures: number; existing: number; fixed: number } | null;
  criteria: Array<{ id: string; text: string; status: 'met' | 'failed' | 'unverified' | 'needs-human-review'; evidence: string }>;
  proofs: Array<{ name: string; classification: string; current: boolean; revision: string; phases: Array<{ phase: string; status: string; intended: boolean }> }>;
  frontend: { verdict: string; bound: boolean; blocking: string[]; review: string[] } | null;
  mergeRisk: MergeRiskAssessment | null;
  mergeRiskProblem: string | null;
  deployment: string | null;
  gaps: string[];
  notes: Array<[string, string]>;
}

const receiptView: Record<ReceiptView['verdict'], { tone: Tone; verdict: string }> = {
  verified: { tone: 'pass', verdict: 'Verified' },
  failed: { tone: 'block', verdict: 'Checks failed' },
  blocked: { tone: 'block', verdict: 'Blocked' },
  incomplete: { tone: 'warn', verdict: 'Incomplete' },
  stale: { tone: 'warn', verdict: 'Stale evidence' },
  missing: { tone: 'warn', verdict: 'No evidence' },
  invalid: { tone: 'block', verdict: 'Invalid evidence' }
};
const checkTone = (status: string): Tone => status === 'passed' ? 'pass' : status === 'failed' || status === 'timed-out' || status === 'error' ? 'block' : 'warn';
const criterionView = { met: { tone: 'pass', label: 'met' }, failed: { tone: 'block', label: 'failed' }, unverified: { tone: 'warn', label: 'unverified' }, 'needs-human-review': { tone: 'warn', label: 'needs a person' } } as const;
const proofTone = (classification: string): Tone => classification === 'caught' ? 'pass' : classification === 'missed' ? 'block' : 'warn';

export function renderReceiptHtml(view: ReceiptView): string {
  const look = receiptView[view.verdict];
  const passed = view.checks.filter(check => check.status === 'passed').length;
  const met = view.criteria.filter(row => row.status === 'met').length;
  const caught = view.proofs.filter(proof => proof.classification === 'caught').length;
  const checks = view.checks.length === 0 ? '<p class="muted">No checks in the receipt.</p>' : `${bar([
    { tone: 'pass', count: passed, label: 'passed' },
    { tone: 'warn', count: view.checks.filter(check => checkTone(check.status) === 'warn').length, label: 'skipped or inconclusive' },
    { tone: 'block', count: view.checks.filter(check => checkTone(check.status) === 'block').length, label: 'failed' }
  ], 'checks')}${rows(view.checks.map(check => ({ tone: checkTone(check.status), label: check.status, title: `<code>${esc(check.id)}</code> <span class="small muted">${esc(check.seconds)}</span>`, note: esc([check.result.replace(/^\S+\s*/, ''), check.artifact].filter(Boolean).join(' · ')) })))}${view.base ? `<p class="small muted">Against base <code>${esc(view.base.revision)}</code>: ${view.base.new_failures} new failure(s), ${view.base.existing} already failing on base, ${view.base.fixed} fixed.</p>` : ''}`;
  const criteria = view.criteria.length === 0 ? '' : section('Acceptance criteria', rows(view.criteria.map(row => ({ tone: criterionView[row.status].tone, label: criterionView[row.status].label, title: `<strong>${esc(row.id)}</strong> ${esc(row.text)}`, note: esc(row.evidence) }))));
  const proofs = view.proofs.length === 0 ? '' : section('Regression proof', rows(view.proofs.map(proof => ({
    tone: proofTone(proof.classification),
    label: proof.classification,
    title: esc(proof.name),
    note: proof.current ? undefined : esc(`earlier evidence from ${proof.revision}`),
    extra: `<div class="chain" aria-label="phases">${proof.phases.map(phase => pill(phase.phase === 'broken' ? (phase.intended ? 'pass' : phase.status === 'passed' ? 'block' : checkTone(phase.status)) : checkTone(phase.status), `${phase.phase} ${phase.status}${phase.intended ? ' (intended)' : ''}`)).join('<span class="arrow" aria-hidden="true">→</span>')}</div>`
  }))), { intro: 'Working, then broken on purpose, then restored: the test must fail only on the broken step.' });
  const frontend = view.frontend === null ? '' : section('Browser checks', `<p>${pill(view.frontend.blocking.length > 0 ? 'block' : view.frontend.verdict === 'passed' ? 'pass' : 'warn', view.frontend.verdict)} ${view.frontend.bound ? '' : pill('warn', 'not bound to this revision')}</p>${rows([
    ...view.frontend.blocking.map(text => ({ tone: 'block' as Tone, label: 'blocking', title: esc(text) })),
    ...view.frontend.review.map(text => ({ tone: 'warn' as Tone, label: 'needs a person', title: esc(text) }))
  ])}`);
  const body = [
    hero({ tone: look.tone, kicker: 'r8stack verification', verdict: look.verdict, sub: view.headline, facts: [['Revision:', view.revision], ...(view.environment ? [['Ran on:', view.environment] as [string, string]] : [])] }),
    next(view.next),
    view.why.length > 0 ? callout(look.tone, `<strong>Why not verified</strong><ul>${view.why.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`) : '',
    tiles([
      { value: passed, of: view.checks.length, label: 'checks passed', tone: view.checks.length > 0 && passed === view.checks.length ? 'pass' : view.checks.some(check => checkTone(check.status) === 'block') ? 'block' : 'warn' },
      ...(view.criteria.length > 0 ? [{ value: met, of: view.criteria.length, label: 'acceptance criteria met', tone: (met === view.criteria.length ? 'pass' : view.criteria.some(row => row.status === 'failed') ? 'block' : 'warn') as Tone }] : []),
      ...(view.proofs.length > 0 ? [{ value: caught, of: view.proofs.length, label: 'regression proofs caught', tone: (caught === view.proofs.length ? 'pass' : 'warn') as Tone }] : []),
      ...(view.frontend ? [{ value: view.frontend.blocking.length, label: 'blocking browser findings', tone: (view.frontend.blocking.length > 0 ? 'block' : 'pass') as Tone }] : [])
    ]),
    section('Checks', checks),
    criteria,
    proofs,
    frontend,
    view.mergeRisk ? mergeRiskSection(view.mergeRisk, { title: `Merge risk: ${routeView[view.mergeRisk.route].verdict.toLowerCase()}` }) : view.mergeRiskProblem ? callout('warn', `<strong>Merge risk not shown:</strong> ${esc(view.mergeRiskProblem)}`) : '',
    view.deployment ? section('Deployment (observed)', `<p>${esc(view.deployment)}</p>`) : '',
    view.gaps.length > 0 ? section('Known gaps', `<ul>${view.gaps.map(gap => `<li>${esc(gap)}</li>`).join('')}</ul>`) : '',
    view.notes.length > 0 ? section('Author notes', details('Not verified by r8stack', `<dl class="kv small">${view.notes.map(([key, value]) => `<dt>${esc(key)}</dt><dd>${esc(value)}</dd>`).join('')}</dl>`, view.notes.length)) : '',
    footer('Advisory evidence. It does not approve, merge or deploy anything; a person decides.')
  ].filter(Boolean).join('\n');
  return page({ title: `Verification ${view.revision}: ${look.verdict}`, body, revision: view.revision });
}

// ---------------------------------------------------------------------------
// Contract check

const outcomeView: Record<ContractCheck['outcome'], { tone: Tone; verdict: string }> = {
  PASS: { tone: 'pass', verdict: 'Contract satisfied' },
  BLOCKED: { tone: 'block', verdict: 'Blocked by the contract' },
  INCONCLUSIVE: { tone: 'warn', verdict: 'Not proven yet' }
};
const contractGate: Record<string, { tone: Tone; label: string }> = { PASS: { tone: 'pass', label: 'Proven' }, BLOCKED: { tone: 'block', label: 'Blocked' }, INCONCLUSIVE: { tone: 'warn', label: 'Unproven' }, EXCEPTED: { tone: 'warn', label: 'Excepted' }, 'NOT APPLICABLE': { tone: 'none', label: 'Not needed' } };
const environmentTone = (status: EnvironmentStatus): Tone => status === 'passed' ? 'pass' : status === 'failed' || status === 'mismatched' ? 'block' : status === 'unsupported' ? 'none' : 'warn';

export function renderContractHtml(result: ContractCheck): string {
  const look = outcomeView[result.outcome];
  const environments = [...new Set(result.capabilities.flatMap(cap => cap.environments.map(env => env.id)))];
  const proven = result.capabilities.filter(cap => cap.gate === 'PASS').length;
  const table = result.capabilities.length === 0 ? '<p class="muted">The contract lists no capabilities.</p>' : `<div class="scroll" role="region" aria-label="Capabilities by environment, scrollable" tabindex="0"><table class="matrix"><thead><tr><th scope="col">Capability</th><th scope="col">Gate</th>${environments.map(env => `<th scope="col">${esc(env)}</th>`).join('')}</tr></thead><tbody>${result.capabilities.map(cap => `<tr><th scope="row">${esc(cap.id)} <span class="chip">${esc(cap.criticality)}</span></th><td><div class="cell t-${contractGate[cap.gate].tone}"><span class="ic" aria-hidden="true">${contractGate[cap.gate].tone === 'pass' ? '✓' : contractGate[cap.gate].tone === 'block' ? '✕' : contractGate[cap.gate].tone === 'warn' ? '!' : '–'}</span>${esc(contractGate[cap.gate].label)}</div></td>${environments.map(id => {
    const env = cap.environments.find(item => item.id === id);
    if (env === undefined) return '<td><div class="cell t-none"><span class="ic" aria-hidden="true">·</span>none</div></td>';
    const tone = environmentTone(env.status);
    return `<td><div class="cell t-${tone}" title="${esc(env.reasons.join('; '))}"><span class="ic" aria-hidden="true">${tone === 'pass' ? '✓' : tone === 'block' ? '✕' : tone === 'warn' ? '!' : '–'}</span>${esc(env.status)}</div></td>`;
  }).join('')}</tr>`).join('')}</tbody></table></div>`;
  const body = [
    hero({
      tone: look.tone,
      kicker: 'Project contract check',
      verdict: look.verdict,
      sub: result.contract.source === 'none' ? 'No contract found.' : `Contract v${result.contract.version} from ${result.contract.source}, ${result.contract.approved ? 'approved' : 'NOT approved'}. Risk lane ${result.lane}; human approval ${result.human_approval}.`,
      facts: [['Lane:', result.lane], ['Human approval:', result.human_approval]]
    }),
    result.blockers.length > 0 ? callout('block', `<strong>Blockers</strong><ul>${result.blockers.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`) : '',
    result.violations.length > 0 ? callout('block', `<strong>Invalid contract</strong><ul>${result.violations.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`) : '',
    tiles([
      { value: proven, of: result.capabilities.length, label: 'capabilities proven', tone: proven === result.capabilities.length ? 'pass' : 'warn' },
      { value: result.required.filter(item => item.status === 'passed').length, of: result.required.length, label: 'required proofs passed', tone: result.required.every(item => item.status === 'passed') ? 'pass' : 'warn' },
      { value: result.blockers.length, label: 'blockers', tone: result.blockers.length > 0 ? 'block' : 'pass' }
    ]),
    section('Capabilities', table, { intro: 'One row per capability; one column per environment it must be proven in. Hover a cell for its reasons.' }),
    result.required.length > 0 ? section('Required proofs', rows(result.required.map(item => ({ tone: environmentTone(item.status), label: item.status, title: `<code>${esc(item.ref)}</code>`, note: esc(item.reason) })))) : '',
    result.lane_reasons.length > 0 ? section('Why this risk lane', details(`Lane ${result.lane}`, `<ul class="small">${result.lane_reasons.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`, result.lane_reasons.length)) : '',
    footer('Advisory: the contract check never merges. A person approves contract changes.')
  ].filter(Boolean).join('\n');
  return page({ title: `Contract check: ${result.outcome}`, body });
}

// ---------------------------------------------------------------------------
// Maintainability review

export function renderMaintainabilityHtml(report: MaintainabilityReport): string {
  const criteria = Object.entries(report.by_criterion).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...criteria.map(([, count]) => count));
  const byFile = new Map<string, typeof report.signals>();
  for (const signal of report.signals) byFile.set(signal.file, [...(byFile.get(signal.file) ?? []), signal]);
  const body = [
    hero({
      tone: report.signals.length === 0 ? 'pass' : 'warn',
      kicker: 'Maintainability review (advisory)',
      verdict: report.signals.length === 0 ? 'Nothing to look at' : `${plural(report.signals.length, 'signal')} to look at`,
      sub: 'Nothing here blocks. Validate each signal before acting on it.',
      facts: [['Diff:', `+${report.added_lines} / −${report.removed_lines} lines`], ['Files:', String(report.files)]]
    }),
    tiles([
      { value: report.signals.length, label: 'signals found', tone: report.signals.length === 0 ? 'pass' : 'warn' },
      { value: byFile.size, of: report.files, label: 'files with a signal' },
      { value: 0, label: 'blocking (this review never blocks)', tone: 'pass' }
    ]),
    criteria.length > 0 ? section('By kind', `<ul class="levels">${criteria.map(([criterion, count]) => `<li class="level"><span class="name">${esc(criterion)}</span><span class="bar" role="img" aria-label="${count} signal(s)" style="width:${Math.round(count / max * 100)}%;min-width:14px;height:12px;margin:0"><span class="t-warn" style="flex:1"></span></span><span class="why">${plural(count, 'signal')}</span></li>`).join('')}</ul>`) : '',
    ...[...byFile.entries()].map(([file, signals]) => section(file, rows(signals.map(signal => ({
      tone: 'warn',
      label: signal.criterion,
      title: `<span class="small">line ${signal.line}:</span> ${esc(signal.why)}`,
      note: esc(`Suggestion: ${signal.suggestion}`),
      extra: details('Code', `<pre class="small" style="white-space:pre-wrap;overflow-wrap:anywhere;margin:0"><code>${esc(signal.excerpt)}</code></pre>`)
    }))), { id: `file-${file}` })),
    footer('Advisory signals from a heuristic reader of the diff; a person decides.')
  ].filter(Boolean).join('\n');
  return page({ title: `Maintainability: ${plural(report.signals.length, 'signal')}`, body });
}

// ---------------------------------------------------------------------------
// Guardrail review

export function renderGuardrailReviewHtml(agenda: ReviewAgenda): string {
  const active = Object.entries(agenda.metrics).filter(([, m]) => m.hits + m.false_positives + m.missed_regressions + m.deferred_risks > 0);
  const totals = active.reduce((sum, [, m]) => ({ hits: sum.hits + m.hits, fp: sum.fp + m.false_positives, missed: sum.missed + m.missed_regressions, deferred: sum.deferred + m.deferred_risks }), { hits: 0, fp: 0, missed: 0, deferred: 0 });
  const actionTone = (action: string): Tone => action === 'rollback' || action === 'retire' ? 'block' : action === 'add' ? 'pass' : 'warn';
  const body = [
    hero({
      tone: agenda.proposals.length === 0 ? 'pass' : 'warn',
      kicker: 'Guardrail review',
      verdict: agenda.proposals.length === 0 ? 'No changes proposed' : `${plural(agenda.proposals.length, 'proposal')} for the owner`,
      sub: `Period ${agenda.period.from.slice(0, 10)} to ${agenda.period.to.slice(0, 10)}. Every proposal needs an owner review; nothing changes on its own.`
    }),
    tiles([
      { value: totals.hits, label: 'real problems caught by a rule', tone: 'pass' },
      { value: totals.fp, label: 'false positives', tone: totals.fp > 0 ? 'warn' : 'pass' },
      { value: totals.missed, label: 'regressions no rule caught', tone: totals.missed > 0 ? 'block' : 'pass' },
      { value: totals.deferred, label: 'deferred risks', tone: totals.deferred > 0 ? 'warn' : 'pass' }
    ]),
    active.length > 0 ? section('Per rule', rows(active.map(([id, m]) => ({
      tone: m.missed_regressions > 0 ? 'block' : m.false_positives > 0 ? 'warn' : 'pass',
      label: m.missed_regressions > 0 ? 'missed' : m.false_positives > 0 ? 'noisy' : 'working',
      title: `<code>${esc(id)}</code>`,
      extra: bar([{ tone: 'pass', count: m.hits, label: 'hits' }, { tone: 'warn', count: m.false_positives, label: 'false positives' }, { tone: 'block', count: m.missed_regressions, label: 'missed' }, { tone: 'none', count: m.deferred_risks, label: 'deferred' }], 'observations')
    })))) : section('Per rule', '<p class="muted">No observations in this period.</p>'),
    agenda.proposals.length > 0 ? section('Proposals', rows(agenda.proposals.map(item => ({ tone: actionTone(item.action), label: item.action, title: `<code>${esc(item.rule)}</code> ${esc(item.reason)}`, note: esc(item.owner ? `owner: ${item.owner}` : 'owner to assign') })))) : '',
    footer('Proposals only: the owner approves every rule change.')
  ].filter(Boolean).join('\n');
  return page({ title: `Guardrail review: ${plural(agenda.proposals.length, 'proposal')}`, body, generatedAt: agenda.period.to });
}
