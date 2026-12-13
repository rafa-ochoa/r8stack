// Defect corpus manifest (r8stack-defect-corpus/v1) and benchmark statistics.
// The manifest describes cases; it never contains private source code,
// transcripts or customer data. Publication requires explicit owner permission
// per case, and holdout cases are never exported for tuning.

export const CORPUS_FORMAT = 'r8stack-defect-corpus/v1';
const permissions = ['not-required', 'not-requested', 'requested', 'granted', 'denied'] as const;
const visibilities = ['public', 'private'] as const;
// A seeded defect must be caught; a valid change (a correct refactor or
// equivalent fix) must not be flagged, so it is the denominator for false
// positives.
const variants = ['seeded-defect', 'valid-change'] as const;
const outcomes = ['caught', 'missed', 'inconclusive', 'untestable'] as const;

export interface CorpusCase {
  id: string;
  title: string;
  category: string;
  visibility: typeof visibilities[number];
  repository: string;
  working_revision: string;
  defect: { kind: 'patch'; patch: string } | { kind: 'revision'; revision: string };
  proof_config: string;
  acceptance_criteria: string[];
  holdout: boolean;
  variant?: typeof variants[number];
  publication: { permission: typeof permissions[number]; approved_by?: string; approved_at?: string };
}

export interface CorpusManifest {
  format: typeof CORPUS_FORMAT;
  cases: CorpusCase[];
}

export function validateCorpus(manifest: unknown): string[] {
  const value = manifest as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['manifest must be an object'];
  const violations: string[] = [];
  if (value.format !== CORPUS_FORMAT) violations.push(`format must be ${CORPUS_FORMAT}`);
  if (!Array.isArray(value.cases)) return [...violations, 'cases must be an array'];
  const ids = new Set<string>();
  value.cases.forEach((item: any, index: number) => {
    const prefix = `cases[${index}]`;
    if (typeof item?.id !== 'string' || !/^[a-z0-9-]+$/.test(item.id)) violations.push(`${prefix}.id must be a lowercase slug`);
    else if (ids.has(item.id)) violations.push(`${prefix}.id must be unique`);
    else ids.add(item.id);
    for (const field of ['title', 'category', 'repository', 'proof_config']) {
      if (typeof item?.[field] !== 'string' || item[field].trim() === '') violations.push(`${prefix}.${field} is required`);
    }
    if (!visibilities.includes(item?.visibility)) violations.push(`${prefix}.visibility must be public or private`);
    if (typeof item?.working_revision !== 'string' || !/^[0-9a-f]{40}$/.test(item.working_revision)) violations.push(`${prefix}.working_revision must be a 40-character SHA`);
    if (!['patch', 'revision'].includes(item?.defect?.kind)) violations.push(`${prefix}.defect.kind must be patch or revision`);
    if (!Array.isArray(item?.acceptance_criteria) || item.acceptance_criteria.length === 0) violations.push(`${prefix}.acceptance_criteria must list the fixed, independent oracle`);
    if (item?.variant !== undefined && !variants.includes(item.variant)) violations.push(`${prefix}.variant must be seeded-defect or valid-change`);
    if (typeof item?.holdout !== 'boolean') violations.push(`${prefix}.holdout must be a boolean`);
    const permission = item?.publication?.permission;
    if (!permissions.includes(permission)) violations.push(`${prefix}.publication.permission must be one of ${permissions.join(', ')}`);
    if (item?.visibility === 'public' && permission !== 'not-required' && permission !== 'granted') violations.push(`${prefix} is public but its publication permission is ${permission}`);
    if (item?.visibility === 'private' && permission === 'not-required') violations.push(`${prefix} is private, so publication permission is required`);
    if (permission === 'granted' && (typeof item.publication.approved_by !== 'string' || typeof item.publication.approved_at !== 'string')) violations.push(`${prefix}.publication must record who approved and when`);
  });
  return violations;
}

// Cases that may leave the private workspace: public or explicitly granted,
// and never holdouts.
export function publishableCases(manifest: CorpusManifest): CorpusCase[] {
  return manifest.cases.filter(item => !item.holdout && (item.publication.permission === 'not-required' || item.publication.permission === 'granted'));
}

