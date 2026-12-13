// Decision capture (format r8stack-decision/v1).
// Turns a material decision (from a commit, a ticket, an agent session or a
// pre-merge review disagreement) into one portable Markdown note with YAML
// front matter that Obsidian and plain editors read. The same input always
// produces the same file, so a rerun changes nothing. Secrets and personal
// contact data are removed. Capture only writes notes: it never edits,
// archives or deletes tickets, and never rewrites product copy.

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { redact } from './redact.ts';

export const DECISION_FORMAT = 'r8stack-decision/v1';
export const DISPOSITIONS = ['fixed', 'accepted-risk', 'deferred', 'human-review'] as const;
export const SOURCE_KINDS = ['git', 'linear', 'session', 'doc', 'review'] as const;
// What a note records. A capability proof or a platform limitation is evidence
// about one capability in named environments; it is never proof elsewhere.
export const RECORD_KINDS = ['decision', 'adr', 'capability-proof', 'platform-limitation', 'exception'] as const;

export interface DecisionSource { kind: typeof SOURCE_KINDS[number]; ref: string; url?: string }
export interface DecisionDraft {
  format: typeof DECISION_FORMAT;
  kind: 'decision' | 'review-disposition';
  project: string;
  title: string;
  decided_at: string;
  status: 'proposed' | 'approved' | 'superseded';
  context: string;
  decision: string;
  rationale: string;
  alternatives: Array<{ option: string; rejected_because: string }>;
  uncertainty: string;
  sources: DecisionSource[];
  approval: { by: string; at: string } | null;
  themes?: string[];
  scope?: 'reusable' | 'project-specific';
  disposition?: typeof DISPOSITIONS[number];
  owner?: string;
  follow_up?: string;
  supersedes?: string;
  record?: typeof RECORD_KINDS[number];
  capabilities?: string[];
  environments?: string[];
  evidence?: { observed_at: string; expires_at?: string; revision?: string; artifact?: string };
  expires_at?: string;
  invalidated_by?: string;
}

const nonEmpty = (value: unknown) => typeof value === 'string' && value.trim() !== '';
const isDate = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

export function validateDecision(draft: unknown): string[] {
  const value = draft as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['decision must be an object'];
  const violations: string[] = [];
  if (value.format !== DECISION_FORMAT) violations.push(`format must be ${DECISION_FORMAT}`);
  if (!['decision', 'review-disposition'].includes(value.kind)) violations.push('kind must be decision or review-disposition');
  for (const field of ['project', 'title', 'context', 'decision', 'rationale', 'uncertainty']) if (!nonEmpty(value[field])) violations.push(`${field} is required; write "none known" for uncertainty when that is the case`);
  if (!isDate(value.decided_at)) violations.push('decided_at must be a date');
  if (!['proposed', 'approved', 'superseded'].includes(value.status)) violations.push('status must be proposed, approved or superseded');
  if (!Array.isArray(value.sources) || value.sources.length === 0) violations.push('sources must link at least one commit, ticket, session or document');
  else value.sources.forEach((source: any, index: number) => { if (!SOURCE_KINDS.includes(source?.kind) || !nonEmpty(source?.ref)) violations.push(`sources[${index}] needs kind (${SOURCE_KINDS.join(', ')}) and ref`); });
  if (!Array.isArray(value.alternatives)) violations.push('alternatives must be an array');
  // Only material decisions are kept: a real choice between options, or a review disposition.
  // Proofs, limitations and exceptions are evidence, not choices, so they need no alternative.
  if (value.kind === 'decision' && ['decision', 'adr', undefined].includes(value.record) && Array.isArray(value.alternatives) && value.alternatives.length === 0) violations.push('a decision with no rejected alternative is not material; do not capture it');
  if (Array.isArray(value.alternatives)) value.alternatives.forEach((item: any, index: number) => { if (!nonEmpty(item?.option) || !nonEmpty(item?.rejected_because)) violations.push(`alternatives[${index}] needs option and rejected_because`); });
  const approved = value.approval !== null && value.approval !== undefined && nonEmpty(value.approval.by) && isDate(value.approval.at);
  if (value.approval !== null && value.approval !== undefined && !approved) violations.push('approval needs by and at, or null when nobody has approved yet');
  if (value.status === 'approved' && !approved) violations.push('an approved decision needs a recorded human approval');
  if (value.kind === 'review-disposition') {
    if (!DISPOSITIONS.includes(value.disposition)) violations.push(`a review disposition must be one of ${DISPOSITIONS.join(', ')}`);
    if (!nonEmpty(value.owner)) violations.push('a review disposition needs an owner');
    if (value.disposition === 'accepted-risk' && !approved) violations.push('accepting a risk needs a recorded human approval');
    if (value.disposition === 'deferred' && !nonEmpty(value.follow_up)) violations.push('a deferred finding needs a follow-up ticket');
  }
  if (value.scope !== undefined && !['reusable', 'project-specific'].includes(value.scope)) violations.push('scope must be reusable or project-specific');
  violations.push(...validateRecord(value, approved));
  return violations;
}

