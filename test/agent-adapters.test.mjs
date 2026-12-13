import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';

import { buildCommand, comparePair, parseClaudeStream, parseCodexStream, planRuns, runAgentCase, toObservationRun, validateSpec } from '../src/agent-adapters.ts';
import { compareSkillEvaluations } from '../scripts/evaluate-skill.mjs';

const sha = 'f'.repeat(40);

// Fake agent CLIs: they edit a file in the worktree and print canned JSONL.
// No model is called anywhere in this suite.
async function fakeBin(mode) {
  const directory = await mkdtemp(join(tmpdir(), 'r8-fake-bin-'));
  const claude = `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('9.9.9 (fake claude)'); process.exit(0); }
const mode = ${JSON.stringify(mode)};
if (mode === 'hang') setInterval(() => {}, 1000);
else {
  const at = process.argv.indexOf('--append-system-prompt-file');
  const skill = at === -1 ? 'none' : fs.readFileSync(process.argv[at + 1], 'utf8').split('\\n').find(line => line.startsWith('rule:')) ?? 'unreadable';
  fs.writeFileSync('feature.txt', 'implemented\\nskill ' + skill + '\\n');
  console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'fake' }));
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'feature.txt', note: 'key ' + process.env.ANTHROPIC_API_KEY } }] } }));
  if (mode !== 'truncated') console.log(JSON.stringify({ type: 'result', subtype: mode === 'budget' ? 'error_max_budget_usd' : 'success', is_error: mode === 'budget', total_cost_usd: 0.0123, num_turns: 2, usage: { input_tokens: 1200, output_tokens: 300 } }));
}
`;
  const codex = `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.includes('--version')) { console.log('codex-cli 0.0.0-fake'); process.exit(0); }
const prompt = process.argv[process.argv.length - 1];
const name = prompt.startsWith('$') ? prompt.slice(1).split(' ')[0] : null;
const skill = name === null ? 'none' : fs.readFileSync('.agents/skills/' + name + '/SKILL.md', 'utf8').split('\\n').find(line => line.startsWith('rule:'));
fs.writeFileSync('feature.txt', 'codex\\nskill ' + skill + '\\n');
console.log(JSON.stringify({ type: 'thread.started', thread_id: 't1' }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'pnpm test', exit_code: 0 } }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 900, cached_input_tokens: 0, output_tokens: 120, reasoning_output_tokens: 40 } }));
`;
  await writeFile(join(directory, 'claude'), claude);
  await writeFile(join(directory, 'codex'), codex);
  await chmod(join(directory, 'claude'), 0o755);
  await chmod(join(directory, 'codex'), 0o755);
  return directory;
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'r8-agent-fixture-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  await writeFile(join(directory, 'README.md'), 'fixture\n');
  git('add', '-A');
  git('commit', '-qm', 'fixture');
  return { directory, revision: git('rev-parse', 'HEAD').trim(), git };
}

