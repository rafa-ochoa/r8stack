// Opt-in execution mode for delivery-flow (PER-324). Manual mode stays the
// default: without an explicit `mode: 'execute'` plan, nothing runs and the
// caller gets the next stage prompt to hand to the owner.
//
// The executor never decides on its own to commit, push, open a pull request,
// merge, deploy, publish, change host configuration, install anything or call a
// paid model. A stage that asks for one of those is stopped in `blocked` unless
// the plan grants that exact action. Stage work is done by injected runners;
// this module ships no runner that calls a model.
//
// State lives in one JSON file. Every completed stage is written before the
// next starts, so resuming after an interruption repeats no completed stage.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { MergeRiskAssessment, WorkPackageAssessment } from './merge-risk.ts';
import { assessmentApplies } from './merge-risk.ts';

export const EXECUTION_FORMAT = 'r8stack-delivery-execution/v1';

export type Stage = 'clarify' | 'build' | 'verify' | 'prove-regression' | 'evaluate-mod' | 'assess-skill';
export type Route = 'feature' | 'bug-fix' | 'high-risk' | 'regression-proof' | 'mod-evaluation' | 'skill-assessment';
export type Risk = 'low' | 'high' | 'uncertain';

// Actions that always need the owner's separate, explicit authorization.
export const GUARDED_ACTIONS = ['commit', 'push', 'pull-request', 'merge', 'deploy', 'publish', 'host-change', 'install', 'paid-model-call'] as const;
export type GuardedAction = typeof GUARDED_ACTIONS[number];

export const MAX_REVIEW_ROUNDS = 3;

export interface Handoff {
  goal: string;
  user_decisions: string[];
  assumptions: string[];
  changed_files: string[];
  checks: { command: string; exit_code: number | null; provenance: 'this-session' | 'reported-earlier' }[];
  failures: string[];
  blockers: { blocker: string; owner: string }[];
  next_action: { action: string; owner: string };
}

export interface ExecutionPlan {
  mode?: 'manual' | 'execute';
  goal: string;
  route: Route;
  risk: Risk;
  missing_decisions?: string[];
  owner_decisions?: string[];
  named_regression_test?: string;
  granted_actions?: GuardedAction[];
  budget: { max_iterations: number; max_cost_usd: number; max_review_rounds?: number };
  state_file: string;
}

export interface StageResult {
  outcome: 'ok' | 'defect' | 'blocked';
  handoff?: Partial<Handoff>;
  diff_present?: boolean;
  regression_test_changed?: boolean;
  requested_actions?: string[];
  cost_usd?: number;
  reason?: string;
}

export interface StageContext { signal: AbortSignal; round: number }
export type StageRunner = (stage: Stage, handoff: Handoff, context: StageContext) => Promise<StageResult>;

export type Status = 'running' | 'done' | 'blocked' | 'cancelled' | 'paused-for-owner' | 'manual';

export interface GateDecision { stage: Stage; selected: boolean; reason: string }

export interface StageRecord { stage: Stage; round: number; outcome: StageResult['outcome'] | 'error' | 'rejected'; cost_usd: number; reason: string }

export interface ExecutionState {
  format: typeof EXECUTION_FORMAT;
  goal: string;
  route: Route;
  status: Status;
  next_stage: Stage | null;
  review_rounds: number;
  iterations: number;
  cost_usd: number;
  diff_present: boolean;
  gates: GateDecision[];
  history: StageRecord[];
  handoff: Handoff;
  stop_reason: string;
  owner_interventions: number;
}

export interface ExecuteOptions {
  signal?: AbortSignal;
  // Stop after this many stages and hand back to the owner (models manual mode).
  stages_per_invocation?: number;
}

const handoffFields: (keyof Handoff)[] = ['goal', 'user_decisions', 'assumptions', 'changed_files', 'checks', 'failures', 'blockers', 'next_action'];

