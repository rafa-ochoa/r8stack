// Opt-in Claude Code and Codex execution adapters for the skill evaluation
// harness. An adapter runs one fixed evaluation case in a disposable worktree,
// preserves the transcript, tool calls, settings, cost and diff, and hands the
// run to a human reviewer. It never marks an expectation met by itself, never
// falls back to another provider, and never spends money without an explicit
// paid-run authorization.

import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gitFields } from './git-paths.ts';
import type { CheckResult } from './evidence.ts';
import { redact, secretEnvironmentValues } from './redact.ts';
import { runCheck } from './runner.ts';

export const AGENT_RUN_FORMAT = 'r8stack-agent-run/v1';
export type AgentName = 'claude-code' | 'codex';

export interface AgentRunSpec {
  agent: AgentName;
  model: string;
  effort?: string;
  // Run number within a side, so repeated runs keep separate records.
  run?: number;
  // revision null means "without the skill" (a baseline only). Otherwise the
  // skill directory is taken from `repository` at exactly that revision.
  skill: { name: string; revision: string | null; side: 'baseline' | 'candidate'; repository?: string };
  // Claude Code only: plugin directories loaded for this session with
  // --plugin-dir. Nothing is installed, so removing the entry is the rollback.
  plugins?: string[];
  evaluation: { skill: string; revision: string; case_id: number };
  fixture: { repository: string; revision: string; setup?: string[][] };
  prompt: string;
  budget: { timeout_ms: number; max_usd?: number; max_turns?: number };
}

export type RunStatus = 'complete' | 'inconclusive' | 'skipped';

export interface ToolCall { name: string; input: string; exit_code?: number | null }

export interface AgentRunRecord {
  format: typeof AGENT_RUN_FORMAT;
  status: RunStatus;
  reason: string;
  agent: AgentName;
  agent_version: string | null;
  model: string;
  effort: string | null;
  run: number;
  skill: AgentRunSpec['skill'] & { tree: string | null; installed_as: string | null };
  plugins: string[];
  evaluation: AgentRunSpec['evaluation'];
  fixture: { repository: string; revision: string; setup: CheckResult[]; clean_before_case: boolean };
  budget: AgentRunSpec['budget'];
  command: string[];
  execution: CheckResult | null;
  transcript: { path: string; events: number; final_result_present: boolean } | null;
  tool_calls: ToolCall[];
  usage: { cost_usd: number | null; input_tokens: number | null; output_tokens: number | null; turns: number | null; cost_source: string };
  changed_files: string[];
  diff_path: string | null;
  worktree_removed: boolean;
  reviewer_marks_required: true;
  created_at: string;
}

const credentialVariables: Record<AgentName, string> = {
  'claude-code': 'ANTHROPIC_API_KEY',
  codex: 'CODEX_API_KEY'
};
const binaries: Record<AgentName, string> = { 'claude-code': 'claude', codex: 'codex' };
// Effort values each CLI documents; anything else is refused rather than sent.
export const effortLevels: Record<AgentName, readonly string[]> = {
  'claude-code': ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['minimal', 'low', 'medium', 'high', 'xhigh']
};
const sha40 = /^[0-9a-f]{40}$/;

