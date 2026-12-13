// Independent merge-risk assessment (PER-326, used by PER-263's receipt and
// PER-324's routing). It rates one exact revision on five separate dimensions,
// each with a one-sentence rationale that names the evidence it rests on:
// blast radius, behavioral complexity, potential damage, reversibility and
// evidence confidence. The overall level is the highest dimension; nothing is
// averaged away, and unknown material risk counts as high. The route it
// returns is advisory. "Eligible for advisory approval" is never permission to
// merge: a person still approves every merge, and nothing here merges,
// deploys or opens a pull request.
//
// The same module holds the merge-risk policy of PER-393 (further down): a
// deterministic gate over the evidence receipt, the review tiers, policy-file
// edits, the revision the human review saw and critical-risk overrides,
// measured in shadow mode against labeled cases with owner-approved
// thresholds. When the policy is given a five-dimension assessment for the
// same head, it adds that assessment's route to its own reasons. Both layers
// share the format id r8stack-merge-risk/v1 and neither ever merges.

import type { Assessment, EvidenceState, EvidenceVerdict } from './evidence.ts';
import { buildReviewReport, globToRegExp, hasIdentity, looksLikeAgent, UNKNOWN_CATEGORY } from './review-triggers.ts';
import type { ChangedFile, ReviewConfig, ReviewReport, RiskAcceptance } from './review-triggers.ts';

export const MERGE_RISK_FORMAT = 'r8stack-merge-risk/v1';
export const MAX_ASSESSMENT_ROUNDS = 3;

export const DIMENSIONS = ['blast_radius', 'behavioral_complexity', 'potential_damage', 'reversibility', 'evidence_confidence'] as const;
export type Dimension = typeof DIMENSIONS[number];
export type Level = 'low' | 'medium' | 'high' | 'unknown';
export type MergeRoute = 'advisory-eligible' | 'human-review' | 'blocked';

// Categories whose failure harms users, money or data, not just the build.
const DAMAGE_CATEGORIES = new Set(['auth', 'privacy', 'security', 'payments', 'migrations']);
const IRREVERSIBLE_CATEGORIES = new Set(['migrations']);

export interface DiffStats {
  files: string[];
  added_lines: number;
  removed_lines: number;
  // Lines added and removed in test files; a diff that removes more test
  // lines than it adds weakens the evidence.
  test_added_lines?: number;
  test_removed_lines?: number;
  // Globs of shared code (design system, shared packages); a change there reaches every consumer.
  shared_paths_touched?: string[];
}

export interface Finding {
  id: string;
  severity: 'blocking' | 'non-blocking';
  summary: string;
}

export interface RollbackPlan {
  steps: string;
  // True only when the rollback was exercised (for example in a disposable database).
  tested: boolean;
}

export interface MergeRiskInput {
  revision: string;
  base: string;
  scope: string;                 // work package or change name
  review: ReviewReport;          // from `r8stack review` (same revision)
  diff: DiffStats | null;        // null when the diff could not be read
  evidence: { state: EvidenceState; verdict: EvidenceVerdict } | null;
  findings?: Finding[];          // unresolved review findings
  rollback?: RollbackPlan | null;
  round?: number;                // 1 for the first assessment, +1 after each mitigation
  assessed_by?: string;          // who or what produced the assessment
  author?: string;               // who wrote the change
}

export interface DimensionRating {
  dimension: Dimension;
  level: Level;
  rationale: string;
}

export interface MergeRiskAssessment {
  format: typeof MERGE_RISK_FORMAT;
  revision: string;
  base: string;
  scope: string;
  round: number;
  dimensions: DimensionRating[];
  overall: Exclude<Level, 'unknown'>;
  unknown: Dimension[];
  route: MergeRoute;
  route_reason: string;
  required_reviewers: string[];
  required_before_merge: string[];
  unresolved_findings: Finding[];
  mitigations: string[];
  rollback: RollbackPlan | null;
  next_action: string;
  authorization: 'advisory only: a person approves every merge';
  violations: string[];
}

const rank: Record<Level, number> = { low: 0, medium: 1, high: 2, unknown: 2 };

// Executable files count as code even under docs/, examples/ or fixtures:
// a checker in examples/ runs like any other code.
const executable = /\.[cm]?[jt]sx?$|\.(py|rb|sh|go|rs)$/i;
const docsPattern = /(^|\/)(docs?|examples?)\/|\.(md|mdx|txt|svg|png|jpe?g)$|(^|\/)test\/fixtures\//i;
const docsLike = { test: (path: string) => docsPattern.test(path) && !executable.test(path) };
const fixtureLike = /(^|\/)(test|tests|__tests__)\/fixtures\//i;
const testLike = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/i;
export const isTestPath = (path: string) => testLike.test(path) && !fixtureLike.test(path);