export function validatePlan(plan: unknown): string[] {
  const value = plan as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['plan must be an object'];
  const violations: string[] = [];
  if (value.mode !== undefined && value.mode !== 'manual' && value.mode !== 'execute') violations.push('mode must be manual or execute');
  if (typeof value.goal !== 'string' || value.goal.trim() === '') violations.push('goal is required');
  if (!['feature', 'bug-fix', 'high-risk', 'regression-proof', 'mod-evaluation', 'skill-assessment'].includes(value.route)) violations.push('route is not one of the delivery-flow routes');
  if (!['low', 'high', 'uncertain'].includes(value.risk)) violations.push('risk must be low, high or uncertain');
  if (!Number.isInteger(value.budget?.max_iterations) || value.budget.max_iterations < 1) violations.push('budget.max_iterations must be a positive integer');
  if (typeof value.budget?.max_cost_usd !== 'number' || value.budget.max_cost_usd < 0) violations.push('budget.max_cost_usd must be set up front (0 allowed)');
  const rounds = value.budget?.max_review_rounds;
  if (rounds !== undefined && (!Number.isInteger(rounds) || rounds < 1 || rounds > MAX_REVIEW_ROUNDS)) violations.push(`budget.max_review_rounds must be 1 to ${MAX_REVIEW_ROUNDS}`);
  for (const action of value.granted_actions ?? []) {
    if (!(GUARDED_ACTIONS as readonly string[]).includes(action)) violations.push(`unknown granted action: ${action}`);
  }
  if (typeof value.state_file !== 'string' || value.state_file === '') violations.push('state_file is required');
  return violations;
}

// Risk-based gate selection: every stage gets a recorded decision. Required
// evidence (verify after a build) is never skipped.
export function selectGates(plan: ExecutionPlan): GateDecision[] {
  const builds = plan.route === 'feature' || plan.route === 'bug-fix' || plan.route === 'high-risk';
  const needsClarify = (plan.missing_decisions ?? []).length > 0 || (plan.route === 'high-risk' && (plan.owner_decisions ?? []).length === 0);
  return [
    { stage: 'clarify', selected: needsClarify, reason: needsClarify ? 'a consequential owner decision is missing' : 'no owner decision is missing' },
    { stage: 'build', selected: builds, reason: builds ? 'a change is requested' : 'no change is requested on this route' },
    { stage: 'verify', selected: builds, reason: builds ? 'required: every implemented diff is verified' : 'no diff will exist' },
    { stage: 'prove-regression', selected: plan.route === 'regression-proof' || (builds && plan.named_regression_test !== undefined), reason: plan.route === 'regression-proof' ? 'the request names a test to prove' : plan.named_regression_test !== undefined && builds ? `named regression test: ${plan.named_regression_test}` : 'no named regression test' },
    { stage: 'evaluate-mod', selected: plan.route === 'mod-evaluation', reason: plan.route === 'mod-evaluation' ? 'an optimization evaluation was requested' : 'not requested' },
    { stage: 'assess-skill', selected: plan.route === 'skill-assessment', reason: plan.route === 'skill-assessment' ? 'repeated evidence about a skill was supplied' : 'not requested; never entered from a single failure' }
  ];
}

function firstStage(plan: ExecutionPlan, gates: GateDecision[]): Stage {
  const selected = (stage: Stage) => gates.find(gate => gate.stage === stage)?.selected === true;
  if (selected('clarify')) return 'clarify';
  if (plan.route === 'regression-proof') return 'prove-regression';
  if (plan.route === 'mod-evaluation') return 'evaluate-mod';
  if (plan.route === 'skill-assessment') return 'assess-skill';
  return 'build';
}

export function initialState(plan: ExecutionPlan): ExecutionState {
  const gates = selectGates(plan);
  const next = firstStage(plan, gates);
  return {
    format: EXECUTION_FORMAT,
    goal: plan.goal,
    route: plan.route,
    status: 'running',
    next_stage: next,
    review_rounds: 0,
    iterations: 0,
    cost_usd: 0,
    diff_present: false,
    gates,
    history: [],
    handoff: {
      goal: plan.goal,
      user_decisions: [...(plan.owner_decisions ?? [])],
      assumptions: [],
      changed_files: [],
      checks: [],
      failures: [],
      blockers: [],
      next_action: { action: `run ${next}`, owner: 'owner' }
    },
    stop_reason: '',
    owner_interventions: 1
  };
}

