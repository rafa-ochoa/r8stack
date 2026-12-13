import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { auditRepository, checkReferences, headingAnchors } from '../scripts/audit-repository.mjs';

const repositoryPath = join(import.meta.dirname, '..');

test('the repository has no stale path, command or anchor references', async () => {
  const report = await auditRepository(repositoryPath);
  assert.deepEqual(report.stale_references, []);
  assert.ok(report.references_checked > 50, `only ${report.references_checked} references checked`);
  assert.equal(report.skills.length, 7);
});

test('a generated catalog only repeats skill front matter', async () => {
  const report = await auditRepository(repositoryPath);
  assert.equal(report.catalog_comparison.catalog_fields_duplicated_from_front_matter, true);
  assert.ok(report.catalog_comparison.catalog_bytes >= report.catalog_comparison.direct_discovery_bytes);
});

test('detects a stale path, a stale command and a stale heading anchor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'r8stack-audit-'));
  await mkdir(join(root, 'docs'), { recursive: true });
  await mkdir(join(root, 'scripts'), { recursive: true });
  await writeFile(join(root, 'scripts', 'real.mjs'), '');
  await writeFile(join(root, 'docs', 'decisions.md'), '# Decisions\n\n## Evidence receipts\n');
  await writeFile(join(root, 'docs', 'guide.md'), [
    'Run `scripts/real.mjs` and `scripts/renamed.mjs`.',
    '```sh',
    'node scripts/gone.mjs --check',
    '```',
    'See [receipts](decisions.md#evidence-receipts) and [old](decisions.md#manual-receipts).'
  ].join('\n'));
  const result = await checkReferences(root, 'docs/guide.md');
  assert.deepEqual(result.stale.map(item => `${item.kind} ${item.line} ${item.reference}`), [
    'path 1 scripts/renamed.mjs',
    'path 3 scripts/gone.mjs',
    'anchor 5 decisions.md#manual-receipts'
  ]);
  assert.equal(result.checked, 5);
});

test('heading anchors follow GitHub slugs, including duplicates', () => {
  const anchors = headingAnchors('# Repository and skill-contract audit\n## Gaps\n## Gaps\n```\n# not a heading\n```\n');
  assert.deepEqual([...anchors], ['repository-and-skill-contract-audit', 'gaps', 'gaps-1']);
});