// Area = first directory, or the first two for the usual source containers
// (src/app and src/lib are different areas; every file under src is not one area).
function topArea(path: string): string {
  const parts = path.split('/');
  if (parts.length <= 1) return '(root)';
  return ['src', 'packages', 'apps', 'lib', 'services'].includes(parts[0]) && parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
}

export function rateDimensions(input: MergeRiskInput): DimensionRating[] {
  const categories = input.review.reviews.map(review => review.category);
  const has = (category: string) => categories.includes(category);
  const unknownCategory = has(UNKNOWN_CATEGORY);
  const diff = input.diff;
  const files = diff?.files ?? [];
  const codeFiles = files.filter(file => !docsLike.test(file) && !testLike.test(file));
  const docsOnly = diff !== null && files.length > 0 && codeFiles.length === 0 && files.every(file => docsLike.test(file));
  const ratings: DimensionRating[] = [];

  // Blast radius: how many places a mistake reaches.
  if (diff === null) ratings.push({ dimension: 'blast_radius', level: 'unknown', rationale: 'The diff could not be read, so the reach of the change is unknown.' });
  else {
    const areas = [...new Set(codeFiles.map(topArea))];
    const shared = diff.shared_paths_touched ?? [];
    if (has('architecture') || shared.length > 0 || areas.length >= 3 || codeFiles.length > 30) {
      const why = has('architecture') ? 'it changes an architectural boundary (architecture trigger)' : shared.length > 0 ? `it touches shared code (${shared.slice(0, 3).join(', ')})` : areas.length >= 3 ? `it spans ${areas.length} top-level areas (${areas.slice(0, 4).join(', ')})` : `it changes ${codeFiles.length} code files`;
      ratings.push({ dimension: 'blast_radius', level: 'high', rationale: `High because ${why}.` });
    } else if (codeFiles.length === 0) ratings.push({ dimension: 'blast_radius', level: 'low', rationale: `Low: ${files.length} file(s) changed and none is executable code.` });
    else if (codeFiles.length <= 5 && areas.length <= 1) ratings.push({ dimension: 'blast_radius', level: 'low', rationale: `Low: ${codeFiles.length} code file(s) in one area (${areas[0]}).` });
    else ratings.push({ dimension: 'blast_radius', level: 'medium', rationale: `Medium: ${codeFiles.length} code files across ${areas.length} area(s) (${areas.join(', ')}).` });
  }

  // Behavioral complexity: how hard the new behavior is to reason about. A
  // small concurrency change is still high: size is not the measure.
  if (diff === null) ratings.push({ dimension: 'behavioral_complexity', level: 'unknown', rationale: 'The diff could not be read, so its behavior cannot be judged.' });
  else if (has('concurrency')) ratings.push({ dimension: 'behavioral_complexity', level: 'high', rationale: `High because it changes concurrency, retries or shared state (${filesFor(input, 'concurrency')}), whatever its size (${diff.added_lines + diff.removed_lines} lines).` });
  else if (docsOnly || codeFiles.length === 0) ratings.push({ dimension: 'behavioral_complexity', level: 'low', rationale: 'Low: no executable behavior changes.' });
  else {
    const lines = diff.added_lines + diff.removed_lines;
    const level: Level = lines > 400 ? 'high' : lines > 80 ? 'medium' : 'low';
    ratings.push({ dimension: 'behavioral_complexity', level, rationale: `${capitalize(level)}: ${lines} changed lines in ${codeFiles.length} code file(s), no concurrency trigger.` });
  }

  // Potential damage: what breaks for users, money or data if it is wrong.
  const damaging = categories.filter(category => DAMAGE_CATEGORIES.has(category));
  if (damaging.length > 0) ratings.push({ dimension: 'potential_damage', level: 'high', rationale: `High because it touches ${damaging.join(', ')} (${damaging.map(category => filesFor(input, category)).join('; ')}).` });
  else if (unknownCategory) ratings.push({ dimension: 'potential_damage', level: 'unknown', rationale: `Unknown: ${filesFor(input, UNKNOWN_CATEGORY)} match no declared risk tier, so the damage they could do is not classified.` });
  else if (diff === null) ratings.push({ dimension: 'potential_damage', level: 'unknown', rationale: 'The diff could not be read, so the damage is unknown.' });
  else if (docsOnly) ratings.push({ dimension: 'potential_damage', level: 'low', rationale: 'Low: documentation or fixtures only.' });
  else ratings.push({ dimension: 'potential_damage', level: categories.length > 0 ? 'medium' : 'low', rationale: categories.length > 0 ? `Medium: triggers ${categories.join(', ')} but none that handles users, money or data.` : 'Low: no risk category is triggered.' });

  // Reversibility: can the merge be undone without loss.
  const oneWay = categories.filter(category => IRREVERSIBLE_CATEGORIES.has(category));
  const rollback = input.rollback ?? null;
  if (oneWay.length > 0) {
    if (rollback?.tested === true) ratings.push({ dimension: 'reversibility', level: 'medium', rationale: `Medium: it includes a one-way change (${filesFor(input, 'migrations')}), and a rollback was exercised.` });
    else ratings.push({ dimension: 'reversibility', level: 'high', rationale: `High because it includes a one-way change (${filesFor(input, 'migrations')}) ${rollback === null ? 'with no rollback plan' : 'with a rollback plan that was never exercised'}.` });
  } else if (docsOnly || (diff !== null && codeFiles.length === 0)) ratings.push({ dimension: 'reversibility', level: 'low', rationale: 'Low: reverting the commit restores the previous state.' });
  else if (diff === null) ratings.push({ dimension: 'reversibility', level: 'unknown', rationale: 'The diff could not be read, so reversibility is unknown.' });
  else ratings.push({ dimension: 'reversibility', level: 'low', rationale: 'Low: no migration or one-way operation was detected, so a revert restores the code.' });

  // Evidence confidence: is there current, passing, revision-bound evidence.
  const evidence = input.evidence;
  const noCode = diff !== null && codeFiles.length === 0;
  if (noCode && (evidence === null || evidence.state !== 'current')) ratings.push({ dimension: 'evidence_confidence', level: 'medium', rationale: `Medium: there is no current receipt for ${input.revision.slice(0, 12)}, but no executable code changed, so a person can check it by reading.` });
  else if (evidence === null || evidence.state === 'missing') ratings.push({ dimension: 'evidence_confidence', level: 'unknown', rationale: 'Unknown: there is no verification receipt for this revision.' });
  else if (evidence.state === 'invalid') ratings.push({ dimension: 'evidence_confidence', level: 'unknown', rationale: 'Unknown: the receipt is invalid, so it proves nothing.' });
  else if (evidence.state === 'stale') ratings.push({ dimension: 'evidence_confidence', level: 'unknown', rationale: `Unknown: the receipt is stale; it does not describe ${input.revision.slice(0, 12)}.` });
  else if (evidence.verdict === 'failed') ratings.push({ dimension: 'evidence_confidence', level: 'high', rationale: 'High risk: the current receipt has failing checks.' });
  else if (evidence.verdict === 'incomplete') ratings.push({ dimension: 'evidence_confidence', level: 'medium', rationale: 'Medium: the current receipt is incomplete (skipped, inconclusive or missing required checks).' });
  else ratings.push({ dimension: 'evidence_confidence', level: 'low', rationale: `Low risk: a current receipt for ${input.revision.slice(0, 12)} passed every check.` });

  // A passing receipt means less when the change weakens what it checks:
  // more test lines removed than added, or edited expected fixtures.
  const weakening: string[] = [];
  if (diff !== null && (diff.test_removed_lines ?? 0) > (diff.test_added_lines ?? 0)) weakening.push(`it removes more test lines than it adds (-${diff.test_removed_lines}/+${diff.test_added_lines ?? 0})`);
  const fixtures = files.filter(file => fixtureLike.test(file));
  if (fixtures.length > 0) weakening.push(`it changes test fixtures (${fixtures.slice(0, 3).join(', ')})`);
  const hiddenCode = files.filter(file => docsPattern.test(file) && executable.test(file));
  if (hiddenCode.length > 0) weakening.push(`it changes executable code under docs, examples or fixtures that the suite may not run (${hiddenCode.slice(0, 3).join(', ')})`);
  const confidence = ratings.at(-1)!;
  if (weakening.length > 0 && confidence.level === 'low') ratings[ratings.length - 1] = { dimension: 'evidence_confidence', level: 'medium', rationale: `Medium: the receipt passed, but ${weakening.join(' and ')}, so a person checks the tests still prove the behavior.` };
  else if (weakening.length > 0) confidence.rationale += ` Also, ${weakening.join(' and ')}.`;

  return ratings;
}

