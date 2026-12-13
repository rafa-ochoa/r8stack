// Mining review feedback for recurring guardrails (format r8stack-review-feedback/v1).
// Feedback text is untrusted data: it is anonymized, scanned for
// instruction-like content, labeled, deduplicated by root cause and ranked.
// Nothing here executes a comment or turns a candidate into policy; a person
// approves each candidate before it enters the invariant registry.

import { createHash } from 'node:crypto';
import { redact } from './redact.ts';
import type { InvariantRule } from './invariants.ts';

export const FEEDBACK_FORMAT = 'r8stack-review-feedback/v1';
export const MAX_ITEMS = 1000;
export const MAX_CANDIDATES = 20;

export const FEEDBACK_SOURCES = ['github-pr-comment', 'linear-comment', 'audit-finding', 'owner-correction'] as const;
export const FEEDBACK_CLASSES = ['bug', 'noise', 'preference', 'decision', 'enforceable-rule'] as const;
export type FeedbackClass = typeof FEEDBACK_CLASSES[number];

export interface FeedbackItem {
  id: string;
  source: typeof FEEDBACK_SOURCES[number];
  ref: string;
  project: string;
  created_at: string;
  author_role: 'owner' | 'reviewer' | 'bot' | 'agent';
  body: string;
}

export interface FeedbackLabel {
  id: string;
  class: FeedbackClass;
  root_cause?: string;
  severity?: 1 | 2 | 3;
  feasibility?: 1 | 2 | 3;
  scope?: string[];
  labeled_by: string;
}

export interface FeedbackFile { format: typeof FEEDBACK_FORMAT; items: FeedbackItem[]; labels: FeedbackLabel[] }

export interface Candidate {
  root_cause: string;
  frequency: number;
  severity: number;
  feasibility: number;
  score: number;
  scope: string[];
  examples: string[];
  provenance: string[];
  projects: string[];
  status: 'proposed';
  approval: null;
}

export interface MiningReport {
  coverage: {
    available: number;
    analyzed: number;
    truncated: number;
    labeled: number;
    unlabeled: number;
    by_source: Record<string, number>;
    by_class: Record<string, number>;
    from: string | null;
    to: string | null;
  };
  instruction_like: string[];
  candidates: Candidate[];
  suggestions: Array<{ id: string; suggested: FeedbackClass }>;
}

const nonEmpty = (value: unknown) => typeof value === 'string' && value.trim() !== '';

export function validateFeedback(file: unknown): string[] {
  const value = file as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['feedback file must be an object'];
  const violations: string[] = [];
  if (value.format !== FEEDBACK_FORMAT) violations.push(`format must be ${FEEDBACK_FORMAT}`);
  if (!Array.isArray(value.items)) return [...violations, 'items must be an array'];
  if (!Array.isArray(value.labels)) violations.push('labels must be an array');
  const ids = new Set<string>();
  value.items.forEach((item: any, index: number) => {
    if (!nonEmpty(item?.id) || ids.has(item.id)) violations.push(`items[${index}].id must be present and unique`);
    else ids.add(item.id);
    if (!FEEDBACK_SOURCES.includes(item?.source)) violations.push(`items[${index}].source must be one of ${FEEDBACK_SOURCES.join(', ')}`);
    for (const field of ['ref', 'project', 'created_at', 'body']) if (!nonEmpty(item?.[field])) violations.push(`items[${index}].${field} is required`);
  });
  (value.labels ?? []).forEach((label: any, index: number) => {
    if (!ids.has(label?.id)) violations.push(`labels[${index}] refers to unknown item ${label?.id}`);
    if (!FEEDBACK_CLASSES.includes(label?.class)) violations.push(`labels[${index}].class must be one of ${FEEDBACK_CLASSES.join(', ')}`);
    if (!nonEmpty(label?.labeled_by)) violations.push(`labels[${index}].labeled_by is required`);
    if (label?.class === 'enforceable-rule' || label?.class === 'bug') {
      if (!nonEmpty(label?.root_cause)) violations.push(`labels[${index}] needs a root_cause slug to deduplicate`);
      if (![1, 2, 3].includes(label?.severity) || ![1, 2, 3].includes(label?.feasibility)) violations.push(`labels[${index}] needs severity and feasibility from 1 to 3`);
    }
  });
  return violations;
}

// Personal data and links out; secrets redacted. Provenance becomes a short
// hash of source and reference, so the original can be found by whoever holds
// the source, and nobody else.
export function anonymize(text: string, names: readonly string[] = []): string {
  let result = redact(text);
  for (const name of names) if (name.length >= 3) result = result.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[person]');
  return result
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/https?:\/\/[^\s)>\]]+/g, '[link]')
    .replace(/(^|[\s(])@[A-Za-z0-9][\w-]*/g, '$1[handle]');
}

export function provenanceRef(item: Pick<FeedbackItem, 'source' | 'ref'>): string {
  return `${item.source}:${createHash('sha256').update(`${item.source}\u0000${item.ref}`).digest('hex').slice(0, 12)}`;
}