export function validateSpec(spec: unknown): string[] {
  const value = spec as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['spec must be an object'];
  const violations: string[] = [];
  if (value.agent !== 'claude-code' && value.agent !== 'codex') violations.push('agent must be claude-code or codex');
  if (typeof value.model !== 'string' || value.model === '') violations.push('model must be named explicitly; no default model is assumed');
  if (value.effort !== undefined && (value.agent === 'claude-code' || value.agent === 'codex') && !effortLevels[value.agent as AgentName].includes(value.effort)) violations.push(`effort must be one of ${effortLevels[value.agent as AgentName].join(', ')} for ${value.agent}`);
  if (value.run !== undefined && (!Number.isInteger(value.run) || value.run < 1)) violations.push('run must be a positive integer');
  if (typeof value.skill?.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(value.skill.name)) violations.push('skill.name must be a skill directory name');
  if (value.skill?.revision === null) {
    if (value.skill?.side !== 'baseline') violations.push('skill.revision may be null (run without the skill) only on the baseline side');
  } else {
    if (typeof value.skill?.revision !== 'string' || !sha40.test(value.skill.revision)) violations.push('skill.revision must be a 40-character SHA, or null for a baseline without the skill');
    if (typeof value.skill?.repository !== 'string' || value.skill.repository === '') violations.push('skill.repository is required to install the skill at its revision');
  }
  if (typeof value.evaluation?.revision !== 'string' || !sha40.test(value.evaluation.revision)) violations.push('evaluation.revision must be a 40-character SHA');
  if (value.plugins !== undefined) {
    if (value.agent !== 'claude-code') violations.push('plugins are supported only for claude-code (--plugin-dir)');
    else if (!Array.isArray(value.plugins) || !value.plugins.every((path: unknown) => typeof path === 'string' && path !== '')) violations.push('plugins must be a list of directory paths');
  }
  if (!Number.isInteger(value.evaluation?.case_id) || value.evaluation.case_id < 1) violations.push('evaluation.case_id must be a positive integer');
  if (value.skill?.side !== 'baseline' && value.skill?.side !== 'candidate') violations.push('skill.side must be baseline or candidate');
  if (typeof value.fixture?.repository !== 'string' || typeof value.fixture?.revision !== 'string' || !sha40.test(value.fixture.revision)) violations.push('fixture.repository and a 40-character fixture.revision are required');
  if (value.fixture?.setup !== undefined && (!Array.isArray(value.fixture.setup) || !value.fixture.setup.every((command: unknown) => Array.isArray(command) && command.length > 0))) violations.push('fixture.setup must be a list of argv commands');
  if (typeof value.prompt !== 'string' || value.prompt.trim() === '') violations.push('prompt is required');
  if (!Number.isInteger(value.budget?.timeout_ms) || value.budget.timeout_ms <= 0) violations.push('budget.timeout_ms must be a positive integer');
  if (value.agent === 'claude-code' && !(typeof value.budget?.max_usd === 'number' && value.budget.max_usd > 0)) violations.push('budget.max_usd is required for Claude Code so spend is capped by the agent itself');
  return violations;
}

export interface InstalledSkill { name: string; root: string; file: string }

// The skill reaches the agent the same way on every run of a side:
// - Claude Code (bare mode lists no skills) gets SKILL.md appended to its
//   system prompt and the skill folder as an added directory, so references load.
// - Codex finds it in the worktree's .agents/skills and is asked for it by name.
export function buildCommand(spec: AgentRunSpec, skill: InstalledSkill | null = null): string[] {
  if (spec.agent === 'claude-code') {
    return [
      'claude', '--bare', '-p', spec.prompt,
      '--output-format', 'stream-json', '--verbose',
      '--model', spec.model,
      ...(spec.effort !== undefined ? ['--effort', spec.effort] : []),
      '--max-budget-usd', String(spec.budget.max_usd),
      ...(spec.budget.max_turns !== undefined ? ['--max-turns', String(spec.budget.max_turns)] : []),
      ...(skill !== null ? ['--add-dir', skill.root, '--append-system-prompt-file', skill.file] : []),
      ...(spec.plugins ?? []).flatMap(path => ['--plugin-dir', resolve(path)]),
      '--permission-mode', 'acceptEdits',
      '--permission-prompts', 'none',
      '--no-session-persistence'
    ];
  }
  return [
    'codex', 'exec', '--json', '--ephemeral',
    '--sandbox', 'workspace-write',
    '--model', spec.model,
    ...(spec.effort !== undefined ? ['-c', `model_reasoning_effort="${spec.effort}"`] : []),
    skill !== null ? `$${skill.name} ${spec.prompt}` : spec.prompt
  ];
}

