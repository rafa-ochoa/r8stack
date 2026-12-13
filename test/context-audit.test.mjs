import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';

import { auditContext, isProtected, renderAudit, statements } from '../src/context-audit.ts';
import { compareContexts, renderComparison, sharedPrefixBytes, validateTasks } from '../src/context-compare.ts';
import { buildContextBundle } from '../src/context-bundle.ts';

const root = join(import.meta.dirname, '..');
const fixture = join(root, 'test/fixtures/context-audit');
const now = new Date('2026-12-10T12:00:00Z');
const at = (audit, kind) => audit.findings.filter(item => item.kind === kind).map(item => `${item.file}:${item.line}`);

async function snapshot(dir) {
  const hashes = {};
  const walk = async current => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else hashes[relative(dir, path)] = createHash('sha256').update(await readFile(path)).digest('hex');
    }
  };
  await walk(dir);
  return hashes;
}

test('the audit finds each seeded problem in CLAUDE.md, AGENTS.md, an import and a skill, with its location', async () => {
  const audit = await auditContext(fixture);
  assert.equal(audit.advisory, true);
  assert.deepEqual(at(audit, 'stale-reference'), ['CLAUDE.md:10', 'CLAUDE.md:16', 'skills/release-check/SKILL.md:8'], 'missing script, missing file, missing skill reference');
  assert.deepEqual(at(audit, 'contradiction'), ['AGENTS.md:5', 'CLAUDE.md:15'], 'npm in a pnpm repository, and always versus never');
  assert.match(audit.findings.find(item => item.file === 'AGENTS.md' && item.kind === 'contradiction').rationale, /repository uses pnpm/);
  assert.deepEqual(audit.findings.find(item => item.file === 'CLAUDE.md' && item.kind === 'contradiction').related, [{ file: 'AGENTS.md', line: 6 }]);
  assert.deepEqual(at(audit, 'duplicate'), ['AGENTS.md:3', 'CLAUDE.md:18', 'CLAUDE.md:22']);
  assert.deepEqual(at(audit, 'boilerplate'), ['AGENTS.md:11', 'CLAUDE.md:3', 'CLAUDE.md:9', 'CLAUDE.md:14'], 'directory tree, stack, restated script, generic advice');
  assert.ok(audit.findings.every(item => item.rationale && item.recommendation && item.bytes > 0));
});

test('mandatory safety constraints are protected: reported, never proposed for removal', async () => {
  const audit = await auditContext(fixture);
  const push = audit.findings.find(item => item.file === 'CLAUDE.md' && item.line === 22);
  assert.equal(push.protected, true);
  assert.match(push.recommendation, /^Mandatory constraint: keep it/);
  const removable = audit.findings.filter(item => !item.protected && ['duplicate', 'boilerplate'].includes(item.kind)).reduce((sum, item) => sum + item.bytes, 0);
  assert.equal(audit.removable.bytes, removable);
  assert.ok(!audit.findings.some(item => item.protected && /drop/i.test(item.recommendation)));
  assert.equal(isProtected('Never print a token or commit a .env file.'), true);
  assert.equal(isProtected('Prefer small functions.'), false);
  assert.equal(isProtected('Use short names.', 'Safety rules'), true, 'a safety heading protects what is under it');
});

test('sizes say what loads in every session and what loads only when needed', async () => {
  const audit = await auditContext(fixture);
  const load = Object.fromEntries(audit.files.map(file => [file.path, file.load]));
  assert.deepEqual(load, {
    'CLAUDE.md': 'always', 'docs/agent-rules.md': 'always', 'AGENTS.md': 'always', 'CLAUDE.local.md': 'private',
    'packages/web/AGENTS.md': 'directory', 'skills/release-check/SKILL.md#front-matter': 'skill-metadata', 'skills/release-check/SKILL.md': 'on-demand'
  });
  assert.equal(audit.files.find(file => file.path === 'docs/agent-rules.md').imported_by, 'CLAUDE.md');
  const bytes = path => audit.files.find(file => file.path === path).bytes;
  assert.equal(audit.totals.always_bytes, bytes('CLAUDE.md') + bytes('docs/agent-rules.md') + bytes('AGENTS.md') + bytes('skills/release-check/SKILL.md#front-matter'));
  assert.equal(audit.totals.private_files, 1);
  assert.ok(!audit.findings.some(item => item.file === 'CLAUDE.local.md'), 'private notes are counted by size, never read for findings');
});

