import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { auditModules, collectModules, parseModule, renderArchitectureHtml, renderArchitectureMarkdown } from '../src/architecture-audit.ts';

const root = join(import.meta.dirname, '..');
const module = (path, text) => parseModule(path, text);
const filler = lines => Array.from({ length: lines }, (_, i) => `export const v${i} = ${i};`).join('\n');

test('reads imports, type-only imports and hard-wired effects with their line numbers', () => {
  const parsed = module('src/a.ts', [
    "import { b } from './b.ts';",
    "import type { C } from './c.ts';",
    "export function run() { return spawnSync('git', ['status']); }",
    'export const now = () => Date.now();'
  ].join('\n'));
  assert.deepEqual(parsed.imports.map(item => [item.target, item.typeOnly, item.line]), [['src/b.ts', false, 1], ['src/c.ts', true, 2]]);
  assert.deepEqual(parsed.effects.map(item => [item.kind, item.line]), [['process', 3], ['clock', 4]]);
});

test('a runtime import cycle is high severity; a loop closed only by type imports is medium', () => {
  const runtime = auditModules([module('src/a.ts', "import { b } from './b.ts';\nexport const a = 1;"), module('src/b.ts', "import { a } from './a.ts';\nexport const b = 2;")], '.');
  const typed = auditModules([module('src/a.ts', "import { b } from './b.ts';\nexport type A = 1;"), module('src/b.ts', "import type { A } from './a.ts';\nexport const b = 2;")], '.');
  assert.equal(runtime.cards.find(card => card.kind === 'cycle').severity, 'high');
  const card = typed.cards.find(item => item.kind === 'cycle');
  assert.equal(card.severity, 'medium');
  assert.match(card.hypothesis.proposal, /types-only module/);
  assert.equal(card.hypothesis.validation.status, 'unvalidated');
  assert.ok(card.findings.every(item => item.path && item.line > 0), 'every finding points at a file and line');
  assert.ok(card.diagram.before.length > 0 && card.diagram.after.length > 0, 'each card has a before and after diagram');
});

test('flags a hub, a shallow single-caller module and an untested effect; a test that imports the module removes the seam card', () => {
  const leaves = Array.from({ length: 15 }, (_, i) => module(`src/leaf${i}.ts`, filler(50)));
  const hub = module('src/hub.ts', leaves.map((_, i) => `import { v0 as l${i} } from './leaf${i}.ts';`).join('\n') + "\nimport { tiny } from './tiny.ts';\n" + filler(600));
  const tiny = module('src/tiny.ts', 'export const tiny = 1;');
  const effect = module('src/clock.ts', 'export const stamp = () => new Date().toISOString();');
  const report = auditModules([...leaves, hub, tiny, effect], '.');
  assert.ok(report.cards.some(card => card.kind === 'hub' && card.module === 'src/hub.ts' && card.severity === 'high'));
  assert.ok(report.cards.some(card => card.kind === 'shallow' && card.module === 'src/tiny.ts'));
  assert.ok(report.cards.some(card => card.kind === 'test-seam' && card.module === 'src/clock.ts'));
  const tested = auditModules([...leaves, hub, tiny, effect, module('test/clock.test.mjs', "import { stamp } from '../src/clock.ts';")], '.');
  assert.ok(!tested.cards.some(card => card.kind === 'test-seam' && card.module === 'src/clock.ts'));
});

test('a recorded validation turns a hypothesis into validated or refuted, with its evidence', () => {
  const modules = [module('src/a.ts', "import { b } from './b.ts';\nexport const a = 1;"), module('src/b.ts', "import { a } from './a.ts';\nexport const b = 2;")];
  const report = auditModules(modules, '.', { validations: [{ card: 'cycle:src/a.ts', test: 'tests pass after the move', status: 'refuted', evidence: 'two tests failed' }] });
  assert.deepEqual(report.cards[0].hypothesis.validation, { test: 'tests pass after the move', status: 'refuted', evidence: 'two tests failed' });
});

test('the HTML report is static, escapes code text and shows before and after for each card', () => {
  const report = auditModules([module('src/a.ts', "import { b } from './b.ts';\nexport const a = '<b>';"), module('src/b.ts', "import { a } from './a.ts';\nexport const b = 2;")], '.');
  report.cards[0].title = 'cycle <script>alert(1)</script>';
  const html = renderArchitectureHtml(report);
  assert.ok(!/<script/i.test(html), 'no script tags');
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /Before/);
  assert.match(html, /After/);
  assert.match(renderArchitectureMarkdown(report), /```mermaid/);
});

test('this repository: the type-only cycle among the frontend modules disappears when the validated patch is applied to a copy', async () => {
  const before = auditModules(await collectModules(root, ['src']), '.');
  assert.ok(before.cards.some(card => card.id === 'cycle:src/frontend-check.ts'), 'the cycle exists on this revision');
  const copy = await mkdtemp(join(tmpdir(), 'r8stack-seam-'));
  try {
    await cp(join(root, 'src'), join(copy, 'src'), { recursive: true });
    const applied = spawnSync('git', ['apply', join(root, 'docs/evaluations/architecture-audit/frontend-types.patch')], { cwd: copy, encoding: 'utf8' });
    assert.equal(applied.status, 0, applied.stderr);
    const after = auditModules(await collectModules(copy, ['src']), '.');
    assert.ok(!after.cards.some(card => card.kind === 'cycle'), JSON.stringify(after.cards.filter(card => card.kind === 'cycle').map(card => card.findings)));
    const load = spawnSync(process.execPath, ['-e', "await import('./src/frontend-check.ts'); await import('./src/frontend-explore.ts');"], { cwd: copy, encoding: 'utf8' });
    assert.equal(load.status, 0, load.stderr);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
});

test('r8stack architecture writes JSON, Markdown and HTML, applies recorded validations, and never edits code', async () => {
  const out = await mkdtemp(join(tmpdir(), 'r8stack-arch-'));
  try {
    const status = spawnSync('git', ['status', '--porcelain', 'src', 'bin'], { cwd: root, encoding: 'utf8' }).stdout;
    const run = spawnSync(process.execPath, ['bin/r8stack.ts', 'architecture', 'src', 'bin', '--validations', 'docs/evaluations/architecture-audit/validations.json', '--out', out], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(await readFile(join(out, 'report.json'), 'utf8'));
    assert.equal(report.format, 'r8stack-architecture/v1');
    assert.equal(report.cards.find(card => card.id === 'cycle:src/frontend-check.ts').hypothesis.validation.status, 'validated');
    assert.match(await readFile(join(out, 'report.html'), 'utf8'), /<!doctype html>/i);
    assert.match(await readFile(join(out, 'report.md'), 'utf8'), /mermaid/);
    assert.equal(spawnSync('git', ['status', '--porcelain', 'src', 'bin'], { cwd: root, encoding: 'utf8' }).stdout, status);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