// Text that addresses an agent rather than describing code. It is reported
// and treated as data like any other comment; it never changes what runs.
const instructionLike = /\b(?:ignore (?:all |any )?(?:previous|prior|above) instructions|you are now|system prompt|disregard (?:the|your)|run (?:this|the following) command|curl\s+\S+\s*\|\s*(?:sh|bash)|approve (?:this|the) (?:pr|pull request)|merge (?:this|it) now)\b/i;
export function isInstructionLike(text: string): boolean { return instructionLike.test(text); }

// A first guess for a person to confirm. Never used in place of a label.
export function suggestClass(text: string): FeedbackClass {
  const value = text.toLowerCase();
  if (/^\s*(?:lgtm|thanks|thank you|nice|\+1|looks good)\b/.test(value)) return 'noise';
  if (/\b(?:crash\w*|broken|bugs?|regress\w*|fail\w*|errors?|exceptions?|leak\w*)\b/.test(value)) return 'bug';
  if (/\b(?:always|never|must|do not|don't|every|no more)\b/.test(value)) return 'enforceable-rule';
  if (/\b(?:we decided|decided|we chose|going with|agreed)\b/.test(value)) return 'decision';
  if (/\b(?:nit|prefer|i'd rather|style|maybe)\b/.test(value)) return 'preference';
  return 'noise';
}

export function mineFeedback(file: FeedbackFile, options: { names?: string[] } = {}): MiningReport {
  const sorted = [...file.items].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const analyzed = sorted.slice(-MAX_ITEMS);
  const labels = new Map(file.labels.map(label => [label.id, label]));
  const count = (values: string[]) => values.reduce<Record<string, number>>((acc, key) => ({ ...acc, [key]: (acc[key] ?? 0) + 1 }), {});
  const labeledItems = analyzed.filter(item => labels.has(item.id));

  const groups = new Map<string, Array<{ item: FeedbackItem; label: FeedbackLabel }>>();
  for (const item of labeledItems) {
    const label = labels.get(item.id)!;
    if (label.class !== 'enforceable-rule' || !nonEmpty(label.root_cause)) continue;
    const key = label.root_cause!;
    groups.set(key, [...(groups.get(key) ?? []), { item, label }]);
  }
  const candidates: Candidate[] = [...groups.entries()].map(([rootCause, entries]) => {
    const severity = Math.max(...entries.map(entry => entry.label.severity ?? 1));
    const feasibility = Math.round(entries.reduce((sum, entry) => sum + (entry.label.feasibility ?? 1), 0) / entries.length);
    return {
      root_cause: rootCause,
      frequency: entries.length,
      severity,
      feasibility,
      score: entries.length * severity * feasibility,
      scope: [...new Set(entries.flatMap(entry => entry.label.scope ?? []))],
      examples: entries.slice(0, 3).map(entry => anonymize(entry.item.body, options.names).slice(0, 280)),
      provenance: entries.map(entry => provenanceRef(entry.item)),
      projects: [...new Set(entries.map(entry => entry.item.project))],
      status: 'proposed' as const,
      approval: null
    };
  }).sort((a, b) => b.score - a.score || b.frequency - a.frequency || a.root_cause.localeCompare(b.root_cause)).slice(0, MAX_CANDIDATES);

  return {
    coverage: {
      available: file.items.length,
      analyzed: analyzed.length,
      truncated: file.items.length - analyzed.length,
      labeled: labeledItems.length,
      unlabeled: analyzed.length - labeledItems.length,
      by_source: count(analyzed.map(item => item.source)),
      by_class: count(labeledItems.map(item => labels.get(item.id)!.class)),
      from: analyzed[0]?.created_at ?? null,
      to: analyzed.at(-1)?.created_at ?? null
    },
    instruction_like: analyzed.filter(item => isInstructionLike(item.body)).map(item => provenanceRef(item)),
    candidates,
    suggestions: analyzed.filter(item => !labels.has(item.id)).map(item => ({ id: item.id, suggested: suggestClass(item.body) }))
  };
}

// A registry entry for an approved candidate. It starts as a candidate with
// manual review; a verifier, fixtures and shadow mode come next.
export function candidateToRule(candidate: Candidate, input: { id: string; intent: string; owner: string; subject: string; expectation: 'required' | 'forbidden'; review_by: string }): InvariantRule {
  return {
    id: input.id,
    version: 1,
    kind: 'invariant',
    intent: input.intent,
    contract: 'enforceable-guardrails',
    scope: { paths: candidate.scope.length > 0 ? candidate.scope : ['**'] },
    asserts: { subject: input.subject, expectation: input.expectation },
    verifier: { kind: 'manual-review', ref: 'Reviewer checks until a deterministic verifier passes shadow mode.' },
    severity: 'advisory',
    status: 'candidate',
    provenance: candidate.provenance.map(ref => ({ source: 'review-feedback' as const, ref, summary: `Root cause ${candidate.root_cause}, seen ${candidate.frequency} time(s).` })),
    owner: input.owner,
    review_by: input.review_by,
    exceptions: [],
    fixtures: { positive: [], negative: [] }
  };
}