test('the audit changes no file, and its report names every finding with a proposal', async () => {
  const before = await snapshot(fixture);
  const audit = await auditContext(fixture);
  assert.deepEqual(await snapshot(fixture), before);
  const report = renderAudit(audit);
  assert.match(report, /^# Agent instructions audit\n\nAdvisory\. Nothing was changed\./);
  for (const item of audit.findings) assert.ok(report.includes(`\`${item.file}:${item.line}\``));
});

test('on this repository the audit is quiet: skill metadata is the only always-loaded cost', async () => {
  const audit = await auditContext(root);
  assert.ok(audit.files.every(file => file.load === 'skill-metadata' || file.load === 'on-demand'), 'no CLAUDE.md or AGENTS.md here');
  assert.ok(audit.totals.always_tokens < 1200, `about ${audit.totals.always_tokens} tokens of skill descriptions`);
  assert.deepEqual(at(audit, 'stale-reference'), []);
  assert.deepEqual(at(audit, 'contradiction'), []);
  assert.ok(audit.findings.length <= 2, audit.findings.map(item => `${item.kind} ${item.file}:${item.line}`).join('\n'));
});

test('statements skip code fences and front matter and keep their line and heading', () => {
  const parsed = statements('---\nname: x\n---\n# Rules\n\n- Never deploy without approval.\n\n```\nnpm install\n```\nPlain paragraph\ncontinues here.\n', 'X.md', 'always');
  assert.deepEqual(parsed.map(item => [item.line, item.heading, item.text, item.protected]), [[6, 'Rules', 'Never deploy without approval.', true], [11, 'Rules', 'Plain paragraph continues here.', false]]);
});

test('a mandatory constraint opens every bundle and is never dropped to fit the budget', async () => {
  const request = JSON.parse(await readFile(join(root, 'examples/context/tasks/export-csv.request.json'), 'utf8'));
  const bundle = await buildContextBundle(request, { cwd: root, now });
  assert.match(bundle.markdown, /^# Always apply\n\n- \*\*Authorization boundary\*\* \(\[source\]\(docs\/delivery-flow-spec\.md\)\): `delivery-flow` must not merge, deploy, publish/);
  const tight = await buildContextBundle({ ...request, max_bytes: 600 }, { cwd: root, now });
  assert.ok(tight.items.some(item => item.kind === 'mandatory'));
  assert.ok(tight.items.some(item => item.kind === 'criterion'));
  const missing = await buildContextBundle({ ...request, always: [{ path: 'docs/delivery-flow-spec.md', heading: 'No such heading', why: 'x' }] }, { cwd: root, now });
  assert.match(missing.conflicts.join('\n'), /mandatory constraint .* was not found; do not start/);
});

test('project memory loads progressively: a relevant note comes as its description and a link', async () => {
  const request = JSON.parse(await readFile(join(root, 'examples/context/tasks/community-docs.request.json'), 'utf8'));
  const bundle = await buildContextBundle(request, { cwd: root, now });
  const memory = bundle.items.filter(item => item.kind === 'memory');
  assert.deepEqual(memory.map(item => item.id), ['memory:package-manager'], 'only the note whose tags match the task');
  assert.equal(memory[0].link, 'examples/context/memory/package-manager.md');
  assert.ok(!bundle.markdown.includes('Every command written for this repository'), 'the note body is not copied');
  const dir = await mkdtemp(join(tmpdir(), 'r8stack-memory-'));
  try {
    await cp(join(root, 'examples/context/memory'), join(dir, 'memory'), { recursive: true });
    await writeFile(join(dir, 'memory/private.md'), '---\nname: pricing\ndescription: Prices for PER-380 partners.\nprivate: true\n---\n');
    const withPrivate = await buildContextBundle({ ...request, always: [], code_refs: [], sources: { memory_dir: 'memory' } }, { cwd: dir, now });
    assert.deepEqual(withPrivate.omitted, [{ id: 'memory:pricing', reason: 'private' }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('full and scoped context are compared on pinned tasks: size, omissions and the cacheable prefix', async () => {
  const tasks = JSON.parse(await readFile(join(root, 'examples/context/pinned-tasks.json'), 'utf8'));
  assert.deepEqual(validateTasks(tasks), []);
  const result = await compareContexts(tasks, { cwd: root, now });
  assert.deepEqual(result.tasks.map(task => task.id), ['PER-385', 'PER-0000', 'PER-380']);
  assert.equal(result.totals.full_omissions, 0, 'everything needed is somewhere in the full context');
  assert.deepEqual(result.tasks.map(task => task.scoped.omitted), [[], ['reporter-heading'], []], 'the scoped bundle links the test-output note but does not quote its body');
  assert.equal(result.verdict, 'scoped-loses-facts');
  assert.ok(result.totals.reduction > 0.95, `scoped is ${result.totals.reduction} smaller`);
  for (const task of result.tasks) {
    assert.equal(task.full.shared_prefix_bytes, task.full.bytes, 'the full context is identical for every task');
    assert.ok(task.scoped.shared_prefix_bytes > 200 && task.scoped.shared_prefix_bytes < task.scoped.bytes, 'the mandatory core is the shared prefix of every bundle');
    assert.equal(task.outcome.measured, false);
  }
  assert.match(renderComparison(result), /Task success is not measured here/);
  assert.equal(sharedPrefixBytes(['abcX', 'abcY']), 3);
  assert.match(validateTasks({ format: 'r8stack-context-tasks/v1', full: { files: [] }, tasks: [{ id: 'x', request: 'y', required: [{ id: 'a', pattern: '(', why: 'b' }] }] }).join('\n'), /full.files[\s\S]*not a valid expression/);
});

test('the CLI writes the audit and the comparison', async () => {
  const out = await mkdtemp(join(tmpdir(), 'r8stack-context-cli-'));
  try {
    const audit = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'context-audit', '--dir', 'test/fixtures/context-audit', '--out', join(out, 'audit')], { cwd: root, encoding: 'utf8' });
    assert.equal(audit.status, 0, audit.stderr);
    assert.match(audit.stderr, /2 contradiction\(s\), 3 stale reference\(s\), 3 duplicate\(s\), 4 boilerplate/);
    assert.equal(JSON.parse(await readFile(join(out, 'audit/audit.json'), 'utf8')).format, 'r8stack-context-audit/v1');
    const compare = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'context-compare', '--tasks', 'examples/context/pinned-tasks.json', '--out', join(out, 'compare'), '--json'], { cwd: root, encoding: 'utf8' });
    assert.equal(compare.status, 1, 'a scoped context that loses a fact is not a pass');
    assert.equal(JSON.parse(compare.stdout).totals.scoped_omissions, 1);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
