// Read-only next-action derivation for delivery-flow's verify state.
// The action is a pure function of the latest receipt, the current checkout,
// the events log and an optional delivery-state file (CI, review, approval),
// so restarting after an interruption yields the same answer and never repeats
// a side effect. It never proposes merge, deploy or publish; it only says
// whether to proceed, wait, stop or escalate to a person.

import { createHash } from 'node:crypto';
import type { Assessment, EvidenceReceipt } from './evidence.ts';

export type NextActionKind =
  | 'run-verification'
  | 'rerun-for-current-revision'
  | 'commit-or-stash-before-verifying'
  | 'fix-failing-checks'
  | 'investigate-timeout'
  | 'resolve-incomplete-evidence'
  | 'resolve-ambiguous-evidence'
  | 'wait-for-running-verification'
  | 'wait-for-ci'
  | 'fix-ci-failure'
  | 'investigate-ci-timeout'
  | 'wait-for-review'
  | 'address-review'
  | 'request-owner-approval'
  | 'escalate-repeated-failure'
  | 'request-human-review';

// proceed: the agent can take the action now.
// wait: something outside the agent is running; check again later, do nothing else.
// stop: the agent cannot make progress without a change it must not invent.
// escalate: a person has to decide or act before anything else happens.
export type Control = 'proceed' | 'wait' | 'stop' | 'escalate';

export interface NextAction {
  action: NextActionKind;
  outcome: 'recoverable' | 'blocked' | 'waiting' | 'ready-for-review';
  control: Control;
  summary: string;
  details: string[];
  approval_required_for: string[];
  // Same inputs, same key: callers can deduplicate repeated invocations.
  key: string;
}

const approvalBoundary = ['commit', 'push', 'merge', 'deploy', 'publish'];

// Reruns of the same failing check at the same revision before escalating.
export const MAX_ATTEMPTS_PER_REVISION = 2;

export interface InterruptionState {
  interrupted: boolean;
  unfinished: string[];
  // Revision the interrupted run started at, when the log recorded it.
  revision?: string;
  // Runs that started at the same revision: lets next bound retries.
  attempts?: Record<string, { failed: number; timedOut: number }>;
  // Revision of the last run that finished, for reconciling with the receipt.
  lastFinishedRevision?: string;
}

// External delivery state, written by a person or an integration; read-only here.
export interface DeliveryState {
  revision: string;
  ci?: { status: 'pending' | 'passed' | 'failed' | 'timed-out'; url?: string };
  review?: { status: 'pending' | 'approved' | 'changes-requested'; url?: string };
  approval?: { required: boolean; for: string; granted?: boolean };
}

export interface LockState {
  held: boolean;
  pid?: number;
  revision?: string;
  started_at?: string;
}

export interface NextInputs {
  interruption?: InterruptionState;
  currentDirty?: boolean;
  currentRevision?: string;
  delivery?: DeliveryState | null;
  lock?: LockState;
}

export function validateDeliveryState(value: unknown): string[] {
  const violations: string[] = [];
  const state = value as Record<string, any>;
  if (state === null || typeof state !== 'object') return ['delivery state must be a JSON object'];
  if (typeof state.revision !== 'string' || !/^[0-9a-f]{40}$/.test(state.revision)) violations.push('revision must be a 40-character lowercase Git commit SHA');
  if (state.ci !== undefined && !['pending', 'passed', 'failed', 'timed-out'].includes(state.ci?.status)) violations.push('ci.status must be pending, passed, failed or timed-out');
  if (state.review !== undefined && !['pending', 'approved', 'changes-requested'].includes(state.review?.status)) violations.push('review.status must be pending, approved or changes-requested');
  if (state.approval !== undefined && (typeof state.approval?.required !== 'boolean' || typeof state.approval?.for !== 'string')) violations.push('approval must record required (boolean) and for (string)');
  return violations;
}

