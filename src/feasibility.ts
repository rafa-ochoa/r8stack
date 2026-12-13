// Architecture feasibility gate (format r8stack-feasibility/v1).
// Before production code, each candidate architecture is challenged against
// the capability matrix of an approved refinement record (requirements.ts):
// dated primary documentation, supported versions, lifecycle constraints,
// cost and migration impact, and minimal proofs of capability on
// representative environments.
//
// The gate is asymmetric on purpose. Documentation can show that something
// is NOT possible (a vendor documents the limitation), but never that it is:
// API availability is not behavioural reliability. Only an observed proof on
// a real device (or the real target environment) passes a capability whose
// evidence requires one; simulators, emulators, desktop browsers and mocks
// stay inconclusive. Missing or stale evidence for a critical capability
// blocks production work on that capability only; research and prototypes
// are always allowed. An exception is approved by a person, scoped and
// expiring, and is reported as EXCEPTED, never as proven.

import { createHash } from 'node:crypto';
import type { Capability, RequirementsRecord } from './requirements.ts';
import { bar, callout, chips, details, esc, footer, hero as kitHero, icon, matrix as kitMatrix, page as kitPage, pill, plural, rows, section, tiles, type Tone } from './report-kit.ts';
import { looksLikeAgent } from './review-triggers.ts';
import { isInTheFuture } from './clock.ts';

export const FEASIBILITY_FORMAT = 'r8stack-feasibility/v1';
export const ENVIRONMENT_KINDS = ['real-device', 'target-environment', 'emulator', 'simulator', 'desktop-browser', 'mock'] as const;
export const DOC_KINDS = ['primary-doc', 'vendor-issue', 'standard', 'secondary'] as const;
export const MAX_EXCEPTION_DAYS = 60;
export const DEFAULT_MAX_PROOF_AGE_DAYS = 90;

export type Gate = 'PASS' | 'BLOCKED' | 'INCONCLUSIVE' | 'NOT APPLICABLE' | 'EXCEPTED';
export interface DocEvidence {
  url: string;
  title: string;
  publisher: string;
  kind: typeof DOC_KINDS[number];
  accessed_at: string;
  versions: string;
  claim: string;
  // What the source says about the capability: that the platform offers it,
  // or that it does not.
  supports: 'capable' | 'limitation';
  capabilities: string[];
  targets: string[];
  // The intent answers under which the claim matters, for example a limitation
  // on background capture only matters if recording must continue.
  applies_when?: Record<string, string>;
}
export interface Alternative {
  id: string;
  name: string;
  summary: string;
  targets: string[];
  lifecycle_constraints: string[];
  cost: string;
  migration_impact: string;
  dependencies: Record<string, string>;
  // The prototype commit the proofs must come from (PER-263). A proof made on
  // another commit, or for an alternative that names none, is stale.
  prototype_revision?: string;
  docs: DocEvidence[];
}
export interface ProofRecord {
  id: string;
  capability: string;
  alternative: string;
  target: string;
  // The answer to the intent question the proof assumed (for example "continue").
  intent: Record<string, string>;
  environment: { kind: typeof ENVIRONMENT_KINDS[number]; platform: string; os_version: string; device?: string; browser?: string; browser_version?: string };
  revision: string;
  requirements_sha256: string;
  dependencies: Record<string, string>;
  steps: string[];
  expected: string;
  observed: string;
  outcome: 'pass' | 'fail' | 'inconclusive';
  artifacts: Array<{ path: string; sha256: string }>;
  limitations: string[];
  recorded_at: string;
}
export interface FeasibilityException { id: string; capability: string; alternative: string; target?: string; scope: string; rationale: string; approved_by: string; approved_at: string; expires_at: string }
export interface Target { id: string; platform: string; os: string; browser?: string; install?: string; max_proof_age_days?: number }
export interface FeasibilityRecord {
  format: typeof FEASIBILITY_FORMAT;
  ticket: string;
  requirements: string;
  targets: Target[];
  alternatives: Alternative[];
  proofs: ProofRecord[];
  exceptions: FeasibilityException[];
  // Proofs older than this are stale: platforms change (PER-263). Default 90; a target can set its own.
  max_proof_age_days?: number;
  recommendation?: { alternative: string; rationale: string };
  adr: { title: string; status: 'proposed' | 'accepted' | 'rejected'; context: string; decision: string; consequences: string[] };
}

export interface Cell { capability: string; alternative: string; target: string; gate: Gate; reasons: string[]; proofs: string[]; docs: string[] }
export interface AlternativeVerdict { alternative: string; production: 'allowed' | 'blocked'; gate: Gate; blocking: string[] }
export interface FeasibilityReport {
  format: typeof FEASIBILITY_FORMAT;
  ticket: string;
  revision: string | null;
  // When the gate was assessed; r8stack contract check ages a PASS from here.
  evaluated_at: string;
  intent: { approved: boolean; open_questions: string[] };
  cells: Cell[];
  alternatives: AlternativeVerdict[];
  // Per capability, the gate of the recommended alternative (or the best one),
  // in the shape r8stack contract check reads.
  capabilities: Array<{ id: string; criticality: string; gate: Gate; alternative: string | null }>;
  decision: { production: 'allowed' | 'blocked'; allowed_now: string[]; blocked_scope: string[]; recommendation: string | null };
  violations: string[];
}

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value));
const gateRank: Record<Gate, number> = { BLOCKED: 0, INCONCLUSIVE: 1, EXCEPTED: 2, PASS: 3, 'NOT APPLICABLE': 4 };

