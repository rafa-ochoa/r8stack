// Architecture audit (format r8stack-architecture/v1).
// Reads the import graph of a TypeScript or JavaScript code base and reports
// three kinds of friction, each with concrete file and line references:
//   - coupling: import cycles and hub modules that many changes must touch,
//   - shallow fragmentation: tiny modules with one importer, whose interface
//     is nearly as large as their body,
//   - poor test seams: modules whose side effects (processes, clock, network,
//     environment) are hard-wired and that no test imports directly.
// Every card separates what was measured (findings) from what might help
// (hypotheses). A hypothesis stays "unvalidated" until a named test that
// exercises the proposed seam is shown passing. Nothing is refactored.

import { bar, chips, details, esc, footer, hero, page, pill, plural, rows, section, tiles, type Tone } from './report-kit.ts';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, extname, join, normalize, relative } from 'node:path';

export const ARCHITECTURE_FORMAT = 'r8stack-architecture/v1';

export interface ModuleInfo {
  path: string;
  lines: number;
  exports: number;
  imports: Array<{ target: string; line: number; typeOnly: boolean }>;
  effects: Array<{ kind: EffectKind; line: number; text: string }>;
  test: boolean;
}
export type EffectKind = 'process' | 'clock' | 'network' | 'environment' | 'filesystem-write';
export type Severity = 'high' | 'medium' | 'low';
export type FindingKind = 'cycle' | 'hub' | 'shallow' | 'test-seam';

export interface Reference { path: string; line: number; note: string }
export interface Hypothesis {
  proposal: string;
  alternatives: string[];
  expected: string;
  validation: { test: string; status: 'unvalidated' | 'validated' | 'refuted'; evidence?: string };
}
export interface Card {
  id: string;
  kind: FindingKind;
  severity: Severity;
  title: string;
  module: string;
  // Facts measured from the code. Each one has a file and line.
  findings: Reference[];
  rationale: string;
  hypothesis: Hypothesis;
  diagram: { before: Edge[]; after: Edge[] };
  priority: number;
}
export interface Edge { from: string; to: string; label?: string }
export interface AuditReport {
  format: typeof ARCHITECTURE_FORMAT;
  root: string;
  revision: string | null;
  modules: number;
  edges: number;
  cards: Card[];
  limits: string[];
}
export interface Validation { card: string; test: string; status: 'validated' | 'refuted'; evidence: string }
export interface AuditOptions { hubFanOut?: number; shallowLines?: number; validations?: Validation[]; revision?: string | null }