const slugList = (value: unknown) => Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string' && /^[a-z0-9][a-z0-9.-]*$/.test(item));

// Architecture learning: proofs, limitations and exceptions are tied to a
// capability and the environments they were observed in, and they expire.
function validateRecord(value: Record<string, any>, approved: boolean): string[] {
  const record = value.record ?? 'decision';
  const violations: string[] = [];
  if (!RECORD_KINDS.includes(record)) return [`record must be one of ${RECORD_KINDS.join(', ')}`];
  if (value.capabilities !== undefined && !slugList(value.capabilities)) violations.push('capabilities must be a non-empty list of lowercase slugs');
  if (value.environments !== undefined && !slugList(value.environments)) violations.push('environments must be a non-empty list of lowercase slugs');
  if (value.expires_at !== undefined && !isDate(value.expires_at)) violations.push('expires_at must be a date');
  if (value.invalidated_by !== undefined && !nonEmpty(value.invalidated_by)) violations.push('invalidated_by must name what invalidated the evidence');
  if (record === 'capability-proof' || record === 'platform-limitation') {
    if (value.capabilities === undefined) violations.push(`a ${record} names the capabilities it is about`);
    if (value.environments === undefined) violations.push(`a ${record} names the environments it was observed in; it proves nothing elsewhere`);
    if (!isDate(value.evidence?.observed_at)) violations.push(`a ${record} needs evidence.observed_at`);
    if (value.evidence?.expires_at !== undefined && !isDate(value.evidence.expires_at)) violations.push('evidence.expires_at must be a date');
    if (record === 'capability-proof' && !isDate(value.evidence?.expires_at)) violations.push('a capability proof needs evidence.expires_at: platforms change, so proof is revalidated');
  }
  if (record === 'adr' && (value.capabilities === undefined || value.environments === undefined)) violations.push('an ADR names the capabilities and target environments it chooses for');
  if (record === 'exception') {
    if (!approved) violations.push('an exception needs a recorded human approval');
    if (!isDate(value.expires_at)) violations.push('an exception needs expires_at');
  }
  return violations;
}

const slug = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

// Stable identity: project, title and the sorted source references. Rewording
// the rationale updates the same note instead of creating a second one.
export function decisionId(draft: Pick<DecisionDraft, 'project' | 'title' | 'sources'>): string {
  const refs = draft.sources.map(source => `${source.kind}:${source.ref}`).sort().join('\n');
  return `${slug(draft.title)}-${createHash('sha256').update(`${draft.project}\n${slug(draft.title)}\n${refs}`).digest('hex').slice(0, 8)}`;
}