// Extracts skills/<name> from the skill repository at exactly the recorded
// revision. Returns the git tree id, so the record proves which content ran.
export function installSkill(repository: string, revision: string, name: string, destination: string, prefix: string): { tree: string; root: string; file: string } {
  const tree = git(repository, ['rev-parse', '--verify', `${revision}:skills/${name}`]).trim();
  const archive = spawnSync('git', ['archive', '--format=tar', `--prefix=${prefix}/`, revision, `skills/${name}`], { cwd: repository, maxBuffer: 64 * 1024 * 1024 });
  if (archive.status !== 0) throw new Error(`git archive of skills/${name} at ${revision} failed: ${archive.stderr.toString().trim()}`);
  const extract = spawnSync('tar', ['-x', '-C', destination], { input: archive.stdout });
  if (extract.status !== 0) throw new Error(`could not extract skills/${name}: ${extract.stderr.toString().trim()}`);
  const root = join(destination, prefix, 'skills', name);
  return { tree, root, file: join(root, 'SKILL.md') };
}

// Baseline and candidate must differ in exactly one variable, so a difference in
// outcomes can be attributed to it. Efficient-execution mechanisms (context
// handoff, routing, browser payload, cache) are compared as revisions of the
// efficient-execution skill or as a Mod loaded through `plugins`.
export const pairVariables = ['skill.revision', 'model', 'effort', 'plugins'] as const;

export function comparePair(baseline: AgentRunSpec, candidate: AgentRunSpec): { changed: string[]; violations: string[] } {
  const violations: string[] = [];
  if (baseline.skill.side !== 'baseline') violations.push('first spec must be skill.side baseline');
  if (candidate.skill.side !== 'candidate') violations.push('second spec must be skill.side candidate');
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  for (const [label, a, b] of [
    ['agent', baseline.agent, candidate.agent],
    ['skill.name', baseline.skill.name, candidate.skill.name],
    ['evaluation', baseline.evaluation, candidate.evaluation],
    ['fixture', baseline.fixture, candidate.fixture],
    ['prompt', baseline.prompt, candidate.prompt],
    ['budget', baseline.budget, candidate.budget]
  ] as const) if (!same(a, b)) violations.push(`${label} must be identical on both sides`);
  const values: Record<(typeof pairVariables)[number], [unknown, unknown]> = {
    'skill.revision': [baseline.skill.revision, candidate.skill.revision],
    model: [baseline.model, candidate.model],
    effort: [baseline.effort, candidate.effort],
    plugins: [baseline.plugins ?? [], candidate.plugins ?? []]
  };
  const changed = pairVariables.filter(variable => !same(...values[variable]));
  if (changed.length !== 1) violations.push(`exactly one variable may change between baseline and candidate; changed: ${changed.length === 0 ? 'none' : changed.join(', ')}`);
  return { changed, violations };
}

export interface PreflightResult { ok: boolean; reason: string; version: string | null }

export function preflight(agent: AgentName, environment: NodeJS.ProcessEnv): PreflightResult {
  const variable = credentialVariables[agent];
  if (!environment[variable]) return { ok: false, reason: `skipped: credentials unavailable (${variable} is not set)`, version: null };
  const version = spawnSync(binaries[agent], ['--version'], { env: environment, encoding: 'utf8' });
  if (version.error !== undefined || version.status !== 0) return { ok: false, reason: `skipped: ${binaries[agent]} CLI unavailable`, version: null };
  return { ok: true, reason: 'ready', version: version.stdout.trim().split('\n')[0] ?? null };
}