const sourceExtensions = new Set(['.ts', '.tsx', '.mts', '.js', '.mjs', '.jsx']);
const importPattern = /(?:^|[^\w.])(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g;
const effectPatterns: Array<[EffectKind, RegExp]> = [
  ['process', /\b(?:spawnSync|spawn|execFileSync|execFile|execSync|exec)\s*\(/],
  ['clock', /\bnew Date\(\s*\)|\bDate\.now\(\s*\)/],
  ['network', /\bfetch\s*\(|\bhttps?\.request\s*\(/],
  ['environment', /\bprocess\.env\b/],
  ['filesystem-write', /\b(?:writeFile|writeFileSync|appendFile|mkdir|rm|rename)\s*\(/]
];

export async function collectModules(root: string, directories: string[]): Promise<ModuleInfo[]> {
  const files: string[] = [];
  for (const directory of directories) files.push(...await walk(join(root, directory)));
  const modules: ModuleInfo[] = [];
  for (const file of files.sort()) {
    const text = await readFile(file, 'utf8');
    modules.push(parseModule(relative(root, file).split('\\').join('/'), text));
  }
  return modules;
}

export function parseModule(path: string, text: string): ModuleInfo {
  const lines = text.split('\n');
  const imports: ModuleInfo['imports'] = [];
  const effects: ModuleInfo['effects'] = [];
  let inBlockComment = false;
  lines.forEach((raw, index) => {
    let line = raw;
    if (inBlockComment) { const end = line.indexOf('*/'); if (end === -1) return; line = line.slice(end + 2); inBlockComment = false; }
    const start = line.indexOf('/*');
    if (start !== -1 && line.indexOf('*/', start) === -1) { inBlockComment = true; line = line.slice(0, start); }
    if (/^\s*\/\//.test(line)) return;
    importPattern.lastIndex = 0;
    for (let match = importPattern.exec(line); match !== null; match = importPattern.exec(line)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (specifier?.startsWith('.')) imports.push({ target: resolveSpecifier(path, specifier), line: index + 1, typeOnly: /^\s*(?:import|export)\s+type\b/.test(line) });
    }
    for (const [kind, pattern] of effectPatterns) {
      if (pattern.test(line) && !/^\s*import\b/.test(line)) effects.push({ kind, line: index + 1, text: line.trim().slice(0, 120) });
    }
  });
  const exportCount = (text.match(/^export\s+(?:async\s+)?(?:function|const|class|interface|type|let|enum)\b/gm) ?? []).length
    + (text.match(/^export\s*\{([^}]*)\}/gm) ?? []).reduce((sum, item) => sum + item.split(',').length, 0);
  return { path, lines: lines.length, exports: exportCount, imports, effects, test: /(^|\/)test\/|\.test\.[mc]?[jt]sx?$/.test(path) };
}

function resolveSpecifier(from: string, specifier: string): string {
  const joined = normalize(join(dirname(from), specifier)).split('\\').join('/');
  return joined;
}

async function walk(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'fixtures' || entry.name.startsWith('.')) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path));
    else if (sourceExtensions.has(extname(entry.name)) && !entry.name.endsWith('.d.ts')) files.push(path);
  }
  return files;
}

export function auditModules(modules: ModuleInfo[], root: string, options: AuditOptions = {}): AuditReport {
  const hubFanOut = options.hubFanOut ?? 15;
  const shallowLines = options.shallowLines ?? 40;
  const byPath = new Map(modules.map(item => [item.path, item]));
  const resolve = (target: string) => byPath.has(target) ? target : [...sourceExtensions].map(ext => target.replace(/\.[mc]?[jt]sx?$/, '') + ext).find(candidate => byPath.has(candidate)) ?? null;
  type Link = { target: string; line: number; typeOnly: boolean };
  const graph = new Map<string, Link[]>();
  for (const item of modules) graph.set(item.path, item.imports.map(edge => ({ target: resolve(edge.target), line: edge.line, typeOnly: edge.typeOnly })).filter((edge): edge is Link => edge.target !== null));
  const runtimeGraph = new Map([...graph].map(([key, edges]) => [key, edges.filter(edge => !edge.typeOnly)]));
  const importers = new Map<string, Array<{ from: string; line: number }>>();
  for (const [from, edges] of graph) for (const edge of edges) importers.set(edge.target, [...(importers.get(edge.target) ?? []), { from, line: edge.line }]);
  const production = modules.filter(item => !item.test);
  const cards: Card[] = [];

  // Coupling: import cycles (strongly connected components larger than one).
  // A cycle that exists only through `import type` is erased at run time, so
  // it couples compilation and reading, not loading: medium, not high.
  const runtimeCycles = stronglyConnected(production.map(item => item.path), runtimeGraph).filter(component => component.length > 1).map(component => component.join('|'));
  for (const component of stronglyConnected(production.map(item => item.path), graph)) {
    if (component.length < 2) continue;
    const members = new Set(component);
    const runtime = runtimeCycles.includes(component.join('|'));
    const edges = component.flatMap(path => (graph.get(path) ?? []).filter(edge => members.has(edge.target)).map(edge => ({ path, ...edge })));
    const refs = edges.map(edge => ({ path: edge.path, line: edge.line, note: `imports ${edge.target}${edge.typeOnly ? ' (types only)' : ''}` }));
    const typeBack = edges.filter(edge => edge.typeOnly);
    cards.push(card({
      kind: 'cycle', severity: runtime ? 'high' : 'medium', module: component[0], title: `Import cycle between ${component.length} modules${runtime ? '' : ' (types only on the way back)'}`, findings: refs,
      rationale: runtime
        ? 'A cycle means none of these modules can be loaded, tested or replaced alone; a change to one can break the others through the loop.'
        : `The loop closes only through type imports (${typeBack.length}), so nothing breaks at run time, but no module can be read or type-checked without the others, and the shared types live in the module that orchestrates them.`,
      hypothesis: {
        proposal: runtime ? 'Move what both sides need into a module that imports neither, so the dependency points one way.' : `Move the shared types (${[...new Set(typeBack.map(edge => edge.target))].join(', ')} exports used by the others) into a types-only module that imports nothing from the cycle.`,
        alternatives: ['Merge the modules if they are one concept', 'Invert one edge with a parameter (pass the function in)', 'Leave it: a type-only loop costs reading time, not correctness'],
        expected: 'The audit reports no cycle, and every existing test still passes.',
        validation: { test: 'apply the move in a throwaway copy, run the audit and the tests of every module in the loop', status: 'unvalidated' }
      },
      before: edges.map(edge => ({ from: edge.path, to: edge.target, ...(edge.typeOnly ? { label: 'type' } : {}) })),
      after: [...component.map(path => ({ from: path, to: 'shared types module', label: 'type' })), ...edges.filter(edge => !edge.typeOnly).map(edge => ({ from: edge.path, to: edge.target }))],
      priority: (runtime ? 100 : 50) + component.length
    }));
  }

  for (const item of production) {
    const out = [...new Map((graph.get(item.path) ?? []).map(edge => [edge.target, edge])).values()];
    const into = importers.get(item.path) ?? [];
    const tested = into.some(edge => byPath.get(edge.from)?.test);

    // Coupling: a hub that imports a large share of the code base.
    if (out.length >= hubFanOut) {
      cards.push(card({
        kind: 'hub', severity: item.lines > 500 ? 'high' : 'medium', module: item.path,
        title: `${item.path} imports ${out.length} modules (${item.lines} lines)`,
        findings: [{ path: item.path, line: 1, note: `${out.length} direct imports, ${item.lines} lines` }, ...out.slice(0, 6).map(edge => ({ path: item.path, line: edge.line, note: `imports ${edge.target}` }))],
        rationale: 'Most changes in the code base also touch this file, so unrelated changes conflict here and its tests have to load everything.',
        hypothesis: { proposal: 'Split by job: one small module per group of commands, each importing only what it uses, behind the same entry point.', alternatives: ['Keep one file but move argument parsing and output formatting next to each command', 'Leave it: a single entry point is easy to find, and the cost is only merge conflicts'], expected: 'A change to one command touches one small module; its test imports only that module.', validation: { test: 'a test imports one command module without loading the others', status: 'unvalidated' } },
        before: out.map(edge => ({ from: item.path, to: edge.target })),
        after: [{ from: item.path, to: 'commands/<group>' }, { from: 'commands/<group>', to: 'src/<module>' }],
        priority: 60 + out.length
      }));
    }

    // Shallow fragmentation: tiny module with one importer.
    if (item.lines <= shallowLines && into.length === 1 && !tested && item.exports >= 1) {
      const owner = into[0];
      cards.push(card({
        kind: 'shallow', severity: 'low', module: item.path,
        title: `${item.path} is ${item.lines} lines with ${item.exports} export(s) and one importer`,
        findings: [{ path: item.path, line: 1, note: `${item.lines} lines, ${item.exports} export(s), no test imports it` }, { path: owner.from, line: owner.line, note: 'the only importer' }],
        rationale: 'A module this small with a single caller adds a file to read without hiding anything; understanding the caller means opening both.',
        hypothesis: { proposal: `Fold it into ${owner.from}, or give it a second real caller.`, alternatives: ['Keep it if it names a concept used across the code base', 'Merge it with its siblings into one deeper module'], expected: 'One fewer hop to read the behaviour, no change in tests.', validation: { test: `the caller's tests still pass after inlining`, status: 'unvalidated' } },
        before: [{ from: owner.from, to: item.path }],
        after: [{ from: owner.from, to: `${owner.from} (inlined)` }],
        priority: 10 + item.exports
      }));
    }

    // Poor test seams: hard-wired effects in a module no test imports directly.
    const effects = item.effects.filter(effect => effect.kind !== 'filesystem-write' || item.effects.length > 2);
    if (effects.length > 0 && !tested) {
      const kinds = [...new Set(effects.map(effect => effect.kind))];
      cards.push(card({
        kind: 'test-seam', severity: kinds.includes('process') || kinds.includes('network') ? 'medium' : 'low', module: item.path,
        title: `${item.path} runs ${kinds.join(', ')} effects and no test imports it`,
        findings: effects.slice(0, 8).map(effect => ({ path: item.path, line: effect.line, note: `${effect.kind}: ${effect.text}` })),
        rationale: 'Its logic can only be tested by running the real process, clock or network, so tests are slow, flaky or missing.',
        hypothesis: { proposal: 'Pass the effect in (a function parameter with the real one as default) and keep the decision logic pure.', alternatives: ['Test through the command line in a temporary directory', 'Split the pure logic into its own exported function and test that'], expected: 'A unit test calls the logic with a fake effect and runs in milliseconds.', validation: { test: 'a unit test calls the module with a fake effect', status: 'unvalidated' } },
        before: [{ from: item.path, to: kinds.join(' + ') }],
        after: [{ from: 'test', to: item.path, label: 'fake effect' }, { from: item.path, to: 'effect parameter' }],
        priority: 30 + effects.length * 2 + (into.length > 2 ? 10 : 0)
      }));
    }
  }

  const validations = options.validations ?? [];
  for (const item of cards) {
    const result = validations.find(validation => validation.card === item.id);
    if (result !== undefined) item.hypothesis.validation = { test: result.test, status: result.status, evidence: result.evidence };
  }
  cards.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  return {
    format: ARCHITECTURE_FORMAT, root, revision: options.revision ?? null,
    modules: modules.length, edges: [...graph.values()].reduce((sum, edges) => sum + edges.length, 0), cards,
    limits: [
      'Static imports only: dynamic loading by computed path and dependency injection containers are invisible.',
      'Line counts and export counts measure size, not complexity.',
      'A test that runs the command line counts as testing through the process, not as importing the module.',
      'Every hypothesis is unvalidated until a named test shows the proposed seam works.'
    ]
  };
}

function card(input: Omit<Card, 'id' | 'diagram'> & { before: Edge[]; after: Edge[] }): Card {
  const { before, after, ...rest } = input;
  return { id: `${input.kind}:${input.module}`, ...rest, diagram: { before, after } };
}

function stronglyConnected(nodes: string[], graph: Map<string, Array<{ target: string }>>): string[][] {
  let index = 0;
  const stack: string[] = [];
  const onStack = new Set<string>();
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const result: string[][] = [];
  const allowed = new Set(nodes);
  const visit = (node: string) => {
    indices.set(node, index); low.set(node, index); index++;
    stack.push(node); onStack.add(node);
    for (const { target } of graph.get(node) ?? []) {
      if (!allowed.has(target)) continue;
      if (!indices.has(target)) { visit(target); low.set(node, Math.min(low.get(node)!, low.get(target)!)); }
      else if (onStack.has(target)) low.set(node, Math.min(low.get(node)!, indices.get(target)!));
    }
    if (low.get(node) === indices.get(node)) {
      const component: string[] = [];
      let member: string;
      do { member = stack.pop()!; onStack.delete(member); component.push(member); } while (member !== node);
      result.push(component.sort());
    }
  };
  for (const node of nodes) if (!indices.has(node)) visit(node);
  return result;
}

// ---------------------------------------------------------------------------
// Rendering: Markdown (Mermaid diagrams) and a static, script-free HTML page.

export function renderArchitectureMarkdown(report: AuditReport): string {
  const lines = [`# Architecture audit`, '', `${report.modules} modules, ${report.edges} imports${report.revision ? `, revision \`${report.revision.slice(0, 12)}\`` : ''}. Findings are measured; hypotheses are proposals until a named test validates them. Nothing was refactored.`, ''];
  lines.push('| # | Severity | Kind | Card | Hypothesis |', '| --- | --- | --- | --- | --- |');
  report.cards.forEach((item, index) => lines.push(`| ${index + 1} | ${item.severity} | ${item.kind} | ${escapeTable(item.title)} | ${item.hypothesis.validation.status} |`));
  for (const item of report.cards) {
    lines.push('', `## ${item.title}`, '', `Severity **${item.severity}**, kind \`${item.kind}\`, priority ${item.priority}.`, '', '**Findings (measured)**', '');
    for (const ref of item.findings) lines.push(`- \`${ref.path}:${ref.line}\` ${ref.note}`);
    lines.push('', `**Why it matters:** ${item.rationale}`, '', `**Hypothesis (${item.hypothesis.validation.status}):** ${item.hypothesis.proposal}`, '', `Expected: ${item.hypothesis.expected}`, '', `Validation: ${item.hypothesis.validation.test}${item.hypothesis.validation.evidence ? ` (${item.hypothesis.validation.evidence})` : ''}`, '', 'Alternatives:', '');
    for (const alternative of item.hypothesis.alternatives) lines.push(`- ${alternative}`);
    lines.push('', 'Before:', '', '```mermaid', mermaid(item.diagram.before.slice(0, 12)), '```', '', 'After (proposed):', '', '```mermaid', mermaid(item.diagram.after), '```');
  }
  lines.push('', '## Limits', '', ...report.limits.map(item => `- ${item}`), '');
  return lines.join('\n');
}