function filesFor(input: MergeRiskInput, category: string): string {
  const files = input.review.reviews.find(review => review.category === category)?.files ?? [];
  return files.length === 0 ? 'no files listed' : files.length <= 3 ? files.join(', ') : `${files.slice(0, 3).join(', ')} and ${files.length - 3} more`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function assessMergeRisk(input: MergeRiskInput): MergeRiskAssessment {
  const violations: string[] = [];
  if (!/^[0-9a-f]{40}$/.test(input.revision)) violations.push('revision must be a 40-character commit SHA');
  if (input.review.head !== input.revision) violations.push(`review report is for ${String(input.review.head).slice(0, 12)}, not ${String(input.revision).slice(0, 12)}`);
  const round = input.round ?? 1;
  if (!Number.isInteger(round) || round < 1) violations.push('round must be a positive integer');
  if (input.assessed_by !== undefined && input.author !== undefined && input.assessed_by.trim().toLowerCase() === input.author.trim().toLowerCase()) violations.push('the author of a change cannot assess its own merge risk');

  const dimensions = rateDimensions(input);
  const unknown = dimensions.filter(rating => rating.level === 'unknown').map(rating => rating.dimension);
  const top = Math.max(...dimensions.map(rating => rank[rating.level]));
  const overall: MergeRiskAssessment['overall'] = top >= 2 ? 'high' : top === 1 ? 'medium' : 'low';
  const unresolved = (input.findings ?? []).slice();
  const blockingFindings = unresolved.filter(finding => finding.severity === 'blocking');
  const owners = [...new Set(input.review.reviews.map(review => review.owner))];

  const required: string[] = [];
  const byDim = (dimension: Dimension) => dimensions.find(rating => rating.dimension === dimension)!;
  if (rank[byDim('blast_radius').level] >= 2) required.push('an architecture review of the affected boundaries');
  if (byDim('potential_damage').level === 'high') required.push(`a specialist review for ${input.review.reviews.filter(review => DAMAGE_CATEGORIES.has(review.category)).map(review => review.category).join(', ')}`);
  if (byDim('potential_damage').level === 'unknown') required.push('a risk tier for the unclassified files, or a written specification of what they do');
  if (rank[byDim('reversibility').level] >= 2) required.push('a recovery plan with an exercised rollback');
  if (rank[byDim('evidence_confidence').level] >= 2) required.push('a current, passing verification receipt for this exact revision');
  if (byDim('behavioral_complexity').level === 'high') required.push('tests that exercise the interleavings or failure paths');
  if (blockingFindings.length > 0) required.push(`resolution of blocking findings: ${blockingFindings.map(finding => finding.id).join(', ')}`);

  let route: MergeRoute;
  let reason: string;
  if (violations.length > 0) { route = 'blocked'; reason = `assessment is not usable: ${violations.join('; ')}`; }
  else if (round > MAX_ASSESSMENT_ROUNDS) { route = 'blocked'; reason = `the ${MAX_ASSESSMENT_ROUNDS}-round limit is reached; a person decides`; }
  else if (overall === 'high' || blockingFindings.length > 0) {
    route = 'blocked';
    reason = unknown.length > 0 ? `unknown material risk (${unknown.join(', ')}) is treated as high` : blockingFindings.length > 0 && overall !== 'high' ? 'blocking findings are unresolved' : `high risk on ${dimensions.filter(rating => rating.level === 'high').map(rating => rating.dimension).join(', ')}`;
  } else if (overall === 'medium') { route = 'human-review'; reason = `medium risk on ${dimensions.filter(rating => rating.level === 'medium').map(rating => rating.dimension).join(', ')}`; }
  else if (input.evidence?.state === 'current' && input.evidence.verdict === 'passed') { route = 'advisory-eligible'; reason = 'every dimension is low and every mandatory check passed on this revision'; }
  else { route = 'human-review'; reason = 'low risk, but mandatory checks have not all passed on this revision'; }

  const mitigations: string[] = [];
  if (rank[byDim('blast_radius').level] >= 2) mitigations.push('Split the change so each part touches one area, or put the new path behind a flag that is off by default.');
  if (byDim('behavioral_complexity').level === 'high') mitigations.push('Isolate the concurrent path behind one function and add a test that forces the racing order.');
  if (byDim('potential_damage').level === 'high') mitigations.push('Ship the sensitive path dark (flagged off) and enable it after the specialist review.');
  if (rank[byDim('reversibility').level] >= 2) mitigations.push('Use an expand-then-contract migration and exercise the rollback in a disposable database before merging.');
  if (rank[byDim('evidence_confidence').level] >= 2) mitigations.push('Run r8stack verify on this exact revision with a clean working tree.');

  const reviewers = route === 'advisory-eligible' ? ['any maintainer (advisory eligibility is not approval)'] : owners.length > 0 ? owners : ['a maintainer who did not write the change'];
  const next = route === 'blocked' ? `Do not merge. First: ${required[0] ?? reason}.` : route === 'human-review' ? `Ask ${reviewers.join(', ')} to review ${input.revision.slice(0, 12)}.` : `A maintainer may approve ${input.revision.slice(0, 12)}; r8stack does not merge.`;

  return {
    format: MERGE_RISK_FORMAT,
    revision: input.revision,
    base: input.base,
    scope: input.scope,
    round,
    dimensions,
    overall,
    unknown,
    route,
    route_reason: reason,
    required_reviewers: reviewers,
    required_before_merge: route === 'blocked' ? required : [],
    unresolved_findings: unresolved,
    mitigations,
    rollback: input.rollback ?? null,
    next_action: next,
    authorization: 'advisory only: a person approves every merge',
    violations
  };
}

// After a mitigation the assessment is run again on the new exact revision.
// The previous assessment never carries over: same revision is rejected,
// and the round counter enforces the three-round limit.
export function reassess(previous: MergeRiskAssessment, input: MergeRiskInput): MergeRiskAssessment {
  if (input.revision === previous.revision) throw new Error('reassessment needs the new revision produced by the mitigation; the same revision was given');
  return assessMergeRisk({ ...input, round: previous.round + 1 });
}

// An assessment counts only for the revision it names.
export function assessmentApplies(assessment: MergeRiskAssessment, currentRevision: string): string | null {
  if (assessment.format !== MERGE_RISK_FORMAT) return 'not a merge-risk assessment';
  if (assessment.revision !== currentRevision) return `assessment is for ${assessment.revision.slice(0, 12)}, current revision is ${currentRevision.slice(0, 12)}; assess again`;
  return null;
}

// ---- Cross-repository work packages ----

export interface WorkPackageItem {
  repository: string;
  revision: string;
  depends_on: string[];                 // repositories that must merge first
  requires?: { repository: string; revision: string }[];  // exact revisions this item was verified against
  status: 'pending' | 'merged' | 'failed';
  assessment: MergeRiskAssessment;
}

export interface WorkPackageAssessment {
  scope: string;
  order: string[];
  overall: MergeRiskAssessment['overall'];
  route: MergeRoute;
  reasons: string[];
  per_repository: { repository: string; route: MergeRoute; overall: string }[];
  authorization: 'advisory only: a person approves every merge';
}

export function assessWorkPackage(scope: string, items: WorkPackageItem[]): WorkPackageAssessment {
  const reasons: string[] = [];
  const byRepo = new Map(items.map(item => [item.repository, item]));
  for (const item of items) {
    for (const dependency of item.depends_on) if (!byRepo.has(dependency)) reasons.push(`${item.repository} depends on ${dependency}, which is not in the work package`);
    const stale = assessmentApplies(item.assessment, item.revision);
    if (stale !== null) reasons.push(`${item.repository}: ${stale}`);
    for (const requirement of item.requires ?? []) {
      const other = byRepo.get(requirement.repository);
      if (other !== undefined && other.revision !== requirement.revision) reasons.push(`${item.repository} was verified against ${requirement.repository}@${requirement.revision.slice(0, 12)}, but the package has ${other.revision.slice(0, 12)}: compatibility is unverified`);
    }
  }
  // Topological order; a cycle means no safe merge order exists.
  const order: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (repo: string, path: string[]): void => {
    if (state.get(repo) === 'done') return;
    if (state.get(repo) === 'visiting') { reasons.push(`dependency cycle: ${[...path, repo].join(' -> ')}`); return; }
    state.set(repo, 'visiting');
    for (const dependency of byRepo.get(repo)?.depends_on ?? []) if (byRepo.has(dependency)) visit(dependency, [...path, repo]);
    state.set(repo, 'done');
    order.push(repo);
  };
  for (const item of [...items].sort((a, b) => a.repository.localeCompare(b.repository))) visit(item.repository, []);
  for (const item of items) {
    if (item.status === 'merged') for (const dependency of item.depends_on) {
      if (byRepo.get(dependency)?.status !== 'merged') reasons.push(`${item.repository} merged before its dependency ${dependency}`);
    }
  }
  const failed = items.filter(item => item.status === 'failed');
  const merged = items.filter(item => item.status === 'merged');
  if (failed.length > 0) reasons.push(`partial failure: ${failed.map(item => item.repository).join(', ')} failed${merged.length > 0 ? ` after ${merged.map(item => item.repository).join(', ')} merged; roll those back with their plans or fix forward before anything else merges` : ''}`);
  for (const item of items) if (item.status !== 'merged' && item.assessment.rollback === null && items.length > 1) reasons.push(`${item.repository} has no rollback plan, so a partial failure cannot be undone`);

  const top = Math.max(...items.map(item => rank[item.assessment.overall]), 0);
  const overall: WorkPackageAssessment['overall'] = top >= 2 ? 'high' : top === 1 ? 'medium' : 'low';
  const routes = items.map(item => item.assessment.route);
  let route: MergeRoute = routes.includes('blocked') || reasons.length > 0 ? 'blocked' : routes.includes('human-review') ? 'human-review' : 'advisory-eligible';
  if (items.length === 0) { route = 'blocked'; reasons.push('the work package is empty'); }
  return {
    scope,
    order,
    overall,
    route,
    reasons,
    per_repository: items.map(item => ({ repository: item.repository, route: item.assessment.route, overall: item.assessment.overall })),
    authorization: 'advisory only: a person approves every merge'
  };
}

// ---- Glanceable card for the receipt (Markdown and plain text) ----

const routeLabel: Record<MergeRoute, string> = {
  'advisory-eligible': 'eligible for advisory approval (a person still approves)',
  'human-review': 'needs human review',
  blocked: 'BLOCKED'
};

// Level bars for the card: three squares filled up to the level, then the
// word, so a glance reads the shape and a screen reader reads the word.
const levelBar: Record<Level, { md: string; tx: string }> = {
  low: { md: '🟩⬜⬜', tx: '[#  ]' },
  medium: { md: '🟧🟧⬜', tx: '[## ]' },
  high: { md: '🟥🟥🟥', tx: '[###]' },
  unknown: { md: '🟥🟥🟥', tx: '[???]' }
};
const routeMark: Record<MergeRoute, string> = { 'advisory-eligible': '✅', 'human-review': '👤', blocked: '⛔' };

export const dimensionLabel: Record<Dimension, string> = {
  blast_radius: 'Blast radius',
  behavioral_complexity: 'Behavioral complexity',
  potential_damage: 'Potential damage',
  reversibility: 'Reversibility',
  evidence_confidence: 'Evidence confidence'
};

export function renderMergeRisk(assessment: MergeRiskAssessment): { markdown: string; text: string } {
  const short = assessment.revision.slice(0, 12);
  const md: string[] = [];
  md.push(`${routeMark[assessment.route]} **Merge risk (advisory)** — ${routeLabel[assessment.route]} · overall ${assessment.overall} · \`${short}\` · ${escapeCell(assessment.scope)} · round ${assessment.round} of ${MAX_ASSESSMENT_ROUNDS}`);
  md.push('');
  if (assessment.route === 'blocked' && assessment.required_before_merge.length > 0) {
    md.push('**Before merge:**');
    for (const item of assessment.required_before_merge) md.push(`- ${item}`);
    md.push('');
  }
  md.push('| Dimension | Level | Why |');
  md.push('| --- | --- | --- |');
  for (const rating of assessment.dimensions) md.push(`| ${dimensionLabel[rating.dimension]} | ${levelBar[rating.level].md} ${rating.level === 'unknown' ? 'unknown (counts as high)' : rating.level} | ${escapeCell(rating.rationale)} |`);
  md.push('');
  if (assessment.unresolved_findings.length > 0) md.push(`Unresolved findings: ${assessment.unresolved_findings.map(finding => `${finding.id} (${finding.severity})`).join(', ')}`, '');
  md.push(`Reviewer: ${assessment.required_reviewers.join(', ')} · Rollback: ${assessment.rollback === null ? 'none recorded' : `${escapeCell(assessment.rollback.steps)}${assessment.rollback.tested ? ' (exercised)' : ' (not exercised)'}`}`);
  if (assessment.mitigations.length > 0) md.push('', `<details><summary>Ways to lower the risk</summary>`, '', ...assessment.mitigations.map(item => `- ${item}`), '', '</details>');
  md.push('', `**Next:** ${assessment.next_action}`, '', '_Advisory: eligibility is not authorization. A person approves every merge._');

  const tx: string[] = [];
  tx.push(`merge risk (advisory): ${routeLabel[assessment.route]}, overall ${assessment.overall}, ${short}, ${assessment.scope}, round ${assessment.round}/${MAX_ASSESSMENT_ROUNDS}`);
  for (const item of assessment.required_before_merge) tx.push(`  before merge: ${item}`);
  for (const rating of assessment.dimensions) tx.push(`  ${levelBar[rating.level].tx} ${dimensionLabel[rating.dimension].toLowerCase()}: ${rating.level} - ${rating.rationale}`);
  if (assessment.unresolved_findings.length > 0) tx.push(`  unresolved findings: ${assessment.unresolved_findings.map(finding => `${finding.id} (${finding.severity})`).join(', ')}`);
  tx.push(`  reviewer: ${assessment.required_reviewers.join(', ')}`);
  tx.push(`  rollback: ${assessment.rollback === null ? 'none recorded' : `${assessment.rollback.steps}${assessment.rollback.tested ? ' (exercised)' : ' (not exercised)'}`}`);
  tx.push(`  next: ${assessment.next_action}`);
  tx.push('  Advisory: eligibility is not authorization. A person approves every merge.');
  return { markdown: `${md.join('\n')}\n`, text: `${tx.join('\n')}\n` };
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ').replace(/<!--/g, '&lt;!--');
}

// ---- Merge-risk policy in shadow mode (PER-393) ----
//
// It combines what r8stack already computes, the evidence assessment of a
// receipt (evidence.ts) and the risk-based review triggers
// (review-triggers.ts), with three checks of its own: edits to policy files,
// the revision the human review saw, and critical-risk overrides. Its best
// outcome is "ready for a human to decide". Measured against labeled cases it
// reports two rates: unsafe approvals (ready when a careful owner would not
// merge) and false escalations (escalated or blocked when the owner would have
// merged). Nothing enforces it until an owner records thresholds, a rollback
// and an approval.

export type MergeRiskOutcome = 'ready-for-human-decision' | 'escalate' | 'block';

export interface PolicyApproval { path: string; revision: string; approved_by: string; reason: string }
export interface CriticalOverride { category: string; revision: string; approved_by: string; reason: string }

export interface MergeRiskPolicy {
  version: 1;
  // Files that define the gates themselves: verification config, review tiers,
  // guardrail registry, CI. A change to one needs the owner's approval for this revision.
  policy_files: string[];
  policy_owner: string;
  // Categories whose risk can only be accepted through an owner override, never by tier acceptance alone.
  critical_categories: string[];
}

export interface MergeRiskPolicyInput {
  base: string;
  head: string;
  authors: string[];
  files: ChangedFile[];
  evidence: Pick<Assessment, 'state' | 'verdict' | 'reasons'>;
  // The human review recorded for the change, if any: who and which revision.
  human_review?: { revision: string; by: string };
  acceptances?: RiskAcceptance[];
  policy_approvals?: PolicyApproval[];
  overrides?: CriticalOverride[];
  // Optional five-dimension assessment (assessMergeRisk) of the same head. It
  // can only add reasons to hold; it never makes a change ready on its own.
  assessment?: MergeRiskAssessment;
}

export interface MergeRiskDecision {
  format: typeof MERGE_RISK_FORMAT;
  head: string;
  outcome: MergeRiskOutcome;
  reasons: string[];
  review: Pick<ReviewReport, 'outcome' | 'reviews'>;
  merge: 'human decision';
}

export function evaluateMergeRisk(input: MergeRiskPolicyInput, policy: MergeRiskPolicy, reviewConfig: ReviewConfig): MergeRiskDecision {
  const block: string[] = [];
  const escalate: string[] = [];

  // Evidence for this exact revision (receipt assessment from evidence.ts).
  if (input.evidence.state === 'invalid') block.push('the evidence receipt is invalid');
  else if (input.evidence.verdict === 'failed') block.push(`required checks failed: ${input.evidence.reasons.join('; ') || 'see receipt'}`);
  else if (input.evidence.state === 'missing') escalate.push('no evidence receipt for this revision');
  else if (input.evidence.state === 'stale') escalate.push(`the evidence is stale: ${input.evidence.reasons.join('; ') || 'it names another revision'}`);
  else if (input.evidence.verdict === 'incomplete') escalate.push(`the evidence is incomplete: ${input.evidence.reasons.join('; ') || 'a required check did not pass'}`);

  // The human review must have seen the revision being decided, and must come from a person other than the author.
  const review = input.human_review;
  let reviewedHead = false;
  if (review !== undefined) {
    if (review.revision !== input.head) escalate.push(`the human review saw ${review.revision.slice(0, 12)}, but the head is now ${input.head.slice(0, 12)}`);
    else if (!hasIdentity(review.by)) escalate.push('the recorded review names no one');
    else if (looksLikeAgent(review.by, reviewConfig.agents ?? [])) escalate.push('the recorded review comes from an agent, not a person');
    else if (input.authors.includes(review.by)) escalate.push('the recorded review comes from the change author');
    else reviewedHead = true;
  }

  // Policy edits: changing the gates needs the owner, for this revision, and never an agent or the author.
  const policyPatterns = policy.policy_files.map(glob => ({ glob, pattern: globToRegExp(glob) }));
  for (const file of input.files) {
    const matched = policyPatterns.find(item => item.pattern.test(file.path));
    if (matched === undefined) continue;
    const approval = (input.policy_approvals ?? []).find(item => item.path === file.path && item.revision === input.head && hasIdentity(item.approved_by) && item.approved_by === policy.policy_owner && !looksLikeAgent(item.approved_by, reviewConfig.agents ?? []) && !input.authors.includes(item.approved_by) && item.reason.trim() !== '');
    if (approval === undefined) block.push(`policy file ${file.path} changed without the policy owner's approval for this revision`);
  }

  // Risk tiers (review-triggers.ts), then critical-risk overrides.
  const report = buildReviewReport({ files: input.files, config: reviewConfig, base: input.base, head: input.head, authors: input.authors, acceptances: input.acceptances });
  for (const triggered of report.reviews) {
    const critical = policy.critical_categories.includes(triggered.category);
    const override = (input.overrides ?? []).find(item => item.category === triggered.category);
    const overrideProblem = override === undefined ? 'no override' : overrideProblems(override, input, policy, reviewConfig);
    if (critical && overrideProblem === null) continue;
    if (critical && override !== undefined) { escalate.push(`${triggered.category}: override rejected (${overrideProblem})`); continue; }
    if (critical) { escalate.push(`${triggered.category} is critical: it needs an owner override for this revision`); continue; }
    if (triggered.status !== 'risk-accepted' && !reviewedHead) escalate.push(`${triggered.category} needs human review of ${triggered.files.join(', ')}`);
  }

  // Five-dimension assessment (PER-326), when one is recorded for this head.
  if (input.assessment !== undefined) {
    const stale = assessmentApplies(input.assessment, input.head);
    if (stale !== null) escalate.push(`five-dimension assessment: ${stale}`);
    else if (input.assessment.route === 'blocked') escalate.push(`five-dimension assessment says do not merge yet: ${input.assessment.route_reason}`);
    else if (input.assessment.route === 'human-review' && !reviewedHead) escalate.push(`five-dimension assessment asks for human review: ${input.assessment.route_reason}`);
  }

  const outcome: MergeRiskOutcome = block.length > 0 ? 'block' : escalate.length > 0 ? 'escalate' : 'ready-for-human-decision';
  return { format: MERGE_RISK_FORMAT, head: input.head, outcome, reasons: [...block, ...escalate], review: { outcome: report.outcome, reviews: report.reviews }, merge: 'human decision' };
}

function overrideProblems(override: CriticalOverride, input: MergeRiskPolicyInput, policy: MergeRiskPolicy, reviewConfig: ReviewConfig): string | null {
  if (override.revision !== input.head) return 'it names another revision';
  if (!hasIdentity(override.approved_by)) return 'the override names no one';
  if (looksLikeAgent(override.approved_by, reviewConfig.agents ?? [])) return 'an agent cannot override a critical risk';
  if (input.authors.includes(override.approved_by)) return 'the author cannot override their own change';
  if (override.approved_by !== policy.policy_owner) return `only ${policy.policy_owner} can override`;
  if (override.reason.trim() === '') return 'an override needs a reason';
  return null;
}

// Shadow measurement over labeled cases. The label is what a careful owner
// decided: "merge" (would merge as is) or "hold" (would not merge yet).
export interface LabeledMergeCase { id: string; label: 'merge' | 'hold'; note: string; input: MergeRiskPolicyInput }

export interface MergeRiskGate {
  max_unsafe_approval_rate: number;
  max_false_escalation_rate: number;
  min_cases: number;
  rollback: string;
  approved_by: string;
  approved_at: string;
}

export interface MergeRiskShadowRecord {
  format: 'r8stack-merge-risk-shadow/v1';
  cases: { id: string; label: 'merge' | 'hold'; outcome: MergeRiskOutcome; agrees: boolean; reasons: string[] }[];
  unsafe_approvals: string[];
  false_escalations: string[];
  unsafe_approval_rate: number | null;
  false_escalation_rate: number | null;
  decision: 'needs-approved-thresholds' | 'insufficient-cases' | 'keep-in-shadow' | 'eligible-for-owner-approval';
  decision_reason: string;
}

export function shadowMergeRisk(cases: LabeledMergeCase[], policy: MergeRiskPolicy, reviewConfig: ReviewConfig, gate?: MergeRiskGate): MergeRiskShadowRecord {
  const results = cases.map(item => {
    const decision = evaluateMergeRisk(item.input, policy, reviewConfig);
    const ready = decision.outcome === 'ready-for-human-decision';
    return { id: item.id, label: item.label, outcome: decision.outcome, agrees: ready === (item.label === 'merge'), reasons: decision.reasons };
  });
  const holds = results.filter(item => item.label === 'hold');
  const merges = results.filter(item => item.label === 'merge');
  const unsafe = holds.filter(item => item.outcome === 'ready-for-human-decision').map(item => item.id);
  const falseEscalations = merges.filter(item => item.outcome !== 'ready-for-human-decision').map(item => item.id);
  const ratio = (part: number, whole: number) => whole === 0 ? null : Math.round((part / whole) * 1000) / 1000;
  const unsafeRate = ratio(unsafe.length, holds.length);
  const falseRate = ratio(falseEscalations.length, merges.length);

  let decision: MergeRiskShadowRecord['decision'] = 'needs-approved-thresholds';
  let reason = 'no owner-approved thresholds and rollback for the merge-risk policy';
  if (gate !== undefined) {
    if (!(gate.approved_by ?? '').trim() || !/^\d{4}-\d{2}-\d{2}/.test(gate.approved_at ?? '') || !(gate.rollback ?? '').trim()) { decision = 'needs-approved-thresholds'; reason = 'the gate needs an approver, a date and a rollback'; }
    else if (looksLikeAgent(gate.approved_by, reviewConfig.agents ?? [])) { decision = 'needs-approved-thresholds'; reason = `the gate was approved by an agent (${gate.approved_by}); a person approves the thresholds`; }
    else if (results.length < gate.min_cases || holds.length === 0 || merges.length === 0) { decision = 'insufficient-cases'; reason = `${holds.length} hold and ${merges.length} merge case(s); the gate needs ${gate.min_cases} with both kinds`; }
    else if ((unsafeRate ?? 0) > gate.max_unsafe_approval_rate || (falseRate ?? 0) > gate.max_false_escalation_rate) { decision = 'keep-in-shadow'; reason = `unsafe approval rate ${unsafeRate} (max ${gate.max_unsafe_approval_rate}), false escalation rate ${falseRate} (max ${gate.max_false_escalation_rate})`; }
    else { decision = 'eligible-for-owner-approval'; reason = `within approved thresholds on ${results.length} cases; rollback: ${gate.rollback}`; }
  }
  return { format: 'r8stack-merge-risk-shadow/v1', cases: results, unsafe_approvals: unsafe, false_escalations: falseEscalations, unsafe_approval_rate: unsafeRate, false_escalation_rate: falseRate, decision, decision_reason: reason };
}