// The hash a proof records for the capability it proved. Changing that
// capability's requirements makes its proofs stale; other capabilities keep theirs.
export function capabilityHash(capability: Capability): string {
  const { id, statement, criticality, targets, scenarios, acceptance, evidence } = capability;
  return createHash('sha256').update(JSON.stringify({ id, statement, criticality, targets, scenarios, acceptance, evidence })).digest('hex');
}

export function validateFeasibility(record: unknown, requirements: RequirementsRecord): string[] {
  const value = record as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['feasibility record must be an object'];
  const violations: string[] = [];
  if (value.format !== FEASIBILITY_FORMAT) violations.push(`format must be ${FEASIBILITY_FORMAT}`);
  if (value.ticket !== requirements.ticket) violations.push(`ticket ${value.ticket} does not match the requirements record ${requirements.ticket}`);
  const capabilityIds = new Set(requirements.capabilities.map(cap => cap.id));
  const targetIds = new Set<string>();
  for (const [index, target] of (Array.isArray(value.targets) ? value.targets : []).entries()) {
    if (!nonEmpty(target?.id) || !nonEmpty(target?.platform) || !nonEmpty(target?.os)) violations.push(`targets[${index}] needs id, platform and os version`);
    if (target?.max_proof_age_days !== undefined && !(Number.isInteger(target.max_proof_age_days) && target.max_proof_age_days > 0)) violations.push(`targets[${index}].max_proof_age_days must be a positive whole number`);
    else targetIds.add(target.id);
  }
  if (targetIds.size === 0) violations.push('targets must list the platforms and OS versions to support');
  if (value.max_proof_age_days !== undefined && !(Number.isInteger(value.max_proof_age_days) && value.max_proof_age_days > 0)) violations.push('max_proof_age_days must be a positive whole number');
  // PER-263: the gate says what was observed, never how confident someone feels about it.
  for (const [index, proof] of (Array.isArray(value.proofs) ? value.proofs : []).entries()) {
    if (proof !== null && typeof proof === 'object' && ('confidence' in proof || 'score' in proof)) violations.push(`proofs[${index}] must not carry a confidence score; record what was observed`);
  }
  const alternativeIds = new Set<string>();
  if (!Array.isArray(value.alternatives) || value.alternatives.length < 2) violations.push('alternatives must compare at least two candidate architectures');
  for (const [index, alternative] of (Array.isArray(value.alternatives) ? value.alternatives : []).entries()) {
    const at = nonEmpty(alternative?.id) ? alternative.id : `alternatives[${index}]`;
    if (!nonEmpty(alternative?.id) || !nonEmpty(alternative?.name)) violations.push(`${at}: id and name are required`);
    else alternativeIds.add(alternative.id);
    for (const field of ['summary', 'cost', 'migration_impact']) if (!nonEmpty(alternative?.[field])) violations.push(`${at}: ${field} is required`);
    if (alternative?.prototype_revision !== undefined && !/^[0-9a-f]{40}$/.test(alternative.prototype_revision)) violations.push(`${at}: prototype_revision must be a 40-character commit SHA`);
    if (!Array.isArray(alternative?.lifecycle_constraints)) violations.push(`${at}: lifecycle_constraints must be an array`);
    if (!Array.isArray(alternative?.targets) || !alternative.targets.every((target: string) => targetIds.has(target))) violations.push(`${at}: targets must name declared targets`);
    for (const [i, doc] of (Array.isArray(alternative?.docs) ? alternative.docs : []).entries()) {
      if (!nonEmpty(doc?.url) || !/^https:\/\//.test(doc.url) || !nonEmpty(doc?.title) || !nonEmpty(doc?.publisher) || !nonEmpty(doc?.claim)) violations.push(`${at}: docs[${i}] needs an https url, title, publisher and claim`);
      if (!DOC_KINDS.includes(doc?.kind)) violations.push(`${at}: docs[${i}].kind must be one of ${DOC_KINDS.join(', ')}`);
      if (!isDate(doc?.accessed_at)) violations.push(`${at}: docs[${i}] needs accessed_at: documentation is dated`);
      if (!nonEmpty(doc?.versions)) violations.push(`${at}: docs[${i}] needs the versions it applies to`);
      if (doc?.supports !== 'capable' && doc?.supports !== 'limitation') violations.push(`${at}: docs[${i}].supports must be capable or limitation`);
      for (const cap of doc?.capabilities ?? []) if (!capabilityIds.has(cap)) violations.push(`${at}: docs[${i}] names unknown capability ${cap}`);
      for (const question of Object.keys(doc?.applies_when ?? {})) if (!requirements.questions.some(item => item.id === question)) violations.push(`${at}: docs[${i}].applies_when names unknown question ${question}`);
    }
  }
  for (const [index, proof] of (Array.isArray(value.proofs) ? value.proofs : []).entries()) {
    const at = nonEmpty(proof?.id) ? proof.id : `proofs[${index}]`;
    if (!capabilityIds.has(proof?.capability)) violations.push(`${at}: capability ${proof?.capability} is not in the requirements record`);
    if (!alternativeIds.has(proof?.alternative)) violations.push(`${at}: alternative ${proof?.alternative} is not declared`);
    if (!targetIds.has(proof?.target)) violations.push(`${at}: target ${proof?.target} is not declared`);
    if (!ENVIRONMENT_KINDS.includes(proof?.environment?.kind) || !nonEmpty(proof?.environment?.platform) || !nonEmpty(proof?.environment?.os_version)) violations.push(`${at}: environment needs kind (${ENVIRONMENT_KINDS.join(', ')}), platform and os_version`);
    if (!/^[0-9a-f]{40}$/.test(proof?.revision ?? '')) violations.push(`${at}: revision must be the 40-character SHA of the proof code`);
    if (!/^[0-9a-f]{64}$/.test(proof?.requirements_sha256 ?? '')) violations.push(`${at}: requirements_sha256 must record the capability it proved`);
    if (!Array.isArray(proof?.steps) || proof.steps.length === 0 || !nonEmpty(proof?.expected) || !nonEmpty(proof?.observed)) violations.push(`${at}: steps, expected and observed are required`);
    if (!['pass', 'fail', 'inconclusive'].includes(proof?.outcome)) violations.push(`${at}: outcome must be pass, fail or inconclusive`);
    if (!Array.isArray(proof?.limitations)) violations.push(`${at}: limitations must be an array (say what the proof does not show)`);
    if (!Array.isArray(proof?.artifacts)) violations.push(`${at}: artifacts must be an array`);
    if (!isDate(proof?.recorded_at)) violations.push(`${at}: recorded_at is required`);
  }
  for (const [index, exception] of (Array.isArray(value.exceptions) ? value.exceptions : []).entries()) {
    const at = `exceptions[${index}]`;
    if (!capabilityIds.has(exception?.capability) || !alternativeIds.has(exception?.alternative)) violations.push(`${at} must name a capability and an alternative`);
    if (!nonEmpty(exception?.scope) || !nonEmpty(exception?.rationale) || !nonEmpty(exception?.approved_by)) violations.push(`${at} needs scope, rationale and approved_by`);
    if (nonEmpty(exception?.approved_by) && looksLikeAgent(exception.approved_by)) violations.push(`${at} was approved by an agent`);
    if (!isDate(exception?.approved_at) || !isDate(exception?.expires_at)) violations.push(`${at} needs approved_at and expires_at`);
    else {
      const days = (Date.parse(exception.expires_at) - Date.parse(exception.approved_at)) / 86_400_000;
      if (days <= 0 || days > MAX_EXCEPTION_DAYS) violations.push(`${at} must expire within ${MAX_EXCEPTION_DAYS} days`);
    }
  }
  if (value.recommendation !== undefined && !alternativeIds.has(value.recommendation?.alternative)) violations.push('recommendation must name a declared alternative');
  if (!nonEmpty(value.adr?.title) || !['proposed', 'accepted', 'rejected'].includes(value.adr?.status) || !nonEmpty(value.adr?.context) || !nonEmpty(value.adr?.decision) || !Array.isArray(value.adr?.consequences)) violations.push('adr needs title, status, context, decision and consequences');
  if (value.adr?.status === 'accepted' && requirements.approved === undefined) violations.push('an ADR cannot be accepted while the requirements it answers are not approved');
  return violations;
}

// prototypeRevisions overrides each alternative's declared prototype_revision
// with the commit its prototype is at now.
export interface GateOptions { now?: Date; currentDependencies?: Record<string, Record<string, string>>; prototypeRevisions?: Record<string, string>; revision?: string | null }

export function assessFeasibility(record: FeasibilityRecord, requirements: RequirementsRecord, options: GateOptions = {}): FeasibilityReport {
  const now = options.now ?? new Date();
  const violations = validateFeasibility(record, requirements);
  const openQuestions = requirements.questions.filter(question => question.status === 'open').map(question => question.id);
  const answers = new Map(requirements.questions.filter(question => question.status === 'answered').map(question => [question.id, question.answer!]));
  const intentApproved = requirements.approved !== undefined && openQuestions.length === 0;
  const cells: Cell[] = [];
  const targets = new Map(record.targets.map(target => [target.id, target]));

  for (const cap of requirements.capabilities) {
    const hash = capabilityHash(cap);
    const needsDevice = cap.evidence.includes('real-device-proof');
    const pendingQuestions = [...new Set(cap.scenarios.map(scenario => scenario.question).filter((id): id is string => id !== undefined && !answers.has(id)))];
    for (const alternative of record.alternatives) {
      for (const targetId of alternative.targets) {
        const target = targets.get(targetId);
        const reasons: string[] = [];
        const add = (text: string) => reasons.push(text);
        const relevantTarget = target !== undefined && cap.targets.some(item => item.platform === target.platform || item.platform === 'web');
        if (!relevantTarget) { cells.push({ capability: cap.id, alternative: alternative.id, target: targetId, gate: 'NOT APPLICABLE', reasons: ['the capability does not target this platform'], proofs: [], docs: [] }); continue; }
        if (cap.criticality === 'optional') { cells.push({ capability: cap.id, alternative: alternative.id, target: targetId, gate: 'NOT APPLICABLE', reasons: ['optional capability: not a feasibility question'], proofs: [], docs: [] }); continue; }

        const docs = alternative.docs.filter(doc => doc.capabilities.includes(cap.id) && (doc.targets.length === 0 || doc.targets.includes(targetId)));
        const applies = (doc: DocEvidence) => Object.entries(doc.applies_when ?? {}).every(([question, answer]) => answers.get(question) === answer);
        const limitations = docs.filter(doc => doc.supports === 'limitation' && doc.kind !== 'secondary' && applies(doc));
        const proofs = record.proofs.filter(proof => proof.capability === cap.id && proof.alternative === alternative.id && proof.target === targetId);
        const usable = proofs.filter(proof => {
          if (proof.requirements_sha256 !== hash) { add(`${proof.id}: stale, the capability's requirements changed since the proof`); return false; }
          const current = options.currentDependencies?.[alternative.id] ?? alternative.dependencies;
          const changed = Object.keys({ ...current, ...proof.dependencies }).filter(name => current[name] !== proof.dependencies[name]);
          if (changed.length > 0) { add(`${proof.id}: stale, dependencies changed (${changed.join(', ')})`); return false; }
          const prototype = options.prototypeRevisions?.[alternative.id] ?? alternative.prototype_revision;
          if (prototype === undefined) { add(`${proof.id}: stale, ${alternative.id} names no prototype_revision, so the proof is not bound to a prototype commit`); return false; }
          if (proof.revision !== prototype) { add(`${proof.id}: stale, observed on prototype ${proof.revision.slice(0, 12)}, not ${prototype.slice(0, 12)}`); return false; }
          const maxAge = target!.max_proof_age_days ?? record.max_proof_age_days ?? DEFAULT_MAX_PROOF_AGE_DAYS;
          const age = (now.getTime() - Date.parse(proof.recorded_at)) / 86_400_000;
          // A date ahead of the clock (beyond small drift) would read as brand new.
          if (isInTheFuture(proof.recorded_at, now)) { add(`${proof.id}: stale, recorded in the future (${proof.recorded_at}); fix its date`); return false; }
          if (!(age <= maxAge)) { add(`${proof.id}: stale, recorded ${Number.isNaN(age) ? 'at an unknown date' : `${Math.floor(age)} days ago`}, older than ${maxAge} days; platforms change`); return false; }
          const onTarget = proof.environment.kind === 'real-device' || proof.environment.kind === 'target-environment';
          // Every environment that names a phone platform must name the target's: an Android
          // emulator does not prove iOS. Desktop browsers and mocks never prove a phone (below).
          const hosted = proof.environment.kind === 'desktop-browser' || proof.environment.kind === 'mock';
          if (!hosted && proof.environment.platform.toLowerCase() !== target!.platform.toLowerCase()) { add(`${proof.id}: proved on ${proof.environment.platform}, target is ${target!.platform}`); return false; }
          if (onTarget && target!.os.split('.')[0] !== proof.environment.os_version.split('.')[0]) { add(`${proof.id}: stale, proved on OS ${proof.environment.os_version}, target is ${target!.os}`); return false; }
          const mismatch = Object.entries(proof.intent).filter(([question, answer]) => answers.has(question) && answers.get(question) !== answer);
          if (mismatch.length > 0) { add(`${proof.id}: proved ${mismatch.map(([q, a]) => `${q}=${a}`).join(', ')}, which is not the approved answer`); return false; }
          return true;
        });
        const mobileTarget = ['ios', 'android'].includes(target!.platform.toLowerCase());
        const representative = usable.filter(proof => (!needsDevice || proof.environment.kind === 'real-device' || proof.environment.kind === 'target-environment')
          && !(mobileTarget && (proof.environment.kind === 'desktop-browser' || proof.environment.kind === 'mock')));
        for (const proof of usable.filter(item => !representative.includes(item))) add(`${proof.id}: ${proof.environment.kind} proof (${proof.environment.platform} ${proof.environment.os_version}) cannot prove device lifecycle behaviour; observed: ${proof.observed}`);

        let gate: Gate;
        if (pendingQuestions.length > 0) { gate = 'INCONCLUSIVE'; add(`intent not approved: open question ${pendingQuestions.join(', ')} decides the expected behaviour`); }
        else if (representative.some(proof => proof.outcome === 'fail')) { gate = 'BLOCKED'; add(`observed failure: ${representative.filter(proof => proof.outcome === 'fail').map(proof => `${proof.id} (${proof.observed})`).join('; ')}`); }
        else if (representative.some(proof => proof.outcome === 'pass')) { gate = 'PASS'; }
        else if (limitations.length > 0) { gate = 'BLOCKED'; add(`documented limitation: ${limitations.map(doc => `${doc.publisher}, "${doc.title}" (accessed ${doc.accessed_at}): ${doc.claim}`).join('; ')}; confirm or refute with a real-device proof`); }
        else {
          gate = 'INCONCLUSIVE';
          if (docs.some(doc => doc.supports === 'capable')) add('documentation says the API exists; availability is not behavioural reliability, a proof is still required');
          if (representative.length === 0) add(needsDevice ? 'no real-device proof' : 'no proof');
        }
        if (gate === 'INCONCLUSIVE' && cap.criticality === 'must') add('critical capability without proof blocks production work on it');
        const exception = record.exceptions.find(item => item.capability === cap.id && item.alternative === alternative.id && (item.target === undefined || item.target === targetId) && Date.parse(item.expires_at) > now.getTime());
        if (exception !== undefined && gate !== 'PASS') { add(`exception ${exception.id} by ${exception.approved_by} until ${exception.expires_at} (${exception.scope}): ${exception.rationale}; not a proof`); gate = 'EXCEPTED'; }
        cells.push({ capability: cap.id, alternative: alternative.id, target: targetId, gate, reasons, proofs: proofs.map(proof => proof.id), docs: docs.map(doc => doc.url) });
      }
    }
  }

  const alternatives: AlternativeVerdict[] = record.alternatives.map(alternative => {
    const mine = cells.filter(cell => cell.alternative === alternative.id && cell.gate !== 'NOT APPLICABLE');
    const critical = mine.filter(cell => requirements.capabilities.find(cap => cap.id === cell.capability)?.criticality === 'must');
    const blocking = critical.filter(cell => cell.gate === 'BLOCKED' || cell.gate === 'INCONCLUSIVE').map(cell => `${cell.capability} on ${cell.target}: ${cell.gate}`);
    const gate = worst(mine.map(cell => cell.gate));
    return { alternative: alternative.id, production: blocking.length === 0 && intentApproved && violations.length === 0 ? 'allowed' : 'blocked', gate, blocking };
  });
  const chosen = record.recommendation?.alternative ?? null;
  // What the contract reads. Without a recommendation there is no single
  // architecture to judge, so nothing passes; neither does anything while the
  // intent is unapproved or the record is invalid. Best-per-capability picks
  // would mix alternatives into a PASS no single architecture earned.
  const trustworthy = chosen !== null && intentApproved && violations.length === 0;
  const capabilities = requirements.capabilities.map(cap => {
    const pick = chosen ?? record.alternatives.map(alternative => alternative.id).sort((a, b) => gateRank[worst(cellsFor(cells, cap.id, b))] - gateRank[worst(cellsFor(cells, cap.id, a))])[0] ?? null;
    const raw: Gate = pick === null ? 'INCONCLUSIVE' : worst(cellsFor(cells, cap.id, pick));
    const gate: Gate = !trustworthy && (raw === 'PASS' || raw === 'EXCEPTED') ? 'INCONCLUSIVE' : raw;
    return { id: cap.id, criticality: cap.criticality, gate, alternative: pick };
  });
  const recommended = alternatives.find(item => item.alternative === chosen);
  const production = recommended?.production === 'allowed' ? 'allowed' : 'blocked';
  const blockedScope = production === 'allowed' ? [] : [...new Set(capabilities.filter(cap => cap.criticality === 'must' && cap.gate !== 'PASS' && cap.gate !== 'EXCEPTED' && cap.gate !== 'NOT APPLICABLE').map(cap => cap.id))];
  return {
    format: FEASIBILITY_FORMAT, ticket: record.ticket, revision: options.revision ?? null, evaluated_at: now.toISOString(),
    intent: { approved: intentApproved, open_questions: openQuestions },
    cells, alternatives, capabilities,
    decision: {
      production,
      allowed_now: production === 'allowed' ? ['production work on the recommended alternative'] : ['research', 'isolated prototypes and proofs of capability', 'work on capabilities and code outside the blocked scope'],
      blocked_scope: blockedScope.length > 0 ? [...blockedScope, ...(requirements.scope?.paths ?? []).map(path => `paths: ${path}`)] : [],
      recommendation: chosen
    },
    violations
  };
}

function cellsFor(cells: Cell[], capability: string, alternative: string): Gate[] {
  return cells.filter(cell => cell.capability === capability && cell.alternative === alternative).map(cell => cell.gate);
}

function worst(gates: Gate[]): Gate {
  const relevant = gates.filter(gate => gate !== 'NOT APPLICABLE');
  if (relevant.length === 0) return 'NOT APPLICABLE';
  return relevant.reduce((a, b) => gateRank[a] <= gateRank[b] ? a : b);
}

// ---------------------------------------------------------------------------

export function renderFeasibilityMarkdown(report: FeasibilityReport, record: FeasibilityRecord, requirements: RequirementsRecord): string {
  const lines = [`# Feasibility: ${requirements.intent}`, '', `Ticket ${record.ticket}. Production: **${report.decision.production}**${report.decision.recommendation ? ` (recommended: ${name(record, report.decision.recommendation)})` : ''}. Allowed now: ${report.decision.allowed_now.join('; ')}.`, ''];
  if (!report.intent.approved) lines.push(`> Intent not approved: ${report.intent.open_questions.length > 0 ? `open questions ${report.intent.open_questions.join(', ')}` : 'the requirements record has no approval'}. Every gate that depends on it stays inconclusive.`, '');
  if (report.decision.blocked_scope.length > 0) lines.push(`Blocked for production: ${report.decision.blocked_scope.join(', ')}. Unrelated work is not blocked.`, '');
  lines.push('## Capability matrix', '', `| Capability | ${record.alternatives.map(alternative => alternative.name).join(' | ')} |`, `| --- |${record.alternatives.map(() => ' --- |').join('')}`);
  for (const cap of requirements.capabilities) {
    lines.push(`| ${cap.id} (${cap.criticality}) | ${record.alternatives.map(alternative => cellsFor(report.cells, cap.id, alternative.id).length === 0 ? '-' : report.cells.filter(cell => cell.capability === cap.id && cell.alternative === alternative.id).map(cell => `${cell.target}: **${cell.gate}**`).join('<br>')).join(' | ')} |`);
  }
  lines.push('', '## Alternatives', '');
  for (const alternative of record.alternatives) {
    const verdict = report.alternatives.find(item => item.alternative === alternative.id)!;
    lines.push(`### ${alternative.name}: ${verdict.gate}, production ${verdict.production}`, '', alternative.summary, '', `- Cost: ${alternative.cost}`, `- Migration impact: ${alternative.migration_impact}`, ...alternative.lifecycle_constraints.map(item => `- Lifecycle: ${item}`));
    if (alternative.docs.length > 0) lines.push('', 'Documentation (dated):', '', ...alternative.docs.map(doc => `- [${doc.title}](${doc.url}), ${doc.publisher}, ${doc.kind}, accessed ${doc.accessed_at}, ${doc.versions}: ${doc.claim} (${doc.supports})`));
    if (verdict.blocking.length > 0) lines.push('', 'Blocking:', '', ...verdict.blocking.map(item => `- ${item}`));
    lines.push('');
  }
  lines.push('## Evidence per cell', '');
  for (const cell of report.cells.filter(item => item.gate !== 'NOT APPLICABLE')) lines.push(`- **${cell.gate}** ${cell.capability} / ${name(record, cell.alternative)} / ${cell.target}${cell.reasons.length > 0 ? `: ${cell.reasons.join('; ')}` : ''}`);
  if (record.proofs.length > 0) {
    lines.push('', '## Proofs', '');
    for (const proof of record.proofs) lines.push(`- **${proof.id}** (${proof.outcome}) ${proof.capability}, ${name(record, proof.alternative)}, ${proof.environment.kind} ${proof.environment.platform} ${proof.environment.os_version}${proof.environment.browser ? ` ${proof.environment.browser} ${proof.environment.browser_version ?? ''}` : ''}, revision \`${proof.revision.slice(0, 12)}\`, ${proof.recorded_at}. Expected: ${proof.expected} Observed: ${proof.observed}${proof.limitations.length > 0 ? ` Limits: ${proof.limitations.join('; ')}` : ''}`);
  }
  lines.push('', `## ADR: ${record.adr.title} (${record.adr.status})`, '', `**Context.** ${record.adr.context}`, '', `**Decision.** ${record.adr.decision}`, '', '**Consequences.**', '', ...record.adr.consequences.map(item => `- ${item}`));
  if (record.recommendation) lines.push('', `## Recommendation`, '', `${name(record, record.recommendation.alternative)}: ${record.recommendation.rationale}`);
  if (report.violations.length > 0) lines.push('', '## Record problems', '', ...report.violations.map(item => `- ${item}`));
  return `${lines.join('\n')}\n`;
}

function name(record: FeasibilityRecord, id: string): string {
  return record.alternatives.find(alternative => alternative.id === id)?.name ?? id;
}

// The HTML page: the verdict first and large, then what may happen now, then
// the capability matrix as a heat map. Everything long sits in collapsed
// details. Built from report-kit.ts: no scripts, works offline.
export const gateTone: Record<Gate, Tone> = { PASS: 'pass', BLOCKED: 'block', INCONCLUSIVE: 'warn', EXCEPTED: 'warn', 'NOT APPLICABLE': 'none' };
export const gateWord: Record<Gate, string> = { PASS: 'Proven', BLOCKED: 'Blocked', INCONCLUSIVE: 'Unproven', EXCEPTED: 'Excepted', 'NOT APPLICABLE': 'Not needed' };
const proofTone: Record<ProofRecord['outcome'], Tone> = { pass: 'pass', fail: 'block', inconclusive: 'warn' };

export function renderFeasibilityHtml(report: FeasibilityReport, record: FeasibilityRecord, requirements: RequirementsRecord): string {
  const allowed = report.decision.production === 'allowed';
  const invalid = report.violations.length > 0;
  const tone: Tone = invalid ? 'block' : allowed ? 'pass' : 'block';
  const critical = report.capabilities.filter(cap => cap.criticality === 'must');
  const criticalProven = critical.filter(cap => cap.gate === 'PASS' || cap.gate === 'EXCEPTED').length;
  const realDevice = record.proofs.filter(proof => proof.environment.kind === 'real-device' || proof.environment.kind === 'target-environment').length;
  const relevant = report.cells.filter(cell => cell.gate !== 'NOT APPLICABLE');
  const count = (gate: Gate) => relevant.filter(cell => cell.gate === gate).length;
  const why = invalid
    ? `${plural(report.violations.length, 'problem')} in the feasibility record.`
    : allowed
      ? 'Every critical capability is proven or excepted for the recommended alternative.'
      : [
          report.intent.approved ? '' : report.intent.open_questions.length > 0 ? `${plural(report.intent.open_questions.length, 'owner question')} still open (${report.intent.open_questions.join(', ')})` : 'requirements not approved',
          `${criticalProven} of ${plural(critical.length, 'critical capability', 'critical capabilities')} proven`
        ].filter(Boolean).join('; ') + '.';
  const hero = kitHero({
    tone,
    kicker: `Feasibility gate · ${record.ticket}`,
    verdict: invalid ? 'Record is invalid' : allowed ? 'Production allowed' : 'Blocked for production',
    sub: why,
    facts: [
      ['Question:', requirements.intent],
      ['Recommended:', report.decision.recommendation ? name(record, report.decision.recommendation) : 'none yet'],
      ['Revision:', report.revision ? report.revision.slice(0, 12) : 'unknown']
    ]
  });
  const now = `<div class="grid">
<div class="callout t-pass"><strong>${icon('pass')} Allowed now</strong><ul>${report.decision.allowed_now.map(item => `<li>${esc(item)}</li>`).join('')}</ul></div>
${report.decision.blocked_scope.length > 0 ? `<div class="callout t-block"><strong>${icon('block')} Blocked until proven</strong><p>${chips(report.decision.blocked_scope.map(item => item.replace(/^paths: /, '')))}</p><p class="small">Unrelated work is not blocked.</p></div>` : ''}
</div>`;
  const numbers = tiles([
    { value: criticalProven, of: critical.length, label: 'critical capabilities proven', tone: criticalProven === critical.length ? 'pass' : 'block' },
    { value: count('PASS'), of: relevant.length, label: 'matrix cells proven', tone: count('PASS') === relevant.length ? 'pass' : 'warn' },
    { value: realDevice, of: record.proofs.length, label: 'proofs on a real device or target', tone: realDevice > 0 ? 'pass' : 'warn' },
    { value: report.intent.open_questions.length, label: 'owner questions open', tone: report.intent.approved ? 'pass' : 'warn' }
  ]);
  const columns = record.alternatives.flatMap(alternative => alternative.targets);
  const matrixHtml = kitMatrix({
    caption: 'Capability matrix: each cell is one capability on one target for one alternative',
    corner: 'Capability',
    groups: record.alternatives.map(alternative => ({ label: alternative.name, span: alternative.targets.length })),
    columns,
    rows: requirements.capabilities.map(cap => ({
      head: `${esc(cap.id)} <span class="chip">${esc(cap.criticality)}</span>`,
      sub: esc(cap.statement),
      cells: record.alternatives.flatMap(alternative => alternative.targets.map(target => {
        const found = report.cells.find(cell => cell.capability === cap.id && cell.alternative === alternative.id && cell.target === target);
        return found === undefined ? null : { tone: gateTone[found.gate], label: gateWord[found.gate], title: found.reasons.join('; ') };
      }))
    }))
  });
  const distribution = bar([
    { tone: 'pass', count: count('PASS'), label: 'proven' },
    { tone: 'warn', count: count('EXCEPTED'), label: 'excepted (not a proof)' },
    { tone: 'warn', count: count('INCONCLUSIVE'), label: 'unproven' },
    { tone: 'block', count: count('BLOCKED'), label: 'blocked' }
  ], 'cells that matter');
  const alternatives = `<div class="grid">${record.alternatives.map(alternative => {
    const verdict = report.alternatives.find(item => item.alternative === alternative.id)!;
    const docs = alternative.docs.length === 0 ? '' : details('Dated documentation', rows(alternative.docs.map(doc => ({
      tone: doc.supports === 'capable' ? 'pass' : 'block',
      label: doc.supports,
      title: `<a href="${esc(doc.url)}">${esc(doc.title)}</a>`,
      note: esc(`${doc.publisher}, ${doc.kind}, accessed ${doc.accessed_at}, ${doc.versions}: ${doc.claim}`)
    }))), alternative.docs.length);
    return `<article class="card" style="margin:0"><p>${pill(gateTone[verdict.gate], gateWord[verdict.gate])} ${pill(verdict.production === 'allowed' ? 'pass' : 'block', `production ${verdict.production}`)}</p>
<h3>${esc(alternative.name)}${report.decision.recommendation === alternative.id ? ' <span class="chip">recommended</span>' : ''}</h3>
<p class="small">${esc(alternative.summary)}</p>
<dl class="kv small"><dt>Cost</dt><dd>${esc(alternative.cost)}</dd><dt>Migration</dt><dd>${esc(alternative.migration_impact)}</dd></dl>
${alternative.lifecycle_constraints.length > 0 ? details('Lifecycle limits', `<ul class="small">${alternative.lifecycle_constraints.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`, alternative.lifecycle_constraints.length) : ''}
${docs}
${verdict.blocking.length > 0 ? details('What blocks production', `<ul class="small">${verdict.blocking.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`, verdict.blocking.length) : ''}
</article>`;
  }).join('')}</div>`;
  const proofs = record.proofs.length === 0 ? '<p class="muted">No proofs recorded yet.</p>' : rows(record.proofs.map(proof => ({
    tone: proofTone[proof.outcome],
    label: proof.outcome,
    title: `<strong>${esc(proof.id)}</strong> <span class="small muted">${esc(proof.capability)} · ${esc(name(record, proof.alternative))}</span>`,
    note: `${chips([proof.environment.kind, `${proof.environment.platform} ${proof.environment.os_version}`, `rev ${proof.revision.slice(0, 12)}`, proof.recorded_at.slice(0, 10)])}`,
    extra: details('Expected, observed and limits', `<dl class="kv small"><dt>Expected</dt><dd>${esc(proof.expected)}</dd><dt>Observed</dt><dd>${esc(proof.observed)}</dd>${proof.limitations.length > 0 ? `<dt>Limits</dt><dd>${esc(proof.limitations.join('; '))}</dd>` : ''}</dl>`)
  })));
  const evidence = rows(relevant.map(cell => ({
    tone: gateTone[cell.gate],
    label: gateWord[cell.gate],
    title: esc(`${cell.capability} · ${name(record, cell.alternative)} · ${cell.target}`),
    note: cell.reasons.length > 0 ? esc(cell.reasons.join('; ')) : undefined
  })));
  const body = [
    hero,
    invalid ? callout('block', `<strong>Record problems</strong><ul>${report.violations.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`) : '',
    !report.intent.approved ? callout('warn', `<strong>Intent not approved.</strong> ${report.intent.open_questions.length > 0 ? `Open questions: ${esc(report.intent.open_questions.join(', '))}.` : 'The requirements record has no approval.'} Every gate that depends on it stays unproven.`) : '',
    now,
    numbers,
    section('Capability matrix', `${distribution}${matrixHtml}`, { intro: 'Hover a cell for its reasons; every reason is also listed below.' }),
    section('Alternatives', alternatives),
    section('Proofs', proofs, { intro: 'Desktop-browser and emulator proofs cannot prove device behaviour; documentation is never device evidence.' }),
    section(`Architecture decision (${record.adr.status})`, `<h3>${esc(record.adr.title)}</h3><p class="small">${esc(record.adr.decision)}</p>${record.recommendation ? `<p class="small"><strong>Recommendation:</strong> ${esc(name(record, record.recommendation.alternative))}: ${esc(record.recommendation.rationale)}</p>` : ''}${details('Context and consequences', `<p class="small">${esc(record.adr.context)}</p><ul class="small">${record.adr.consequences.map(item => `<li>${esc(item)}</li>`).join('')}</ul>`)}`),
    section('Why each cell has its gate', details('Show every cell', evidence, relevant.length)),
    footer('Advisory evidence from r8stack feasibility. No confidence score is computed; a person approves the architecture.')
  ].filter(Boolean).join('\n');
  return kitPage({ title: `Feasibility ${record.ticket}: production ${report.decision.production}`, body, revision: report.revision });
}

// ---------------------------------------------------------------------------
// Short receipt card (PER-263): the one-screen view that travels with a
// verification receipt or a pull request summary. It reads the same report as
// the full Markdown and HTML pages and adds nothing of its own: per capability
// the gate of the recommended (or best) alternative and why, then what is
// allowed now. Documentation is never shown as device evidence, and no
// confidence score is computed.

const cardGate: Record<Gate, string> = { PASS: 'proven', BLOCKED: 'BLOCKED', INCONCLUSIVE: 'unproven', 'NOT APPLICABLE': 'not applicable', EXCEPTED: 'excepted (not a proof)' };

const gateMark: Record<Gate, { md: string; tx: string }> = { PASS: { md: '✅', tx: '✓' }, BLOCKED: { md: '⛔', tx: '✗' }, INCONCLUSIVE: { md: '⚠️', tx: '!' }, EXCEPTED: { md: '⚠️', tx: '!' }, 'NOT APPLICABLE': { md: '➖', tx: '-' } };

export function renderFeasibilityCard(report: FeasibilityReport, record: FeasibilityRecord): { markdown: string; text: string } {
  const recommended = report.decision.recommendation === null ? 'no recommendation yet' : `recommended ${name(record, report.decision.recommendation)}`;
  const headline = `production ${report.decision.production.toUpperCase()} for ${record.ticket} (${recommended})`;
  const rows = report.capabilities.map(cap => {
    const reasons = cap.alternative === null ? [] : report.cells.filter(cell => cell.capability === cap.id && cell.alternative === cap.alternative && cell.gate === cap.gate).flatMap(cell => cell.reasons.map(reason => `${cell.target}: ${reason}`));
    return { ...cap, why: reasons[0] ?? (cap.gate === 'PASS' ? 'observed working on a representative environment' : 'no reason recorded'), more: Math.max(0, reasons.length - 1) };
  });
  const next = report.violations.length > 0
    ? 'Fix the feasibility record first.'
    : report.decision.production === 'allowed'
      ? 'Every critical capability is proven or excepted. Production work may proceed; a person still approves the architecture.'
      : `Before production work on ${report.decision.blocked_scope.filter(item => !item.startsWith('paths: ')).join(', ') || 'the recommended alternative'}: ${!report.intent.approved ? 'get the requirements approved, then ' : ''}run a proof on a real device or the target environment. Allowed now: ${report.decision.allowed_now.join('; ')}.`;
  const md = [`${report.decision.production === 'allowed' ? '✅' : '⛔'} **Feasibility**: ${headline}`, ''];
  if (!report.intent.approved) md.push(`Intent not approved${report.intent.open_questions.length > 0 ? `: open ${report.intent.open_questions.join(', ')}` : ''}.`, '');
  md.push('| Capability | Criticality | Gate | Why |', '| --- | --- | --- | --- |');
  for (const row of rows) md.push(`| ${cell(row.id)} | ${row.criticality} | ${gateMark[row.gate].md} ${cardGate[row.gate]} | ${cell(row.why)}${row.more > 0 ? ` (+${row.more} more)` : ''} |`);
  for (const violation of report.violations) md.push(`- invalid: ${cell(violation)}`);
  md.push('', `**Next:** ${next}`, '', '_Documentation claims are not device evidence. No confidence score is computed._');
  const tx = [`feasibility: ${headline}`];
  if (!report.intent.approved) tx.push(`  intent not approved${report.intent.open_questions.length > 0 ? `: open ${report.intent.open_questions.join(', ')}` : ''}`);
  for (const row of rows) tx.push(`  ${gateMark[row.gate].tx} ${row.id} (${row.criticality}): ${cardGate[row.gate]} - ${row.why}`);
  for (const violation of report.violations) tx.push(`  invalid: ${violation}`);
  tx.push(`  next: ${next}`);
  return { markdown: `${md.join('\n')}\n`, text: `${tx.join('\n')}\n` };
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
