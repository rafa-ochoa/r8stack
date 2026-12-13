#!/usr/bin/env node
// Runs one Oxlint rule, and only that rule, on one file so that shadow mode
// can measure it in isolation. Exit 0 clean, 1 violation, 3 when Oxlint is not
// installed or the usage is wrong (shadow mode counts that as a verifier error).
//
// usage: oxlint-rule.mjs <plugin/rule> <file> [rule options as JSON]
// Oxlint is not a dependency of r8stack. The script uses R8STACK_OXLINT, then
// node_modules/.bin/oxlint in the working directory, then `oxlint` on PATH.
// Type-aware rules (typescript/no-unsafe-*, no-unnecessary-type-assertion, ...)
// need a tsconfig.json next to the file and the type-aware backend installed;
// pass R8STACK_OXLINT_TYPE_AWARE=1 to enable it.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [rule, file, rawOptions] = process.argv.slice(2);
if (rule === undefined || file === undefined) { console.error('usage: oxlint-rule.mjs <plugin/rule> <file> [options-json]'); process.exit(3); }

const local = resolve('node_modules/.bin/oxlint');
const binary = process.env.R8STACK_OXLINT ?? (existsSync(local) ? local : 'oxlint');
const plugin = rule.includes('/') ? rule.split('/')[0] : 'eslint';
const setting = rawOptions === undefined ? 'error' : ['error', JSON.parse(rawOptions)];

// A config of its own, with every category off, so no other rule and no config
// file found next to the fixture can change the result.
const dir = mkdtempSync(join(tmpdir(), 'r8stack-oxlint-'));
const config = join(dir, '.oxlintrc.json');
writeFileSync(config, JSON.stringify({ plugins: [plugin], categories: {}, rules: { [rule]: setting } }));
try {
  const args = ['--config', config, '--format', 'json', ...(process.env.R8STACK_OXLINT_TYPE_AWARE === '1' ? ['--type-aware'] : []), file];
  const result = spawnSync(binary, args, { encoding: 'utf8' });
  if (result.error !== undefined) { console.error(`oxlint is not available (${result.error.code ?? result.error.message})`); process.exit(3); }
  let report;
  try { report = JSON.parse(result.stdout); } catch { console.error(`oxlint output was not JSON (exit ${result.status}): ${(result.stderr || result.stdout).slice(0, 500)}`); process.exit(3); }
  const name = rule.includes('/') ? rule.split('/')[1] : rule;
  const hits = (report.diagnostics ?? []).filter(item => typeof item.code === 'string' && item.code.endsWith(`(${name})`));
  if (hits.length > 0) {
    console.log(hits.map(item => `${file}:${item.labels?.[0]?.span?.line ?? '?'}: ${item.code} ${item.message}`).join('\n'));
    process.exit(1);
  }
  console.log(`${file}: no ${rule} finding`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