function mermaid(edges: Edge[]): string {
  const ids = new Map<string, string>();
  const id = (name: string) => { if (!ids.has(name)) ids.set(name, `n${ids.size}`); return ids.get(name)!; };
  const body = edges.map(edge => `  ${id(edge.from)}["${edge.from.replace(/"/g, "'")}"] -->${edge.label ? `|${edge.label}|` : ''} ${id(edge.to)}["${edge.to.replace(/"/g, "'")}"]`);
  return ['graph LR', ...body].join('\n');
}

function escapeTable(text: string): string { return text.replace(/\|/g, '\\|'); }
export function escapeHtml(text: string): string { return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!)); }

// A two-column box diagram: sources on the left, targets on the right.
export function edgesSvg(edges: Edge[], title: string): string {
  const shown = edges.slice(0, 12);
  const left = [...new Set(shown.map(edge => edge.from))];
  const right = [...new Set(shown.map(edge => edge.to))].filter(name => !left.includes(name));
  const rowHeight = 30;
  const height = Math.max(left.length, right.length, 1) * rowHeight + 20;
  const y = (list: string[], name: string) => 15 + list.indexOf(name) * rowHeight + 11;
  const box = (x: number, list: string[]) => list.map((name, i) => `<g><rect x="${x}" y="${10 + i * rowHeight}" width="230" height="22" rx="4" class="box"/><text x="${x + 8}" y="${25 + i * rowHeight}">${escapeHtml(shorten(name))}</text></g>`).join('');
  const lines = shown.map(edge => {
    const fromLeft = left.includes(edge.from);
    const toList = right.includes(edge.to) ? right : left;
    const x1 = fromLeft ? 240 : 360;
    const x2 = toList === right ? 360 : 240;
    return `<line x1="${x1}" y1="${y(fromLeft ? left : right, edge.from)}" x2="${x2}" y2="${y(toList, edge.to)}" class="edge"/>`;
  }).join('');
  const more = edges.length > shown.length ? `<text x="10" y="${height - 2}" class="more">+${edges.length - shown.length} more</text>` : '';
  return `<svg role="img" aria-label="${escapeHtml(title)}" viewBox="0 0 600 ${height + 10}" width="100%">${lines}${box(10, left)}${box(360, right)}${more}</svg>`;
}

