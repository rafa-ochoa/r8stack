// Fixture pilot for enforceable-guardrails (PER-255): directory/import
// boundaries, React effect timers without cleanup, and a deprecated-pattern
// baseline that blocks new violations and cannot grow silently.
// It is a measured experiment, not a general linter.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);
const allowPattern = /guardrail-allow\s+([a-z0-9-]+)(?::\s*(.*))?$/;

export async function checkProject(root, config) {
  const files = await listSourceFiles(root);
  const violations = [];
  for (const file of files) {
    const source = await readFile(join(root, file), 'utf8');
    violations.push(...checkSource(file, source, config));
  }
  return violations.sort(compareViolations);
}

export function checkSource(file, source, config) {
  const found = [];
  const code = stripComments(source);
  const lines = source.split('\n');

  for (const boundary of config.boundaries ?? []) {
    if (!file.startsWith(boundary.from)) continue;
    for (const { specifier, line } of importsOf(code)) {
      const target = resolveImport(file, specifier);
      if (target !== null && boundary.forbid.some(prefix => target.startsWith(prefix))) {
        found.push({
          rule: boundary.id,
          file,
          line,
          message: `${file} imports ${target}; ${boundary.message}`
        });
      }
    }
  }

  for (const { line, body } of effectsOf(code)) {
    const startsTimer = /\bset(Timeout|Interval)\s*\(/.test(body);
    const clearsTimer = /\breturn\b[\s\S]*\bclear(Timeout|Interval)\s*\(/.test(body);
    if (startsTimer && !clearsTimer) {
      found.push({
        rule: 'effect-timer-cleanup',
        file,
        line,
        message: 'useEffect starts a timer without returning a cleanup that clears it; return () => clearTimeout(id) or clearInterval(id).'
      });
    }
  }

  for (const deprecated of config.deprecated ?? []) {
    const pattern = new RegExp(deprecated.pattern);
    code.split('\n').forEach((text, index) => {
      if (pattern.test(text)) {
        found.push({
          rule: deprecated.id,
          file,
          line: index + 1,
          message: `${deprecated.message} Use ${deprecated.canonical} instead.`
        });
      }
    });
  }

  // Scoped exceptions: an allow comment on the same or previous line, with a reason.
  const result = [];
  lines.forEach((text, index) => {
    const match = allowPattern.exec(text);
    if (match && !(match[2] ?? '').trim()) {
      result.push({
        rule: 'exception-without-reason',
        file,
        line: index + 1,
        message: `guardrail-allow ${match[1]} needs a reason after a colon.`
      });
    }
  });
  for (const violation of found) {
    if (!isAllowed(lines, violation)) result.push(violation);
  }
  return result;
}

function isAllowed(lines, violation) {
  for (const index of [violation.line - 1, violation.line - 2]) {
    const match = allowPattern.exec(lines[index] ?? '');
    if (match && match[1] === violation.rule && (match[2] ?? '').trim()) return true;
  }
  return false;
}

export function baselineCounts(violations) {
  const counts = {};
  for (const { rule, file } of violations) {
    const key = `${rule}|${file}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

export function compareWithBaseline(violations, baseline, baselineRules) {
  const current = baselineCounts(violations.filter(v => baselineRules.includes(v.rule)));
  const allowed = baseline?.entries ?? {};
  const added = [];
  const removed = [];
  for (const [key, count] of Object.entries(current)) {
    if (count > (allowed[key] ?? 0)) added.push({ key, baseline: allowed[key] ?? 0, current: count });
  }
  for (const [key, count] of Object.entries(allowed)) {
    if ((current[key] ?? 0) < count) removed.push({ key, baseline: count, current: current[key] ?? 0 });
  }
  const blocking = violations.filter(v => !baselineRules.includes(v.rule));
  return { ok: added.length === 0 && blocking.length === 0, added, removed, blocking };
}

// A baseline may shrink freely. It grows only with an explicit reason, which is
// recorded in the file so the growth shows up in review.
export function updateBaseline(previous, violations, baselineRules, { allowGrowth } = {}) {
  const next = baselineCounts(violations.filter(v => baselineRules.includes(v.rule)));
  const before = previous?.entries ?? {};
  const grew = Object.entries(next).filter(([key, count]) => count > (before[key] ?? 0));
  if (grew.length > 0 && !(typeof allowGrowth === 'string' && allowGrowth.trim())) {
    throw new Error(`Baseline would grow for ${grew.map(([key]) => key).join(', ')}; fix the code or pass --allow-growth "<reason>".`);
  }
  const growth = [...(previous?.growth ?? [])];
  if (grew.length > 0) growth.push({ reason: allowGrowth.trim(), keys: grew.map(([key]) => key) });
  return { version: 1, entries: next, growth };
}

function importsOf(code) {
  const imports = [];
  const pattern = /(?:\bimport\s+(?:[^'"`;]*?\s+from\s+)?|\bexport\s+[^'"`;]*?\s+from\s+|\brequire\s*\(\s*|\bimport\s*\(\s*)['"]([^'"]+)['"]/g;
  for (const match of code.matchAll(pattern)) {
    imports.push({ specifier: match[1], line: code.slice(0, match.index).split('\n').length });
  }
  return imports;
}

function resolveImport(file, specifier) {
  if (specifier.startsWith('.')) return posix.normalize(posix.join(posix.dirname(file), specifier));
  if (specifier.startsWith('@/')) return posix.normalize(`src/${specifier.slice(2)}`);
  return null;
}

function effectsOf(code) {
  const effects = [];
  for (const match of code.matchAll(/\buseEffect\s*\(/g)) {
    const open = code.indexOf('{', match.index);
    if (open === -1) continue;
    let depth = 0;
    let end = open;
    for (; end < code.length; end += 1) {
      if (code[end] === '{') depth += 1;
      if (code[end] === '}') depth -= 1;
      if (depth === 0) break;
    }
    effects.push({ line: code.slice(0, match.index).split('\n').length, body: code.slice(open, end + 1) });
  }
  return effects;
}

// Removes comments but keeps line breaks so line numbers stay accurate.
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`])\/\/.*$/gm, (_, prefix) => prefix);
}

async function listSourceFiles(root, directory = root) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listSourceFiles(root, path));
    else if (sourceExtensions.has(entry.name.slice(entry.name.lastIndexOf('.')))) {
      files.push(relative(root, path).split(sep).join('/'));
    }
  }
  return files.sort();
}

function compareViolations(a, b) {
  return a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [root, ...flags] = process.argv.slice(2);
  if (root === undefined) {
    console.error('Usage: node scripts/guardrail-pilot.mjs <project-root> [--update-baseline] [--allow-growth "<reason>"]');
    process.exitCode = 1;
  } else {
    try {
      const config = JSON.parse(await readFile(join(root, 'guardrails.json'), 'utf8'));
      const baselinePath = join(root, config.baseline ?? 'guardrail-baseline.json');
      const baseline = JSON.parse(await readFile(baselinePath, 'utf8').catch(() => '{"version":1,"entries":{}}'));
      const baselineRules = (config.deprecated ?? []).map(rule => rule.id);
      const violations = await checkProject(root, config);
      if (flags.includes('--update-baseline')) {
        const growthIndex = flags.indexOf('--allow-growth');
        const allowGrowth = growthIndex === -1 ? undefined : flags[growthIndex + 1];
        const next = updateBaseline(baseline, violations, baselineRules, { allowGrowth });
        await writeFile(baselinePath, `${JSON.stringify(next, null, 2)}\n`);
        console.log(`Baseline updated: ${Object.keys(next.entries).length} entries`);
      } else {
        const result = compareWithBaseline(violations, baseline, baselineRules);
        for (const v of result.blocking) console.error(`${v.file}:${v.line} [${v.rule}] ${v.message}`);
        for (const a of result.added) console.error(`[baseline] ${a.key}: ${a.baseline} -> ${a.current} (new violation)`);
        for (const r of result.removed) console.log(`[baseline] ${r.key}: ${r.baseline} -> ${r.current} (fixed; run --update-baseline to lock in)`);
        console.log(result.ok ? 'Guardrail pilot: no new violations' : 'Guardrail pilot: new violations');
        if (!result.ok) process.exitCode = 1;
      }
    } catch (error) {
      console.error(`Guardrail pilot failed: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
