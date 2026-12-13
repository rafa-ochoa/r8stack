// Decision timeline and cross-project learning index.
// Reads the decision notes of several projects in place and writes two
// Markdown files: a chronological timeline and a thematic index. Both link to
// the original notes; nothing is copied. Themes are curated by a person in a
// themes file that maps note tags (and guardrail candidates) to a theme;
// unmapped tags are listed for curation, never turned into themes
// automatically. Reusable patterns are kept apart from project constraints.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { readDecisionNotes } from './context-bundle.ts';
import type { DecisionNote } from './context-bundle.ts';

export interface Theme { id: string; title: string; description: string; tags: string[]; guardrails?: string[] }
export interface ThemesFile { format: 'r8stack-themes/v1'; themes: Theme[] }
export interface GuardrailSignal { id: string; project: string; kind: 'rule' | 'candidate'; summary: string; provenance: string[] }
export interface IndexedDecision { project: string; note: DecisionNote }
export interface DecisionIndex { decisions: IndexedDecision[]; themes: Theme[]; uncurated_tags: string[]; guardrails: GuardrailSignal[] }

export function validateThemes(file: unknown): string[] {
  const value = file as Record<string, any>;
  if (value?.format !== 'r8stack-themes/v1') return ['format must be r8stack-themes/v1'];
  if (!Array.isArray(value.themes)) return ['themes must be an array'];
  const violations: string[] = [];
  const ids = new Set<string>();
  value.themes.forEach((theme: any, index: number) => {
    if (typeof theme?.id !== 'string' || !/^[a-z0-9-]+$/.test(theme.id) || ids.has(theme.id)) violations.push(`themes[${index}].id must be a unique slug`);
    else ids.add(theme.id);
    if (typeof theme?.title !== 'string' || typeof theme?.description !== 'string') violations.push(`themes[${index}] needs a title and a description written by a person`);
    if (!Array.isArray(theme?.tags) || theme.tags.length === 0) violations.push(`themes[${index}].tags must map at least one note tag`);
  });
  return violations;
}

export async function buildIndex(sources: Array<{ project: string; dir: string }>, themes: ThemesFile, guardrails: GuardrailSignal[] = []): Promise<DecisionIndex> {
  const violations = validateThemes(themes);
  if (violations.length > 0) throw new Error(`invalid themes file:\n- ${violations.join('\n- ')}`);
  const decisions: IndexedDecision[] = [];
  for (const source of sources) for (const note of await readDecisionNotes(source.dir)) if (!note.private) decisions.push({ project: source.project, note });
  decisions.sort((a, b) => a.note.date.localeCompare(b.note.date) || a.project.localeCompare(b.project) || a.note.title.localeCompare(b.note.title));
  const mapped = new Set(themes.themes.flatMap(theme => theme.tags));
  const uncurated = [...new Set(decisions.flatMap(item => item.note.tags))].filter(tag => !mapped.has(tag)).sort();
  return { decisions, themes: themes.themes, uncurated_tags: uncurated, guardrails };
}

const alternatives = (note: DecisionNote) => ((note.body.split('\n## Alternatives rejected\n')[1] ?? '').split('\n## ')[0]).split('\n').filter(line => line.startsWith('- ') && line !== '- None recorded').map(line => line.slice(2));

export interface Query { theme?: string; from?: string; to?: string; project?: string; status?: string; capability?: string; environment?: string; at?: string }

// Whether a record can be relied on for the environment being decided now.
// Prior success in one project or environment is never treated as proof for
// another: it is listed so a person can revalidate, with the reason.
export type EvidenceStatus = 'current' | 'expired' | 'invalidated' | 'other-environment' | 'not-evidence' | 'active-exception' | 'expired-exception';
export interface Found {
  project: string; id: string; date: string; title: string; status: string; scope: string; path: string; alternatives: string[];
  record: string; capabilities: string[]; environments: string[]; evidence: { status: EvidenceStatus; reason: string };
}

