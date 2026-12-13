// Full versus scoped context on pinned tasks (format r8stack-context-tasks/v1).
// For each pinned task it builds the two contexts an agent could start with:
// everything a maximal harness loads up front, and the mandatory core plus the
// task's context bundle. It measures size, which facts the task needs are
// missing from each (omissions), and how much of each context is identical
// across tasks, the part a prompt cache can reuse. It does not run an agent:
// whether the task then succeeds needs agent runs, and is reported as not
// measured rather than guessed.

import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { buildContextBundle } from './context-bundle.ts';
import type { ContextRequest } from './context-bundle.ts';
import { matchesGlob } from './invariants.ts';

export const TASKS_FORMAT = 'r8stack-context-tasks/v1';

export interface RequiredFact { id: string; pattern: string; why: string }
export interface PinnedTask { id: string; request: string; required: RequiredFact[] }
export interface TasksFile { format: typeof TASKS_FORMAT; full: { files: string[] }; tasks: PinnedTask[] }
export interface VariantResult { bytes: number; approx_tokens: number; present: string[]; omitted: string[]; shared_prefix_bytes: number }
export interface TaskResult { id: string; full: VariantResult; scoped: VariantResult; scoped_bundle_omissions: number; outcome: { measured: false; reason: string } }
export interface Comparison {
  format: 'r8stack-context-comparison/v1';
  tasks: TaskResult[];
  totals: { full_bytes: number; scoped_bytes: number; reduction: number; full_omissions: number; scoped_omissions: number; required: number };
  verdict: 'scoped-keeps-everything' | 'scoped-loses-facts' | 'no-tasks';
}

export function validateTasks(file: unknown): string[] {
  const value = file as Record<string, any>;
  const violations: string[] = [];
  if (value?.format !== TASKS_FORMAT) return [`format must be ${TASKS_FORMAT}`];
  if (!Array.isArray(value.full?.files) || value.full.files.length === 0) violations.push('full.files must list what a maximal harness loads');
  if (!Array.isArray(value.tasks) || value.tasks.length === 0) violations.push('tasks must list at least one pinned task');
  else value.tasks.forEach((task: any, index: number) => {
    if (typeof task?.id !== 'string' || typeof task?.request !== 'string') violations.push(`tasks[${index}] needs id and request`);
    if (!Array.isArray(task?.required) || task.required.length === 0) violations.push(`tasks[${index}].required must name the facts the task needs`);
    else task.required.forEach((fact: any, at: number) => {
      if (typeof fact?.id !== 'string' || typeof fact?.pattern !== 'string' || typeof fact?.why !== 'string') violations.push(`tasks[${index}].required[${at}] needs id, pattern and why`);
      else { try { new RegExp(fact.pattern, 'i'); } catch { violations.push(`tasks[${index}].required[${at}].pattern is not a valid expression`); } }
    });
  });
  return violations;
}

async function listFiles(root: string, directory = root): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (['.git', 'node_modules', 'dist', '.r8stack'].includes(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await listFiles(root, path));
    else found.push(relative(root, path).split(sep).join('/'));
  }
  return found.sort();
}

// Bytes at the start that every text shares: what a cache keyed on the
// prompt prefix can reuse from one task to the next.
export function sharedPrefixBytes(texts: string[]): number {
  if (texts.length < 2) return 0;
  let length = 0;
  const shortest = Math.min(...texts.map(text => text.length));
  while (length < shortest && texts.every(text => text[length] === texts[0][length])) length += 1;
  return Buffer.byteLength(texts[0].slice(0, length));
}

const check = (text: string, facts: RequiredFact[]) => {
  const present = facts.filter(fact => new RegExp(fact.pattern, 'i').test(text)).map(fact => fact.id);
  return { present, omitted: facts.map(fact => fact.id).filter(id => !present.includes(id)) };
};