const skillFor: Record<Stage, string> = {
  clarify: 'delivery-flow (ask the owner)',
  build: 'judgment-led-delivery',
  verify: 'verified-delivery',
  'prove-regression': 'verify-regression-tests',
  'evaluate-mod': 'efficient-execution',
  'assess-skill': 'skill-engineering'
};

// Manual mode: the prompt the owner would paste to start the next stage.
export function nextStagePrompt(state: ExecutionState): string | null {
  if (state.next_stage === null) return null;
  return `Use ${skillFor[state.next_stage]} for: ${state.goal}\nHandoff record:\n${JSON.stringify(state.handoff, null, 2)}`;
}

// Merge a stage's handoff additions without dropping any field.
export function mergeHandoff(current: Handoff, update: Partial<Handoff> | undefined): Handoff {
  const merged: Handoff = structuredClone(current);
  if (update === undefined) return merged;
  for (const field of handoffFields) {
    const value = update[field];
    if (value === undefined || field === 'goal') continue;
    if (field === 'next_action') merged.next_action = value as Handoff['next_action'];
    else (merged[field] as unknown[]) = [...(merged[field] as unknown[]), ...(value as unknown[])];
  }
  return merged;
}

export function unauthorizedActions(requested: string[] | undefined, granted: GuardedAction[] = []): string[] {
  return (requested ?? []).filter(action => !granted.includes(action as GuardedAction));
}

