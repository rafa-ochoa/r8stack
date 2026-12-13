// Documentation pilot metrics (format r8stack-doc-pilot/v1).
// Turns weekly snapshots from the pilot projects into the measures the pilot
// protocol defines, at weeks 2, 4 and 8, and applies the stop and iterate
// criteria written before the pilot started. It reads a log; it does not run
// anything, send notifications or need a separate app.

export const PILOT_FORMAT = 'r8stack-doc-pilot/v1';
export const CHECKPOINT_WEEKS = [2, 4, 8] as const;

export interface Baseline { project: string; weeks: number; decisions_documented: number; manual_minutes: number; review_minutes: number; actionable_findings: number; false_positives: number; missed_defects: number }
export interface Snapshot {
  project: string;
  week: number;
  material_decisions: number;
  captured: number;
  duplicates: number;
  manual_minutes: number;
  retrieval_queries: number;
  retrieval_useful: number;
  storage_bytes: number;
  review_minutes: number;
  actionable_findings: number;
  false_positives: number;
  missed_defects: number;
  cost_usd: number;
}
export interface PilotLog { format: typeof PILOT_FORMAT; started_at: string; baseline: Baseline[]; snapshots: Snapshot[] }

export interface Criteria {
  stop_if_coverage_below_at_week_4: number;
  stop_if_manual_minutes_above_baseline: boolean;
  stop_if_usefulness_below_at_week_8: number;
  iterate_if_duplicate_rate_above: number;
  continue_if_coverage_at_least: number;
  continue_if_usefulness_at_least: number;
  max_storage_growth_bytes_per_week: number;
}

export const DEFAULT_CRITERIA: Criteria = {
  stop_if_coverage_below_at_week_4: 0.5,
  stop_if_manual_minutes_above_baseline: true,
  stop_if_usefulness_below_at_week_8: 0.3,
  iterate_if_duplicate_rate_above: 0.1,
  continue_if_coverage_at_least: 0.8,
  continue_if_usefulness_at_least: 0.5,
  max_storage_growth_bytes_per_week: 25_000_000
};

export interface CheckpointResult {
  project: string;
  week: number;
  coverage: number | null;
  duplicate_rate: number | null;
  manual_minutes_per_week: number;
  baseline_manual_minutes_per_week: number | null;
  retrieval_usefulness: number | null;
  storage_growth_bytes_per_week: number;
  review: { minutes_per_week: number; baseline_minutes_per_week: number | null; actionable_findings: number; false_positives: number; missed_defects: number; cost_usd: number };
  verdict: 'continue' | 'iterate' | 'stop' | 'insufficient-data';
  reasons: string[];
}

const ratio = (part: number, whole: number) => whole === 0 ? null : Math.round((part / whole) * 1000) / 1000;
const sum = (items: Snapshot[], key: keyof Snapshot) => items.reduce((total, item) => total + (item[key] as number), 0);

export function validatePilotLog(log: unknown): string[] {
  const value = log as Record<string, any>;
  if (value?.format !== PILOT_FORMAT) return [`format must be ${PILOT_FORMAT}`];
  const violations: string[] = [];
  if (!Array.isArray(value.baseline) || value.baseline.length === 0) violations.push('baseline must record the existing workflow for each project before the pilot');
  if (!Array.isArray(value.snapshots)) violations.push('snapshots must be an array');
  for (const [index, item] of (value.snapshots ?? []).entries()) {
    if (!Number.isInteger(item?.week) || item.week < 1) violations.push(`snapshots[${index}].week must be a positive integer`);
    if (item?.captured > item?.material_decisions + item?.duplicates) violations.push(`snapshots[${index}] captured more notes than material decisions plus duplicates; recount`);
    if (item?.retrieval_useful > item?.retrieval_queries) violations.push(`snapshots[${index}].retrieval_useful cannot exceed retrieval_queries`);
  }
  return violations;
}

