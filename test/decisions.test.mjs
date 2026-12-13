import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { captureDecision, decisionId, draftsFromGit, renderDecision, scrub, validateDecision } from '../src/decisions.ts';

const root = join(import.meta.dirname, '..');
const exampleDir = join(root, 'examples/decisions');
const examples = await Promise.all((await readdir(exampleDir)).sort().map(async name => JSON.parse(await readFile(join(exampleDir, name), 'utf8'))));
const [draft] = examples;
const temp = () => mkdtemp(join(tmpdir(), 'r8stack-decisions-'));

test('the committed decision notes are exactly what capture renders from the real drafts', async () => {
  for (const item of examples) {
    assert.deepEqual(validateDecision(item), []);
    const { fileName, markdown } = renderDecision(item);
    assert.equal(await readFile(join(root, 'docs/decisions', fileName), 'utf8'), markdown);
  }
});

test('only material, approved-where-needed decisions are captured', () => {
  assert.ok(validateDecision({ ...draft, alternatives: [] }).some(v => v.includes('not material')));
  assert.ok(validateDecision({ ...draft, approval: null }).some(v => v.includes('approved decision needs')));
  assert.ok(validateDecision({ ...draft, sources: [] }).some(v => v.includes('sources must link')));
  const review = { ...draft, kind: 'review-disposition', status: 'proposed', approval: null, alternatives: [], disposition: 'accepted-risk', owner: 'Example Owner' };
  assert.ok(validateDecision(review).some(v => v.includes('accepting a risk needs')));
  assert.ok(validateDecision({ ...review, disposition: 'deferred' }).some(v => v.includes('follow-up ticket')));
  assert.deepEqual(validateDecision({ ...review, disposition: 'deferred', follow_up: 'PER-999' }), []);
  assert.deepEqual(validateDecision({ ...review, approval: { by: 'Example Owner', at: '2026-12-06' } }), []);
  assert.ok(validateDecision({ ...review, owner: undefined, disposition: 'fixed' }).some(v => v.includes('needs an owner')));
});

test('reruns are idempotent and a reworded rationale updates the same note', async () => {
  const dir = await temp();
  try {
    const first = await captureDecision(draft, dir);
    assert.equal(first.result, 'created');
    assert.equal((await captureDecision(draft, dir)).result, 'unchanged');
    const reworded = await captureDecision({ ...draft, rationale: `${draft.rationale} Reworded.`, decided_at: '2026-12-07' }, dir);
    assert.equal(reworded.result, 'updated');
    assert.equal(reworded.path, first.path, 'same id, same file, even with a new date');
    assert.equal((await readdir(dir)).length, 1);
    assert.notEqual(decisionId({ ...draft, sources: [{ kind: 'git', ref: 'other' }] }), first.id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('secrets and personal contact data are removed, while dates and commit ids survive', () => {
  assert.equal(scrub('Ask ana@example.com or @ana-p, call +54 11 5555-1234, token ghp_abcdefghijklmnopqrstuvwxyz123456'), 'Ask [email] or [handle], call [phone], token [REDACTED]');
  assert.equal(scrub('Decided 2026-12-06 in 1234567890abcdef1234567890abcdef12345678'), 'Decided 2026-12-06 in 1234567890abcdef1234567890abcdef12345678');
  const { markdown } = renderDecision({ ...draft, context: 'Thread with jo@example.com', sources: [...draft.sources, { kind: 'git', ref: '1234567890123456789012345678901234567890' }] });
  assert.ok(!markdown.includes('jo@example.com'));
  assert.ok(markdown.includes('1234567890123456789012345678901234567890'));
});

test('decisions recorded as commit trailers at task completion are captured from git', async () => {
  const dir = await temp();
  try {
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.test');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    await writeFile(join(dir, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-q', '-m', 'chore: start');
    await writeFile(join(dir, 'a.txt'), 'b\n');
    git('commit', '-qam', 'feat: export as CSV\n\nDecision: Export runs as a background job\nRationale: Large histories time out in the request.\nAlternative: Stream the CSV in the request -- times out above 10k rows\nAlternative: Email only -- users want the file in the app\nUncertainty: Queue cost at scale is unmeasured.\nTicket: PER-0000\nApproved-by: Example Owner');
    await writeFile(join(dir, 'a.txt'), 'c\n');
    git('commit', '-qam', 'fix: typo');
    const drafts = draftsFromGit(dir, 'HEAD~2..HEAD', 'demo');
    assert.equal(drafts.length, 1);
    assert.deepEqual(validateDecision(drafts[0]), []);
    assert.equal(drafts[0].status, 'approved');
    assert.deepEqual(drafts[0].alternatives.map(item => item.option), ['Stream the CSV in the request', 'Email only']);
    assert.deepEqual(drafts[0].sources.map(item => item.kind), ['git', 'linear']);
    const out = join(dir, 'notes');
    const run = cli => spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'decision', '--git', 'HEAD~2..HEAD', '--project', 'demo', '--dir', out, ...cli], { cwd: dir, encoding: 'utf8' });
    assert.match(run([]).stdout, /^created/);
    assert.match(run([]).stdout, /^unchanged/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
