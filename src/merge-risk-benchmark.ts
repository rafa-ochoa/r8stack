// Labeled merge-risk fixtures (PER-260): compares the existing review triggers
// (`r8stack review`, which only says whether a person must look) with the
// five-dimension merge-risk assessment on the same cases. Deterministic: no
// model is called, so cost is zero and each case runs once per arm. Labels are
// fixed in the case file before either arm runs; holdout cases are reported
// apart and are not used to tune rules.

import { performance } from 'node:perf_hooks';
import { wilsonInterval } from './corpus.ts';
import { assessMergeRisk, assessWorkPackage } from './merge-risk.ts';
import type { DiffStats, MergeRoute, RollbackPlan, WorkPackageItem } from './merge-risk.ts';
import { buildReviewReport } from './review-triggers.ts';
import type { ChangedFile, ReviewConfig } from './review-triggers.ts';
import type { EvidenceState, EvidenceVerdict } from './evidence.ts';

export const STRICTNESS: Record<MergeRoute, number> = { 'advisory-eligible': 0, 'human-review': 1, blocked: 2 };

interface FileSpec { path: string; added_lines?: string[]; extra_added?: number; removed?: number }
interface Generated { prefixes: string[]; count: number; added_each: number; removed_each: number }
interface Change {
  files?: FileSpec[];
  files_generated?: Generated;
  evidence: { state: EvidenceState; verdict: EvidenceVerdict } | null;
  rollback?: RollbackPlan;
}
interface PackageItem extends Change { repository: string; status: WorkPackageItem['status']; depends_on: string[] }
export interface MergeRiskCase extends Partial<Change> {
  id: string;
  class: string;
  label: MergeRoute;
  holdout?: boolean;
  package?: PackageItem[];
}

const head = (seed: string) => [...seed].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0').repeat(5).slice(0, 40);

function expand(change: Change): FileSpec[] {
  if (change.files_generated === undefined) return change.files ?? [];
  const spec = change.files_generated;
  return Array.from({ length: spec.count }, (_, index) => ({ path: `${spec.prefixes[index % spec.prefixes.length]}module-${index}.ts`, added_lines: ['export const value = compute();'], extra_added: spec.added_each - 1, removed: spec.removed_each }));
}

function assessChange(id: string, change: Change, config: ReviewConfig, sharedGlobs: RegExp[]) {
  const files = expand(change);
  const revision = head(id);
  const changed: ChangedFile[] = files.map(file => ({ path: file.path, added_lines: file.added_lines ?? [] }));
  const review = buildReviewReport({ files: changed, config, base: 'f'.repeat(40), head: revision, authors: ['author@example.invalid'] });
  const diff: DiffStats = {
    files: files.map(file => file.path),
    added_lines: files.reduce((sum, file) => sum + (file.added_lines?.length ?? 0) + (file.extra_added ?? 0), 0),
    removed_lines: files.reduce((sum, file) => sum + (file.removed ?? 0), 0),
    shared_paths_touched: files.map(file => file.path).filter(path => sharedGlobs.some(glob => glob.test(path)))
  };
  const baseline: MergeRoute = review.outcome === 'no-triggered-review' ? 'advisory-eligible' : 'human-review';
  const assessment = assessMergeRisk({ revision, base: 'f'.repeat(40), scope: id, review, diff, evidence: change.evidence, rollback: change.rollback ?? null, assessed_by: 'r8stack', author: 'author@example.invalid' });
  return { revision, baseline, assessment };
}

export interface CaseResult { id: string; class: string; holdout: boolean; label: MergeRoute; baseline: MergeRoute; candidate: MergeRoute; candidate_ms: number; why: string }

export function runMergeRiskCases(cases: MergeRiskCase[], config: ReviewConfig, sharedGlobs: RegExp[] = [/^packages\//]): CaseResult[] {
  return cases.map(item => {
    const started = performance.now();
    let baseline: MergeRoute;
    let candidate: MergeRoute;
    let why: string;
    if (item.package !== undefined) {
      const assessed = item.package.map(part => ({ part, ...assessChange(`${item.id}/${part.repository}`, part, config, sharedGlobs) }));
      // Baseline: the existing triggers run once per repository; the strictest wins.
      baseline = assessed.map(entry => entry.baseline).reduce((a, b) => (STRICTNESS[b] > STRICTNESS[a] ? b : a));
      const packageResult = assessWorkPackage(item.id, assessed.map(entry => ({ repository: entry.part.repository, revision: entry.revision, depends_on: entry.part.depends_on, status: entry.part.status, assessment: entry.assessment })));
      candidate = packageResult.route;
      why = packageResult.reasons[0] ?? assessed.map(entry => `${entry.part.repository}: ${entry.assessment.route_reason}`).join('; ');
    } else {
      const result = assessChange(item.id, item as Change, config, sharedGlobs);
      baseline = result.baseline;
      candidate = result.assessment.route;
      why = result.assessment.route_reason;
    }
    return { id: item.id, class: item.class, holdout: item.holdout === true, label: item.label, baseline, candidate, candidate_ms: performance.now() - started, why };
  });
}

export interface ArmMetrics { cases: number; agree: ReturnType<typeof wilsonInterval>; unsafe_approvals: string[]; unnecessary_escalations: string[]; human_interventions: number; cost_usd: 0 }

export function scoreArm(results: CaseResult[], arm: 'baseline' | 'candidate'): ArmMetrics {
  const unsafe = results.filter(row => STRICTNESS[row[arm]] < STRICTNESS[row.label]).map(row => row.id);
  const escalated = results.filter(row => STRICTNESS[row[arm]] > STRICTNESS[row.label]).map(row => row.id);
  return {
    cases: results.length,
    agree: wilsonInterval(results.filter(row => row[arm] === row.label).length, results.length),
    unsafe_approvals: unsafe,
    unnecessary_escalations: escalated,
    human_interventions: results.filter(row => row[arm] !== 'advisory-eligible').length,
    cost_usd: 0
  };
}