export async function runAgentCase(spec: AgentRunSpec, options: { outputDir: string; environment?: NodeJS.ProcessEnv; allowPaidRun: boolean }): Promise<AgentRunRecord> {
  const violations = validateSpec(spec);
  if (violations.length > 0) throw new Error(`invalid agent run spec:\n- ${violations.join('\n- ')}`);
  const environment = options.environment ?? process.env;
  const outputDir = resolve(options.outputDir);
  await mkdir(outputDir, { recursive: true });
  let command = buildCommand(spec);
  const extraSecrets = secretEnvironmentValues(environment);
  const record: AgentRunRecord = {
    format: AGENT_RUN_FORMAT,
    status: 'skipped',
    reason: '',
    agent: spec.agent,
    agent_version: null,
    model: spec.model,
    effort: spec.effort ?? null,
    run: spec.run ?? 1,
    skill: { ...spec.skill, tree: null, installed_as: null },
    plugins: (spec.plugins ?? []).map(path => resolve(path)),
    evaluation: spec.evaluation,
    fixture: { repository: spec.fixture.repository, revision: spec.fixture.revision, setup: [], clean_before_case: false },
    budget: spec.budget,
    command: command.map(part => redact(part, extraSecrets)),
    execution: null,
    transcript: null,
    tool_calls: [],
    usage: { cost_usd: null, input_tokens: null, output_tokens: null, turns: null, cost_source: 'not measured' },
    changed_files: [],
    diff_path: null,
    worktree_removed: true,
    reviewer_marks_required: true,
    created_at: new Date().toISOString()
  };

  if (!options.allowPaidRun) {
    record.reason = 'skipped: paid run not authorized (pass --allow-paid-run after the owner approves the budget)';
    return record;
  }
  const ready = preflight(spec.agent, environment);
  record.agent_version = ready.version;
  if (!ready.ok) {
    record.reason = ready.reason;
    return record;
  }

  const scratch = await mkdtemp(join(tmpdir(), 'r8-agent-'));
  const worktree = join(scratch, 'case');
  const repository = resolve(spec.fixture.repository);
  record.worktree_removed = false;
  const id = runId(spec);
  let skillPath: string | null = null;
  const context = { cwd: worktree, environment, extraSecrets, outputDir, heartbeatMs: 60_000, onHeartbeat: () => {} };
  try {
    git(repository, ['worktree', 'add', '--detach', '--quiet', worktree, spec.fixture.revision]);
    for (const [index, setup] of (spec.fixture.setup ?? []).entries()) {
      const result = await runCheck({ id: `${id}-setup-${index + 1}`, command: setup, timeout_ms: 10 * 60 * 1000 }, context);
      record.fixture.setup.push(result);
      if (result.status !== 'passed') {
        record.status = 'inconclusive';
        record.reason = `fixture setup failed: ${setup.join(' ')} (${result.status})`;
        return record;
      }
    }
    record.fixture.clean_before_case = git(worktree, ['status', '--porcelain']).trim() === '';
    if (!record.fixture.clean_before_case) {
      record.status = 'inconclusive';
      record.reason = 'the fixture worktree was not clean before the case';
      return record;
    }

    let installed: InstalledSkill | null = null;
    if (spec.skill.revision !== null) {
      const skillRepository = resolve(spec.skill.repository as string);
      if (spec.agent === 'codex') {
        skillPath = `.agents/skills/${spec.skill.name}`;
        if (spawnSync('git', ['cat-file', '-e', `HEAD:${skillPath}`], { cwd: worktree }).status === 0) {
          record.status = 'inconclusive';
          record.reason = `the fixture already contains ${skillPath}; the installed skill would be ambiguous`;
          return record;
        }
      }
      try {
        const skillDestination = spec.agent === 'codex' ? worktree : join(scratch, 'skill-root');
        await mkdir(skillDestination, { recursive: true });
        const result = installSkill(skillRepository, spec.skill.revision, spec.skill.name, skillDestination, spec.agent === 'codex' ? '.agents' : '.claude');
        installed = { name: spec.skill.name, root: result.root, file: result.file };
        record.skill.tree = result.tree;
        record.skill.installed_as = spec.agent === 'codex' ? skillPath : 'claude --add-dir + --append-system-prompt-file';
      } catch (error) {
        record.status = 'inconclusive';
        record.reason = redact(`skill ${spec.skill.name} could not be installed at ${spec.skill.revision}: ${(error as Error).message}`, extraSecrets);
        return record;
      }
    }
    command = buildCommand(spec, installed);
    record.command = command.map(part => redact(part, extraSecrets));

    const execution = await runCheck({ id: `${id}-transcript`, command, timeout_ms: spec.budget.timeout_ms }, context);
    record.execution = execution;
    const transcriptPath = execution.artifacts[0].path;
    const transcript = await readFile(join(outputDir, transcriptPath), 'utf8');
    const parsed = spec.agent === 'claude-code' ? parseClaudeStream(transcript) : parseCodexStream(transcript);
    record.transcript = { path: transcriptPath, events: parsed.events, final_result_present: parsed.finalResult };
    record.tool_calls = parsed.toolCalls.map(call => ({ ...call, input: redact(call.input, extraSecrets) }));
    record.usage = parsed.usage;

    // The installed skill is not part of the agent's change.
    const pathspec = ['--', '.', ...(skillPath !== null ? [`:(exclude)${skillPath}`] : [])];
    git(worktree, ['add', '--all', '--intent-to-add', ...pathspec]);
    const diff = redact(git(worktree, ['diff', spec.fixture.revision, ...pathspec]), extraSecrets);
    record.changed_files = gitFields(worktree, ['diff', '--name-only', spec.fixture.revision, ...pathspec]).fields;
    record.diff_path = `${id}.diff`;
    await writeFile(join(outputDir, record.diff_path), diff);

    if (execution.status === 'timed-out') { record.status = 'inconclusive'; record.reason = `agent timed out after ${spec.budget.timeout_ms} ms`; }
    else if (parsed.budgetExhausted) { record.status = 'inconclusive'; record.reason = 'agent stopped at its budget or turn limit'; }
    else if (execution.status !== 'passed') { record.status = 'inconclusive'; record.reason = `agent exited with ${execution.status} (${execution.exit_code ?? execution.reason})`; }
    else if (!parsed.finalResult) { record.status = 'inconclusive'; record.reason = 'transcript has no final result event; it may be truncated'; }
    else if (parsed.error !== null) { record.status = 'inconclusive'; record.reason = `agent reported an error: ${redact(parsed.error, extraSecrets)}`; }
    else { record.status = 'complete'; record.reason = 'transcript, tool calls, usage and diff preserved; awaiting reviewer marks'; }
    return record;
  } catch (error) {
    record.status = 'inconclusive';
    record.reason = redact(`adapter failure: ${(error as Error).message}`, extraSecrets);
    return record;
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', worktree], { cwd: repository });
    spawnSync('git', ['worktree', 'prune'], { cwd: repository });
    await rm(scratch, { recursive: true, force: true });
    record.worktree_removed = !git(repository, ['worktree', 'list', '--porcelain']).includes(worktree);
  }
}

