import { isAbsolute, relative, resolve } from 'node:path';

// Config ids and screen names become file names (screenshots, traces, videos).
// They must stay one plain name: letters, digits, dot, dash and underscore,
// starting with a letter or digit, so "../x", "a/b" or ".hidden" cannot leave
// or hide in the output folder.
export const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
export const isSafeName = (value: unknown): value is string => typeof value === 'string' && SAFE_NAME.test(value);
export const SAFE_NAME_RULE = 'must be a plain name (letters, digits, dot, dash or underscore, starting with a letter or digit)';

// The path of an artifact inside dir; throws if name would resolve outside it.
export function artifactPath(dir: string, name: string): string {
  const root = resolve(dir);
  const target = resolve(root, name);
  const inside = relative(root, target);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) throw new Error(`artifact ${name} would be written outside ${root}`);
  return target;
}
