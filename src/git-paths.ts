// Paths as git stores them. In its text output git quotes and escapes unusual
// characters in a path (a tab, a newline, a quote, a backslash, and non-ASCII
// unless core.quotePath is off), so a path read from that text no longer
// matches a glob or a file. With -z git prints every path raw, separated by NUL.

import { spawnSync } from 'node:child_process';

// Runs `git <subcommand> -z <rest>` and returns the NUL-separated fields.
export function gitFields(cwd: string, args: string[]): { ok: boolean; fields: string[]; stderr: string } {
  const [subcommand, ...rest] = args;
  const result = spawnSync('git', ['-c', 'core.quotePath=false', subcommand, '-z', ...rest], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const fields = (result.stdout ?? '').split('\0');
  if (fields.at(-1) === '') fields.pop();
  return { ok: result.status === 0, fields, stderr: (result.stderr ?? '').trim() };
}

// A pathspec that matches exactly this path: no glob or magic in the name is interpreted.
export const literalPath = (path: string): string => `:(literal)${path}`;