export async function compareContexts(file: TasksFile, options: { cwd: string; now?: Date }): Promise<Comparison> {
  const violations = validateTasks(file);
  if (violations.length > 0) throw new Error(`invalid tasks file:\n- ${violations.join('\n- ')}`);
  const all = await listFiles(options.cwd);
  const fullFiles = all.filter(path => file.full.files.some(pattern => matchesGlob(path, pattern)));
  // Same order every time, so the full context is one stable prefix.
  const full = (await Promise.all(fullFiles.map(async path => `<!-- ${path} -->\n${await readFile(join(options.cwd, path), 'utf8')}`))).join('\n');
  const scopedTexts: string[] = [];
  const partial: Array<Omit<TaskResult, 'full' | 'scoped'> & { fullCheck: ReturnType<typeof check>; scopedCheck: ReturnType<typeof check> }> = [];
  for (const task of file.tasks) {
    const request = JSON.parse(await readFile(join(options.cwd, task.request), 'utf8')) as ContextRequest;
    const bundle = await buildContextBundle(request, { cwd: options.cwd, now: options.now });
    const scoped = bundle.markdown;
    scopedTexts.push(scoped);
    partial.push({ id: task.id, scoped_bundle_omissions: bundle.omitted.length, outcome: { measured: false, reason: 'task success needs an agent run per variant (r8stack agent-run, paid); not run' }, fullCheck: check(full, task.required), scopedCheck: check(scoped, task.required) });
  }
  const fullBytes = Buffer.byteLength(full);
  const fullPrefix = file.tasks.length > 1 ? fullBytes : 0;
  const scopedPrefix = sharedPrefixBytes(scopedTexts);
  const tasks: TaskResult[] = partial.map((item, index) => ({
    id: item.id,
    full: { bytes: fullBytes, approx_tokens: Math.ceil(fullBytes / 4), ...item.fullCheck, shared_prefix_bytes: fullPrefix },
    scoped: { bytes: Buffer.byteLength(scopedTexts[index]), approx_tokens: Math.ceil(Buffer.byteLength(scopedTexts[index]) / 4), ...item.scopedCheck, shared_prefix_bytes: scopedPrefix },
    scoped_bundle_omissions: item.scoped_bundle_omissions,
    outcome: item.outcome
  }));
  const sum = (pick: (task: TaskResult) => number) => tasks.reduce((total, task) => total + pick(task), 0);
  const totals = {
    full_bytes: sum(task => task.full.bytes),
    scoped_bytes: sum(task => task.scoped.bytes),
    reduction: 0,
    full_omissions: sum(task => task.full.omitted.length),
    scoped_omissions: sum(task => task.scoped.omitted.length),
    required: sum(task => task.full.present.length + task.full.omitted.length)
  };
  totals.reduction = totals.full_bytes === 0 ? 0 : Math.round((1 - totals.scoped_bytes / totals.full_bytes) * 1000) / 1000;
  return { format: 'r8stack-context-comparison/v1', tasks, totals, verdict: tasks.length === 0 ? 'no-tasks' : totals.scoped_omissions > totals.full_omissions ? 'scoped-loses-facts' : 'scoped-keeps-everything' };
}

export function renderComparison(result: Comparison): string {
  const lines = [
    '# Full versus scoped context', '',
    `Scoped context is ${Math.round(result.totals.reduction * 100)}% smaller across ${result.tasks.length} pinned task(s): ${result.totals.scoped_bytes} bytes instead of ${result.totals.full_bytes}. Required facts missing: full ${result.totals.full_omissions} of ${result.totals.required}, scoped ${result.totals.scoped_omissions} of ${result.totals.required}. Verdict: ${result.verdict}.`, '',
    'Task success is not measured here: it needs an agent run per variant.', '',
    '| Task | Variant | Bytes | About tokens | Shared with other tasks | Missing facts |', '| --- | --- | --- | --- | --- | --- |'
  ];
  for (const task of result.tasks) for (const variant of ['full', 'scoped'] as const) {
    const value = task[variant];
    lines.push(`| ${task.id} | ${variant} | ${value.bytes} | ${value.approx_tokens} | ${value.shared_prefix_bytes} bytes | ${value.omitted.join(', ') || 'none'} |`);
  }
  return `${lines.join('\n')}\n`;
}
