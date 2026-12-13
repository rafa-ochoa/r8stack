// Lifecycle hooks for Claude Code and Codex (PER-264). Three moments, each
// mapped to the cheapest check that fits it:
//   after an edit   -> lint only the files that changed   (PostToolUse)
//   task complete   -> the relevant tests, skipped when nothing changed since
//                      they last passed                     (Stop)
//   session end     -> nothing runs: both agents give SessionEnd hooks a
//                      budget of seconds and it cannot block, so the
//                      contract-required suite is `r8stack verify` before
//                      handoff (CLI fallback), and CI.
//
// Event names, inputs and exit semantics follow the agents' current hook
// documentation (checked 2026-12-10; see docs/evaluations/agent-adapters.md).
// Exit 2 with the reason on stderr is the blocking signal in both agents; on
// PostToolUse it cannot undo the edit, it only puts the lint output in front
// of the agent. A hook is a convenience, not a gate: it can be disabled or
// bypassed, so the receipt check at handoff stays the authority.

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';
import { gitFields } from './git-paths.ts';
import { globToRegExp } from './review-triggers.ts';
import { secretEnvironmentValues } from './redact.ts';
import { runCheck } from './runner.ts';
import type { CheckConfig, VerifyConfig } from './runner.ts';

export const AGENTS = ['claude-code', 'codex'] as const;
export type Agent = typeof AGENTS[number];
export type HookMoment = 'after-edit' | 'task-complete' | 'session-end';

export interface HooksConfig {
  // Check whose command gets the edited file paths appended (for example a linter).
  after_edit?: { check: string; files?: string[] };
  // Checks to run when the agent says it is done.
  task_complete?: string[];
}

interface Support { event: string; matcher?: string; blocks: string; timeout_s: number | null; supported: boolean; note: string }

// What each agent supports for each moment, from its documentation.
export const SUPPORT: Record<Agent, Record<HookMoment, Support>> = {
  'claude-code': {
    'after-edit': { event: 'PostToolUse', matcher: 'Write|Edit|MultiEdit', blocks: 'no: exit 2 shows stderr to Claude; the edit already happened', timeout_s: 60, supported: true, note: 'configured in .claude/settings.json under hooks' },
    'task-complete': { event: 'Stop', blocks: 'yes: exit 2 keeps Claude working, with stderr as the reason', timeout_s: 600, supported: true, note: 'stop_hook_active is honoured so a failure does not loop forever' },
    'session-end': { event: 'SessionEnd', blocks: 'no', timeout_s: null, supported: false, note: 'SessionEnd hooks share a 1.5-second budget and cannot block: run `r8stack verify` before handoff instead' }
  },
  codex: {
    'after-edit': { event: 'PostToolUse', matcher: 'apply_patch|Edit|Write', blocks: 'partly: exit 2 replaces the tool result with the reason; it does not undo the edit', timeout_s: 60, supported: true, note: 'configured in .codex/hooks.json; project hooks run only after the user reviews them with /hooks' },
    'task-complete': { event: 'Stop', blocks: 'yes: exit 2 continues the turn with the reason as the next prompt', timeout_s: 600, supported: true, note: 'stop_hook_active is honoured so a failure does not loop forever' },
    'session-end': { event: 'SessionEnd', blocks: 'no', timeout_s: null, supported: false, note: 'SessionEnd hooks get at most 3 seconds and cannot block: run `r8stack verify` before handoff instead' }
  }
};

export function validateHooksConfig(hooks: unknown, config: VerifyConfig): string[] {
  if (hooks === undefined) return [];
  const value = hooks as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['hooks must be an object'];
  const ids = new Set(config.checks.map(check => check.id));
  const violations: string[] = [];
  if (value.after_edit !== undefined) {
    if (!ids.has(value.after_edit?.check)) violations.push('hooks.after_edit.check must name a check in this config');
    if (value.after_edit?.files !== undefined && (!Array.isArray(value.after_edit.files) || !value.after_edit.files.every((glob: unknown) => typeof glob === 'string'))) violations.push('hooks.after_edit.files must be path globs');
  }
  if (value.task_complete !== undefined && (!Array.isArray(value.task_complete) || value.task_complete.length === 0 || !value.task_complete.every((id: unknown) => ids.has(id as string)))) violations.push('hooks.task_complete must list checks in this config');
  return violations;
}

