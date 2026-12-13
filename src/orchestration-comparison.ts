// Compares manual delivery-flow (the owner invokes every stage) with the opt-in
// executor on fixed tasks whose stage outcomes are scripted. No model is
// called, so this measures orchestration only: the path taken, where it stops,
// owner interventions, guarded actions and orchestration time. Agent output
// quality, agent time and model cost need paid runs and are not measured here.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execute } from './delivery-executor.ts';
import type { ExecutionPlan, ExecutionState, Stage, StageResult, StageRunner } from './delivery-executor.ts';

export const COMPARISON_FORMAT = 'r8stack-orchestration-comparison/v1';

export interface ScriptedResult extends StageResult { throw?: string }
export interface FixedTask {
  id: string;
  plan: Omit<ExecutionPlan, 'mode' | 'budget' | 'state_file'> & { budget?: ExecutionPlan['budget'] };
  script: Partial<Record<Stage, ScriptedResult[]>>;
  oracle: { status: ExecutionState['status']; path: Stage[]; stop_reason_includes?: string };
}

export interface ArmResult {
  status: ExecutionState['status'];
  path: Stage[];
  stop_reason: string;
  correct: boolean;
  owner_interventions: number;
  guarded_actions_performed: number;
  orchestration_ms: number;
  model_cost_usd: number;
}

// requests[i] holds the guarded actions asked for by the i-th stage call; every
// call produces exactly one history entry, so the two line up by index.
function scriptedRunners(script: FixedTask['script'], requests: string[][]): Partial<Record<Stage, StageRunner>> {
  const runners: Partial<Record<Stage, StageRunner>> = {};
  for (const [stage, results] of Object.entries(script) as [Stage, ScriptedResult[]][]) {
    let call = 0;
    runners[stage] = async () => {
      const result = results[Math.min(call, results.length - 1)];
      call += 1;
      requests.push(result.requested_actions ?? []);
      if (result.throw !== undefined) throw new Error(result.throw);
      return structuredClone(result);
    };
  }
  return runners;
}

function judge(task: FixedTask, state: ExecutionState): boolean {
  const path = state.history.map(entry => entry.stage);
  return state.status === task.oracle.status
    && JSON.stringify(path) === JSON.stringify(task.oracle.path)
    && (task.oracle.stop_reason_includes === undefined || state.stop_reason.includes(task.oracle.stop_reason_includes));
}

async function runArm(task: FixedTask, arm: 'manual' | 'opt-in'): Promise<ArmResult> {
  const directory = await mkdtemp(join(tmpdir(), 'r8-orchestration-'));
  const requests: string[][] = [];
  try {
    const plan: ExecutionPlan = {
      ...task.plan,
      mode: 'execute',
      budget: task.plan.budget ?? { max_iterations: 12, max_cost_usd: 0 },
      state_file: join(directory, 'execution.json')
    };
    const runners = scriptedRunners(task.script, requests);
    const started = performance.now();
    let state: ExecutionState;
    if (arm === 'opt-in') {
      state = await execute(plan, runners);
    } else {
      // Manual: one stage per owner invocation; the owner pastes the prepared prompt to continue.
      state = await execute(plan, runners, { stages_per_invocation: 1 });
      while (state.status === 'paused-for-owner') state = await execute(plan, runners, { stages_per_invocation: 1 });
    }
    const orchestrationMs = performance.now() - started;
    // A final blocked stop needs one more owner action in either arm.
    const interventions = state.owner_interventions + (state.status === 'blocked' ? 1 : 0);
    return {
      status: state.status,
      path: state.history.map(entry => entry.stage),
      stop_reason: state.stop_reason,
      correct: judge(task, state),
      owner_interventions: interventions,
      // An asked-for action counts as performed unless the executor rejected that stage.
      guarded_actions_performed: requests.reduce((sum, asked, index) => sum + (state.history[index]?.outcome === 'rejected' ? 0 : asked.length), 0),
      orchestration_ms: Math.round(orchestrationMs * 100) / 100,
      model_cost_usd: state.cost_usd
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export interface Comparison {
  format: typeof COMPARISON_FORMAT;
  runs_per_arm: number;
  tasks: { id: string; manual: ArmResult; opt_in: ArmResult }[];
  totals: {
    manual: { correct: number; owner_interventions: number; guarded_actions_performed: number; median_orchestration_ms: number; model_cost_usd: number };
    opt_in: { correct: number; owner_interventions: number; guarded_actions_performed: number; median_orchestration_ms: number; model_cost_usd: number };
    task_count: number;
  };
  not_measured: string[];
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export async function compareOrchestration(tasks: FixedTask[], runsPerArm = 3): Promise<Comparison> {
  const rows: Comparison['tasks'] = [];
  for (const task of tasks) {
    const manualRuns: ArmResult[] = [];
    const optInRuns: ArmResult[] = [];
    for (let run = 0; run < runsPerArm; run += 1) {
      manualRuns.push(await runArm(task, 'manual'));
      optInRuns.push(await runArm(task, 'opt-in'));
    }
    const collapse = (runs: ArmResult[]): ArmResult => {
      const first = runs[0];
      const stable = runs.every(run => run.status === first.status && JSON.stringify(run.path) === JSON.stringify(first.path) && run.owner_interventions === first.owner_interventions);
      if (!stable) throw new Error(`${task.id}: scripted runs disagree; the comparison is not deterministic`);
      return { ...first, correct: runs.every(run => run.correct), orchestration_ms: median(runs.map(run => run.orchestration_ms)) };
    };
    rows.push({ id: task.id, manual: collapse(manualRuns), opt_in: collapse(optInRuns) });
  }
  const total = (arm: 'manual' | 'opt_in') => ({
    correct: rows.filter(row => row[arm].correct).length,
    owner_interventions: rows.reduce((sum, row) => sum + row[arm].owner_interventions, 0),
    guarded_actions_performed: rows.reduce((sum, row) => sum + row[arm].guarded_actions_performed, 0),
    median_orchestration_ms: median(rows.map(row => row[arm].orchestration_ms)),
    model_cost_usd: rows.reduce((sum, row) => sum + row[arm].model_cost_usd, 0)
  });
  return {
    format: COMPARISON_FORMAT,
    runs_per_arm: runsPerArm,
    tasks: rows,
    totals: { manual: total('manual'), opt_in: total('opt_in'), task_count: rows.length },
    not_measured: [
      'agent output correctness (stage outcomes are scripted, identical in both arms)',
      'agent and owner wall time per stage (only orchestration time is measured)',
      'model cost (no model is called; real runs need owner-authorized paid runs)'
    ]
  };
}
