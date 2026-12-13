// `r8stack init`: propose a first r8stack.verify.json from the checks a project
// already has. It reads package.json scripts and the lockfile, never runs
// anything, and never overwrites an existing config unless asked to.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { VerifyConfig } from './runner.ts';

// Script names r8stack recognizes, in the order checks should run:
// cheap static checks first, the build last.
const KNOWN_SCRIPTS: Array<{ id: string; names: string[]; timeout_ms: number }> = [
  { id: 'typecheck', names: ['typecheck', 'type-check', 'check-types', 'tsc'], timeout_ms: 300_000 },
  { id: 'lint', names: ['lint'], timeout_ms: 300_000 },
  { id: 'tests', names: ['test', 'test:unit'], timeout_ms: 600_000 },
  { id: 'build', names: ['build'], timeout_ms: 600_000 }
];

// Placeholder scripts that package managers write by default and that would
// always fail or prove nothing.
const PLACEHOLDER = /no test specified|exit 1\s*$/;

export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun';

export interface InitProposal {
  config: VerifyConfig | null;
  packageManager: PackageManager | null;
  // One line per script considered, so the person sees why a check is in or out.
  notes: string[];
}

export function detectPackageManager(packageJson: Record<string, any> | null, files: (name: string) => boolean): PackageManager {
  const declared = typeof packageJson?.packageManager === 'string' ? packageJson.packageManager.split('@')[0] : '';
  if (declared === 'pnpm' || declared === 'npm' || declared === 'yarn' || declared === 'bun') return declared;
  if (files('pnpm-lock.yaml')) return 'pnpm';
  if (files('yarn.lock')) return 'yarn';
  if (files('bun.lockb') || files('bun.lock')) return 'bun';
  if (files('package-lock.json')) return 'npm';
  return 'pnpm';
}

export function proposeConfig(packageJson: Record<string, any> | null, files: (name: string) => boolean): InitProposal {
  if (packageJson === null) {
    return { config: null, packageManager: null, notes: ['no package.json here: write r8stack.verify.json by hand (see the example in docs/getting-started.md)'] };
  }
  const packageManager = detectPackageManager(packageJson, files);
  const scripts: Record<string, unknown> = packageJson.scripts ?? {};
  const checks: VerifyConfig['checks'] = [];
  const notes: string[] = [];
  for (const known of KNOWN_SCRIPTS) {
    const name = known.names.find(candidate => typeof scripts[candidate] === 'string');
    if (name === undefined) { notes.push(`${known.id}: no ${known.names.map(item => `"${item}"`).join(' or ')} script; skipped`); continue; }
    if (PLACEHOLDER.test(String(scripts[name]))) { notes.push(`${known.id}: "${name}" is the default placeholder; skipped`); continue; }
    checks.push({ id: known.id, command: [packageManager, 'run', name], timeout_ms: known.timeout_ms });
    notes.push(`${known.id}: ${packageManager} run ${name}`);
  }
  if (checks.length === 0) {
    notes.push('no usable test, lint, typecheck or build script: add one to package.json, or write r8stack.verify.json by hand');
    return { config: null, packageManager, notes };
  }
  return { config: { version: 1, checks }, packageManager, notes };
}

export async function proposeConfigFor(directory: string): Promise<InitProposal> {
  const raw = await readFile(join(directory, 'package.json'), 'utf8').catch(() => null);
  let packageJson: Record<string, any> | null = null;
  if (raw !== null) {
    try { packageJson = JSON.parse(raw); } catch (error) { throw new Error(`package.json is not valid JSON: ${(error as Error).message}`); }
  }
  return proposeConfig(packageJson, name => existsSync(join(directory, name)));
}
