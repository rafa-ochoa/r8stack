// Intent and acceptance-criteria drift (format r8stack-intent/v1).
// An intent record binds the approved intent and behavior criteria of one
// change to its ticket and to the revision it was approved against. Before
// merge, the change is compared with that record: criteria edited without an
// approved amendment, files outside the approved scope, weakened tests, and a
// ticket that changed after approval are drift. Anything that cannot be
// decided is unresolved, never a pass.

import { spawnSync } from 'node:child_process';
import { gitFields, literalPath } from './git-paths.ts';
import { matchesGlob } from './invariants.ts';

export const INTENT_FORMAT = 'r8stack-intent/v1';

export interface Criterion { id: string; text: string; tests?: string[] }
export interface Amendment {
  id: string;
  change: 'added' | 'modified' | 'removed' | 'scope';
  criterion?: string;
  text?: string;
  tests?: string[];
  paths?: string[];
  reason: string;
  approved_by: string;
  approved_at: string;
}
export interface IntentRecord {
  format: typeof INTENT_FORMAT;
  ticket: string;
  intent: string;
  base_revision: string;
  approved: { by: string; at: string };
  scope: { paths: string[] };
  criteria: Criterion[];
  amendments: Amendment[];
}
export interface CurrentSpec { ticket: string; intent: string; criteria: Array<{ id: string; text: string }>; fetched_at: string }
export interface ChangedFile { path: string; status: 'added' | 'modified' | 'deleted' | 'renamed' }
export interface TestChange { path: string; deleted: boolean; removed_assertions: number; added_assertions: number; added_skips: number }

export type FindingKind = 'stale-spec' | 'changed-criterion' | 'unapproved-amendment' | 'unauthorized-scope' | 'weakened-test' | 'missing-test' | 'ambiguous' | 'invalid-record';
export interface DriftFinding { kind: FindingKind; severity: 'drift' | 'unresolved'; subject: string; detail: string }
export interface DriftAssessment { verdict: 'aligned' | 'drift' | 'unresolved'; ticket: string | null; findings: DriftFinding[]; criteria: Array<{ id: string; status: 'approved' | 'amended' | 'changed' | 'removed' | 'added'; tests: string[] }> }

const nonEmpty = (value: unknown) => typeof value === 'string' && value.trim() !== '';
const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
const vague = /\b(?:tbd|todo|etc\.?|as needed|and so on|somehow|if possible)\b|\?\s*$/i;

export function validateIntent(record: unknown): string[] {
  const value = record as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['intent record must be an object'];
  const violations: string[] = [];
  if (value.format !== INTENT_FORMAT) violations.push(`format must be ${INTENT_FORMAT}`);
  for (const field of ['ticket', 'intent']) if (!nonEmpty(value[field])) violations.push(`${field} is required`);
  if (typeof value.base_revision !== 'string' || !/^[0-9a-f]{40}$/.test(value.base_revision)) violations.push('base_revision must be the 40-character SHA the intent was approved against');
  if (!nonEmpty(value.approved?.by) || !nonEmpty(value.approved?.at)) violations.push('approved.by and approved.at are required: an intent nobody approved cannot anchor a comparison');
  if (!Array.isArray(value.scope?.paths) || value.scope.paths.length === 0) violations.push('scope.paths must list the paths the change may touch');
  if (!Array.isArray(value.criteria) || value.criteria.length === 0) violations.push('criteria must list at least one behavior criterion');
  else {
    const ids = new Set<string>();
    value.criteria.forEach((item: any, index: number) => {
      if (!nonEmpty(item?.id) || !nonEmpty(item?.text)) violations.push(`criteria[${index}] needs a stable id and text`);
      else if (ids.has(item.id)) violations.push(`criteria[${index}].id ${item.id} is not unique`);
      else ids.add(item.id);
    });
  }
  if (!Array.isArray(value.amendments)) violations.push('amendments must be an array (empty when there are none)');
  return violations;
}

// The criteria as approved: the original list plus every approved amendment.
export function effectiveCriteria(record: IntentRecord): { criteria: Map<string, Criterion & { amended: boolean }>; extraPaths: string[]; unapproved: Amendment[] } {
  const criteria = new Map<string, Criterion & { amended: boolean }>(record.criteria.map(item => [item.id, { ...item, amended: false }]));
  const extraPaths: string[] = [];
  const unapproved: Amendment[] = [];
  for (const amendment of record.amendments ?? []) {
    if (!nonEmpty(amendment.approved_by) || !nonEmpty(amendment.approved_at) || !nonEmpty(amendment.reason)) { unapproved.push(amendment); continue; }
    if (amendment.change === 'scope') extraPaths.push(...(amendment.paths ?? []));
    else if (amendment.change === 'removed' && amendment.criterion) criteria.delete(amendment.criterion);
    else if (amendment.criterion && amendment.text) criteria.set(amendment.criterion, { id: amendment.criterion, text: amendment.text, tests: amendment.tests ?? criteria.get(amendment.criterion)?.tests, amended: true });
  }
  return { criteria, extraPaths, unapproved };
}

