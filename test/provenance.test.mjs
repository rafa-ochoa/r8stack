import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { checkProvenance, validateProvenanceManifest } from '../src/provenance.ts';

const repositoryPath = join(import.meta.dirname, '..');
const today = new Date('2026-12-06T00:00:00Z');
const example = JSON.parse(await readFile(join(repositoryPath, 'examples/design/provenance.json'), 'utf8'));
const copied = example.components[0];

test('the example manifest passes and a reference needs no license', () => {
  const report = checkProvenance(example, { today });
  assert.equal(report.verdict, 'passed');
  assert.deepEqual(report.findings, []);
});

test('structure errors are rejected before any check runs', () => {
  assert.ok(validateProvenanceManifest({ version: 1, components: [{ name: 'x', kind: 'zip', source: 'somewhere' }] }).some(v => v.includes('kind')));
  assert.throws(() => checkProvenance({ version: 1 }), /components must be a list/);
});

test('license, attribution, justification, cost and maintenance gaps fail; an old review is flagged', () => {
  const component = {
    ...copied,
    name: 'fancy-card',
    license: 'GPL-3.0-only',
    attribution: { required: true },
    justification: { functional: 'nice' },
    cost: 'paid',
    files: [],
    maintenance: { checked_at: '2026-01-02' }
  };
  const report = checkProvenance({ version: 1, components: [component] }, { today });
  assert.equal(report.verdict, 'failed');
  const rules = report.findings.map(finding => `${finding.kind}:${finding.rule}`);
  for (const rule of ['license', 'attribution', 'justification', 'paid', 'files']) assert.ok(rules.includes(`deterministic:provenance:${rule}`), `${rule} in ${rules}`);
  assert.equal(rules.filter(rule => rule === 'deterministic:provenance:justification').length, 2, 'functional too short and visual missing');
  assert.ok(rules.includes('heuristic:provenance:maintenance'));
});

test('watched UI dependencies installed without an entry fail; declared but uninstalled ones are only flagged', () => {
  const manifest = { version: 1, watch: ['@radix-ui/*'], components: [{ ...copied, name: '@radix-ui/react-dialog', kind: 'npm', files: undefined }] };
  const packageJson = { dependencies: { '@radix-ui/react-popover': '1.1.0', react: '19.0.0' } };
  const report = checkProvenance(manifest, { packageJson, today });
  assert.deepEqual(report.findings.map(finding => `${finding.kind}:${finding.rule}:${finding.component}`).sort(), [
    'deterministic:provenance:undeclared:@radix-ui/react-popover',
    'heuristic:provenance:not-installed:@radix-ui/react-dialog'
  ]);
});

test('a reference that carries files must be declared as copied code', () => {
  const report = checkProvenance({ version: 1, components: [{ name: 'idea', kind: 'reference', source: 'https://example.com/idea', files: ['src/idea.tsx'] }] }, { today });
  assert.equal(report.findings[0].rule, 'provenance:reference-has-code');
});
