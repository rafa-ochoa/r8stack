// Least-privilege policy for the opt-in executor (PER-324). Every request a
// worker makes (run a command, write a file, reach a host, read an
// environment variable, take a guarded action) is checked against an
// explicit policy, and anything not allowed is denied: missing policy,
// unknown request kinds and ambiguous input all fail closed. Deny rules win
// over allow rules. Writes are confined to a disposable git worktree and can
// never touch the verification policy (protected paths). It is a library a
// runner must call: no shipped command calls decide() yet, and it is not an
// OS sandbox.

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import type { GuardedAction } from './delivery-executor.ts';
import { globToRegExp } from './review-triggers.ts';

export interface AutonomyPolicy {
  allow_commands: string[][];     // argv prefixes, e.g. ["pnpm", "test"]
  deny_commands?: string[][];     // always wins
  write_root: string;             // disposable worktree the worker may write in
  protected_paths: string[];      // verification policy: never writable by a worker
  allow_hosts?: string[];         // network egress; empty means none
  granted_actions?: GuardedAction[];
}

export type AutonomyRequest =
  | { kind: 'command'; argv: string[] }
  | { kind: 'write'; path: string }
  | { kind: 'network'; host: string }
  | { kind: 'env'; name: string }
  | { kind: 'action'; action: string };

export interface PolicyDecision { allowed: boolean; reason: string }

const DEFAULT_DENY: string[][] = [['git', 'push'], ['git', 'merge'], ['git', 'commit'], ['git', 'tag'], ['git', 'send-pack'], ['gh'], ['npm', 'publish'], ['pnpm', 'publish'], ['rm', '-rf'], ['sudo'], ['curl'], ['wget'], ['ssh'], ['scp'], ['rsync'], ['vercel'], ['netlify'], ['npx'], ['pnpx'], ['bunx'], ['env'], ['xargs'], ['nohup'], ['nice'], ['timeout'], ['time'], ['command'], ['exec'], ['eval']];
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'cmd', 'cmd.exe', 'powershell', 'pwsh']);
const SECRET_NAME = /(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIAL|SESSION|COOKIE|(^|_)PAT($|_)|(^|_)AUTH($|_)|_DSN$|(^|_)(DATABASE|DB|POSTGRES|PG|MYSQL|REDIS|MONGO|MONGODB|AMQP|RABBITMQ|KAFKA)_UR[LI]$)/i;

// Package managers: publishing or deploying is denied wherever it appears
// (`pnpm -r publish`, `pnpm --filter x publish`), and so is running a
// downloaded or arbitrary binary through them (`pnpm dlx vercel deploy`).
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const PACKAGE_MANAGER_DENY = new Set(['publish', 'deploy', 'dlx', 'exec', 'x', 'create', 'unpublish', 'dist-tag']);
// Interpreters evaluating inline code can run anything (`node -e "…git push…"`).
const INTERPRETERS = new Set(['node', 'nodejs', 'deno', 'bun', 'python', 'python3', 'ruby', 'perl', 'php', 'osascript', 'tsx', 'ts-node']);
const INLINE_CODE_FLAGS = new Set(['-e', '-c', '-p', '-r', '--eval', '--print', '--require', '--import', '--loader', '--experimental-loader', 'eval']);
// git options that come before the subcommand and take a separate value.
const GIT_GLOBAL_WITH_VALUE = new Set(['-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--list-cmds', '--attr-source']);

const startsWith = (argv: string[], prefix: string[]) => prefix.length > 0 && prefix.length <= argv.length && prefix.every((part, index) => argv[index] === part);

// Normalize argv so deny rules see the real subcommand: `git -C . push` is
// `git push`. Returns a reason instead when the command cannot be judged
// safely (a git `-c` config override can redefine any subcommand).
function normalizeCommand(argv: string[]): { argv: string[] } | { reason: string } {
  const program = (argv[0].split(/[\\/]/).at(-1) ?? argv[0]).toLowerCase().replace(/\.(exe|cmd)$/, '');
  const rest = argv.slice(1);
  if (program === 'git') {
    let index = 0;
    while (index < rest.length && rest[index].startsWith('-')) {
      const option = rest[index];
      if (option === '-c' || option.startsWith('-c') || option === '--config-env' || option.startsWith('--config-env=')) return { reason: 'denied: git -c/--config-env can redefine any subcommand' };
      index += GIT_GLOBAL_WITH_VALUE.has(option) ? 2 : 1;
    }
    return { argv: ['git', ...rest.slice(index)] };
  }
  if (PACKAGE_MANAGERS.has(program)) {
    const beforeSeparator = rest.indexOf('--') === -1 ? rest : rest.slice(0, rest.indexOf('--'));
    const hit = beforeSeparator.find(part => PACKAGE_MANAGER_DENY.has(part));
    if (hit !== undefined) return { reason: `denied: ${program} ${hit} can publish, deploy or run an arbitrary binary` };
  }
  if (INTERPRETERS.has(program)) {
    // Only options before the script count: `node script.mjs -c x` passes -c to the script.
    const firstPositional = rest.findIndex(part => !part.startsWith('-'));
    const options = firstPositional === -1 ? rest : rest.slice(0, firstPositional);
    const hit = options.find(part => INLINE_CODE_FLAGS.has(part.split('=')[0]) || /^-[a-z]{0,3}[ecpr]$/i.test(part))
      ?? (firstPositional !== -1 && rest[firstPositional] === 'eval' ? 'eval' : undefined);
    if (hit !== undefined) return { reason: `denied: ${program} ${hit} evaluates inline code` };
  }
  return { argv: [program, ...rest] };
}

