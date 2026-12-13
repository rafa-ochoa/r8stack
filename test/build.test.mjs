import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { build } from '../scripts/build.mjs';

test('the build emits JavaScript that runs without TypeScript type stripping', async () => {
  const out = await mkdtemp(join(tmpdir(), 'r8stack-build-'));
  try {
    const files = await build(out);
    assert.ok(files.length > 5);
    for (const dir of ['bin', 'src']) {
      for (const name of await readdir(join(out, dir))) {
        assert.ok(name.endsWith('.js'), `${dir}/${name} must be JavaScript`);
        const code = await readFile(join(out, dir, name), 'utf8');
        assert.doesNotMatch(code, /from\s+['"]\.{1,2}\/[^'"]+\.ts['"]/, `${dir}/${name} still imports a .ts file`);
      }
    }
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const help = execFileSync(process.execPath, ['--no-experimental-strip-types', join(out, 'bin', 'r8stack.js'), '--help'], { encoding: 'utf8', env });
    assert.match(help, /r8stack verify/);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('package.json publishes the built entry point, not TypeScript source', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.bin.r8stack, 'dist/bin/r8stack.js');
  assert.ok(pkg.files.includes('dist'));
  assert.ok(!pkg.files.includes('src'));
  assert.equal(pkg.private, true, 'publishing to a registry needs an owner decision');
});
