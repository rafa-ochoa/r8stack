import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildIndex, findDecisions, renderCapabilities, renderThemes, renderTimeline, revalidate, validateThemes, writeIndex } from '../src/decision-index.ts';
import { DECISION_FORMAT, renderDecision, validateDecision } from '../src/decisions.ts';

const root = join(import.meta.dirname, '..');
const decisionsDir = join(root, 'docs/decisions');
const themes = JSON.parse(await readFile(join(decisionsDir, 'themes.json'), 'utf8'));

const draft = (project, title, date, tags, scope, alternatives, extra = {}) => ({
  format: DECISION_FORMAT, kind: 'decision', project, title, decided_at: date, status: 'approved',
  context: `${project} context`, decision: title, rationale: 'Because.', alternatives, uncertainty: 'none known',
  sources: [{ kind: 'linear', ref: `${project}-${date}` }], approval: { by: 'project owner', at: date }, themes: tags, scope, ...extra
});

async function pilotProjects() {
  const dir = await mkdtemp(join(tmpdir(), 'r8stack-index-'));
  const write = async (project, item, extraFrontMatter = '') => {
    await mkdir(join(dir, project), { recursive: true });
    const { fileName, markdown } = renderDecision(item);
    await writeFile(join(dir, project, fileName), markdown.replace('format: r8stack-decision/v1\n', `format: r8stack-decision/v1\n${extraFrontMatter}`));
  };
  await write('reader', draft('reader', 'Store reading progress locally first', '2026-09-10', ['evidence'], 'reusable', [{ option: 'Server only', rejected_because: 'Offline reading loses progress.' }]));
  await write('reader', draft('reader', 'Keep pricing private', '2026-10-01', ['publication'], 'project-specific', [{ option: 'Publish pricing', rejected_because: 'Not decided.' }]), 'private: true\n');
  await write('maps', draft('maps', 'Name no customers in public docs', '2026-11-02', ['publication'], 'project-specific', [{ option: 'Logos on the landing page', rejected_because: 'No written permission.' }]));
  await write('maps', draft('maps', 'Animations respect reduced motion', '2026-11-20', ['accessibility'], 'reusable', [{ option: 'Shorter animations', rejected_because: 'Still moves content.' }]));
  return { dir, sources: [{ project: 'r8stack', dir: decisionsDir }, { project: 'reader', dir: join(dir, 'reader') }, { project: 'maps', dir: join(dir, 'maps') }] };
}

test('the committed timeline is what the index renders from the committed notes', async () => {
  const index = await buildIndex([{ project: 'r8stack', dir: decisionsDir }], themes);
  assert.equal(await readFile(join(decisionsDir, 'timeline.md'), 'utf8'), renderTimeline(index, decisionsDir));
  assert.deepEqual(index.uncurated_tags, []);
});