export function evidenceStatus(note: DecisionNote, environment: string | undefined, at: string): Found['evidence'] {
  const record = note.record ?? 'decision';
  if (note.invalidated_by) return { status: 'invalidated', reason: `invalidated by ${note.invalidated_by}` };
  if (record === 'exception') {
    return note.expires_at !== undefined && note.expires_at < at
      ? { status: 'expired-exception', reason: `exception expired ${note.expires_at}` }
      : { status: 'active-exception', reason: `approved exception until ${note.expires_at ?? 'no date'}; an exception is not proof` };
  }
  if (record !== 'capability-proof' && record !== 'platform-limitation') return { status: 'not-evidence', reason: `${record}: a choice, not an observation` };
  if (note.evidence_expires !== undefined && note.evidence_expires < at) return { status: 'expired', reason: `evidence expired ${note.evidence_expires}; revalidate` };
  if (environment !== undefined && !(note.environments ?? []).includes(environment)) return { status: 'other-environment', reason: `observed in ${(note.environments ?? []).join(', ') || 'no named environment'}, not ${environment}; revalidate before relying on it` };
  return { status: 'current', reason: `observed ${note.observed_at ?? 'on an unknown date'} in ${(note.environments ?? []).join(', ')}${note.evidence_expires ? `, valid until ${note.evidence_expires}` : ''}` };
}

// Retrieve decisions and their rejected alternatives by date range, theme,
// project, capability and target environment. Alternatives are read from the
// original note, not from a copy. An environment does not filter: records
// from other environments come back marked, because they are what to revalidate.
export function findDecisions(index: DecisionIndex, query: Query): Found[] {
  const theme = query.theme === undefined ? undefined : index.themes.find(item => item.id === query.theme);
  if (query.theme !== undefined && theme === undefined) throw new Error(`no curated theme ${query.theme}; curated themes: ${index.themes.map(item => item.id).join(', ')}`);
  const at = query.at ?? new Date().toISOString().slice(0, 10);
  return index.decisions
    .filter(item => theme === undefined || item.note.tags.some(tag => theme.tags.includes(tag)))
    .filter(item => query.from === undefined || item.note.date >= query.from)
    .filter(item => query.to === undefined || item.note.date <= query.to)
    .filter(item => query.project === undefined || item.project === query.project)
    .filter(item => query.status === undefined || item.note.status === query.status)
    .filter(item => query.capability === undefined || (item.note.capabilities ?? []).includes(query.capability))
    .map(item => ({
      project: item.project, id: item.note.id, date: item.note.date, title: item.note.title, status: item.note.status, scope: item.note.scope, path: item.note.path, alternatives: alternatives(item.note),
      record: item.note.record ?? 'decision', capabilities: item.note.capabilities ?? [], environments: item.note.environments ?? [], evidence: evidenceStatus(item.note, query.environment, at)
    }));
}

// Before a new architecture choice: what is known about one capability in one
// target environment, across projects, and whether production work may rely on it.
export interface Revalidation { capability: string; environment: string; at: string; verdict: 'proven' | 'blocked' | 'unproven'; reasons: string[]; records: Found[] }
export function revalidate(index: DecisionIndex, capability: string, environment: string, at = new Date().toISOString().slice(0, 10)): Revalidation {
  const records = findDecisions(index, { capability, environment, at });
  const proofs = records.filter(item => item.record === 'capability-proof');
  const limits = records.filter(item => item.record === 'platform-limitation' && item.evidence.status === 'current' && item.status === 'approved');
  const unconfirmed = records.filter(item => item.record === 'platform-limitation' && item.evidence.status === 'current' && item.status !== 'approved');
  const current = proofs.filter(item => item.evidence.status === 'current');
  const reasons: string[] = [];
  for (const item of limits) reasons.push(`known limitation in ${environment}: ${item.title} (${item.project})`);
  for (const item of unconfirmed) reasons.push(`unconfirmed limitation in ${environment}, confirm it before deciding: ${item.title} (${item.project})`);
  for (const item of proofs.filter(proof => proof.evidence.status !== 'current')) reasons.push(`${item.project} proof not usable here: ${item.evidence.reason}`);
  for (const item of records.filter(record => record.evidence.status === 'active-exception')) reasons.push(`exception, not proof: ${item.title} (${item.project})`);
  const verdict = limits.length > 0 ? 'blocked' : current.length > 0 ? 'proven' : 'unproven';
  if (verdict === 'unproven') reasons.push(`no current proof of ${capability} in ${environment}; prove it on a real ${environment} before production work`);
  return { capability, environment, at, verdict, reasons, records };
}