// A skills repository with two revisions of one skill: the baseline and the
// candidate differ only in the rule line, so a run proves which one it got.
let skillRepo;
async function skills() {
  if (skillRepo) return skillRepo;
  const directory = await mkdtemp(join(tmpdir(), 'r8-agent-skills-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'skills@example.invalid');
  git('config', 'user.name', 'Skills');
  await mkdir(join(directory, 'skills', 'verified-delivery', 'references'), { recursive: true });
  await writeFile(join(directory, 'skills', 'verified-delivery', 'references', 'notes.md'), 'reference\n');
  await writeFile(join(directory, 'skills', 'verified-delivery', 'SKILL.md'), '---\nname: verified-delivery\n---\nrule: baseline\n');
  git('add', '-A');
  git('commit', '-qm', 'baseline');
  const baseline = git('rev-parse', 'HEAD').trim();
  await writeFile(join(directory, 'skills', 'verified-delivery', 'SKILL.md'), '---\nname: verified-delivery\n---\nrule: candidate\n');
  git('commit', '-qam', 'candidate');
  skillRepo = { directory, baseline, candidate: git('rev-parse', 'HEAD').trim() };
  return skillRepo;
}
const repo = await skills();

function spec(repository, revision, overrides = {}) {
  return {
    agent: 'claude-code',
    model: 'claude-sonnet-5-5',
    skill: { name: 'verified-delivery', revision: repo.candidate, side: 'candidate', repository: repo.directory },
    evaluation: { skill: 'verified-delivery', revision: sha, case_id: 1 },
    fixture: { repository, revision },
    prompt: 'Implement the feature in feature.txt',
    budget: { timeout_ms: 10000, max_usd: 0.5, max_turns: 5 },
    ...overrides
  };
}

const outputDir = () => mkdtemp(join(tmpdir(), 'r8-agent-out-'));

test('without explicit paid-run authorization nothing runs', async () => {
  const { directory, revision } = await fixture();
  const record = await runAgentCase(spec(directory, revision), { outputDir: await outputDir(), environment: { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'sk-ant-fake-key-123456789' }, allowPaidRun: false });
  assert.equal(record.status, 'skipped');
  assert.match(record.reason, /paid run not authorized/);
});

test('missing credentials and a missing CLI are skipped, never passed or swapped for another provider', async () => {
  const { directory, revision } = await fixture();
  const noKey = await runAgentCase(spec(directory, revision), { outputDir: await outputDir(), environment: { PATH: process.env.PATH }, allowPaidRun: true });
  assert.deepEqual([noKey.status, noKey.reason], ['skipped', 'skipped: credentials unavailable (ANTHROPIC_API_KEY is not set)']);
  const noCli = await runAgentCase(spec(directory, revision), { outputDir: await outputDir(), environment: { PATH: '/nonexistent', ANTHROPIC_API_KEY: 'sk-ant-fake-key-123456789' }, allowPaidRun: true });
  assert.equal(noCli.status, 'skipped');
  assert.match(noCli.reason, /claude CLI unavailable/);
});

test('a complete Claude Code run preserves transcript, tool calls, settings, cost and diff, redacts secrets and cleans up', async () => {
  const { directory, revision, git } = await fixture();
  const bin = await fakeBin('success');
  const out = await outputDir();
  const record = await runAgentCase(spec(directory, revision), { outputDir: out, environment: { PATH: `${bin}${delimiter}${process.env.PATH}`, ANTHROPIC_API_KEY: 'sk-ant-fake-key-123456789' }, allowPaidRun: true });
  assert.equal(record.status, 'complete', record.reason);
  assert.equal(record.agent_version, '9.9.9 (fake claude)');
  assert.deepEqual(record.changed_files, ['feature.txt']);
  assert.equal(record.usage.cost_usd, 0.0123);
  assert.equal(record.usage.turns, 2);
  assert.equal(record.tool_calls[0].name, 'Edit');
  assert.ok(!JSON.stringify(record).includes('sk-ant-fake-key-123456789'));
  assert.ok(!(await readFile(join(out, record.transcript.path), 'utf8')).includes('sk-ant-fake-key-123456789'));
  assert.match(await readFile(join(out, record.diff_path), 'utf8'), /\+implemented/);
  assert.equal(record.worktree_removed, true);
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1);
  assert.equal(git('status', '--porcelain').trim(), '');
  assert.ok(record.command.includes('--max-budget-usd') && record.command.includes('--bare'));
});

test('budget exhaustion, a truncated transcript and a timeout are inconclusive', async () => {
  const { directory, revision } = await fixture();
  const env = mode => fakeBin(mode).then(bin => ({ PATH: `${bin}${delimiter}${process.env.PATH}`, ANTHROPIC_API_KEY: 'sk-ant-fake-key-123456789' }));
  const budget = await runAgentCase(spec(directory, revision), { outputDir: await outputDir(), environment: await env('budget'), allowPaidRun: true });
  assert.deepEqual([budget.status, budget.reason], ['inconclusive', 'agent stopped at its budget or turn limit']);
  const truncated = await runAgentCase(spec(directory, revision), { outputDir: await outputDir(), environment: await env('truncated'), allowPaidRun: true });
  assert.match(truncated.reason, /no final result/);
  const hang = await runAgentCase(spec(directory, revision, { budget: { timeout_ms: 400, max_usd: 0.5 } }), { outputDir: await outputDir(), environment: await env('hang'), allowPaidRun: true });
  assert.deepEqual([hang.status, hang.worktree_removed], ['inconclusive', true]);
  assert.match(hang.reason, /timed out/);
});

test('a Codex run records command executions and token usage, without inventing a cost', async () => {
  const { directory, revision } = await fixture();
  const bin = await fakeBin('success');
  const record = await runAgentCase(spec(directory, revision, { agent: 'codex', model: 'gpt-5.5-codex', effort: 'high', budget: { timeout_ms: 10000 } }), { outputDir: await outputDir(), environment: { PATH: `${bin}${delimiter}${process.env.PATH}`, CODEX_API_KEY: 'codex-fake-key-123456' }, allowPaidRun: true });
  assert.equal(record.status, 'complete', record.reason);
  assert.deepEqual(record.tool_calls, [{ name: 'command_execution', input: 'pnpm test', exit_code: 0 }]);
  assert.equal(record.usage.cost_usd, null);
  assert.equal(record.usage.input_tokens, 900);
  assert.ok(record.command.includes('model_reasoning_effort="high"'));
});

test('a failing fixture setup stops the case before the agent runs', async () => {
  const { directory, revision } = await fixture();
  const bin = await fakeBin('success');
  const record = await runAgentCase(spec(directory, revision, { fixture: { repository: directory, revision, setup: [['node', '-e', 'process.exit(3)']] } }), { outputDir: await outputDir(), environment: { PATH: `${bin}${delimiter}${process.env.PATH}`, ANTHROPIC_API_KEY: 'sk-ant-fake-key-123456789' }, allowPaidRun: true });
  assert.equal(record.status, 'inconclusive');
  assert.equal(record.execution, null);
});

test('specs must name the model and cap Claude spend; unsupported settings are refused rather than recorded', () => {
  assert.ok(validateSpec({ agent: 'claude-code' }).some(v => v.includes('model')));
  assert.ok(validateSpec(spec('.', sha, { budget: { timeout_ms: 1 } })).some(v => v.includes('max_usd')));
  assert.ok(validateSpec(spec('.', sha, { effort: 'ultra' })).some(v => v.includes('effort')));
  assert.deepEqual(validateSpec(spec('.', sha, { effort: 'high' })), []);
  assert.ok(buildCommand(spec('.', sha, { effort: 'high' })).join(' ').includes('--effort high'));
  assert.ok(validateSpec(spec('.', sha, { skill: { name: 'verified-delivery', revision: null, side: 'candidate' } })).some(v => v.includes('only on the baseline')));
  assert.ok(validateSpec(spec('.', sha, { skill: { name: 'verified-delivery', revision: sha, side: 'candidate' } })).some(v => v.includes('skill.repository')));
  assert.ok(validateSpec(spec('.', sha, { agent: 'codex', plugins: ['x'] })).some(v => v.includes('plugins')));
  assert.equal(buildCommand(spec('.', sha))[0], 'claude');
});

test('observations stay unclear until a reviewer marks them, and the comparison still needs three runs per side', () => {
  const complete = { status: 'complete', evaluation: { case_id: 1 } };
  const incomplete = { status: 'inconclusive', evaluation: { case_id: 2 } };
  assert.deepEqual(toObservationRun([complete, incomplete], [1, 2]).cases, [{ id: 1, outcome: 'unclear' }, { id: 2, outcome: 'unclear' }]);
  assert.deepEqual(toObservationRun([complete, incomplete], [1, 2], { 1: 'met', 2: 'met' }).cases, [{ id: 1, outcome: 'met' }, { id: 2, outcome: 'unclear' }]);

  const runs = n => Array.from({ length: n }, () => toObservationRun([complete], [1], { 1: 'met' }));
  assert.throws(() => compareSkillEvaluations({ skillName: 's', evaluationRevision: sha, evaluation: { evals: [{ id: 1 }] }, baseline: { revision: sha, runs: runs(2) }, candidate: { revision: sha, runs: runs(3) } }), /at least 3 runs/);
  const plan = planRuns([1, 2], 3, 8);
  assert.deepEqual([plan.planned.length, plan.not_run], [8, 4]);
});

test('reading agent output ignores stray non-JSON lines', () => {
  assert.equal(parseClaudeStream('warning: something\n{"type":"result","subtype":"success","total_cost_usd":1}\n').usage.cost_usd, 1);
  assert.equal(parseCodexStream('not json\n{"type":"turn.failed","error":{"message":"rate limited"}}\n').error, 'rate limited');
});

test('the skill reaches the agent at exactly the recorded revision, and is not counted as the agent\'s change', async () => {
  const { directory, revision } = await fixture();
  const bin = await fakeBin('success');
  const env = { PATH: `${bin}${delimiter}${process.env.PATH}`, ANTHROPIC_API_KEY: 'sk-ant-fake-key-123456789', CODEX_API_KEY: 'codex-fake-key-123456' };
  const tree = rev => execFileSync('git', ['rev-parse', `${rev}:skills/verified-delivery`], { cwd: repo.directory, encoding: 'utf8' }).trim();

  for (const agent of ['claude-code', 'codex']) {
    const overrides = agent === 'codex' ? { agent, model: 'gpt-5.5-codex', budget: { timeout_ms: 10000 } } : {};
    const out = await outputDir();
    const candidate = await runAgentCase(spec(directory, revision, overrides), { outputDir: out, environment: env, allowPaidRun: true });
    assert.equal(candidate.status, 'complete', candidate.reason);
    assert.equal(candidate.skill.tree, tree(repo.candidate));
    assert.match(await readFile(join(out, candidate.diff_path), 'utf8'), /\+skill rule: candidate/);
    assert.deepEqual(candidate.changed_files, ['feature.txt'], `${agent}: installed skill must not appear as a change`);

    const baselineSpec = spec(directory, revision, { ...overrides, skill: { name: 'verified-delivery', revision: repo.baseline, side: 'baseline', repository: repo.directory } });
    const baseline = await runAgentCase(baselineSpec, { outputDir: out, environment: env, allowPaidRun: true });
    assert.equal(baseline.skill.tree, tree(repo.baseline));
    assert.match(await readFile(join(out, baseline.diff_path), 'utf8'), /\+skill rule: baseline/);

    const without = await runAgentCase(spec(directory, revision, { ...overrides, skill: { name: 'verified-delivery', revision: null, side: 'baseline' } }), { outputDir: out, environment: env, allowPaidRun: true });
    assert.equal(without.skill.tree, null);
    assert.match(await readFile(join(out, without.diff_path), 'utf8'), /\+skill none/);
  }
});

test('a skill missing at the recorded revision is inconclusive, not run without it', async () => {
  const { directory, revision } = await fixture();
  const bin = await fakeBin('success');
  const record = await runAgentCase(spec(directory, revision, { skill: { name: 'no-such-skill', revision: repo.candidate, side: 'candidate', repository: repo.directory } }), { outputDir: await outputDir(), environment: { PATH: `${bin}${delimiter}${process.env.PATH}`, ANTHROPIC_API_KEY: 'sk-ant-fake-key-123456789' }, allowPaidRun: true });
  assert.equal(record.status, 'inconclusive');
  assert.match(record.reason, /could not be installed/);
  assert.equal(record.execution, null);
  assert.equal(record.worktree_removed, true);
});

test('repeated runs keep separate records, and three runs per side flow into the comparison without promotion', async () => {
  const { directory, revision } = await fixture();
  const bin = await fakeBin('success');
  const env = { PATH: `${bin}${delimiter}${process.env.PATH}`, ANTHROPIC_API_KEY: 'sk-ant-fake-key-123456789' };
  const out = await outputDir();
  const sides = { baseline: { revision: repo.baseline, runs: [] }, candidate: { revision: repo.candidate, runs: [] } };
  for (const item of planRuns([1], 3, 6).planned) {
    const record = await runAgentCase(spec(directory, revision, { run: item.run, skill: { name: 'verified-delivery', revision: sides[item.side].revision, side: item.side, repository: repo.directory } }), { outputDir: out, environment: env, allowPaidRun: true });
    assert.equal(record.status, 'complete', record.reason);
    // A reviewer reads the diff; here the mark is scripted from the preserved artifact.
    const diff = await readFile(join(out, record.diff_path), 'utf8');
    sides[item.side].runs.push(toObservationRun([record], [1], { 1: diff.includes('rule: candidate') ? 'met' : 'not-met' }));
  }
  const diffs = (await readdir(out)).filter(name => name.endsWith('.diff')).sort();
  assert.deepEqual(diffs, ['baseline-case-1-run-1.diff', 'baseline-case-1-run-2.diff', 'baseline-case-1-run-3.diff', 'candidate-case-1-run-1.diff', 'candidate-case-1-run-2.diff', 'candidate-case-1-run-3.diff']);
  const result = compareSkillEvaluations({ skillName: 'verified-delivery', evaluationRevision: sha, evaluation: { evals: [{ id: 1 }] }, baseline: sides.baseline, candidate: sides.candidate });
  assert.deepEqual([result.baseline[1], result.candidate[1], result.verdict, result.promotion_performed, result.approval_required], ['not-met', 'met', 'human-review-required', false, true]);
});

test('a with/without comparison may change only one thing; a Mod loaded per session leaves nothing to undo', async () => {
  const base = spec('.', sha, { skill: { name: 'verified-delivery', revision: repo.baseline, side: 'baseline', repository: repo.directory } });
  const cand = spec('.', sha);
  assert.deepEqual(comparePair(base, cand), { changed: ['skill.revision'], violations: [] });
  assert.ok(comparePair(base, { ...cand, model: 'claude-opus-5-5' }).violations.some(v => v.includes('skill.revision, model')));
  assert.ok(comparePair(base, { ...cand, prompt: 'other' }).violations.some(v => v.includes('prompt')));
  assert.ok(comparePair(base, { ...base, skill: { ...base.skill, side: 'candidate' } }).violations.some(v => v.includes('none')));

  const withoutMod = spec('.', sha, { skill: base.skill });
  const withMod = { ...withoutMod, skill: { ...base.skill, side: 'candidate' }, plugins: ['./some-mod'] };
  assert.deepEqual(comparePair(withoutMod, withMod).changed, ['plugins']);
  assert.ok(buildCommand(withMod).includes('--plugin-dir'));
  assert.ok(!buildCommand(withoutMod).includes('--plugin-dir'));
  for (const flag of ['--bare', '--no-session-persistence']) assert.ok(buildCommand(withMod).includes(flag));
});

test('agent-run without --allow-paid-run stops with exit code 4, and agent-pair checks a comparison without running anything', async () => {
  const { directory, revision } = await fixture();
  const dir = await outputDir();
  const write = async (name, value) => { const path = join(dir, name); await writeFile(path, JSON.stringify(value)); return path; };
  const cand = await write('cand.json', spec(directory, revision));
  const base = await write('base.json', spec(directory, revision, { skill: { name: 'verified-delivery', revision: repo.baseline, side: 'baseline', repository: repo.directory } }));
  const cli = (...args) => { try { return { code: 0, stderr: execFileSync(process.execPath, ['bin/r8stack.ts', ...args], { encoding: 'utf8', stdio: 'pipe', env: { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'sk-ant-fake-key-123456789' } }) }; } catch (error) { return { code: error.status, stderr: String(error.stderr) }; } };
  const run = cli('agent-run', '--spec', cand, '--out', join(dir, 'runs'));
  assert.equal(run.code, 4);
  assert.match(run.stderr, /paid run not authorized/);
  assert.deepEqual((await readdir(join(dir, 'runs'))), ['candidate-case-1-run-1.json']);
  assert.equal(cli('agent-pair', '--baseline', base, '--candidate', cand).code, 0);
  assert.equal(cli('agent-pair', '--baseline', cand, '--candidate', cand).code, 1);
});