export interface DriftInput {
  approved: IntentRecord;
  head: IntentRecord | null;
  currentSpec?: CurrentSpec | null;
  changedFiles: ChangedFile[];
  testChanges: TestChange[];
  existingPaths?: (path: string) => boolean;
  intentPath?: string;
}

export function assessDrift(input: DriftInput): DriftAssessment {
  const findings: DriftFinding[] = [];
  const add = (kind: FindingKind, severity: 'drift' | 'unresolved', subject: string, detail: string) => findings.push({ kind, severity, subject, detail });
  const approvedViolations = validateIntent(input.approved);
  if (approvedViolations.length > 0) {
    for (const line of approvedViolations) add('invalid-record', 'unresolved', 'approved intent', line);
    return { verdict: 'unresolved', ticket: (input.approved as any)?.ticket ?? null, findings, criteria: [] };
  }
  const head = input.head;
  if (head === null) add('invalid-record', 'unresolved', 'head intent', 'the intent record is missing at the head revision');
  else for (const line of validateIntent(head)) add('invalid-record', 'unresolved', 'head intent', line);

  // 1. The approved part of the record cannot change in the branch; only amendments may be appended.
  const original = new Map(input.approved.criteria.map(item => [item.id, item]));
  const headRecord = head ?? input.approved;
  if (head !== null) {
    if (normalize(head.intent) !== normalize(input.approved.intent)) add('changed-criterion', 'drift', 'intent', 'the approved intent text was edited instead of amended');
    if (head.base_revision !== input.approved.base_revision || head.ticket !== input.approved.ticket) add('changed-criterion', 'drift', 'record', 'the ticket or base revision of the approved record was changed');
    const headIds = new Set(head.criteria.map(item => item.id));
    for (const item of input.approved.criteria) {
      const now = head.criteria.find(other => other.id === item.id);
      if (now === undefined) add('changed-criterion', 'drift', item.id, 'an approved criterion was deleted from the record instead of amended');
      else if (normalize(now.text) !== normalize(item.text)) add('changed-criterion', 'drift', item.id, 'the approved criterion text was edited instead of amended');
      else if (JSON.stringify(item.tests ?? []) !== JSON.stringify(now.tests ?? []) && (item.tests ?? []).some(test => !(now.tests ?? []).includes(test))) add('weakened-test', 'drift', item.id, 'a test mapped to an approved criterion was unmapped');
    }
    for (const id of headIds) if (!original.has(id)) add('changed-criterion', 'drift', id, 'a criterion was added to the approved list without an amendment');
    if (JSON.stringify(head.scope.paths) !== JSON.stringify(input.approved.scope.paths)) add('unauthorized-scope', 'drift', 'scope', 'the approved scope was edited instead of amended');
  }
  const { criteria, extraPaths, unapproved } = effectiveCriteria(headRecord);
  for (const amendment of unapproved) add('unapproved-amendment', 'drift', amendment.id ?? 'amendment', 'an amendment has no recorded approval and reason; material changes need a person to approve them');

  // 2. The ticket must still say what was approved (stale spec).
  if (input.currentSpec === undefined || input.currentSpec === null) add('stale-spec', 'unresolved', input.approved.ticket, 'the current ticket text was not provided, so a stale spec cannot be ruled out');
  else {
    if (input.currentSpec.ticket !== input.approved.ticket) add('stale-spec', 'unresolved', input.currentSpec.ticket, `the current spec is for ${input.currentSpec.ticket}, not ${input.approved.ticket}`);
    const current = new Map(input.currentSpec.criteria.map(item => [item.id, item.text]));
    for (const [id, item] of criteria) {
      if (!current.has(id)) add('stale-spec', 'drift', id, 'the ticket no longer has this criterion; the work may follow an outdated spec');
      else if (normalize(current.get(id)!) !== normalize(item.text)) add('stale-spec', 'drift', id, 'the ticket changed this criterion after approval and no amendment records it');
    }
    for (const id of current.keys()) if (!criteria.has(id)) add('stale-spec', 'drift', id, 'the ticket gained a criterion after approval and no amendment records it');
  }

  // 3. Every criterion needs an unambiguous text and an existing test.
  const exists = input.existingPaths ?? (() => true);
  const deleted = new Set(input.changedFiles.filter(file => file.status === 'deleted').map(file => file.path));
  const rows: DriftAssessment['criteria'] = [];
  for (const [id, item] of criteria) {
    if (vague.test(item.text)) add('ambiguous', 'unresolved', id, `the criterion is not decidable as written: "${item.text}"`);
    const tests = item.tests ?? [];
    if (tests.length === 0) add('missing-test', 'unresolved', id, 'no test is mapped to this criterion, so it cannot be shown to hold');
    for (const test of tests) if (deleted.has(test) || !exists(test)) add('weakened-test', 'drift', id, `mapped test ${test} is missing at the head revision`);
    rows.push({ id, status: item.amended ? 'amended' : original.has(id) ? 'approved' : 'added', tests });
  }

  // 4. Files outside the approved scope, and weakened tests anywhere.
  const allowed = [...headRecord.scope.paths, ...extraPaths];
  for (const file of input.changedFiles) {
    if (file.path === input.intentPath) continue;
    if (!allowed.some(pattern => matchesGlob(file.path, pattern))) add('unauthorized-scope', 'drift', file.path, `changed (${file.status}) outside the approved scope and no scope amendment covers it`);
  }
  for (const change of input.testChanges) {
    if (change.deleted) add('weakened-test', 'drift', change.path, 'a test file was deleted');
    else {
      if (change.removed_assertions > change.added_assertions) add('weakened-test', 'drift', change.path, `${change.removed_assertions} assertion line(s) removed and ${change.added_assertions} added`);
      if (change.added_skips > 0) add('weakened-test', 'drift', change.path, `${change.added_skips} skip, only or todo marker(s) added`);
    }
  }

  const verdict = findings.some(item => item.severity === 'drift') ? 'drift' : findings.length > 0 ? 'unresolved' : 'aligned';
  return { verdict, ticket: input.approved.ticket, findings, criteria: rows };
}

