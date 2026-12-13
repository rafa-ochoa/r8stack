// Risk-based human review triggers. Classifies the files a change touches into
// risk categories (auth, privacy, security, migrations, concurrency,
// architecture) and escalates anything not covered by a declared tier as
// unknown risk. Each triggered category names a risk owner and the exact files
// a reviewer has to read (targeted diff review). A recorded risk acceptance
// only counts when it names the current revision, comes from the category's
// risk owner and was not made by an agent or by the change's author. Nothing
// here approves or merges: merging always stays a human decision.

import { spawnSync } from 'node:child_process';
import { gitFields } from './git-paths.ts';

export const REQUIRED_CATEGORIES = ['auth', 'privacy', 'security', 'migrations', 'concurrency', 'architecture'] as const;
export const UNKNOWN_CATEGORY = 'unknown';

export interface ReviewTrigger {
  category: string;
  owner: string;
  paths: string[];
  // Regular expressions matched against added lines; optional.
  content?: string[];
  description?: string;
}

export interface ReviewConfig {
  version: 1;
  // Identities that can never accept a risk (agents, bots). "*" is a wildcard.
  agents: string[];
  // Paths whose changes are low risk on their own (docs, fixtures).
  low_risk: string[];
  // Who reviews changes that match no tier.
  unknown_owner: string;
  triggers: ReviewTrigger[];
}

export interface RiskAcceptance {
  category: string;
  revision: string;
  risk_owner: string;
  accepted_by: string;
  reason: string;
  accepted_at: string;
}

export interface ChangedFile {
  path: string;
  added_lines: string[];
}

export interface TriggeredReview {
  category: string;
  owner: string;
  files: string[];
  matched_by: string[];
  status: 'needs-human-review' | 'risk-accepted';
  acceptance?: RiskAcceptance;
  rejected_acceptances: { acceptance: RiskAcceptance; reasons: string[] }[];
}

export interface ReviewReport {
  base: string;
  head: string;
  authors: string[];
  changed_files: number;
  low_risk_files: string[];
  reviews: TriggeredReview[];
  outcome: 'no-triggered-review' | 'human-review-required' | 'risks-accepted';
  merge: 'human approval required';
}

export function validateReviewConfig(config: unknown): string[] {
  const violations: string[] = [];
  if (config === null || typeof config !== 'object') return ['review config must be an object'];
  const value = config as Record<string, any>;
  if (value.version !== 1) violations.push('version must be 1');
  if (!isStringArray(value.agents) || value.agents.length === 0) violations.push('agents must list at least one agent or bot identity that can never accept a risk');
  if (!isStringArray(value.low_risk)) violations.push('low_risk must be an array of path globs');
  if (!isNonEmptyString(value.unknown_owner)) violations.push('unknown_owner is required: unknown risk escalates to a person');
  if (!Array.isArray(value.triggers)) {
    violations.push('triggers must be an array');
    return violations;
  }
  const seen = new Set<string>();
  value.triggers.forEach((trigger: any, index: number) => {
    const prefix = `triggers[${index}]`;
    if (!isNonEmptyString(trigger?.category)) violations.push(`${prefix}.category is required`);
    else if (trigger.category === UNKNOWN_CATEGORY) violations.push(`${prefix}.category "unknown" is reserved for changes no tier covers`);
    else if (seen.has(trigger.category)) violations.push(`${prefix}.category must be unique`);
    else seen.add(trigger.category);
    if (!isNonEmptyString(trigger?.owner)) violations.push(`${prefix}.owner is required: every risk category needs a risk owner`);
    if (!isStringArray(trigger?.paths)) violations.push(`${prefix}.paths must be an array of path globs`);
    if (trigger?.content !== undefined) {
      if (!isStringArray(trigger.content)) violations.push(`${prefix}.content must be an array of regular expressions`);
      else for (const pattern of trigger.content) {
        try { new RegExp(pattern); } catch { violations.push(`${prefix}.content has an invalid regular expression: ${pattern}`); }
      }
    }
    if (isNonEmptyString(trigger?.owner) && looksLikeAgent(trigger.owner, isStringArray(value.agents) ? value.agents : [])) violations.push(`${prefix}.owner must be a person, not an agent identity`);
  });
  for (const category of REQUIRED_CATEGORIES) {
    if (!seen.has(category)) violations.push(`missing trigger for required category "${category}"`);
  }
  if (isNonEmptyString(value.unknown_owner) && looksLikeAgent(value.unknown_owner, isStringArray(value.agents) ? value.agents : [])) violations.push('unknown_owner must be a person, not an agent identity');
  return violations;
}

