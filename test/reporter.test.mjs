import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { AREAS, seconds } from './reporter.mjs';

test('durations are shown in seconds, short ones without long decimals', () => {
  assert.equal(seconds(0.2), '<0.01s');
  assert.equal(seconds(205.9), '0.21s');
  assert.equal(seconds(1870.8), '1.87s');
  assert.equal(seconds(118664.5), '118.7s');
});

test('every test file has a plain-language heading in the test output', async () => {
  const files = (await readdir(import.meta.dirname)).filter(name => name.endsWith('.test.mjs'));
  assert.deepEqual(Object.keys(AREAS).map(name => name + '.test.mjs').sort(), files.sort());
  const missing = files.map(name => name.replace(/\.test\.mjs$/, '')).filter(name => !AREAS[name]);
  assert.deepEqual(missing, [], `add these to AREAS in ${join('test', 'reporter.mjs')}`);
});

test('the explicit test lists in r8stack.verify.json and the CI workflow name every test file', async () => {
  const files = (await readdir(import.meta.dirname)).filter(name => name.endsWith('.test.mjs')).map(name => `test/${name}`).sort();
  const root = join(import.meta.dirname, '..');
  const verify = JSON.parse(await readFile(join(root, 'r8stack.verify.json'), 'utf8'));
  const listed = verify.checks.find(check => check.id === 'tests').command.filter(part => part.startsWith('test/')).sort();
  assert.deepEqual(listed, files, 'r8stack.verify.json: the tests check must list exactly the test files');
  for (const name of (await readdir(join(root, '.github', 'workflows'))).filter(file => /\.ya?ml$/.test(file))) {
    const workflow = await readFile(join(root, '.github', 'workflows', name), 'utf8');
    const line = workflow.split('\n').find(text => text.includes('node --test') && text.includes('.test.mjs'));
    if (line === undefined) {
      assert.notEqual(name, 'validate-skills.yml', 'the main workflow must run the test files with node --test');
      continue;
    }
    assert.deepEqual([...line.matchAll(/test\/[\w.-]+\.test\.mjs/g)].map(match => match[0]).sort(), files, `${name}: the node --test line must list exactly the test files`);
  }
});