// Secrets, emails, phone numbers and handles out. Names that a person chose to
// record as approver or owner stay: approval must stay traceable.
export function scrub(text: string): string {
  return redact(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/(?<![\w-])\+\d[\d\s().-]{7,}\d/g, '[phone]')
    .replace(/\(\d{2,4}\)\s?\d{3,4}[\s-]\d{4}\b/g, '[phone]')
    .replace(/(^|[\s(])@[A-Za-z0-9][\w-]*/g, '$1[handle]');
}

const scrubRef = (text: string) => redact(text).replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
const yamlString = (value: string) => JSON.stringify(scrub(value));

export function renderDecision(draft: DecisionDraft): { id: string; fileName: string; markdown: string } {
  const id = decisionId(draft);
  const date = draft.decided_at.slice(0, 10);
  const lines = [
    '---',
    `id: ${id}`,
    `title: ${yamlString(draft.title)}`,
    `date: ${date}`,
    `kind: ${draft.kind}`,
    `status: ${draft.status}`,
    `project: ${yamlString(draft.project)}`,
    `scope: ${draft.scope ?? 'project-specific'}`,
    `tags: [${(draft.themes ?? []).map(theme => slug(theme)).join(', ')}]`,
    `approved_by: ${draft.approval ? yamlString(draft.approval.by) : 'null'}`,
    `approved_at: ${draft.approval ? draft.approval.at.slice(0, 10) : 'null'}`,
    ...(draft.disposition ? [`disposition: ${draft.disposition}`] : []),
    ...(draft.owner ? [`owner: ${yamlString(draft.owner)}`] : []),
    ...(draft.follow_up ? [`follow_up: ${yamlString(draft.follow_up)}`] : []),
    ...(draft.supersedes ? [`supersedes: ${draft.supersedes}`] : []),
    ...(draft.record && draft.record !== 'decision' ? [`record: ${draft.record}`] : []),
    ...(draft.capabilities ? [`capabilities: [${draft.capabilities.join(', ')}]`] : []),
    ...(draft.environments ? [`environments: [${draft.environments.join(', ')}]`] : []),
    ...(draft.evidence ? [`observed_at: ${draft.evidence.observed_at.slice(0, 10)}`] : []),
    ...(draft.evidence?.expires_at ? [`evidence_expires: ${draft.evidence.expires_at.slice(0, 10)}`] : []),
    ...(draft.expires_at ? [`expires_at: ${draft.expires_at.slice(0, 10)}`] : []),
    ...(draft.invalidated_by ? [`invalidated_by: ${yamlString(draft.invalidated_by)}`] : []),
    `sources: [${draft.sources.map(source => JSON.stringify(`${source.kind}:${scrubRef(source.ref)}`)).join(', ')}]`,
    `format: ${DECISION_FORMAT}`,
    '---',
    '',
    `# ${scrub(draft.title)}`,
    '',
    '## Context', '', scrub(draft.context), '',
    '## Decision', '', scrub(draft.decision), '',
    '## Rationale', '', scrub(draft.rationale), '',
    '## Alternatives rejected', '',
    ...(draft.alternatives.length ? draft.alternatives.map(item => `- **${scrub(item.option)}**: ${scrub(item.rejected_because)}`) : ['- None recorded']), '',
    '## Uncertainty', '', scrub(draft.uncertainty), '',
    ...(draft.evidence ? ['## Evidence', '', `Observed ${draft.evidence.observed_at.slice(0, 10)} in ${(draft.environments ?? []).join(', ')}${draft.evidence.revision ? ` at revision \`${draft.evidence.revision}\`` : ''}${draft.evidence.artifact ? `; artifact: ${redact(draft.evidence.artifact)}` : ''}. ${draft.evidence.expires_at ? `Revalidate after ${draft.evidence.expires_at.slice(0, 10)}.` : 'No expiry recorded.'} Proves nothing outside these environments.`, ''] : []),
    '## Sources', '',
    ...draft.sources.map(source => `- ${source.kind}: ${source.url ? `[${scrubRef(source.ref)}](${redact(source.url)})` : `\`${scrubRef(source.ref)}\``}`), '',
    '## Approval', '',
    draft.approval ? `Approved by ${scrub(draft.approval.by)} on ${draft.approval.at.slice(0, 10)}.` : 'Not approved yet. This note records a proposal, not a decision anyone signed off.',
    ''
  ];
  return { id, fileName: `${date}-${slug(draft.title)}.md`, markdown: lines.join('\n') };
}

// Writes or updates one note. Never deletes anything. Returns what happened.
export async function captureDecision(draft: DecisionDraft, dir: string): Promise<{ id: string; path: string; result: 'created' | 'updated' | 'unchanged' }> {
  const violations = validateDecision(draft);
  if (violations.length > 0) throw new Error(`invalid decision:\n- ${violations.join('\n- ')}`);
  const { id, fileName, markdown } = renderDecision(draft);
  await mkdir(dir, { recursive: true });
  // The id, not the file name, is the identity: find an existing note for it.
  let path = join(dir, fileName);
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.md')) continue;
    const text = await readFile(join(dir, name), 'utf8');
    if (text.startsWith('---\n') && text.includes(`\nid: ${id}\n`)) { path = join(dir, name); break; }
  }
  const existing = await readFile(path, 'utf8').catch(() => null);
  if (existing === markdown) return { id, path, result: 'unchanged' };
  await writeFile(path, markdown);
  return { id, path, result: existing === null ? 'created' : 'updated' };
}

// Decisions recorded as commit trailers at task completion:
//   Decision: <title>            Rationale: <why>
//   Alternative: <option> -- <why rejected>   (repeatable)
//   Uncertainty: <what is not known>          Ticket: <id>
//   Approved-by: <person>
export function draftsFromGit(cwd: string, range: string, project: string): DecisionDraft[] {
  const log = spawnSync('git', ['log', '--reverse', '--format=%H%x1f%cI%x1f%s%x1f%B%x1e', range], { cwd, encoding: 'utf8' });
  if (log.status !== 0) throw new Error(`git log ${range} failed: ${log.stderr.trim()}`);
  const drafts: DecisionDraft[] = [];
  for (const entry of log.stdout.split('\x1e').map(item => item.trim()).filter(Boolean)) {
    const [sha, date, subject, body] = entry.split('\x1f');
    const trailers = (name: string) => [...body.matchAll(new RegExp(`^${name}:\\s*(.+)$`, 'gmi'))].map(match => match[1].trim());
    const [title] = trailers('Decision');
    if (title === undefined) continue;
    const approvedBy = trailers('Approved-by')[0];
    drafts.push({
      format: DECISION_FORMAT,
      kind: 'decision',
      project,
      title,
      decided_at: date,
      status: approvedBy ? 'approved' : 'proposed',
      context: subject,
      decision: title,
      rationale: trailers('Rationale')[0] ?? '',
      alternatives: trailers('Alternative').map(line => {
        const [option, ...reason] = line.split(' -- ');
        return { option: option.trim(), rejected_because: reason.join(' -- ').trim() };
      }),
      uncertainty: trailers('Uncertainty')[0] ?? 'none recorded',
      sources: [{ kind: 'git', ref: sha }, ...trailers('Ticket').map(ref => ({ kind: 'linear' as const, ref }))],
      approval: approvedBy ? { by: approvedBy, at: date } : null
    });
  }
  return drafts;
}
