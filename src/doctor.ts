// `r8stack doctor`: answers "is r8stack set up here?" for a first-time user.
// It only reads: Node version, git state, the verification config, whether
// Playwright can be loaded and start Chromium, and where the seven skills are installed.

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { validateConfig } from './runner.ts';

export const SKILLS = ['judgment-led-delivery', 'verified-delivery', 'verify-regression-tests', 'enforceable-guardrails', 'efficient-execution', 'skill-engineering', 'delivery-flow'];

// partial: present but incomplete (some skills, or Playwright without a
// browser). It never blocks readiness, but it is not reported as ok.
export type DoctorStatus = 'ok' | 'missing' | 'optional' | 'partial';

export interface DoctorCheck {
  id: string;
  status: DoctorStatus;
  detail: string;
  // What to do about it, only when it is not ok.
  fix?: string;
}

export interface DoctorOptions {
  cwd: string;
  home?: string;
  nodeVersion?: string;
  playwrightAvailable?: boolean;
  // The result of starting Chromium: null when it started, the error otherwise,
  // undefined when it was not tried.
  browserLaunch?: string | null;
}

function versionAtLeast(version: string, minimum: [number, number]): boolean {
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number);
  return major > minimum[0] || (major === minimum[0] && minor >= minimum[1]);
}

// Where each agent looks for skills: user-wide and in the current project.
export function skillLocations(cwd: string, home: string): Array<{ agent: 'Codex' | 'Claude Code'; scope: 'user' | 'project'; dir: string }> {
  return [
    { agent: 'Codex', scope: 'user', dir: join(home, '.agents', 'skills') },
    { agent: 'Codex', scope: 'project', dir: join(cwd, '.agents', 'skills') },
    { agent: 'Claude Code', scope: 'user', dir: join(home, '.claude', 'skills') },
    { agent: 'Claude Code', scope: 'project', dir: join(cwd, '.claude', 'skills') }
  ];
}

export async function runDoctor(options: DoctorOptions): Promise<{ checks: DoctorCheck[]; ready: boolean }> {
  const home = options.home ?? homedir();
  const node = options.nodeVersion ?? process.version;
  const checks: DoctorCheck[] = [];

  checks.push(versionAtLeast(node, [22, 18])
    ? { id: 'node', status: 'ok', detail: `Node.js ${node}` }
    : { id: 'node', status: 'missing', detail: `Node.js ${node} is older than 22.18`, fix: 'install Node.js 22.18 or later (22.20 or later for the skills installer)' });

  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: options.cwd, encoding: 'utf8' });
  checks.push(head.status === 0
    ? { id: 'git', status: 'ok', detail: `git checkout at ${head.stdout.trim().slice(0, 12)}` }
    : { id: 'git', status: 'missing', detail: 'not a git checkout with a commit', fix: 'run r8stack from your repository; receipts are tied to a commit' });

  const configPath = join(options.cwd, 'r8stack.verify.json');
  if (!existsSync(configPath)) {
    checks.push({ id: 'config', status: 'missing', detail: 'no r8stack.verify.json', fix: 'run: r8stack init' });
  } else {
    let violations: string[];
    try { violations = validateConfig(JSON.parse(await readFile(configPath, 'utf8'))); } catch (error) { violations = [`not valid JSON: ${(error as Error).message}`]; }
    checks.push(violations.length === 0
      ? { id: 'config', status: 'ok', detail: 'r8stack.verify.json is valid' }
      : { id: 'config', status: 'missing', detail: `r8stack.verify.json is invalid: ${violations.join('; ')}`, fix: 'fix the file, or compare with: r8stack init --dry-run' });
  }

  for (const agent of ['Claude Code', 'Codex'] as const) {
    const found = skillLocations(options.cwd, home)
      .filter(location => location.agent === agent)
      .map(location => ({ ...location, skills: SKILLS.filter(skill => existsSync(join(location.dir, skill, 'SKILL.md'))) }))
      .filter(location => location.skills.length > 0);
    const id = agent === 'Codex' ? 'skills-codex' : 'skills-claude-code';
    if (found.length === 0) {
      checks.push({ id, status: 'optional', detail: `no r8stack skills found for ${agent}${agent === 'Claude Code' ? ' (a /plugin install is not detected here)' : ''}`, fix: 'pnpm dlx skills add rafa-ochoa/r8stack -g -a codex -a claude-code -y' });
    } else {
      const best = found.reduce((a, b) => (b.skills.length > a.skills.length ? b : a));
      const detail = `${agent}: ${best.skills.length} of ${SKILLS.length} skills in ${best.dir} (${best.scope})`;
      const missing = SKILLS.filter(skill => !best.skills.includes(skill));
      checks.push(missing.length === 0
        ? { id, status: 'ok', detail }
        : { id, status: 'partial', detail: `${detail}; missing: ${missing.join(', ')}`, fix: 'pnpm dlx skills add rafa-ochoa/r8stack -g -a codex -a claude-code -y' });
    }
  }

  if (!options.playwrightAvailable) {
    checks.push({ id: 'playwright', status: 'optional', detail: 'Playwright not found: only needed for frontend, visual, fidelity and demo checks', fix: 'in your project: pnpm add -D playwright && pnpm exec playwright install chromium' });
  } else if (typeof options.browserLaunch === 'string') {
    checks.push({ id: 'playwright', status: 'partial', detail: `Playwright found, but Chromium did not start: ${options.browserLaunch.split('\n')[0]}`, fix: 'pnpm exec playwright install chromium' });
  } else {
    checks.push({ id: 'playwright', status: 'ok', detail: options.browserLaunch === null ? 'Playwright found and Chromium started: frontend, visual, fidelity and demo checks can run' : 'Playwright found (Chromium start not tried)' });
  }

  return { checks, ready: checks.every(check => check.status !== 'missing') };
}