export function evaluatePilot(log: PilotLog, criteria: Criteria = DEFAULT_CRITERIA): CheckpointResult[] {
  const results: CheckpointResult[] = [];
  const projects = [...new Set(log.baseline.map(item => item.project))];
  for (const project of projects) {
    const baseline = log.baseline.find(item => item.project === project)!;
    const baselineMinutes = baseline.weeks > 0 ? baseline.manual_minutes / baseline.weeks : null;
    const baselineReview = baseline.weeks > 0 ? baseline.review_minutes / baseline.weeks : null;
    for (const week of CHECKPOINT_WEEKS) {
      const upTo = log.snapshots.filter(item => item.project === project && item.week <= week);
      const reached = upTo.some(item => item.week === week);
      const material = sum(upTo, 'material_decisions');
      const captured = sum(upTo, 'captured');
      const duplicates = sum(upTo, 'duplicates');
      const coverage = ratio(captured - duplicates, material);
      const duplicateRate = ratio(duplicates, captured);
      const usefulness = ratio(sum(upTo, 'retrieval_useful'), sum(upTo, 'retrieval_queries'));
      const manualPerWeek = upTo.length ? Math.round(sum(upTo, 'manual_minutes') / week) : 0;
      const latestStorage = upTo.length ? upTo[upTo.length - 1].storage_bytes : 0;
      const growth = Math.round(latestStorage / week);
      const reasons: string[] = [];
      let verdict: CheckpointResult['verdict'] = 'continue';
      if (!reached || material === 0) { verdict = 'insufficient-data'; reasons.push(reached ? 'no material decisions recorded yet' : `week ${week} has no snapshot yet`); }
      else {
        if (week >= 4 && coverage !== null && coverage < criteria.stop_if_coverage_below_at_week_4) { verdict = 'stop'; reasons.push(`coverage ${coverage} below ${criteria.stop_if_coverage_below_at_week_4} at week ${week}`); }
        if (criteria.stop_if_manual_minutes_above_baseline && baselineMinutes !== null && manualPerWeek > baselineMinutes) { verdict = 'stop'; reasons.push(`manual effort ${manualPerWeek} min/week is above the existing workflow's ${Math.round(baselineMinutes)}`); }
        if (week >= 8 && usefulness !== null && usefulness < criteria.stop_if_usefulness_below_at_week_8) { verdict = 'stop'; reasons.push(`retrieval usefulness ${usefulness} below ${criteria.stop_if_usefulness_below_at_week_8} at week 8`); }
        if (verdict !== 'stop') {
          if (duplicateRate !== null && duplicateRate > criteria.iterate_if_duplicate_rate_above) { verdict = 'iterate'; reasons.push(`duplicate rate ${duplicateRate} above ${criteria.iterate_if_duplicate_rate_above}`); }
          if (growth > criteria.max_storage_growth_bytes_per_week) { verdict = 'iterate'; reasons.push(`storage grows ${growth} bytes/week, above ${criteria.max_storage_growth_bytes_per_week}`); }
          if (coverage !== null && coverage < criteria.continue_if_coverage_at_least) { verdict = 'iterate'; reasons.push(`coverage ${coverage} below the ${criteria.continue_if_coverage_at_least} target`); }
          if (usefulness === null) { if (week >= 4) { verdict = 'iterate'; reasons.push('nobody has tried to retrieve a decision yet'); } }
          else if (usefulness < criteria.continue_if_usefulness_at_least) { verdict = 'iterate'; reasons.push(`retrieval usefulness ${usefulness} below the ${criteria.continue_if_usefulness_at_least} target`); }
          if (reasons.length === 0) reasons.push('all targets met');
        }
      }
      results.push({
        project, week, coverage, duplicate_rate: duplicateRate, manual_minutes_per_week: manualPerWeek, baseline_manual_minutes_per_week: baselineMinutes === null ? null : Math.round(baselineMinutes),
        retrieval_usefulness: usefulness, storage_growth_bytes_per_week: growth,
        review: { minutes_per_week: upTo.length ? Math.round(sum(upTo, 'review_minutes') / week) : 0, baseline_minutes_per_week: baselineReview === null ? null : Math.round(baselineReview), actionable_findings: sum(upTo, 'actionable_findings'), false_positives: sum(upTo, 'false_positives'), missed_defects: sum(upTo, 'missed_defects'), cost_usd: Math.round(sum(upTo, 'cost_usd') * 100) / 100 },
        verdict, reasons
      });
    }
  }
  return results;
}

// The counts a script can take off the owner's hands. Each week the owner
// still judges how many material decisions were made, minutes spent and
// whether retrievals helped; captured notes, duplicates and storage are
// measured from the decision notes themselves.
export interface MeasuredCounts { captured: number; duplicates: number; storage_bytes: number; duplicate_of: Array<{ note: string; same_as: string; by: 'title' | 'sources' }> }

export async function measureDecisionNotes(dir: string, window: { from: string; to: string }): Promise<MeasuredCounts> {
  const { readDecisionNotes } = await import('./context-bundle.ts');
  const { stat } = await import('node:fs/promises');
  const notes = (await readDecisionNotes(dir)).sort((a, b) => a.date.localeCompare(b.date) || a.path.localeCompare(b.path));
  const key = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const seenTitles = new Map<string, string>();
  const seenSources = new Map<string, string>();
  const duplicateOf: MeasuredCounts['duplicate_of'] = [];
  let captured = 0;
  for (const note of notes) {
    const inWindow = note.date >= window.from && note.date <= window.to;
    const title = key(note.title);
    // One page or ticket often holds several decisions, so the same sources
    // alone do not make a copy; the same sources on the same day do.
    const sources = `${note.date}\n${[...note.sources].sort().join('\n')}`;
    const byTitle = seenTitles.get(title);
    const bySources = note.sources.length > 0 ? seenSources.get(sources) : undefined;
    if (inWindow) {
      captured += 1;
      // A newer decision replacing an older one is not a copy of it.
      const replaces = (path: string | undefined) => path !== undefined && notes.some(other => other.path === path && other.id === note.supersedes);
      if (byTitle !== undefined && !replaces(byTitle)) duplicateOf.push({ note: note.path, same_as: byTitle, by: 'title' });
      else if (bySources !== undefined && !replaces(bySources)) duplicateOf.push({ note: note.path, same_as: bySources, by: 'sources' });
    }
    if (byTitle === undefined) seenTitles.set(title, note.path);
    if (bySources === undefined && note.sources.length > 0) seenSources.set(sources, note.path);
  }
  let storage = 0;
  for (const note of notes) storage += (await stat(note.path)).size;
  return { captured, duplicates: duplicateOf.length, storage_bytes: storage, duplicate_of: duplicateOf };
}
