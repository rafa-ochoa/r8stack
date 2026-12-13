import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { checkProject, compareWithBaseline, updateBaseline } from '../scripts/guardrail-pilot.mjs';

const fixturePath = join(import.meta.dirname, 'fixtures', 'guardrail-pilot');

async function copyFixture() {
  const root = await mkdtemp(join(tmpdir(), 'r8stack-guardrail-'));
  await cp(fixturePath, root, { recursive: true });
  const config = JSON.parse(await readFile(join(root, 'guardrails.json'), 'utf8'));
  const baseline = JSON.parse(await readFile(join(root, 'guardrail-baseline.json'), 'utf8'));
  return { root, config, baseline, baselineRules: config.deprecated.map(rule => rule.id) };
}

const seeded = {
  'src/ui/Settings.tsx': "import { query } from '../db/client';\nexport const load = () => query('x');\n",
  'src/ui/Avatar.tsx': "import { query } from '@/db/client';\nexport const avatar = () => query('y');\n",
  'src/ui/Clock.tsx': "import { useEffect, useState } from 'react';\nexport function Clock() {\n  const [now, setNow] = useState(Date.now());\n  useEffect(() => {\n    setInterval(() => setNow(Date.now()), 1000);\n  }, []);\n  return now;\n}\n",
  'src/ui/Receipt.tsx': 'export const Receipt = ({ at }: { at: Date }) => at.toLocaleDateString();\n',
  'src/ui/Hack.tsx': "// guardrail-allow ui-imports-db\nimport { query } from '../db/client';\nexport const hack = () => query('z');\n"
};

const valid = {
  'src/ui/Title.tsx': "import { useEffect } from 'react';\nexport function Title({ text }: { text: string }) {\n  useEffect(() => { document.title = text; }, [text]);\n  return null;\n}\n",
  'src/ui/Poll.tsx': "import { useEffect } from 'react';\nexport function Poll({ tick }: { tick: () => void }) {\n  useEffect(() => {\n    const id = setInterval(tick, 5000);\n    return () => {\n      clearInterval(id);\n    };\n  }, [tick]);\n  return null;\n}\n",
  'src/ui/Notes.tsx': "// Never import '../db/client' here; use src/api.\nimport { loadProfile } from '../api/profile';\nexport const notes = (id: string) => loadProfile(id);\n",
  'src/api/report.ts': "import { query } from '../db/client';\nexport const report = () => query('r');\n"
};

test('the sample project has no violations beyond its known list', async () => {
  const { root, config, baseline, baselineRules } = await copyFixture();
  const violations = await checkProject(root, config);
  const result = compareWithBaseline(violations, baseline, baselineRules);
  assert.equal(result.ok, true);
  assert.deepEqual(violations.map(v => `${v.rule} ${v.file}:${v.line}`), [
    'deprecated-date-format src/ui/LegacyInvoice.tsx:4',
    'deprecated-date-format src/ui/LegacyInvoice.tsx:5'
  ]);
});

test('every seeded bad pattern fails with an actionable diagnostic', async () => {
  const { root, config, baseline, baselineRules } = await copyFixture();
  for (const [file, source] of Object.entries(seeded)) await writeFile(join(root, file), source);
  const legacy = join(root, 'src/ui/LegacyInvoice.tsx');
  await writeFile(legacy, (await readFile(legacy, 'utf8')).replace('</dl>', '  <dt>Paid</dt><dd>{due.toLocaleDateString()}</dd>\n    </dl>'));

  const violations = await checkProject(root, config);
  const result = compareWithBaseline(violations, baseline, baselineRules);
  assert.equal(result.ok, false);
  assert.deepEqual(result.blocking.map(v => `${v.rule} ${v.file}:${v.line}`), [
    'ui-imports-db src/ui/Avatar.tsx:1',
    'effect-timer-cleanup src/ui/Clock.tsx:4',
    'exception-without-reason src/ui/Hack.tsx:1',
    'ui-imports-db src/ui/Hack.tsx:2',
    'ui-imports-db src/ui/Settings.tsx:1'
  ]);
  assert.deepEqual(result.added.map(a => `${a.key} ${a.baseline}->${a.current}`), [
    'deprecated-date-format|src/ui/LegacyInvoice.tsx 2->3',
    'deprecated-date-format|src/ui/Receipt.tsx 0->1'
  ]);
  for (const violation of result.blocking) assert.match(violation.message, /src\/api\/|clear(Timeout|Interval)|reason/);
});

test('correct code passes with no false alarms', async () => {
  const { root, config, baseline, baselineRules } = await copyFixture();
  for (const [file, source] of Object.entries(valid)) await writeFile(join(root, file), source);
  const violations = await checkProject(root, config);
  const result = compareWithBaseline(violations, baseline, baselineRules);
  assert.equal(result.ok, true);
  assert.deepEqual(result.blocking, []);
  assert.equal(violations.filter(v => Object.keys(valid).includes(v.file)).length, 0);
});

test('the known-violations list cannot grow without a stated reason', async () => {
  const { root, config, baseline, baselineRules } = await copyFixture();
  await writeFile(join(root, 'src/ui/Receipt.tsx'), seeded['src/ui/Receipt.tsx']);
  const violations = await checkProject(root, config);
  assert.throws(() => updateBaseline(baseline, violations, baselineRules), /Baseline would grow for deprecated-date-format\|src\/ui\/Receipt.tsx/);
  assert.throws(() => updateBaseline(baseline, violations, baselineRules, { allowGrowth: '  ' }), /would grow/);
  const grown = updateBaseline(baseline, violations, baselineRules, { allowGrowth: 'Receipt ships before formatDate supports receipts' });
  assert.equal(grown.entries['deprecated-date-format|src/ui/Receipt.tsx'], 1);
  assert.equal(grown.growth.at(-1).reason, 'Receipt ships before formatDate supports receipts');
});

test('fixing old violations shrinks the list without needing a reason', async () => {
  const { root, config, baseline, baselineRules } = await copyFixture();
  const legacy = join(root, 'src/ui/LegacyInvoice.tsx');
  await writeFile(legacy, (await readFile(legacy, 'utf8')).replace('{due.toLocaleDateString()}', '{String(due)}'));
  const violations = await checkProject(root, config);
  const result = compareWithBaseline(violations, baseline, baselineRules);
  assert.equal(result.ok, true);
  assert.deepEqual(result.removed, [{ key: 'deprecated-date-format|src/ui/LegacyInvoice.tsx', baseline: 2, current: 1 }]);
  const shrunk = updateBaseline(baseline, violations, baselineRules);
  assert.equal(shrunk.entries['deprecated-date-format|src/ui/LegacyInvoice.tsx'], 1);
  assert.equal(shrunk.growth.length, baseline.growth.length);
});
