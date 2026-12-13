// Coordinator-only role for opt-in delivery (PER-324). The coordinator splits
// a goal into scoped work items, hands each to an isolated worker, and keeps
// revision-bound results. It never writes implementation code itself: its
// only outputs are a schedule and a results record. Items whose scopes
// overlap never run at the same time; files changed by two items, or outside
// an item's scope, are conflicts for the owner. Failures are retried a
// bounded number of times; cancellation stops new work and is recorded.

import { globToRegExp } from './review-triggers.ts';

export const MAX_ATTEMPTS = 3;

export interface WorkItem { id: string; goal: string; scope: string[]; depends_on?: string[]; max_attempts?: number }
export interface WorkerResult { status: 'done' | 'failed'; revision: string; changed_files: string[]; note?: string }
export type Worker = (item: WorkItem, context: { signal: AbortSignal; attempt: number }) => Promise<WorkerResult>;

export type ItemStatus = 'pending' | 'done' | 'failed' | 'conflict' | 'cancelled' | 'skipped';
export interface ItemRecord { id: string; status: ItemStatus; attempts: number; revision: string | null; changed_files: string[]; reason: string }
export interface CoordinationRecord { items: Record<string, ItemRecord>; batches: string[][]; writes_by_coordinator: [] }

const scopePrefix = (glob: string) => glob.split(/[*?[]/)[0];

export function scopesOverlap(a: string[], b: string[]): boolean {
  return a.some(x => b.some(y => { const px = scopePrefix(x); const py = scopePrefix(y); return px.startsWith(py) || py.startsWith(px); }));
}

export function validateItems(items: WorkItem[]): string[] {
  const violations: string[] = [];
  const ids = new Set(items.map(item => item.id));
  if (ids.size !== items.length) violations.push('work item ids must be unique');
  for (const item of items) {
    if (!Array.isArray(item.scope) || item.scope.length === 0) violations.push(`${item.id} needs a scope (path globs it may change)`);
    for (const dependency of item.depends_on ?? []) if (!ids.has(dependency)) violations.push(`${item.id} depends on unknown item ${dependency}`);
    if (item.max_attempts !== undefined && (!Number.isInteger(item.max_attempts) || item.max_attempts < 1 || item.max_attempts > MAX_ATTEMPTS)) violations.push(`${item.id}.max_attempts must be 1 to ${MAX_ATTEMPTS}`);
  }
  return violations;
}

export async function coordinate(items: WorkItem[], worker: Worker, options: { signal?: AbortSignal; previous?: CoordinationRecord; parallel?: number } = {}): Promise<CoordinationRecord> {
  const violations = validateItems(items);
  if (violations.length > 0) throw new Error(`invalid work items: ${violations.join('; ')}`);
  const signal = options.signal ?? new AbortController().signal;
  const record: CoordinationRecord = { items: {}, batches: [], writes_by_coordinator: [] };
  for (const item of items) {
    const before = options.previous?.items[item.id];
    record.items[item.id] = before?.status === 'done' ? before : { id: item.id, status: 'pending', attempts: before?.attempts ?? 0, revision: null, changed_files: [], reason: '' };
  }
  const byId = new Map(items.map(item => [item.id, item]));
  const parallel = Math.max(1, options.parallel ?? 2);
  while (true) {
    if (signal.aborted) {
      for (const entry of Object.values(record.items)) if (entry.status === 'pending') { entry.status = 'cancelled'; entry.reason = 'cancelled by the owner before it started'; }
      break;
    }
    const pending = items.filter(item => record.items[item.id].status === 'pending');
    if (pending.length === 0) break;
    for (const item of pending) {
      const blocked = (item.depends_on ?? []).find(dependency => ['failed', 'conflict', 'cancelled', 'skipped'].includes(record.items[dependency].status));
      if (blocked !== undefined) { record.items[item.id].status = 'skipped'; record.items[item.id].reason = `dependency ${blocked} did not finish`; }
    }
    const ready = items.filter(item => record.items[item.id].status === 'pending' && (item.depends_on ?? []).every(dependency => record.items[dependency].status === 'done'));
    if (ready.length === 0) break;
    const batch: WorkItem[] = [];
    for (const item of ready) if (batch.length < parallel && !batch.some(other => scopesOverlap(other.scope, item.scope))) batch.push(item);
    record.batches.push(batch.map(item => item.id));
    const results = await Promise.all(batch.map(async item => {
      const entry = record.items[item.id];
      const limit = Math.min(item.max_attempts ?? 2, MAX_ATTEMPTS);
      let last: WorkerResult | null = null;
      while (entry.attempts < limit && !signal.aborted) {
        entry.attempts += 1;
        try { last = await worker(item, { signal, attempt: entry.attempts }); } catch (error: any) { last = { status: 'failed', revision: '', changed_files: [], note: String(error?.message ?? error) }; }
        if (last.status === 'done') break;
      }
      return { item, last };
    }));
    for (const { item, last } of results) {
      const entry = record.items[item.id];
      if (last === null && !signal.aborted) { entry.status = 'failed'; entry.reason = `attempts already used up in an earlier run (${entry.attempts} of ${Math.min(item.max_attempts ?? 2, MAX_ATTEMPTS)})`; continue; }
      if (last === null) { entry.status = 'cancelled'; entry.reason = 'cancelled before the worker ran'; continue; }
      entry.revision = last.revision || null;
      entry.changed_files = [...last.changed_files].sort();
      if (signal.aborted && last.status !== 'done') { entry.status = 'cancelled'; entry.reason = 'cancelled during work'; continue; }
      if (last.status === 'failed') { entry.status = 'failed'; entry.reason = `failed after ${entry.attempts} attempt(s): ${last.note ?? 'no reason given'}`; continue; }
      if (!/^[0-9a-f]{40}$/.test(last.revision)) { entry.status = 'failed'; entry.reason = 'the worker did not name the exact revision of its result'; continue; }
      const globs = byId.get(item.id)!.scope.map(globToRegExp);
      const outside = entry.changed_files.filter(file => !globs.some(glob => glob.test(file)));
      if (outside.length > 0) { entry.status = 'conflict'; entry.reason = `changed files outside its scope: ${outside.join(', ')}`; continue; }
      entry.status = 'done';
    }
    // Two items in the same batch that changed the same file conflict, whatever their scopes said.
    const done = batch.map(item => record.items[item.id]).filter(entry => entry.status === 'done');
    for (const entry of done) {
      const clash = done.find(other => other !== entry && other.changed_files.some(file => entry.changed_files.includes(file)));
      if (clash !== undefined) { entry.status = 'conflict'; entry.reason = `changed the same files as ${clash.id}; the owner decides which to keep`; }
    }
  }
  return record;
}