// The settings to add to the agent's hook file. Printed for the owner to
// review and paste; r8stack never edits the agent's configuration itself.
export function hookSettings(agent: Agent, command = 'pnpm exec r8stack'): Record<string, unknown> {
  const support = SUPPORT[agent];
  const handler = (moment: HookMoment) => ({ type: 'command', command: `${command} hook ${moment} --agent ${agent}`, timeout: support[moment].timeout_s });
  return {
    hooks: {
      PostToolUse: [{ matcher: support['after-edit'].matcher, hooks: [handler('after-edit')] }],
      Stop: [{ hooks: [handler('task-complete')] }]
    }
  };
}

// Which r8stack hooks are missing from an agent's hook settings.
export function missingHooks(agent: Agent, settings: unknown): HookMoment[] {
  const hooks = (settings as { hooks?: Record<string, { hooks?: { command?: string }[] }[]> } | null)?.hooks ?? {};
  const has = (event: string, moment: HookMoment) => (hooks[event] ?? []).some(group => (group.hooks ?? []).some(handler => typeof handler.command === 'string' && handler.command.includes(`hook ${moment}`)));
  return (['after-edit', 'task-complete'] as HookMoment[]).filter(moment => !has(SUPPORT[agent][moment].event, moment));
}

// Files an edit touched, from the hook input of either agent.
export function editedFiles(input: Record<string, any>): string[] {
  const toolInput = input?.tool_input ?? {};
  const files = new Set<string>();
  for (const key of ['file_path', 'path']) if (typeof toolInput[key] === 'string') files.add(toolInput[key]);
  for (const edit of Array.isArray(toolInput.edits) ? toolInput.edits : []) if (typeof edit?.file_path === 'string') files.add(edit.file_path);
  const patch = [toolInput.patch, toolInput.input, toolInput.command].find(value => typeof value === 'string' && value.includes('*** ')) as string | undefined;
  if (patch !== undefined) for (const match of patch.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)) files.add(match[1].trim());
  const cwd = typeof input?.cwd === 'string' ? input.cwd.replace(/\/$/, '') : '';
  return [...files].map(file => (cwd !== '' && file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file)).sort();
}

export interface HookOutcome { exit: 0 | 2; stderr: string; stdout: string; ran: string[] }