export function renderCapabilities(index: DecisionIndex, outDir: string, at = new Date().toISOString().slice(0, 10)): string {
  const lines = ['# Architecture learning by capability', '', `Proofs, platform limitations, ADRs and exceptions, by capability and target environment, as of ${at}. A proof counts only for the environments it was observed in and until it expires. Links point to the original notes.`, ''];
  const capabilities = [...new Set(index.decisions.flatMap(item => item.note.capabilities ?? []))].sort();
  for (const capability of capabilities) {
    lines.push(`## ${capability}`, '', '| Environment | Record | Project | Note | Evidence |', '| --- | --- | --- | --- | --- |');
    for (const item of index.decisions.filter(entry => (entry.note.capabilities ?? []).includes(capability))) {
      const evidence = evidenceStatus(item.note, undefined, at);
      lines.push(`| ${(item.note.environments ?? []).join(', ') || '—'} | ${item.note.record ?? 'decision'} | ${item.project} | [${item.note.title.replace(/\|/g, '\\|')}](${relative(outDir, item.note.path)}) (${item.note.date}, ${item.note.status}, ${item.note.scope}) | ${evidence.status} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function renderTimeline(index: DecisionIndex, outDir: string): string {
  const lines = ['# Decision timeline', '', 'All projects, oldest first. Each entry links to its original note.', '', '| Date | Project | Decision | Status | Scope | Themes |', '| --- | --- | --- | --- | --- | --- |'];
  for (const { project, note } of index.decisions) {
    const themes = index.themes.filter(theme => note.tags.some(tag => theme.tags.includes(tag))).map(theme => theme.id);
    lines.push(`| ${note.date} | ${project} | [${note.title.replace(/\|/g, '\\|')}](${relative(outDir, note.path)}) | ${note.status} | ${note.scope} | ${themes.join(', ') || '—'} |`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderThemes(index: DecisionIndex, outDir: string): string {
  const lines = ['# Decisions and guardrails by theme', '', 'Themes are curated by a person in the themes file. Reusable patterns are listed apart from project-specific constraints. Links point to the original notes.', ''];
  for (const theme of index.themes) {
    const members = index.decisions.filter(item => item.note.tags.some(tag => theme.tags.includes(tag)));
    const link = (item: IndexedDecision) => `- ${item.note.date} · ${item.project} · [${item.note.title}](${relative(outDir, item.note.path)}) (${item.note.status})`;
    const reusable = members.filter(item => item.note.scope === 'reusable');
    const specific = members.filter(item => item.note.scope !== 'reusable');
    const signals = index.guardrails.filter(signal => (theme.guardrails ?? []).includes(signal.id));
    lines.push(`## ${theme.title}`, '', theme.description, '');
    lines.push('### Reusable patterns', '', ...(reusable.length ? reusable.map(link) : ['- None yet']), '');
    lines.push('### Project-specific constraints', '', ...(specific.length ? specific.map(link) : ['- None yet']), '');
    if (signals.length) lines.push('### Recurring feedback and guardrails', '', ...signals.map(signal => `- ${signal.kind} \`${signal.id}\` (${signal.project}): ${signal.summary} Provenance: ${signal.provenance.join(', ') || 'none'}`), '');
  }
  if (index.uncurated_tags.length) lines.push('## Tags without a curated theme', '', ...index.uncurated_tags.map(tag => `- \`${tag}\``), '');
  return lines.join('\n');
}

export async function writeIndex(index: DecisionIndex, outDir: string, at?: string): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  const timeline = join(outDir, 'timeline.md');
  const themes = join(outDir, 'themes.md');
  await writeFile(timeline, renderTimeline(index, outDir));
  await writeFile(themes, renderThemes(index, outDir));
  if (!index.decisions.some(item => item.note.capabilities?.length)) return [timeline, themes];
  const capabilities = join(outDir, 'capabilities.md');
  await writeFile(capabilities, renderCapabilities(index, outDir, at));
  return [timeline, themes, capabilities];
}

export async function readThemes(path: string): Promise<ThemesFile> {
  return JSON.parse(await readFile(path, 'utf8')) as ThemesFile;
}
