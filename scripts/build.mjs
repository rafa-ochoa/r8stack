#!/usr/bin/env node
// Emits plain JavaScript for the CLI into dist/ so it runs from an installed
// package. Node refuses to strip TypeScript types inside node_modules, so the
// published entry point must already be JavaScript. Uses Node's built-in
// module.stripTypeScriptTypes: no build dependency.
import { mkdir, readdir, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// stripTypeScriptTypes is marked experimental and warns once per process.
// The build relies on it on purpose, so that one warning is noise; every
// other warning still prints.
function stripTypes(source) {
  const emitWarning = process.emitWarning;
  process.emitWarning = (warning, ...rest) => {
    if (String(warning).includes('stripTypeScriptTypes')) return;
    emitWarning.call(process, warning, ...rest);
  };
  try {
    return stripTypeScriptTypes(source, { mode: 'strip' });
  } finally {
    process.emitWarning = emitWarning;
  }
}

export async function build(outDir = join(root, 'dist')) {
  await rm(outDir, { recursive: true, force: true });
  const written = [];
  for (const dir of ['bin', 'src']) {
    for (const name of await readdir(join(root, dir))) {
      if (!name.endsWith('.ts')) continue;
      const source = await readFile(join(root, dir, name), 'utf8');
      const code = stripTypes(source)
        // Relative imports keep their .ts extension in source; point them at the emitted .js files.
        .replace(/(from\s+['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3')
        .replace(/(import\(\s*['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3');
      const target = join(outDir, dir, name.replace(/\.ts$/, '.js'));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, code);
      if (dir === 'bin') await chmod(target, 0o755);
      written.push(relative(root, target));
    }
  }
  return written;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = process.argv[2] ? resolve(process.argv[2]) : undefined;
  const files = await build(outDir);
  console.log(`built ${files.length} files`);
}
