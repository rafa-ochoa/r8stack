import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { loadPlaywright } from '../src/frontend-check.ts';
import { applyRetention, captureVisualHistory, signatureDifference, validateVisualConfig } from '../src/visual-history.ts';

const root = join(import.meta.dirname, '..');
const example = JSON.parse(await readFile(join(root, 'examples/visual/settings-dialog.visual.json'), 'utf8'));
const noBrowser = loadPlaywright() === null ? 'Playwright is not installed' : false;

const page = (color, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{font:16px system-ui;margin:0;padding:16px}button{min-height:44px;background:${color};color:#fff;border:0;padding:8px 16px}</style></head><body><main><h1>Plan</h1><button id="upgrade">Upgrade</button><p id="done" hidden>Upgraded</p></main><script>document.getElementById('upgrade').onclick=()=>{document.getElementById('done').hidden=false}</script>${extra}</body></html>`;
const config = {
  format: 'r8stack-visual/v1',
  feature: 'Upgrade button',
  ticket: 'PER-0000',
  viewports: [{ name: 'mobile', width: 390, height: 300 }],
  checkpoints: [
    { id: 'before-click', criterion: 'AC-1', url: 'file:app/plan.html', viewports: ['mobile'] },
    { id: 'after-click', criterion: 'AC-2', url: 'file:app/plan.html', viewports: ['mobile'], actions: [{ click: '#upgrade' }] }
  ]
};

async function repository() {
  const dir = await mkdtemp(join(tmpdir(), 'r8stack-visual-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.test');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  await writeFile(join(dir, '.gitignore'), '.r8stack/\n');
  await mkdir(join(dir, 'app'));
  const commit = async (html, message) => { await writeFile(join(dir, 'app/plan.html'), html); git('add', '.'); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD'); };
  return { dir, git, commit };
}

test('the example config is valid, and configs must name criteria, local URLs and known viewports', () => {
  assert.deepEqual(validateVisualConfig(example), []);
  const bad = structuredClone(config);
  bad.checkpoints[0].criterion = '';
  bad.checkpoints[1].url = 'https://example.com/plan';
  bad.checkpoints[1].viewports = ['desktop'];
  const violations = validateVisualConfig(bad);
  assert.ok(violations.some(v => v.includes('acceptance criterion')));
  assert.ok(violations.some(v => v.includes('local file: or localhost')));
  assert.ok(violations.some(v => v.includes('configured viewports')));
  const escaping = structuredClone(config);
  escaping.checkpoints[0].id = '../../outside';
  escaping.viewports[0].name = 'a/b';
  const escapes = validateVisualConfig(escaping);
  assert.ok(escapes.some(v => v.includes('checkpoints[0].id')), escapes.join('; '));
  assert.ok(escapes.some(v => v.includes('viewports[0].name')), escapes.join('; '));
});

test('one feature gets a repeatable screenshot history per commit, without duplicates', { skip: noBrowser }, async () => {
  const { dir, git, commit } = await repository();
  try {
    const capture = (options = {}) => captureVisualHistory(config, { cwd: dir, outputDir: '.r8stack/visual', ...options });
    const first = await commit(page('#555'), 'grey button');
    await mkdir(join(dir, '.r8stack/evidence'), { recursive: true });
    await writeFile(join(dir, '.r8stack/evidence/receipt.json'), JSON.stringify({ revision: first, dirty: false, checks: [{ id: 'tests', status: 'passed' }] }));
    let run = await capture({ pr: '12', receiptPath: '.r8stack/evidence/receipt.json' });
    assert.deepEqual(run.outcomes.map(item => item.result), ['kept', 'kept']);
    const [before, after] = run.history.entries;
    assert.equal(before.revision, first);
    assert.equal(before.criterion, 'AC-1');
    assert.equal(before.pr, '12');
    assert.equal(before.evidence_kind, 'visual');
    assert.deepEqual(before.validation, { receipt: '.r8stack/evidence/receipt.json', verdict: 'passed', state: 'current' });
    assert.notEqual(before.sha256, after.sha256, 'the click changes the captured state');

    // Same revision again: identical pixels, nothing new is stored.
    run = await capture();
    assert.deepEqual(run.outcomes.map(item => item.result), ['unchanged', 'unchanged']);

    // A real visual change is kept as the "after" of that checkpoint; the old receipt is now stale.
    const second = await commit(page('#ffd400'), 'yellow button');
    run = await capture({ receiptPath: '.r8stack/evidence/receipt.json' });
    assert.deepEqual(run.outcomes.map(item => item.result), ['kept', 'kept']);
    assert.equal(run.history.entries.at(-1).revision, second);
    assert.equal(run.history.entries.at(-1).validation.state, 'stale');
    assert.ok(run.outcomes[0].difference > 0);

    // A change with no visual effect is not stored.
    await commit(page('#ffd400', '<!-- refactor -->'), 'markup only');
    run = await capture();
    assert.deepEqual(run.outcomes.map(item => item.result), ['unchanged', 'unchanged']);

    // A small change under the near-duplicate threshold is not stored either.
    await commit(page('#fed501'), 'imperceptible color tweak');
    run = await captureVisualHistory({ ...config, near_duplicate_threshold: 0.05 }, { cwd: dir, outputDir: '.r8stack/visual' });
    assert.deepEqual(run.outcomes.map(item => item.result), ['near-duplicate', 'near-duplicate']);
    assert.equal(run.history.entries.length, 4);
    assert.equal((await readdir(join(dir, '.r8stack/visual/images'))).length, 4);
    const markdown = await readFile(join(dir, '.r8stack/visual/history.md'), 'utf8');
    assert.match(markdown, /not proof that behavior is correct/);
    assert.match(markdown, new RegExp(second.slice(0, 12)));

    // Reproducible: recapturing the first revision in a clean store gives the same bytes.
    git('checkout', '-q', first);
    const again = await captureVisualHistory(config, { cwd: dir, outputDir: '.r8stack/visual-again' });
    assert.deepEqual(again.history.entries.map(item => item.sha256), [before.sha256, after.sha256]);

    // An uncommitted change is refused, so captures stay revision-bound.
    await writeFile(join(dir, 'app/plan.html'), page('#900'));
    await assert.rejects(capture(), /uncommitted changes/);
    run = await capture({ allowDirty: true, outputDir: '.r8stack/visual-dirty' });
    assert.equal(run.history.entries[0].revision_bound, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('retention keeps the first capture and the latest ones within the storage budget', () => {
  const entry = (checkpoint, i, bytes = 100) => ({ checkpoint, viewport: 'mobile', captured_at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), sha256: `${checkpoint}-${i}`, bytes, image: `images/${checkpoint}-${i}.png` });
  const entries = [...Array.from({ length: 6 }, (_, i) => entry('a', i)), ...Array.from({ length: 2 }, (_, i) => entry('b', i + 10))];
  const byCount = applyRetention(entries, { max_entries_per_checkpoint: 3 });
  assert.deepEqual(byCount.kept.map(item => item.sha256), ['a-0', 'a-4', 'a-5', 'b-10', 'b-11']);
  const byBytes = applyRetention(entries, { max_entries_per_checkpoint: 10, max_total_bytes: 450 });
  assert.deepEqual(byBytes.kept.map(item => item.sha256), ['a-0', 'a-5', 'b-10', 'b-11'], 'first captures survive the budget; the oldest others go');
  assert.ok(byBytes.kept.length * 100 <= 450);
});

test('the difference score is 0 for identical screenshots and grows as they change', () => {
  assert.equal(signatureDifference([10, 20], [10, 20]), 0);
  assert.equal(signatureDifference([0, 0], [255, 255]), 1);
  assert.equal(signatureDifference([0], [0, 1]), 1);
});

test('the CLI captures the example feature', { skip: noBrowser }, async () => {
  const out = await mkdtemp(join(tmpdir(), 'r8stack-visual-cli-'));
  try {
    const run = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'visual', '--config', 'examples/visual/settings-dialog.visual.json', '--out', out, '--allow-dirty', '--json'], { cwd: root, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout).outcomes.map(item => item.result), ['kept', 'kept', 'kept', 'kept']);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