interface ParsedTranscript {
  events: number;
  finalResult: boolean;
  budgetExhausted: boolean;
  error: string | null;
  toolCalls: ToolCall[];
  usage: AgentRunRecord['usage'];
}

export function parseClaudeStream(text: string): ParsedTranscript {
  const parsed: ParsedTranscript = { events: 0, finalResult: false, budgetExhausted: false, error: null, toolCalls: [], usage: { cost_usd: null, input_tokens: null, output_tokens: null, turns: null, cost_source: 'not reported' } };
  for (const event of jsonLines(text)) {
    parsed.events += 1;
    if (event.type === 'assistant') {
      for (const block of event.message?.content ?? []) {
        if (block?.type === 'tool_use') parsed.toolCalls.push({ name: String(block.name), input: JSON.stringify(block.input ?? {}) });
      }
    }
    if (event.type === 'result') {
      parsed.finalResult = true;
      const subtype = String(event.subtype ?? '');
      if (/max_budget|max_turns/.test(subtype)) parsed.budgetExhausted = true;
      else if (subtype.startsWith('error') || event.is_error === true) parsed.error = subtype || 'is_error';
      parsed.usage = {
        cost_usd: typeof event.total_cost_usd === 'number' ? event.total_cost_usd : null,
        input_tokens: typeof event.usage?.input_tokens === 'number' ? event.usage.input_tokens : null,
        output_tokens: typeof event.usage?.output_tokens === 'number' ? event.usage.output_tokens : null,
        turns: typeof event.num_turns === 'number' ? event.num_turns : null,
        cost_source: 'claude-code client-side estimate (total_cost_usd); may differ from the bill'
      };
    }
  }
  return parsed;
}

