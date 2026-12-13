// Advisory audit of agent instructions (format r8stack-context-audit/v1).
// Reads CLAUDE.md, AGENTS.md, their imports, nested instruction files and the
// skill instructions of a repository, and reports what each costs in context,
// where it is loaded, and four kinds of findings with the exact location and
// the reason: stale references, duplication, contradictions and boilerplate an
// agent can discover on its own. Statements that carry a mandatory safety or
// architecture constraint are marked protected: they are never proposed for
// removal, only for consolidation with the owner's approval. The audit reads
// files; it never edits, moves or deletes an instruction.

import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, posix, relative, sep } from 'node:path';

export const CONTEXT_AUDIT_FORMAT = 'r8stack-context-audit/v1';

export type Load = 'always' | 'directory' | 'skill-metadata' | 'on-demand' | 'private';
export interface InstructionFile { path: string; load: Load; bytes: number; approx_tokens: number; imported_by?: string }
export type FindingKind = 'stale-reference' | 'duplicate' | 'contradiction' | 'boilerplate';
export interface Location { file: string; line: number }
export interface Finding {
  kind: FindingKind;
  file: string;
  line: number;
  text: string;
  rationale: string;
  recommendation: string;
  bytes: number;
  load: Load;
  protected: boolean;
  confidence: 'certain' | 'likely' | 'possible';
  related: Location[];
}
export interface ContextAudit {
  format: typeof CONTEXT_AUDIT_FORMAT;
  advisory: true;
  files: InstructionFile[];
  totals: { always_bytes: number; always_tokens: number; on_demand_bytes: number; on_demand_tokens: number; private_files: number };
  findings: Finding[];
  // Only unprotected duplicate and boilerplate statements count: the bytes a
  // person could remove after review, and what that saves in every session.
  removable: { bytes: number; approx_tokens: number; always_loaded_bytes: number };
}

export interface Statement { file: string; line: number; text: string; normalized: string; words: string[]; heading: string; load: Load; protected: boolean }

const ignored = new Set(['.git', 'node_modules', 'dist', 'fixtures', '.r8stack', 'coverage']);
const tokens = (bytes: number) => Math.ceil(bytes / 4);