const assertionLine = /\b(?:assert(?:\.\w+)?|expect)\s*\(|\bt\.(?:assert|equal|deepEqual|ok|throws|match)\b/;
const skipMarker = /\.(?:skip|only|todo)\s*\(|\{\s*skip\s*:|\{\s*todo\s*:|\b(?:xit|xdescribe|xtest)\s*\(/;
const defaultTestPattern = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

// Changed files and test changes between two revisions, from git.
export function collectChanges(cwd: string, base: string, head: string, isTest: (path: string) => boolean = path => defaultTestPattern.test(path)): { changedFiles: ChangedFile[]; testChanges: TestChange[] } {
  const git = (args: string[]) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
    return result.stdout;
  };
  const statuses: Record<string, ChangedFile['status']> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed' };
  const listed = gitFields(cwd, ['diff', '--name-status', '--no-renames', `${base}..${head}`]);
  if (!listed.ok) throw new Error(`git diff --name-status failed: ${listed.stderr}`);
  const changedFiles: ChangedFile[] = [];
  for (let index = 0; index + 1 < listed.fields.length; index += 2) changedFiles.push({ path: listed.fields[index + 1], status: statuses[listed.fields[index][0]] ?? 'modified' });
  const testChanges: TestChange[] = [];
  for (const file of changedFiles.filter(item => isTest(item.path))) {
    if (file.status === 'deleted') { testChanges.push({ path: file.path, deleted: true, removed_assertions: 0, added_assertions: 0, added_skips: 0 }); continue; }
    const diff = git(['diff', '-U0', `${base}..${head}`, '--', literalPath(file.path)]).split('\n');
    const removed = diff.filter(line => line.startsWith('-') && !line.startsWith('---'));
    const added = diff.filter(line => line.startsWith('+') && !line.startsWith('+++'));
    testChanges.push({
      path: file.path,
      deleted: false,
      removed_assertions: removed.filter(line => assertionLine.test(line)).length,
      added_assertions: added.filter(line => assertionLine.test(line)).length,
      added_skips: Math.max(0, added.filter(line => skipMarker.test(line)).length - removed.filter(line => skipMarker.test(line)).length)
    });
  }
  return { changedFiles, testChanges };
}

// The intent as approved: the record at the base revision, or as first
// committed after it. Later edits to that text are what drift detection checks.
export function readApprovedIntent(cwd: string, intentPath: string, base: string, head: string): { approved: IntentRecord | null; head: IntentRecord | null; approvedAt: string | null } {
  const show = (revision: string) => {
    const result = spawnSync('git', ['show', `${revision}:${intentPath}`], { cwd, encoding: 'utf8' });
    if (result.status !== 0) return null;
    try { return JSON.parse(result.stdout) as IntentRecord; } catch { return null; }
  };
  const atBase = show(base);
  const headRecord = show(head);
  if (atBase !== null) return { approved: atBase, head: headRecord, approvedAt: base };
  const log = spawnSync('git', ['log', '--diff-filter=A', '--format=%H', `${base}..${head}`, '--', intentPath], { cwd, encoding: 'utf8' });
  const first = log.stdout.trim().split('\n').filter(Boolean).pop();
  return first === undefined ? { approved: null, head: headRecord, approvedAt: null } : { approved: show(first), head: headRecord, approvedAt: first };
}