function treeKey(cwd: string): string {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).stdout.trim();
  const diff = spawnSync('git', ['diff', 'HEAD', '--no-color', '--no-ext-diff'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout;
  const untracked = gitFields(cwd, ['ls-files', '--others', '--exclude-standard']).fields;
  // Content, not only names: editing a new file after its checks passed must change the key.
  const hash = createHash('sha256').update(`${head}\n${diff}\n`);
  for (const path of untracked) {
    hash.update(`${path}\0`);
    try { hash.update(readFileSync(join(cwd, path))); } catch { hash.update('unreadable'); }
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function run(check: CheckConfig, cwd: string, timeoutMs: number, args: string[] = []) {
  const bounded: CheckConfig = { ...check, command: [...check.command, ...args], timeout_ms: Math.min(check.timeout_ms ?? timeoutMs, timeoutMs) };
  return runCheck(bounded, { cwd, environment: process.env, extraSecrets: secretEnvironmentValues(process.env), outputDir: join(cwd, '.r8stack/hooks'), heartbeatMs: 60_000, onHeartbeat: () => {} });
}

export async function runHook(moment: HookMoment, agent: Agent, input: Record<string, any>, config: VerifyConfig & { hooks?: HooksConfig }, cwd: string): Promise<HookOutcome> {
  const support = SUPPORT[agent][moment];
  const budgetMs = (support.timeout_s ?? 1) * 1000 - 2000;
  await mkdir(join(cwd, '.r8stack/hooks'), { recursive: true });
  const log = async (entry: Record<string, unknown>) => appendFile(join(cwd, '.r8stack/hooks/events.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), agent, moment, ...entry })}\n`);
  const hooks = config.hooks ?? {};

  if (moment === 'session-end') {
    await log({ outcome: 'not-run', reason: support.note });
    return { exit: 0, stderr: '', stdout: '', ran: [] };
  }

  if (moment === 'after-edit') {
    if (hooks.after_edit === undefined) return { exit: 0, stderr: '', stdout: '', ran: [] };
    const globs = (hooks.after_edit.files ?? ['**']).map(globToRegExp);
    // Only paths inside the repository reach the linter, and never as options:
    // `-rf` becomes `./-rf`, absolute or `../` paths are dropped.
    const files = editedFiles(input)
      .filter(file => !isAbsolute(file) && !normalize(file).split(/[\\/]/).includes('..'))
      .map(file => (file.startsWith('-') ? `./${file}` : file))
      .filter(file => globs.some(glob => glob.test(file.replace(/^\.\//, ''))));
    if (files.length === 0) { await log({ outcome: 'skipped', reason: 'no matching file edited' }); return { exit: 0, stderr: '', stdout: '', ran: [] }; }
    const check = config.checks.find(item => item.id === hooks.after_edit!.check)!;
    const result = await run(check, cwd, budgetMs, files);
    await log({ outcome: result.status, check: check.id, files });
    if (result.status === 'passed') return { exit: 0, stderr: '', stdout: '', ran: [check.id] };
    const output = await readFile(join(cwd, '.r8stack/hooks', result.artifacts[0]?.path ?? 'none'), 'utf8').catch(() => '');
    return { exit: 2, stderr: `r8stack: ${check.id} ${result.status} on ${files.join(', ')}${result.reason ? ` (${result.reason})` : ''}\n${output.slice(-2000)}`, stdout: '', ran: [check.id] };
  }

  // task-complete
  const ids = hooks.task_complete ?? [];
  if (ids.length === 0) return { exit: 0, stderr: '', stdout: '', ran: [] };
  const key = treeKey(cwd);
  const cachePath = join(cwd, '.r8stack/hooks/last-pass.json');
  const cached = await readFile(cachePath, 'utf8').then(text => JSON.parse(text), () => null);
  if (cached?.key === key && JSON.stringify(cached.checks) === JSON.stringify(ids)) {
    await log({ outcome: 'skipped', reason: 'nothing changed since these checks last passed' });
    return { exit: 0, stderr: '', stdout: '', ran: [] };
  }
  const failures: string[] = [];
  const ran: string[] = [];
  const started = Date.now();
  for (const id of ids) {
    const remaining = budgetMs - (Date.now() - started);
    if (remaining <= 0) { failures.push(`${id} not run: the hook budget ran out`); continue; }
    const result = await run(config.checks.find(item => item.id === id)!, cwd, remaining);
    ran.push(id);
    if (result.status !== 'passed') failures.push(`${id} ${result.status}${result.reason ? ` (${result.reason})` : ''}`);
  }
  await log({ outcome: failures.length === 0 ? 'passed' : 'failed', checks: ran, failures });
  if (failures.length === 0) {
    await writeFile(cachePath, `${JSON.stringify({ key, checks: ids, at: new Date().toISOString() })}\n`);
    return { exit: 0, stderr: '', stdout: '', ran };
  }
  if (input?.stop_hook_active === true) {
    // Already continued once for this stop: let the agent stop and say so plainly.
    return { exit: 0, stderr: '', stdout: JSON.stringify({ systemMessage: `r8stack: still failing after one retry: ${failures.join('; ')}. Not verified.` }), ran };
  }
  return { exit: 2, stderr: `r8stack: not done yet, these checks fail: ${failures.join('; ')}. Fix them, or say plainly that they fail.`, stdout: '', ran };
}