function parseEvents(eventsJsonl: string): Record<string, any>[] {
  return eventsJsonl.split('\n').filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

// Read the events log: an interrupted run (a run-start with no run-finish), the
// revision it was at, and how many times each check failed per revision.
export function detectInterruption(eventsJsonl: string | null, currentRevision?: string): InterruptionState {
  if (eventsJsonl === null) return { interrupted: false, unfinished: [] };
  const events = parseEvents(eventsJsonl);

  const attempts: Record<string, { failed: number; timedOut: number }> = {};
  let runRevision: string | undefined;
  let lastFinishedRevision: string | undefined;
  for (const event of events) {
    if (event.type === 'run-start') runRevision = event.revision;
    if (event.type === 'run-finish') lastFinishedRevision = runRevision;
    if (event.type === 'check-finish' && currentRevision !== undefined && runRevision === currentRevision) {
      const entry = attempts[event.id] ??= { failed: 0, timedOut: 0 };
      if (event.status === 'failed' || event.status === 'error') entry.failed += 1;
      if (event.status === 'timed-out') entry.timedOut += 1;
    }
  }

  const lastRunStart = events.map(event => event.type).lastIndexOf('run-start');
  const extra = { ...(currentRevision === undefined ? {} : { attempts }), ...(lastFinishedRevision === undefined ? {} : { lastFinishedRevision }) };
  if (lastRunStart < 0) return { interrupted: false, unfinished: [], ...extra };
  const run = events.slice(lastRunStart);
  if (run.some(event => event.type === 'run-finish')) return { interrupted: false, unfinished: [], ...extra };
  const started = run.filter(event => event.type === 'check-start').map(event => event.id);
  const finished = new Set(run.filter(event => event.type === 'check-finish').map(event => event.id));
  const revision = events[lastRunStart].revision;
  return { interrupted: true, unfinished: started.filter(id => !finished.has(id)), ...(revision === undefined ? {} : { revision }), ...extra };
}

function keyFor(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

// Kept compatible with the earlier positional signature (interruption, currentDirty).
export function nextAction(
  assessment: Assessment,
  receipt: EvidenceReceipt | null,
  interruptionOrInputs: InterruptionState | NextInputs = {},
  currentDirtyArgument = false
): NextAction {
  const inputs: NextInputs = 'interrupted' in interruptionOrInputs
    ? { interruption: interruptionOrInputs as InterruptionState, currentDirty: currentDirtyArgument }
    : { currentDirty: currentDirtyArgument, ...(interruptionOrInputs as NextInputs) };
  const interruption = inputs.interruption ?? { interrupted: false, unfinished: [] };
  const currentRevision = inputs.currentRevision ?? receipt?.revision;
  const delivery = inputs.delivery ?? null;

  const make = (action: NextActionKind, outcome: NextAction['outcome'], control: Control, summary: string, details: string[] = []): NextAction => ({
    action,
    outcome,
    control,
    summary,
    details,
    approval_required_for: approvalBoundary,
    key: keyFor([action, currentRevision ?? null, receipt?.created_at ?? null, assessment.state, assessment.verdict, delivery, interruption.unfinished, inputs.lock?.held ?? false])
  });

  // 1. Another verification is running right now: starting a second one would
  //    duplicate side effects and race on the receipt.
  if (inputs.lock?.held) {
    return make('wait-for-running-verification', 'waiting', 'wait', `A verification run (pid ${inputs.lock.pid ?? 'unknown'}) is in progress; wait for it instead of starting another.`, [
      ...(inputs.lock.revision ? [`running at ${inputs.lock.revision.slice(0, 12)}`] : []),
      ...(inputs.lock.started_at ? [`started at ${inputs.lock.started_at}`] : [])
    ]);
  }

  if (inputs.currentDirty) {
    return make('commit-or-stash-before-verifying', 'blocked', 'stop', 'The working tree has uncommitted changes; evidence cannot be bound to a revision.', ['Commit the change (with owner authorization) or verify a clean checkout, then run verification.']);
  }

  // 2. Restart after an interruption: never trust partial results.
  if (interruption.interrupted && assessment.state !== 'current') {
    const movedOn = interruption.revision !== undefined && currentRevision !== undefined && interruption.revision !== currentRevision;
    return make('run-verification', 'recoverable', 'proceed',
      movedOn
        ? `The previous verification run was interrupted at ${interruption.revision!.slice(0, 12)}, and HEAD has since moved; its partial results do not apply.`
        : 'The previous verification run was interrupted before writing a receipt.',
      interruption.unfinished.map(id => `unfinished check: ${id}`));
  }

  // 3. Reconcile the receipt with the log: a receipt that does not match the
  //    last finished run is ambiguous (copied, hand-edited or from another run).
  if (receipt !== null && interruption.lastFinishedRevision !== undefined && receipt.revision !== interruption.lastFinishedRevision && assessment.state === 'current') {
    return make('resolve-ambiguous-evidence', 'blocked', 'stop', 'The receipt does not match the last run recorded in the events log; it cannot be trusted as this run\'s evidence.', [
      `receipt revision: ${receipt.revision.slice(0, 12)}`,
      `last finished run: ${interruption.lastFinishedRevision.slice(0, 12)}`,
      'Run verification again into a clean output directory.'
    ]);
  }

  if (assessment.state === 'missing') return make('run-verification', 'recoverable', 'proceed', 'No evidence exists for this revision.');
  if (assessment.state === 'invalid') return make('run-verification', 'blocked', 'proceed', 'The receipt is invalid and cannot be trusted; produce a new one with the runner.', assessment.violations);
  if (assessment.state === 'stale') return make('rerun-for-current-revision', 'recoverable', 'proceed', 'The evidence describes a different or older state of the code.', assessment.reasons);

  // 4. Bounded retries: a rerun at the same revision without a change does not
  //    establish a different result.
  const attempts = interruption.attempts ?? {};
  const timedOut = receipt?.checks.filter(check => check.status === 'timed-out') ?? [];
  const failing = receipt?.checks.filter(check => check.status === 'failed' || check.status === 'error') ?? [];
  const exhausted = [...timedOut, ...failing].filter(check => {
    const seen = attempts[check.id];
    return seen !== undefined && seen.failed + seen.timedOut >= MAX_ATTEMPTS_PER_REVISION;
  });
  if (exhausted.length > 0) {
    return make('escalate-repeated-failure', 'blocked', 'escalate', `${exhausted.map(check => check.id).join(', ')} failed ${MAX_ATTEMPTS_PER_REVISION} or more times at this revision; stop rerunning and ask a person.`,
      exhausted.map(check => `${check.id}: ${attempts[check.id].failed} failed, ${attempts[check.id].timedOut} timed out at ${currentRevision?.slice(0, 12) ?? 'this revision'}`));
  }
  if (timedOut.length > 0) {
    return make('investigate-timeout', 'blocked', 'stop', `${timedOut.map(check => check.id).join(', ')} timed out; a rerun alone will not establish a result.`, timedOut.map(check => `${check.id}: ${check.reason ?? 'timed out'}`));
  }
  if (assessment.verdict === 'failed') {
    return make('fix-failing-checks', 'recoverable', 'proceed', `Fix ${failing.map(check => check.id).join(', ')} at the root cause, commit, then verify again.`, failing.map(check => `${check.id}: exit ${check.exit_code ?? 'none'}; see ${check.artifacts[0]?.path ?? 'no log'}`));
  }
  if (assessment.verdict === 'incomplete') {
    return make('resolve-incomplete-evidence', 'blocked', 'stop', 'Some evidence is skipped, inconclusive or missing; report it as a gap or supply it.', assessment.reasons);
  }

  // 5. Local evidence passed. Delivery state, when given, decides what comes next.
  if (delivery !== null) {
    if (currentRevision !== undefined && delivery.revision !== currentRevision) {
      return make('resolve-ambiguous-evidence', 'blocked', 'stop', 'The delivery state describes a different revision; it cannot speak for this one.', [`delivery state revision: ${delivery.revision.slice(0, 12)}`, `current revision: ${currentRevision.slice(0, 12)}`]);
    }
    const link = (url?: string) => (url ? [`see ${url}`] : []);
    if (delivery.ci?.status === 'pending') return make('wait-for-ci', 'waiting', 'wait', 'Local checks passed; CI for this revision is still running. Wait for its result.', link(delivery.ci.url));
    if (delivery.ci?.status === 'failed') return make('fix-ci-failure', 'recoverable', 'proceed', 'Local checks passed but CI failed for this revision; find what differs (environment, data, missing check) and fix it.', link(delivery.ci.url));
    if (delivery.ci?.status === 'timed-out') return make('investigate-ci-timeout', 'blocked', 'stop', 'CI timed out for this revision; a rerun alone will not establish a result.', link(delivery.ci.url));
    if (delivery.review?.status === 'changes-requested') return make('address-review', 'recoverable', 'proceed', 'A reviewer requested changes; address them, commit, then verify again.', link(delivery.review.url));
    if (delivery.review?.status === 'pending') return make('wait-for-review', 'waiting', 'wait', 'Evidence is current; a review is pending. Wait for the reviewer.', link(delivery.review.url));
    if (delivery.approval?.required && !delivery.approval.granted) {
      return make('request-owner-approval', 'blocked', 'escalate', `The next step (${delivery.approval.for}) needs the owner's explicit approval; ask, and do nothing until they answer.`);
    }
  }

  return make('request-human-review', 'ready-for-review', 'escalate', 'Every allowlisted check passed for this exact revision. A person decides whether to merge.');
}