test('a decision and its alternatives are retrieved by date and theme across projects', async () => {
  const { dir, sources } = await pilotProjects();
  try {
    const index = await buildIndex(sources, themes);
    assert.deepEqual(index.decisions.map(item => `${item.note.date} ${item.project}`), ['2026-09-10 reader', '2026-11-02 maps', '2026-11-20 maps', '2026-12-06 r8stack', '2026-12-06 r8stack', '2026-12-06 r8stack'], 'chronological, private note excluded');
    const publication = findDecisions(index, { theme: 'publication', from: '2026-11-01', to: '2026-12-31' });
    assert.deepEqual(publication.map(item => item.project), ['maps', 'r8stack', 'r8stack']);
    assert.deepEqual(publication[0].alternatives, ['**Logos on the landing page**: No written permission.']);
    assert.ok(publication[0].path.startsWith(join(dir, 'maps')), 'points to the original note');
    assert.deepEqual(findDecisions(index, { theme: 'evidence', to: '2026-10-01' }).map(item => item.title), ['Store reading progress locally first']);
    assert.deepEqual(findDecisions(index, { project: 'maps', status: 'approved' }).length, 2);
    assert.throws(() => findDecisions(index, { theme: 'speed' }), /no curated theme speed/);
    assert.deepEqual(index.uncurated_tags, ['accessibility'], 'tags without a theme wait for a person');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the index links to originals, separates reusable from project-specific, and copies nothing', async () => {
  const { dir, sources } = await pilotProjects();
  try {
    const index = await buildIndex(sources, themes, [{ id: 'video-sources-in-docs', project: 'r8stack', kind: 'candidate', summary: 'Seen once.', provenance: ['owner-correction:abc123def456'] }]);
    const out = join(dir, 'index');
    const [timelinePath, themesPath] = await writeIndex(index, out);
    const themesText = await readFile(themesPath, 'utf8');
    const timelineText = await readFile(timelinePath, 'utf8');
    assert.match(themesText, /### Reusable patterns\n\n- 2026-09-10 · reader · \[Store reading progress locally first\]\(\.\.\/reader\//);
    assert.match(themesText, /### Project-specific constraints\n\n- 2026-11-02 · maps/);
    assert.match(themesText, /candidate `video-sources-in-docs` \(r8stack\): Seen once\. Provenance: owner-correction:abc123def456/);
    assert.match(themesText, /## Tags without a curated theme\n\n- `accessibility`/);
    for (const text of [themesText, timelineText]) {
      assert.ok(!text.includes('Rationale'), 'no note bodies are copied');
      assert.ok(!text.includes('Keep pricing private'), 'private notes stay out');
    }
    assert.equal(renderThemes(index, out), themesText);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('themes are curated: each needs a slug, a title, a description and mapped tags', () => {
  assert.deepEqual(validateThemes(themes), []);
  assert.ok(validateThemes({ format: 'r8stack-themes/v1', themes: [{ id: 'X Y', title: 't', description: 'd', tags: [] }] }).length >= 2);
});

test('the CLI finds decisions by theme and date', () => {
  const run = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), 'decision-find', '--source', 'r8stack=docs/decisions', '--themes', 'docs/decisions/themes.json', '--theme', 'guardrails', '--since', '2026-12-01', '--json'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const found = JSON.parse(run.stdout);
  assert.equal(found.length, 2);
  assert.ok(found.every(item => item.alternatives.length >= 2));
});

const learning = join(root, 'examples/learning');
const learningSources = [{ project: 'recording-app-example', dir: join(learning, 'recording-app-example') }, { project: 'photo-app-example', dir: join(learning, 'photo-app-example') }];
const learningThemes = JSON.parse(await readFile(join(learning, 'themes.json'), 'utf8'));

test('before a new architecture choice, the recording lifecycle ADR and its evidence come back for the target environment', async () => {
  const index = await buildIndex(learningSources, learningThemes);
  const ios = revalidate(index, 'recording-lifecycle', 'ios-safari-pwa', '2026-12-10');
  assert.equal(ios.verdict, 'blocked', 'a current limitation blocks production work in that environment');
  const byTitle = Object.fromEntries(ios.records.map(item => [item.title, item]));
  const adr = byTitle['Recordings stop and are finalized when the app is hidden'];
  assert.equal(adr.record, 'adr');
  assert.deepEqual(adr.alternatives.map(line => line.split('**')[1]), ['Keep recording in the background in the PWA', 'Build a native app first'], 'alternatives read from the original note');
  assert.equal(byTitle['A hidden tab finalizes the recording and releases the microphone'].evidence.status, 'other-environment', 'an Android proof is never proof for iOS');
  assert.equal(byTitle['Recording resumes after an incoming call'].evidence.status, 'invalidated');
  assert.equal(byTitle['Ship recording on Android only until an iOS proof exists'].evidence.status, 'active-exception');
  assert.ok(ios.reasons.some(line => line.startsWith('exception, not proof')));

  const android = revalidate(index, 'recording-lifecycle', 'android-chrome-pwa', '2026-12-10');
  assert.equal(android.verdict, 'proven');
  assert.equal(revalidate(index, 'recording-lifecycle', 'android-chrome-pwa', '2027-03-01').verdict, 'unproven', 'the proof expires, so the same question later needs a new proof');
  assert.equal(revalidate(index, 'recording-lifecycle', 'android-chrome-pwa', '2027-01-05').records.find(item => item.record === 'exception').evidence.status, 'expired-exception');

  const offline = revalidate(index, 'offline-storage', 'ios-safari-pwa', '2026-12-10');
  assert.equal(offline.verdict, 'unproven', 'an expired proof from another project does not carry over');
  assert.match(offline.reasons.join('\n'), /photo-app-example proof not usable here: evidence expired 2026-09-01/);
});

test('proofs, limitations and exceptions must name capability, environment, dates and approval', () => {
  const base = draft('x', 'Proof', '2026-11-01', ['lifecycle'], 'project-specific', []);
  assert.match(validateDecision({ ...base, record: 'capability-proof' }).join('\n'), /names the capabilities[\s\S]*names the environments[\s\S]*evidence.observed_at[\s\S]*evidence.expires_at/);
  assert.deepEqual(validateDecision({ ...base, record: 'capability-proof', capabilities: ['audio'], environments: ['ios-safari-pwa'], evidence: { observed_at: '2026-11-01', expires_at: '2027-02-01' } }), [], 'evidence needs no rejected alternative');
  assert.match(validateDecision({ ...base, record: 'exception', approval: null, status: 'proposed' }).join('\n'), /exception needs a recorded human approval[\s\S]*exception needs expires_at/);
  assert.match(validateDecision({ ...base, record: 'adr', alternatives: [{ option: 'a', rejected_because: 'b' }] }).join('\n'), /ADR names the capabilities and target environments/);
  assert.match(validateDecision({ ...base, record: 'guess' }).join('\n'), /record must be one of/);
});

test('the committed capability index is what the index renders from the example notes', async () => {
  const index = await buildIndex(learningSources, learningThemes);
  assert.equal(await readFile(join(learning, 'capabilities.md'), 'utf8'), renderCapabilities(index, learning, '2026-12-10'));
  assert.equal(await readFile(join(learning, 'timeline.md'), 'utf8'), renderTimeline(index, learning));
});

test('the CLI answers whether production work can rely on a capability in an environment', () => {
  const args = ['decision-find', '--source', 'recording-app-example=examples/learning/recording-app-example', '--source', 'photo-app-example=examples/learning/photo-app-example', '--themes', 'examples/learning/themes.json', '--capability', 'recording-lifecycle', '--at', '2026-12-10'];
  const blocked = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), ...args, '--environment', 'ios-safari-pwa'], { cwd: root, encoding: 'utf8' });
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.match(blocked.stdout, /^recording-lifecycle in ios-safari-pwa as of 2026-12-10: blocked/);
  const proven = spawnSync(process.execPath, [join(root, 'bin/r8stack.ts'), ...args, '--environment', 'android-chrome-pwa', '--json'], { cwd: root, encoding: 'utf8' });
  assert.equal(proven.status, 0, proven.stderr);
  assert.equal(JSON.parse(proven.stdout).verdict, 'proven');
});

test('a limitation nobody approved is a question to confirm, not a block', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'r8stack-limit-'));
  try {
    const { fileName, markdown } = renderDecision({ ...draft('host', 'Hobby plan is non-commercial', '2026-12-01', ['lifecycle'], 'reusable', []), status: 'proposed', approval: null, record: 'platform-limitation', capabilities: ['accept-payments'], environments: ['hobby-host'], evidence: { observed_at: '2026-12-01', expires_at: '2027-03-01' } });
    await writeFile(join(dir, fileName), markdown);
    const result = revalidate(await buildIndex([{ project: 'host', dir }], learningThemes), 'accept-payments', 'hobby-host', '2026-12-10');
    assert.equal(result.verdict, 'unproven');
    assert.match(result.reasons[0], /^unconfirmed limitation in hobby-host, confirm it before deciding/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