export function blockedFromPublication(manifest: CorpusManifest): { id: string; reason: string }[] {
  return manifest.cases.flatMap(item => {
    if (item.holdout) return [{ id: item.id, reason: 'holdout case; kept out of published fixtures to avoid tuning' }];
    if (item.publication.permission === 'not-required' || item.publication.permission === 'granted') return [];
    return [{ id: item.id, reason: `owner permission is ${item.publication.permission}` }];
  });
}

// Deterministic Fisher–Yates shuffle (mulberry32) so a run order can be
// randomized and still reproduced from the recorded seed.
export function seededOrder<T>(items: readonly T[], seed: number): T[] {
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

export function benchmarkSchedule(arms: readonly string[], caseIds: readonly string[], runsPerArm: number, seed: number): { arm: string; case: string; run: number }[] {
  if (!Number.isInteger(runsPerArm) || runsPerArm < 3) throw new Error('at least three runs per arm are required, as a whole number');
  if (!Number.isInteger(seed)) throw new Error('the seed must be a whole number');
  if (arms.length === 0) throw new Error('the schedule needs at least one arm');
  if (caseIds.length === 0) throw new Error('the schedule needs at least one case');
  const slots = arms.flatMap(arm => caseIds.flatMap(id => Array.from({ length: runsPerArm }, (_, run) => ({ arm, case: id, run: run + 1 }))));
  return seededOrder(slots, seed);
}

// Wilson score interval for a proportion; reported with every rate so small
// samples show their uncertainty instead of a bare percentage.
export function wilsonInterval(successes: number, trials: number, z = 1.96): { rate: number | null; low: number | null; high: number | null; trials: number } {
  if (!Number.isInteger(successes) || !Number.isInteger(trials) || successes < 0 || successes > trials) throw new Error('successes must be an integer between 0 and trials');
  if (trials === 0) return { rate: null, low: null, high: null, trials };
  const p = successes / trials;
  const denominator = 1 + (z * z) / trials;
  const centre = (p + (z * z) / (2 * trials)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / denominator;
  return { rate: p, low: Math.max(0, centre - margin), high: Math.min(1, centre + margin), trials };
}

export interface Observation {
  arm: string;
  case: string;
  run: number;
  // The oracle's verdict on the arm's final revision: for a seeded defect,
  // caught means the defect was detected; for a valid change, caught means it
  // was flagged although it is correct.
  classification: typeof outcomes[number];
}

export interface RateReport { count: number; rate: number | null; low: number | null; high: number | null; denominator: string; trials: number }

// Per-arm rates with their denominators and Wilson intervals. Inconclusive
// and untestable runs stay in every denominator they belong to and are
// reported, never dropped.
export function summarizeObservations(manifest: CorpusManifest, observations: readonly Observation[]): Record<string, { runs: number; caught: RateReport; missed: RateReport; false_positives: RateReport; inconclusive: RateReport }> {
  const variantOf = new Map(manifest.cases.map(item => [item.id, item.variant ?? 'seeded-defect']));
  for (const observation of observations) {
    if (!variantOf.has(observation.case)) throw new Error(`observation for unknown case ${observation.case}`);
    if (!outcomes.includes(observation.classification)) throw new Error(`unknown classification ${observation.classification}`);
  }
  const rate = (count: number, trials: number, denominator: string): RateReport => ({ count, ...wilsonInterval(count, trials), denominator });
  const arms = [...new Set(observations.map(item => item.arm))].sort();
  return Object.fromEntries(arms.map(arm => {
    const runs = observations.filter(item => item.arm === arm);
    const seeded = runs.filter(item => variantOf.get(item.case) === 'seeded-defect');
    const valid = runs.filter(item => variantOf.get(item.case) === 'valid-change');
    const count = (items: readonly Observation[], outcome: Observation['classification']) => items.filter(item => item.classification === outcome).length;
    return [arm, {
      runs: runs.length,
      caught: rate(count(seeded, 'caught'), seeded.length, 'runs on seeded-defect cases'),
      missed: rate(count(seeded, 'missed'), seeded.length, 'runs on seeded-defect cases'),
      false_positives: rate(count(valid, 'caught'), valid.length, 'runs on valid-change cases'),
      inconclusive: rate(runs.length - count(runs, 'caught') - count(runs, 'missed'), runs.length, 'all runs')
    }];
  }));
}