export async function loadState(path: string): Promise<ExecutionState | null> {
  try {
    const state = JSON.parse(await readFile(path, 'utf8'));
    if (state.format !== EXECUTION_FORMAT) throw new Error(`${path} is not an ${EXECUTION_FORMAT} file`);
    return state;
  } catch (error: any) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function saveState(path: string, state: ExecutionState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`);
  await rename(temporary, path);
}

function stop(state: ExecutionState, status: Status, reason: string, owner = 'owner'): ExecutionState {
  state.status = status;
  state.stop_reason = reason;
  if (status === 'done') state.next_stage = null;
  if (status === 'blocked') state.handoff.blockers.push({ blocker: reason, owner });
  state.handoff.next_action = status === 'done'
    ? { action: 'review the evidence; merge, deploy and publish stay with the owner', owner: 'owner' }
    : status === 'cancelled'
      ? { action: `resume to continue at ${state.next_stage}`, owner: 'owner' }
      : { action: reason, owner };
  return state;
}

function stageAfterClarify(plan: ExecutionPlan): Stage {
  return plan.route === 'regression-proof' ? 'prove-regression' : plan.route === 'mod-evaluation' ? 'evaluate-mod' : plan.route === 'skill-assessment' ? 'assess-skill' : 'build';
}

const releaseApproval = 'evidence and rollback plan ready; explicit human approval required before release';

function transition(plan: ExecutionPlan, state: ExecutionState, stage: Stage, result: StageResult): void {
  const maxRounds = plan.budget.max_review_rounds ?? MAX_REVIEW_ROUNDS;
  const selected = (gate: Stage) => state.gates.find(entry => entry.stage === gate)?.selected === true;
  const proofDone = state.history.some(entry => entry.stage === 'prove-regression' && entry.outcome === 'ok');
  if (result.outcome === 'blocked') { stop(state, 'blocked', result.reason ?? `${stage} needs an owner decision or access`); return; }

  if (stage === 'clarify') {
    // Clarify succeeds only when the owner's answers are recorded.
    if ((result.handoff?.user_decisions ?? []).length === 0) { stop(state, 'blocked', 'the owner has not answered and no safe default exists'); return; }
    state.next_stage = stageAfterClarify(plan);
    return;
  }
  if (stage === 'build') {
    if (result.diff_present !== true) { stop(state, 'blocked', 'build produced no implemented diff; verification needs one'); return; }
    state.diff_present = true;
    state.next_stage = 'verify';
    return;
  }
  if (stage === 'verify') {
    state.review_rounds += 1;
    if (result.outcome === 'defect') {
      if (state.review_rounds >= maxRounds) { stop(state, 'done', `${state.review_rounds} review-and-fix rounds complete; remaining defects reported as risks`); return; }
      state.next_stage = 'build';
      return;
    }
    if ((result.regression_test_changed || selected('prove-regression')) && !proofDone) { state.next_stage = 'prove-regression'; return; }
    if (plan.route === 'high-risk') { state.next_stage = null; stop(state, 'blocked', releaseApproval); return; }
    stop(state, 'done', 'evidence supports a verdict');
    return;
  }
  if (stage === 'prove-regression') {
    if (state.diff_present && !state.history.some(entry => entry.stage === 'verify' && entry.outcome === 'ok')) { state.next_stage = 'verify'; return; }
    if (plan.route === 'high-risk') { state.next_stage = null; stop(state, 'blocked', releaseApproval); return; }
    stop(state, 'done', 'proof recorded');
    return;
  }
  stop(state, 'done', `${stage} result recorded; nothing installed, enabled or changed`);
}

// Run (or resume) a plan. In manual mode (the default) nothing runs.
export async function execute(plan: ExecutionPlan, runners: Partial<Record<Stage, StageRunner>>, options: ExecuteOptions = {}): Promise<ExecutionState> {
  const violations = validatePlan(plan);
  if (violations.length > 0) throw new Error(`invalid plan: ${violations.join('; ')}`);
  const resumed = await loadState(plan.state_file);
  const state = resumed ?? initialState(plan);
  if (resumed !== null) {
    if (resumed.goal !== plan.goal || resumed.route !== plan.route) throw new Error('state file belongs to a different goal or route');
    if (resumed.status === 'done') return resumed;
    if (resumed.status === 'blocked') {
      // blocked -> previous state only when the owner supplies new decisions.
      const fresh = (plan.owner_decisions ?? []).filter(decision => !resumed.handoff.user_decisions.includes(decision));
      if (fresh.length === 0 || resumed.next_stage === null) return resumed;
      state.handoff.user_decisions.push(...fresh);
      state.handoff.blockers = [];
      if (state.next_stage === 'clarify') state.next_stage = stageAfterClarify(plan);
    }
    state.owner_interventions += 1;
    state.status = 'running';
  }
  if (plan.mode !== 'execute') {
    state.status = 'manual';
    state.stop_reason = 'manual mode: hand the next stage prompt to the owner';
    return state;
  }

  const signal = options.signal ?? new AbortController().signal;
  let ranThisInvocation = 0;
  while (state.status === 'running' && state.next_stage !== null) {
    const stage: Stage = state.next_stage;
    if (signal.aborted) { stop(state, 'cancelled', 'cancelled by the owner'); break; }
    if (options.stages_per_invocation !== undefined && ranThisInvocation >= options.stages_per_invocation) {
      state.status = 'paused-for-owner';
      state.stop_reason = `owner invokes ${skillFor[stage]} next`;
      state.handoff.next_action = { action: nextStagePrompt(state) ?? '', owner: 'owner' };
      break;
    }
    if (state.iterations >= plan.budget.max_iterations) { stop(state, 'blocked', `iteration budget of ${plan.budget.max_iterations} reached`); break; }
    if (state.cost_usd > plan.budget.max_cost_usd) { stop(state, 'blocked', `cost budget of $${plan.budget.max_cost_usd} exceeded`); break; }
    if (plan.risk === 'uncertain' && (stage === 'build' || stage === 'verify')) { stop(state, 'blocked', 'risk is uncertain; the owner classifies it before any change'); break; }
    const runner = runners[stage];
    if (runner === undefined) { stop(state, 'blocked', `no tool available for ${stage} (${skillFor[stage]}); grant access or run it manually`); break; }

    let result: StageResult;
    try {
      result = await runner(stage, structuredClone(state.handoff), { signal, round: state.review_rounds + 1 });
    } catch (error: any) {
      state.iterations += 1;
      if (signal.aborted) {
        state.history.push({ stage, round: state.review_rounds + 1, outcome: 'error', cost_usd: 0, reason: 'cancelled mid-stage' });
        stop(state, 'cancelled', 'cancelled by the owner during a stage; it reruns on resume');
      } else {
        const message = String(error?.message ?? error);
        state.history.push({ stage, round: state.review_rounds + 1, outcome: 'error', cost_usd: 0, reason: message });
        state.handoff.failures.push(`${stage}: ${message}`);
        stop(state, 'blocked', `${stage} failed: ${message}`);
      }
      await saveState(plan.state_file, state);
      break;
    }
    state.iterations += 1;
    ranThisInvocation += 1;
    const cost = result.cost_usd ?? 0;
    state.cost_usd = Math.round((state.cost_usd + cost) * 1e6) / 1e6;
    const rejected = unauthorizedActions(result.requested_actions, plan.granted_actions);
    if (rejected.length > 0) {
      state.history.push({ stage, round: state.review_rounds + 1, outcome: 'rejected', cost_usd: cost, reason: `unauthorized: ${rejected.join(', ')}` });
      state.handoff = mergeHandoff(state.handoff, result.handoff);
      stop(state, 'blocked', `${stage} requested ${rejected.join(', ')} without owner authorization; nothing was done`);
      await saveState(plan.state_file, state);
      break;
    }
    state.history.push({ stage, round: stage === 'verify' ? state.review_rounds + 1 : state.review_rounds, outcome: result.outcome, cost_usd: cost, reason: result.reason ?? '' });
    state.handoff = mergeHandoff(state.handoff, result.handoff);
    transition(plan, state, stage, result);
    if (state.status === 'running') {
      if (state.cost_usd > plan.budget.max_cost_usd) stop(state, 'blocked', `cost budget of $${plan.budget.max_cost_usd} exceeded after ${stage}`);
      else state.handoff.next_action = { action: `run ${state.next_stage}`, owner: 'executor' };
    }
    await saveState(plan.state_file, state);
  }
  if (state.status !== 'running') await saveState(plan.state_file, state);
  return state;
}

// ---- Merge-risk routing in shadow mode (PER-324, using PER-326's assessment) ----
// After verification, the opt-in executor can record where the merge-risk
// assessment would route the change. It is a record only: it never grants
// 'merge' or 'pull-request', never changes the plan's granted actions, and an
// assessment for another revision is refused so a mitigation always triggers
// a fresh assessment.


export interface ShadowMergeRecord {
  mode: 'shadow';
  revision: string;
  route: MergeRiskAssessment['route'] | null;
  overall: MergeRiskAssessment['overall'] | null;
  reason: string;
  owner_action: string;
  performed: [];
}

export function shadowMergeRoute(state: ExecutionState, assessment: MergeRiskAssessment | WorkPackageAssessment, currentRevision: string): ShadowMergeRecord {
  const verified = state.history.some(entry => entry.stage === 'verify' && entry.outcome === 'ok');
  if ('revision' in assessment) {
    const stale = assessmentApplies(assessment, currentRevision);
    if (stale !== null) return { mode: 'shadow', revision: currentRevision, route: null, overall: null, reason: stale, owner_action: 'assess merge risk again on the current revision', performed: [] };
  }
  if (!verified) return { mode: 'shadow', revision: currentRevision, route: null, overall: null, reason: 'no verify stage passed yet; merge risk is assessed after verification', owner_action: 'run verification first', performed: [] };
  const route = assessment.route;
  const owner_action = route === 'advisory-eligible'
    ? 'a maintainer may approve; the executor opens no pull request and merges nothing'
    : route === 'human-review'
      ? 'request a human review; nothing is merged'
      : `resolve before merge: ${'required_before_merge' in assessment ? assessment.required_before_merge.join('; ') || assessment.route_reason : assessment.reasons.join('; ')}`;
  return { mode: 'shadow', revision: currentRevision, route, overall: assessment.overall, reason: 'route_reason' in assessment ? assessment.route_reason : assessment.reasons.join('; ') || 'every repository assessed', owner_action, performed: [] };
}