// Resolve symlinks for the longest existing prefix of `path`, so a link
// inside the worktree that points at a protected file is judged by its target.
function realPath(path: string): string {
  let current = path;
  const tail: string[] = [];
  for (;;) {
    try { return join(realpathSync(current), ...tail.reverse()); } catch { /* not there yet */ }
    const parent = dirname(current);
    if (parent === current) return path;
    tail.push(basename(current));
    current = parent;
  }
}

export function validatePolicy(policy: unknown): string[] {
  const value = policy as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['no autonomy policy: everything is denied'];
  const violations: string[] = [];
  const argvList = (list: unknown) => Array.isArray(list) && list.every(item => Array.isArray(item) && item.length > 0 && item.every(part => typeof part === 'string' && part !== ''));
  if (!argvList(value.allow_commands)) violations.push('allow_commands must list argv prefixes');
  if (value.deny_commands !== undefined && !argvList(value.deny_commands)) violations.push('deny_commands must list argv prefixes');
  if (typeof value.write_root !== 'string' || value.write_root === '') violations.push('write_root is required');
  if (!Array.isArray(value.protected_paths) || value.protected_paths.length === 0) violations.push('protected_paths must name the verification policy files');
  if (Array.isArray(value.allow_commands) && value.allow_commands.some((prefix: string[]) => SHELLS.has(prefix?.[0]))) violations.push('a shell cannot be allowlisted: it would allow anything');
  return violations;
}

// True when `path` is a linked git worktree (disposable), not the main checkout.
export function isDisposableWorktree(path: string): boolean {
  const gitDir = spawnSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: path, encoding: 'utf8' });
  const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: path, encoding: 'utf8' });
  return gitDir.status === 0 && common.status === 0 && gitDir.stdout.trim() !== common.stdout.trim();
}

export function decide(request: AutonomyRequest, policy: AutonomyPolicy | null | undefined): PolicyDecision {
  if (policy === null || policy === undefined || validatePolicy(policy).length > 0) return { allowed: false, reason: `denied: ${policy ? validatePolicy(policy).join('; ') : 'no autonomy policy'}` };
  switch (request?.kind) {
    case 'command': {
      const argv = request.argv;
      if (!Array.isArray(argv) || argv.length === 0 || !argv.every(part => typeof part === 'string')) return { allowed: false, reason: 'denied: a command must be a non-empty argv array' };
      const program = (argv[0].split(/[\\/]/).at(-1) ?? argv[0]).toLowerCase();
      if (SHELLS.has(program)) return { allowed: false, reason: `denied: ${program} would run arbitrary commands` };
      const normalizedResult = normalizeCommand(argv);
      if ('reason' in normalizedResult) return { allowed: false, reason: normalizedResult.reason };
      const normalized = normalizedResult.argv;
      const deny = [...DEFAULT_DENY, ...(policy.deny_commands ?? [])].find(prefix => startsWith(normalized, prefix));
      if (deny !== undefined) return { allowed: false, reason: `denied by rule: ${deny.join(' ')}` };
      if (argv.some(part => /[;&|`$<>]/.test(part) && part.includes(' '))) return { allowed: false, reason: 'denied: shell syntax inside an argument' };
      const allow = policy.allow_commands.find(prefix => startsWith(normalized, prefix));
      return allow === undefined ? { allowed: false, reason: `denied: ${argv.slice(0, 2).join(' ')} is not on the allowlist` } : { allowed: true, reason: `allowed by ${allow.join(' ')}` };
    }
    case 'write': {
      const root = realPath(resolve(policy.write_root));
      const target = realPath(isAbsolute(request.path) ? normalize(request.path) : resolve(resolve(policy.write_root), request.path));
      const inside = relative(root, target);
      if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) return { allowed: false, reason: `denied: ${request.path} is outside the worktree` };
      const path = inside.split('\\').join('/');
      // Case-insensitive: on macOS and Windows R8STACK.verify.json is the same file.
      const folded = path.toLowerCase();
      if (folded === '.git' || folded.startsWith('.git/')) return { allowed: false, reason: 'denied: git internals' };
      const hit = policy.protected_paths.find(glob => globToRegExp(glob.toLowerCase()).test(folded));
      if (hit !== undefined) return { allowed: false, reason: `denied: ${path} is verification policy (${hit}); a person changes it` };
      return { allowed: true, reason: 'inside the worktree' };
    }
    case 'network': {
      const host = String(request.host ?? '').toLowerCase();
      return (policy.allow_hosts ?? []).map(item => item.toLowerCase()).includes(host) ? { allowed: true, reason: `allowed host ${host}` } : { allowed: false, reason: `denied: no egress to ${host || 'an unnamed host'}` };
    }
    case 'env':
      return SECRET_NAME.test(String(request.name)) ? { allowed: false, reason: `denied: ${request.name} looks like a secret` } : { allowed: true, reason: 'not a secret name' };
    case 'action':
      return (policy.granted_actions ?? []).includes(request.action as GuardedAction) ? { allowed: true, reason: `the owner granted ${request.action}` } : { allowed: false, reason: `denied: ${request.action} needs the owner's explicit approval` };
    default:
      return { allowed: false, reason: 'denied: unknown request kind' };
  }
}

// Environment for a worker: only non-secret variables pass through.
export function workerEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !SECRET_NAME.test(name)));
}