export function parseCodexStream(text: string): ParsedTranscript {
  const parsed: ParsedTranscript = { events: 0, finalResult: false, budgetExhausted: false, error: null, toolCalls: [], usage: { cost_usd: null, input_tokens: null, output_tokens: null, turns: null, cost_source: 'tokens reported by codex; cost not reported' } };
  let turns = 0;
  let input = 0;
  let output = 0;
  for (const event of jsonLines(text)) {
    parsed.events += 1;
    if (event.type === 'item.completed' && event.item?.type === 'command_execution') {
      parsed.toolCalls.push({ name: 'command_execution', input: String(event.item.command ?? ''), exit_code: typeof event.item.exit_code === 'number' ? event.item.exit_code : null });
    } else if (event.type === 'item.completed' && typeof event.item?.type === 'string' && event.item.type !== 'agent_message' && event.item.type !== 'reasoning') {
      parsed.toolCalls.push({ name: event.item.type, input: JSON.stringify(event.item.changes ?? event.item.arguments ?? {}) });
    }
    if (event.type === 'turn.completed') {
      parsed.finalResult = true;
      turns += 1;
      input += Number(event.usage?.input_tokens ?? 0);
      output += Number(event.usage?.output_tokens ?? 0);
    }
    if (event.type === 'turn.failed' || event.type === 'error') parsed.error = String(event.error?.message ?? event.message ?? event.type);
  }
  if (turns > 0) parsed.usage = { ...parsed.usage, input_tokens: input, output_tokens: output, turns };
  return parsed;
}

function* jsonLines(text: string): Generator<any> {
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try { yield JSON.parse(trimmed); } catch { /* not an event line */ }
  }
}

// Converts reviewed runs into the observation format consumed by
// scripts/evaluate-skill.mjs. A case without a reviewer mark, or from a run that
// is not complete, is `unclear`: the adapter cannot decide `met` by itself.
export function toObservationRun(records: AgentRunRecord[], caseIds: number[], reviewerMarks: Record<number, 'met' | 'not-met' | 'unclear'> = {}): { cases: { id: number; outcome: 'met' | 'not-met' | 'unclear' }[] } {
  return {
    cases: caseIds.map(id => {
      const record = records.find(item => item.evaluation.case_id === id);
      const outcome = record?.status === 'complete' ? reviewerMarks[id] ?? 'unclear' : 'unclear';
      return { id, outcome };
    })
  };
}

export function planRuns(caseIds: number[], runsPerSide: number, maxRuns: number): { planned: { side: 'baseline' | 'candidate'; run: number; case_id: number }[]; not_run: number } {
  if (runsPerSide < 3) throw new Error('at least three runs per side are required');
  const all = (['baseline', 'candidate'] as const).flatMap(side => Array.from({ length: runsPerSide }, (_, run) => caseIds.map(caseId => ({ side, run: run + 1, case_id: caseId }))).flat());
  return { planned: all.slice(0, maxRuns), not_run: Math.max(0, all.length - maxRuns) };
}

export function runId(spec: AgentRunSpec): string {
  return `${spec.skill.side}-case-${spec.evaluation.case_id}-run-${spec.run ?? 1}`;
}

function git(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