// Glob subset: "**" crosses directories, "*" and "?" stay inside one segment.
// The s flag lets "**" (.*) cross a line break too: git allows one in a file
// name, and a protected file must not escape its pattern that way.
export function globToRegExp(glob: string): RegExp {
  let pattern = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '*' && glob[index + 1] === '*') {
      const slash = glob[index + 2] === '/';
      pattern += slash ? '(?:.*/)?' : '.*';
      index += slash ? 2 : 1;
    } else if (char === '*') pattern += '[^/]*';
    else if (char === '?') pattern += '[^/]';
    else pattern += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${pattern}$`, 's');
}

export function matchesAny(path: string, globs: string[]): string | undefined {
  return globs.find(glob => globToRegExp(glob).test(path));
}

// Agent identities every check refuses, on top of a project's own `agents` list.
export const DEFAULT_AGENTS = ['claude*', 'codex*', '*[bot]', '*-agent', '*agent*', 'copilot*', 'gpt*', 'noreply@anthropic.com', '*@anthropic.com', 'assistant*'];

// The one agent check every approval, owner and answer goes through: the
// shared patterns, the project's own list, and agent words in a name.
const AGENT_WORDS = /\b(?:bot|agent|claude|codex|copilot|gpt|assistant)\b/i;
// An approval, review or acceptance must name someone. A blank or missing name
// is never a person, so it can never stand in for one.
export function hasIdentity(identity: unknown): identity is string {
  return typeof identity === 'string' && identity.trim() !== '';
}

export function looksLikeAgent(identity: string, projectAgents: string[] = []): boolean {
  return AGENT_WORDS.test(identity) || isAgent(identity, [...DEFAULT_AGENTS, ...projectAgents]);
}

export function isAgent(identity: string, agents: string[]): boolean {
  const normalized = identity.trim().toLowerCase();
  return agents.some(agent => globToRegExp(agent.trim().toLowerCase()).test(normalized)) || /\[bot\]$/.test(normalized);
}

export function classifyChanges(files: ChangedFile[], config: ReviewConfig): { reviews: Omit<TriggeredReview, 'status' | 'rejected_acceptances'>[]; lowRisk: string[] } {
  const byCategory = new Map<string, { owner: string; files: Set<string>; matched_by: Set<string> }>();
  const add = (category: string, owner: string, file: string, reason: string) => {
    const entry = byCategory.get(category) ?? { owner, files: new Set<string>(), matched_by: new Set<string>() };
    entry.files.add(file);
    entry.matched_by.add(reason);
    byCategory.set(category, entry);
  };
  const lowRisk: string[] = [];
  for (const file of files) {
    let triggered = false;
    // Content patterns skip low-risk files (docs mention DROP TABLE without running it); path globs always apply.
    const lowRiskPath = matchesAny(file.path, config.low_risk) !== undefined;
    for (const trigger of config.triggers) {
      const glob = matchesAny(file.path, trigger.paths);
      if (glob !== undefined) { add(trigger.category, trigger.owner, file.path, `path ${glob}`); triggered = true; continue; }
      if (lowRiskPath) continue;
      const pattern = (trigger.content ?? []).find(item => file.added_lines.some(line => new RegExp(item).test(line)));
      if (pattern !== undefined) { add(trigger.category, trigger.owner, file.path, `content /${pattern}/`); triggered = true; }
    }
    if (triggered) continue;
    if (lowRiskPath) lowRisk.push(file.path);
    else add(UNKNOWN_CATEGORY, config.unknown_owner, file.path, 'no declared risk tier');
  }
  const order = [...config.triggers.map(trigger => trigger.category), UNKNOWN_CATEGORY];
  const reviews = [...byCategory.entries()]
    .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
    .map(([category, entry]) => ({ category, owner: entry.owner, files: [...entry.files].sort(), matched_by: [...entry.matched_by].sort() }));
  return { reviews, lowRisk: lowRisk.sort() };
}

// Why an acceptance cannot count, or an empty list when it does.
export function checkAcceptance(acceptance: RiskAcceptance, review: { category: string; owner: string }, context: { head: string; authors: string[]; agents: string[] }): string[] {
  const reasons: string[] = [];
  if (!isNonEmptyString(acceptance.reason)) reasons.push('acceptance must state a reason');
  if (!isNonEmptyString(acceptance.accepted_at) || Number.isNaN(Date.parse(acceptance.accepted_at))) reasons.push('acceptance must record accepted_at');
  if (acceptance.revision !== context.head) reasons.push(`acceptance is for ${String(acceptance.revision).slice(0, 12)}, not the reviewed revision ${context.head.slice(0, 12)}`);
  if (!sameIdentity(acceptance.risk_owner, review.owner)) reasons.push(`risk_owner must be the category owner ${review.owner}`);
  if (!sameIdentity(acceptance.accepted_by, review.owner)) reasons.push(`only the risk owner ${review.owner} can accept this risk`);
  if (isNonEmptyString(acceptance.accepted_by) && looksLikeAgent(acceptance.accepted_by, context.agents)) reasons.push('an agent cannot accept a risk');
  if (isNonEmptyString(acceptance.accepted_by) && context.authors.some(author => sameIdentity(acceptance.accepted_by, author))) reasons.push('the change author cannot accept their own exception');
  return reasons;
}

export function buildReviewReport(input: { files: ChangedFile[]; config: ReviewConfig; base: string; head: string; authors: string[]; acceptances?: RiskAcceptance[] }): ReviewReport {
  const { reviews: classified, lowRisk } = classifyChanges(input.files, input.config);
  const acceptances = input.acceptances ?? [];
  const reviews: TriggeredReview[] = classified.map(review => {
    const rejected: TriggeredReview['rejected_acceptances'] = [];
    let accepted: RiskAcceptance | undefined;
    for (const acceptance of acceptances.filter(item => item.category === review.category)) {
      const reasons = checkAcceptance(acceptance, review, { head: input.head, authors: input.authors, agents: input.config.agents });
      if (reasons.length === 0 && accepted === undefined) accepted = acceptance;
      else if (reasons.length > 0) rejected.push({ acceptance, reasons });
    }
    return { ...review, status: accepted === undefined ? 'needs-human-review' : 'risk-accepted', ...(accepted === undefined ? {} : { acceptance: accepted }), rejected_acceptances: rejected };
  });
  const outcome = reviews.length === 0 ? 'no-triggered-review' : reviews.every(review => review.status === 'risk-accepted') ? 'risks-accepted' : 'human-review-required';
  return { base: input.base, head: input.head, authors: input.authors, changed_files: input.files.length, low_risk_files: lowRisk, reviews, outcome, merge: 'human approval required' };
}

export function renderReviewMarkdown(report: ReviewReport): string {
  const lines = ['### Human review triggers', ''];
  if (report.reviews.length === 0) lines.push(`No risk category triggered by ${report.changed_files} changed file(s).`);
  for (const review of report.reviews) {
    const label = review.category === UNKNOWN_CATEGORY ? 'unknown risk (escalated)' : review.category;
    lines.push(`- **${label}**: ${review.status === 'risk-accepted' ? `risk accepted by ${review.acceptance?.accepted_by}` : 'needs human review'}, owner ${review.owner}`);
    lines.push(`  - review these files: ${review.files.map(file => `\`${file}\``).join(', ')}`);
    for (const rejected of review.rejected_acceptances) lines.push(`  - acceptance by ${rejected.acceptance.accepted_by || 'nobody'} not counted: ${rejected.reasons.join('; ')}`);
  }
  if (report.low_risk_files.length > 0) lines.push('', `Low risk on their own: ${report.low_risk_files.length} file(s).`);
  lines.push('', 'Merging still needs human approval. r8stack never approves, merges or deploys.', '');
  return lines.join('\n');
}

// Files changed between the merge base of base and head, and head, with their added lines.
export function readChangedFiles(cwd: string, base: string, head: string): ChangedFile[] {
  const diff = spawnSync('git', ['-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '-U0', '--no-renames', `${base}...${head}`], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (diff.status !== 0) throw new Error(`git diff ${base}...${head} failed: ${diff.stderr.trim()}`);
  // Paths come from -z, raw; the text diff only supplies the added lines. Both
  // list files in the same order, so the n-th header belongs to the n-th path.
  const names = gitFields(cwd, ['diff', '--name-only', '--no-renames', `${base}...${head}`]);
  if (!names.ok) throw new Error(`git diff --name-only ${base}...${head} failed: ${names.stderr}`);
  const files = names.fields.map(path => ({ path, added_lines: [] as string[] }));
  let index = -1;
  let current: ChangedFile | undefined;
  for (const line of diff.stdout.split('\n')) {
    if (line.startsWith('diff --git ')) {
      index += 1;
      current = files[index];
      if (current === undefined) throw new Error('git diff listed more files than git diff --name-only');
    } else if (line.startsWith('+++ ') || line.startsWith('--- ')) {
      continue;
    } else if (line.startsWith('+') && current !== undefined) {
      current.added_lines.push(line.slice(1));
    }
  }
  if (index + 1 !== files.length) throw new Error('git diff listed fewer files than git diff --name-only');
  return files;
}

export function readRevision(cwd: string, ref: string): string {
  const result = spawnSync('git', ['rev-parse', '--verify', `${ref}^{commit}`], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`unknown revision ${ref}`);
  return result.stdout.trim();
}

// Everyone who authored or committed a commit in the change: none of them can accept its risks.
export function readAuthors(cwd: string, base: string, head: string): string[] {
  const result = spawnSync('git', ['log', '--format=%ae%n%an%n%ce%n%cn', `${base}..${head}`], { cwd, encoding: 'utf8' });
  if (result.status !== 0) return [];
  return [...new Set(result.stdout.split('\n').map(line => line.trim()).filter(Boolean))];
}

export function sameIdentity(a: unknown, b: unknown): boolean {
  return isNonEmptyString(a) && isNonEmptyString(b) && a.trim().replace(/^@/, '').toLowerCase() === b.trim().replace(/^@/, '').toLowerCase();
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}