function shorten(name: string): string { return name.length > 32 ? `…${name.slice(-31)}` : name; }

const severityTone: Record<Severity, Tone> = { high: 'block', medium: 'warn', low: 'none' };
const validationTone = { unvalidated: 'warn', validated: 'pass', refuted: 'block' } as const;
const kindWord: Record<FindingKind, string> = { cycle: 'import cycle', hub: 'hub module', shallow: 'shallow module', 'test-seam': 'missing test seam' };

const DIAGRAM_STYLE = `.diagrams{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));margin:10px 0}
.diagrams figure{margin:0;background:var(--bg);border-radius:10px;padding:10px}.diagrams figcaption{font-weight:600;font-size:.85rem;margin-bottom:4px}
.box{fill:var(--surface);stroke:var(--line-strong)}.edge{stroke:var(--muted);stroke-width:1}svg text{font:12px ui-monospace,monospace;fill:var(--ink)}.more{fill:var(--muted)}
.hyp{border-left:4px solid var(--warn-solid);padding:4px 0 4px 12px;margin:10px 0}.hyp.validated{border-left-color:var(--pass-solid)}.hyp.refuted{border-left-color:var(--block-solid)}`;

// The HTML page: how many structural problems, how serious, then one card per
// problem with the before/after picture first and the measured lines folded.
export function renderArchitectureHtml(report: AuditReport): string {
  const bySeverity = (severity: Severity) => report.cards.filter(item => item.severity === severity).length;
  const validated = report.cards.filter(item => item.hypothesis.validation.status === 'validated').length;
  const high = bySeverity('high');
  const tone: Tone = report.cards.length === 0 ? 'pass' : high > 0 ? 'warn' : 'none';
  const heroHtml = hero({
    tone,
    kicker: 'Architecture audit',
    verdict: report.cards.length === 0 ? 'No structural problems found' : `${plural(report.cards.length, 'refactor idea')}${high > 0 ? `, ${high} high` : ''}`,
    sub: report.cards.length === 0 ? 'No cycles, hubs, shallow modules or missing test seams were measured.' : 'Advisory: a person decides. Nothing was refactored; each idea is a hypothesis until a named test validates it.',
    facts: [['Root:', report.root], ['Revision:', report.revision ? report.revision.slice(0, 12) : 'unknown']]
  });
  const numbers = tiles([
    { value: report.modules, label: 'modules read' },
    { value: report.edges, label: 'imports between them' },
    { value: high, of: report.cards.length, label: 'ideas rated high', tone: high > 0 ? 'block' : 'pass' },
    { value: validated, of: report.cards.length, label: 'hypotheses validated by a test', tone: validated === report.cards.length ? 'pass' : 'warn' }
  ]);
  const overview = report.cards.length === 0 ? '' : section('At a glance', `${bar([
    { tone: 'block', count: high, label: 'high' },
    { tone: 'warn', count: bySeverity('medium'), label: 'medium' },
    { tone: 'none', count: bySeverity('low'), label: 'low' }
  ], 'refactor ideas')}${rows(report.cards.map((item, index) => ({
    tone: severityTone[item.severity],
    label: item.severity,
    title: `<a href="#${esc(item.id)}">${index + 1}. ${esc(item.title)}</a>`,
    note: `${chips([kindWord[item.kind], `hypothesis ${item.hypothesis.validation.status}`, plural(item.findings.length, 'measured line')])}`
  })))}`, { intro: 'In priority order. Each line links to its card.' });
  const cards = report.cards.map((item, index) => `<section class="card" id="${esc(item.id)}" aria-labelledby="${esc(item.id)}-h">
<p>${pill(severityTone[item.severity], item.severity)} <span class="chip">${esc(kindWord[item.kind])}</span> ${pill(validationTone[item.hypothesis.validation.status], `hypothesis ${item.hypothesis.validation.status}`)}</p>
<h2 id="${esc(item.id)}-h">${index + 1}. ${esc(item.title)}</h2>
<p class="small muted">${esc(item.rationale)}</p>
<div class="diagrams"><figure><figcaption>Before</figcaption>${edgesSvg(item.diagram.before, `Dependencies before: ${item.title}`)}</figure><figure><figcaption>After (proposed)</figcaption>${edgesSvg(item.diagram.after, `Proposed dependencies: ${item.title}`)}</figure></div>
<div class="hyp ${item.hypothesis.validation.status}"><p><strong>Try:</strong> ${esc(item.hypothesis.proposal)}</p><dl class="kv small"><dt>Expected</dt><dd>${esc(item.hypothesis.expected)}</dd><dt>Validated by</dt><dd>${esc(item.hypothesis.validation.test)}${item.hypothesis.validation.evidence ? ` (${esc(item.hypothesis.validation.evidence)})` : ''}</dd></dl></div>
${details('Findings (measured)', `<ul class="small">${item.findings.map(ref => `<li><code>${esc(ref.path)}:${ref.line}</code> ${esc(ref.note)}</li>`).join('')}</ul>`, item.findings.length)}
${details('Alternatives', `<ul class="small">${item.hypothesis.alternatives.map(text => `<li>${esc(text)}</li>`).join('')}</ul>`, item.hypothesis.alternatives.length)}
</section>`).join('\n');
  const body = [heroHtml, numbers, overview, cards, section('Limits', details('What this audit cannot see', `<ul class="small">${report.limits.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`, report.limits.length)), footer('Read-only: r8stack architecture never edits code.')].filter(Boolean).join('\n');
  return page({ title: `Architecture audit: ${plural(report.cards.length, 'idea')}`, body, extraStyle: DIAGRAM_STYLE, revision: report.revision });
}