// A statement is mandatory when it states an obligation about something that
// can do harm if an agent drops it, or sits under a heading that says so.
const obligation = /\b(?:must|never|always|do not|don't|only|required?|forbidden|not allowed)\b/i;
const harm = /\b(?:secrets?|credentials?|tokens?|passwords?|api keys?|deploy\w*|production|prod|merge\w*|push\w*|publish\w*|approv\w*|private|personal data|pii|delet\w*|force|security|auth\w*|migrations?|payments?|billing|licen[cs]e|privacy|consent|rollback|destructive)\b/i;
const protectedHeading = /\b(?:invariants?|safety|security|guardrails?|non-negotiable|hard rules?|never|must)\b/i;
export const isProtected = (text: string, heading = '') => protectedHeading.test(heading) || (obligation.test(text) && harm.test(text));

const stop = new Set('a an the and or of to in on for with is are be it this that as by at from your you we our use when not no do does any all each before after than then into only can will should must never always'.split(' '));
export const normalize = (text: string) => text.toLowerCase().replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_>#|]/g, ' ').replace(/[^\p{L}\p{N}\s./@-]/gu, ' ').replace(/\s+/g, ' ').trim();
const contentWords = (normalized: string) => normalized.split(' ').filter(word => word.length > 2 && !stop.has(word));

// Splits Markdown into statements: list items and paragraphs, outside code
// fences, with the line they start on and the heading they sit under.
export function statements(markdown: string, file: string, load: Load): Statement[] {
  const result: Statement[] = [];
  const lines = markdown.split('\n');
  let inFence = false;
  let inFrontMatter = lines[0] === '---';
  let heading = '';
  let buffer: string[] = [];
  let start = 0;
  const flush = () => {
    const text = buffer.join(' ').trim();
    if (text !== '') {
      const normalized = normalize(text);
      result.push({ file, line: start + 1, text, normalized, words: contentWords(normalized), heading, load, protected: isProtected(text, heading) });
    }
    buffer = [];
  };
  lines.forEach((line, index) => {
    if (inFrontMatter) { if (index > 0 && line === '---') inFrontMatter = false; return; }
    if (/^\s*```/.test(line)) { flush(); inFence = !inFence; return; }
    if (inFence) return;
    const title = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (title) { flush(); heading = title[2]; return; }
    if (line.trim() === '' || /^\s*\|?\s*-{3,}/.test(line)) { flush(); return; }
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) { flush(); start = index; buffer.push(line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')); return; }
    if (buffer.length === 0) start = index;
    buffer.push(line.trim());
  });
  flush();
  return result;
}

async function walk(root: string, directory = root): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (ignored.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await walk(root, path));
    else found.push(relative(root, path).split(sep).join('/'));
  }
  return found;
}

// Which files an agent loads, and when. Root CLAUDE.md, AGENTS.md and
// .claude/CLAUDE.md (and what they import with @path) load in every session;
// the same names deeper in the tree load when the agent works there; a skill's
// front matter is listed in every session and its body loads when used.
export async function discoverInstructions(root: string): Promise<Array<InstructionFile & { text: string }>> {
  const all = await walk(root);
  const files: Array<InstructionFile & { text: string }> = [];
  const add = async (path: string, load: Load, importedBy?: string) => {
    if (files.some(file => file.path === path)) return;
    const text = await readFile(join(root, path), 'utf8');
    const bytes = Buffer.byteLength(text);
    files.push({ path, load, bytes, approx_tokens: tokens(bytes), text, ...(importedBy ? { imported_by: importedBy } : {}) });
    if (load === 'always' || load === 'directory') {
      for (const match of text.matchAll(/(?:^|\s)@((?:\.{0,2}\/)?[\w./-]+\.(?:md|txt))\b/g)) {
        const target = posix.normalize(posix.join(posix.dirname(path), match[1]));
        if (existsSync(join(root, target)) && !target.startsWith('..')) await add(target, load, path);
      }
    }
  };
  for (const name of ['CLAUDE.md', '.claude/CLAUDE.md', 'AGENTS.md']) if (all.includes(name)) await add(name, 'always');
  if (all.includes('CLAUDE.local.md')) {
    const bytes = Buffer.byteLength(await readFile(join(root, 'CLAUDE.local.md')));
    files.push({ path: 'CLAUDE.local.md', load: 'private', bytes, approx_tokens: tokens(bytes), text: '' });
  }
  for (const path of all.filter(item => /(^|\/)(?:CLAUDE|AGENTS)\.md$/.test(item) && item.includes('/') && item !== '.claude/CLAUDE.md').sort()) await add(path, 'directory');
  for (const path of all.filter(item => /(?:^|\/)skills\/[^/]+\/SKILL\.md$/.test(item)).sort()) {
    const text = await readFile(join(root, path), 'utf8');
    const front = /^---\n[\s\S]*?\n---\n?/.exec(text)?.[0] ?? '';
    const frontBytes = Buffer.byteLength(front);
    const bodyBytes = Buffer.byteLength(text) - frontBytes;
    files.push({ path: `${path}#front-matter`, load: 'skill-metadata', bytes: frontBytes, approx_tokens: tokens(frontBytes), text: '' });
    files.push({ path, load: 'on-demand', bytes: bodyBytes, approx_tokens: tokens(bodyBytes), text });
  }
  return files;
}

interface RepoFacts { scripts: Set<string>; packageManager: string | null; dependencies: Set<string>; typescript: boolean }
async function repoFacts(root: string): Promise<RepoFacts> {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8').catch(() => '{}')) as Record<string, any>;
  const lock = existsSync(join(root, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(root, 'yarn.lock')) ? 'yarn' : existsSync(join(root, 'package-lock.json')) ? 'npm' : null;
  const packageManager = typeof pkg.packageManager === 'string' ? pkg.packageManager.split('@')[0] : lock;
  const dependencies = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
  return { scripts: new Set(Object.keys(pkg.scripts ?? {})), packageManager, dependencies, typescript: existsSync(join(root, 'tsconfig.json')) || dependencies.has('typescript') };
}

const builtins: Record<string, Set<string>> = {
  pnpm: new Set('add install i remove rm update up exec dlx create init run test start publish pack link unlink list ls outdated why audit store env setup licenses patch deploy fetch import rebuild prune config approve-builds'.split(' ')),
  npm: new Set('install i ci add uninstall update run test start exec init publish pack link ls outdated audit why config cache'.split(' ')),
  yarn: new Set('add install remove upgrade run test start exec dlx init publish pack link why info config workspace workspaces'.split(' '))
};

function staleReferences(file: InstructionFile & { text: string }, root: string, facts: RepoFacts, statementAt: (line: number) => Statement | undefined): Finding[] {
  const findings: Finding[] = [];
  const isSkill = file.load === 'on-demand';
  const base = posix.dirname(file.path);
  let inFence = false;
  file.text.split('\n').forEach((line, index) => {
    if (/^\s*```/.test(line)) { inFence = !inFence; return; }
    const statement = statementAt(index + 1);
    const report = (reference: string, rationale: string, recommendation: string) => findings.push({ kind: 'stale-reference', file: file.path, line: index + 1, text: reference, rationale, recommendation, bytes: Buffer.byteLength(line), load: file.load, protected: statement?.protected ?? false, confidence: 'certain', related: [] });
    const candidates = [...line.matchAll(/`([^`\s]+)`/g)].map(match => match[1]).concat([...line.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)].map(match => match[1]));
    if (!inFence) for (const raw of candidates) {
      const reference = raw.replace(/[),.;:]+$/, '').replace(/:\d+(?:-\d+)?$/, '');
      if (/^[a-z][a-z0-9+.-]*:/i.test(reference) || /[*?<>{}$]/.test(reference) || reference.startsWith('-') || reference.startsWith('~')) continue;
      if (!/^(?:\.{1,2}\/)?[\w.@-]+(?:\/[\w.@-]+)+\/?$/.test(reference) && !/^(?:\.{1,2}\/)?[\w-]+\.(?:md|json|ya?ml|ts|tsx|js|mjs|cjs|sh|toml)$/.test(reference)) continue;
      const fromFile = posix.normalize(posix.join(base, reference));
      const fromRoot = posix.normalize(reference.replace(/^\.\//, ''));
      // Skills travel to other repositories: only their own files are checked.
      const exists = isSkill ? existsSync(join(root, fromFile)) || !reference.startsWith('references/') && !reference.startsWith('./') && !reference.startsWith('../') : existsSync(join(root, fromFile)) || existsSync(join(root, fromRoot));
      if (!exists) report(reference, `${reference} does not exist in this repository, so an agent following it wastes a turn or guesses.`, 'Point it to the current path, or remove the reference after the owner confirms.');
    }
    if (isSkill) return;
    // Commands only count in code: inline code or a fenced block.
    const code = inFence ? line : [...line.matchAll(/`([^`]+)`/g)].map(match => match[1]).join('\n');
    for (const match of code.matchAll(/(?:^|[\s;&|(])(pnpm|npm|yarn)\s+(?:run\s+)?([a-z][\w:-]*)/gm)) {
      const [, manager, script] = match;
      if (builtins[manager]?.has(script) && !(script === 'test' || script === 'start') || facts.scripts.has(script)) continue;
      if (facts.scripts.size === 0) continue;
      report(`${manager} ${script}`, `package.json has no "${script}" script (it has: ${[...facts.scripts].sort().join(', ')}).`, 'Use an existing script, or add the script first.');
    }
  });
  return findings;
}

const jaccard = (a: string[], b: string[]) => {
  if (a.length === 0 || b.length === 0) return 0;
  const left = new Set(a); const right = new Set(b);
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
};

const positive = /\b(?:always|must|do|use|prefer|run)\b/i;
const negative = /\b(?:never|must not|do not|don't|avoid|no)\b/i;

const costRank: Record<Load, number> = { always: 0, 'skill-metadata': 1, directory: 2, 'on-demand': 3, private: 4 };

function duplicates(all: Statement[]): Finding[] {
  const findings: Finding[] = [];
  const candidates = all.filter(item => item.normalized.length >= 40 && item.words.length >= 6);
  const reported = new Set<Statement>();
  for (let i = 0; i < candidates.length; i += 1) {
    for (let j = i + 1; j < candidates.length; j += 1) {
      const a = candidates[i]; const b = candidates[j];
      if (reported.has(a) && reported.has(b)) continue;
      if (Math.abs(a.words.length - b.words.length) > Math.max(a.words.length, b.words.length) * 0.4) continue;
      if (negative.test(a.text) !== negative.test(b.text)) continue; // opposite obligations are a contradiction, not a copy
      const exact = a.normalized === b.normalized;
      const similarity = exact ? 1 : jaccard(a.words, b.words);
      if (similarity < 0.8) continue;
      // Report the copy that costs more context: the one loaded more often.
      const [costly, other] = costRank[a.load] <= costRank[b.load] ? [a, b] : [b, a];
      if (reported.has(costly)) continue;
      reported.add(costly);
      const keep = costly.protected || other.protected;
      findings.push({
        kind: 'duplicate', file: costly.file, line: costly.line, text: costly.text,
        rationale: `${exact ? 'Same statement' : `Nearly the same statement (${Math.round(similarity * 100)}% of its words)`} as ${other.file}:${other.line}${costly.load === 'always' && other.load !== 'always' ? '; this copy loads in every session, the other only when needed' : ''}.`,
        recommendation: keep ? 'Mandatory constraint: keep it. Consolidate into one place only with the owner\'s approval, and keep it where it is always available.' : `Keep one copy${costly.load === 'always' && other.load !== 'always' ? ` (${other.file} is loaded when needed)` : ''} after review.`,
        bytes: Buffer.byteLength(costly.text), load: costly.load, protected: keep, confidence: exact ? 'certain' : 'likely', related: [{ file: other.file, line: other.line }]
      });
    }
  }
  return findings;
}

const managers = ['pnpm', 'npm', 'yarn', 'bun'] as const;

function contradictions(all: Statement[], facts: RepoFacts): Finding[] {
  const findings: Finding[] = [];
  // The repository says which package manager it uses; an instruction that
  // tells the agent to use another one contradicts it.
  if (facts.packageManager !== null) {
    for (const item of all) {
      const code = [...item.text.matchAll(/`([^`]+)`/g)].map(match => match[1]).join('\n');
      const commands = managers.filter(manager => manager !== facts.packageManager && new RegExp(`(?:^|[\\s;&|(])${manager === 'npm' ? 'np[mx]' : manager}\\s+[a-z]`, 'im').test(code));
      if (commands.length === 0 || item.load === 'on-demand') continue;
      if (new RegExp(`\\b(?:never|not|don't|instead of)\\b[^.]*\\b${commands[0]}\\b`, 'i').test(item.text)) continue;
      findings.push({ kind: 'contradiction', file: item.file, line: item.line, text: item.text, rationale: `Tells the agent to run ${commands.join(', ')}, but the repository uses ${facts.packageManager} (package.json packageManager or lockfile).`, recommendation: `Rewrite the command with ${facts.packageManager}, after review.`, bytes: Buffer.byteLength(item.text), load: item.load, protected: item.protected, confidence: 'certain', related: [] });
    }
  }
  // Opposite obligations about the same subject in two places.
  const rules = all.filter(item => item.load !== 'on-demand' && item.words.length >= 3 && (positive.test(item.text) || negative.test(item.text)));
  for (let i = 0; i < rules.length; i += 1) {
    for (let j = i + 1; j < rules.length; j += 1) {
      const a = rules[i]; const b = rules[j];
      const aNegative = negative.test(a.text); const bNegative = negative.test(b.text);
      if (aNegative === bNegative) continue;
      const strip = (words: string[]) => words.filter(word => !['avoid', 'prefer', 'use', 'run'].includes(word));
      if (jaccard(strip(a.words), strip(b.words)) < 0.6) continue;
      findings.push({ kind: 'contradiction', file: a.file, line: a.line, text: a.text, rationale: `Possibly the opposite of ${b.file}:${b.line} ("${b.text.slice(0, 120)}"). An agent given both has to pick one.`, recommendation: 'Ask the owner which one holds, and record it as a decision; do not pick one silently.', bytes: Buffer.byteLength(a.text), load: a.load, protected: a.protected || b.protected, confidence: 'possible', related: [{ file: b.file, line: b.line }] });
    }
  }
  return findings;
}

const genericAdvice = /^(?:please\s+)?(?:write|keep|make sure (?:to|that)|always|try to|be)\s+(?:the\s+)?(?:clean|readable|maintainable|concise|helpful|careful|well[- ]structured|good quality|high[- ]quality)\b|follow (?:the )?best practices|write (?:clean|good|readable) code|think step by step|you are an? (?:expert|senior|world-class)/i;
const stackWords: Record<string, (facts: RepoFacts) => boolean> = {
  typescript: facts => facts.typescript,
  react: facts => facts.dependencies.has('react'),
  'next.js': facts => facts.dependencies.has('next'),
  vite: facts => facts.dependencies.has('vite'),
  tailwind: facts => facts.dependencies.has('tailwindcss'),
  pnpm: facts => facts.packageManager === 'pnpm'
};

function boilerplate(file: InstructionFile & { text: string }, all: Statement[], facts: RepoFacts): Finding[] {
  const findings: Finding[] = [];
  if (file.load === 'on-demand') return findings;
  const push = (statement: Statement, rationale: string, confidence: Finding['confidence']) => findings.push({
    kind: 'boilerplate', file: statement.file, line: statement.line, text: statement.text, rationale,
    recommendation: statement.protected ? 'Mandatory constraint: keep it.' : 'Candidate to drop after review: the agent finds this itself.',
    bytes: Buffer.byteLength(statement.text), load: statement.load, protected: statement.protected, confidence, related: []
  });
  for (const statement of all.filter(item => item.file === file.path)) {
    if (statement.protected) continue;
    const text = statement.text;
    const script = /`(?:pnpm|npm|yarn)\s+(?:run\s+)?([\w:-]+)`/.exec(text);
    if (script && facts.scripts.has(script[1]) && text.length < 120 && !obligation.test(text)) { push(statement, `Restates the "${script[1]}" script from package.json, which the agent reads anyway.`, 'likely'); continue; }
    const stack = /\b(?:this|the) (?:project|repo(?:sitory)?|app|codebase) (?:uses|is (?:built|written) (?:with|in))\s+([^.]+)/i.exec(text);
    if (stack && text.length < 160) {
      const named = Object.keys(stackWords).filter(word => stack[1].toLowerCase().includes(word));
      if (named.length > 0 && named.every(word => stackWords[word](facts))) { push(statement, `States the stack (${named.join(', ')}), which package.json and the config files already show.`, 'likely'); continue; }
    }
    if (genericAdvice.test(text)) push(statement, 'Generic advice with no project-specific content; it costs tokens in every session and changes nothing an agent does.', 'possible');
  }
  // Directory trees drawn by hand go stale and the agent can list the folders.
  let inFence = false; let treeStart = -1; let treeBytes = 0;
  file.text.split('\n').forEach((line, index) => {
    if (/^\s*```/.test(line)) { inFence = !inFence; if (!inFence && treeStart >= 0) { findings.push({ kind: 'boilerplate', file: file.path, line: treeStart + 1, text: 'directory tree', rationale: 'A hand-drawn directory tree: the agent can list the folders, and the drawing goes stale.', recommendation: 'Candidate to drop after review, or keep only the folders whose purpose is not obvious.', bytes: treeBytes, load: file.load, protected: false, confidence: 'likely', related: [] }); treeStart = -1; treeBytes = 0; } return; }
    if (inFence && /[├└│]──|^\s*[|`]--/.test(line)) { if (treeStart < 0) treeStart = index; }
    if (inFence && treeStart >= 0) treeBytes += Buffer.byteLength(line) + 1;
  });
  return findings;
}

export async function auditContext(root: string): Promise<ContextAudit> {
  const files = await discoverInstructions(root);
  const facts = await repoFacts(root);
  const all = files.flatMap(file => file.text === '' ? [] : statements(file.text, file.path, file.load));
  const findings: Finding[] = [];
  for (const file of files.filter(item => item.text !== '')) {
    const own = all.filter(item => item.file === file.path);
    const statementAt = (line: number) => own.filter(item => item.line <= line).at(-1);
    findings.push(...staleReferences(file, root, facts, statementAt));
    findings.push(...boilerplate(file, all, facts));
  }
  findings.push(...duplicates(all), ...contradictions(all, facts));
  findings.sort((a, b) => costRank[a.load] - costRank[b.load] || a.file.localeCompare(b.file) || a.line - b.line || a.kind.localeCompare(b.kind));
  const sum = (items: InstructionFile[]) => items.reduce((total, item) => total + item.bytes, 0);
  const always = files.filter(file => file.load === 'always' || file.load === 'skill-metadata');
  const onDemand = files.filter(file => file.load === 'on-demand' || file.load === 'directory');
  const removable = findings.filter(item => !item.protected && (item.kind === 'duplicate' || item.kind === 'boilerplate'));
  const removableBytes = removable.reduce((total, item) => total + item.bytes, 0);
  return {
    format: CONTEXT_AUDIT_FORMAT,
    advisory: true,
    files: files.map(({ text: _text, ...file }) => file),
    totals: { always_bytes: sum(always), always_tokens: tokens(sum(always)), on_demand_bytes: sum(onDemand), on_demand_tokens: tokens(sum(onDemand)), private_files: files.filter(file => file.load === 'private').length },
    findings,
    removable: { bytes: removableBytes, approx_tokens: tokens(removableBytes), always_loaded_bytes: removable.filter(item => item.load === 'always').reduce((total, item) => total + item.bytes, 0) }
  };
}

export function renderAudit(audit: ContextAudit): string {
  const lines = [
    '# Agent instructions audit', '',
    'Advisory. Nothing was changed. Every proposal needs the owner\'s review; protected statements carry a mandatory constraint and are never proposed for removal.', '',
    `Loaded in every session: ${audit.totals.always_bytes} bytes (about ${audit.totals.always_tokens} tokens). Loaded when needed: ${audit.totals.on_demand_bytes} bytes (about ${audit.totals.on_demand_tokens} tokens).${audit.totals.private_files ? ` ${audit.totals.private_files} private file(s) counted by size only.` : ''}`,
    `Unprotected duplicates and boilerplate: ${audit.removable.bytes} bytes (about ${audit.removable.approx_tokens} tokens), ${audit.removable.always_loaded_bytes} of them loaded in every session.`, '',
    '## Files', '', '| File | Loaded | Bytes | About tokens |', '| --- | --- | --- | --- |',
    ...audit.files.map(file => `| ${file.path}${file.imported_by ? ` (imported by ${file.imported_by})` : ''} | ${file.load} | ${file.bytes} | ${file.approx_tokens} |`), ''
  ];
  for (const kind of ['contradiction', 'stale-reference', 'duplicate', 'boilerplate'] as const) {
    const items = audit.findings.filter(item => item.kind === kind);
    lines.push(`## ${{ contradiction: 'Contradictions', 'stale-reference': 'Stale references', duplicate: 'Duplication', boilerplate: 'Discoverable boilerplate' }[kind]} (${items.length})`, '');
    if (items.length === 0) lines.push('- None found', '');
    for (const item of items) lines.push(`- \`${item.file}:${item.line}\` (${item.load}, ${item.bytes} bytes, ${item.confidence}${item.protected ? ', protected' : ''}): ${item.text.length > 140 ? `${item.text.slice(0, 137)}...` : item.text}`, `  - Why: ${item.rationale}`, `  - Proposal: ${item.recommendation}`);
    if (items.length > 0) lines.push('');
  }
  return lines.join('\n');
}
