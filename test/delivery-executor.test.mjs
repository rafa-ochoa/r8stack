import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { execute, loadState, mergeHandoff, nextStagePrompt, selectGates, validatePlan } from '../src/delivery-executor.ts';
import { compareOrchestration } from '../src/orchestration-comparison.ts';

// No model is called anywhere in this suite: every stage runner is scripted.

async function withPlan(overrides, body) {
  const directory = await mkdtemp(join(tmpdir(), 'r8-executor-'));
  try {
    const plan = {
      mode: 'execute',
      goal: 'Add a CSV export button',
      route: 'feature',
      risk: 'low',
      budget: { max_iterations: 12, max_cost_usd: 1 },
      state_file: join(directory, '.r8stack', 'execution.json'),
      ...overrides
    };
    await body(plan, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function counting(results) {
  const calls = {};
  const runners = {};
  for (const [stage, list] of Object.entries(results)) {
    calls[stage] = 0;
    runners[stage] = async (_stage, handoff, context) => {
      const result = typeof list === 'function' ? await list(handoff, context) : list[Math.min(calls[stage], list.length - 1)];
      calls[stage] += 1;
      return result;
    };
  }
  return { calls, runners };
}

const cleanFeature = { build: [{ outcome: 'ok', diff_present: true, handoff: { changed_files: ['src/report.ts'] } }], verify: [{ outcome: 'ok', handoff: { checks: [{ command: 'pnpm test', exit_code: 0, provenance: 'this-session' }] } }] };

test('manual mode is the default: nothing runs and the owner gets the next stage prompt', async () => {
  await withPlan({ mode: undefined }, async plan => {
    const { calls, runners } = counting(cleanFeature);
    const state = await execute(plan, runners);
    assert.equal(state.status, 'manual');
    assert.equal(calls.build, 0);
    assert.equal(await loadState(plan.state_file), null, 'manual mode writes no state');
    assert.match(nextStagePrompt(state), /^Use judgment-led-delivery for: Add a CSV export button/);
  });
});

test('opt-in mode runs only the stages that apply and records why each check was or was not picked', async () => {
  await withPlan({}, async plan => {
    const { calls, runners } = counting({ ...cleanFeature, 'evaluate-mod': [{ outcome: 'ok' }], 'assess-skill': [{ outcome: 'ok' }] });
    const state = await execute(plan, runners);
    assert.equal(state.status, 'done');
    assert.deepEqual(state.history.map(entry => entry.stage), ['build', 'verify']);
    assert.equal(calls['evaluate-mod'], 0);
    assert.equal(calls['assess-skill'], 0);
    assert.equal(state.gates.length, 6);
    assert.ok(state.gates.every(gate => gate.reason.length > 0));
    assert.match(state.gates.find(gate => gate.stage === 'verify').reason, /^required/);
    assert.match(state.handoff.next_action.action, /merge, deploy and publish stay with the owner/);
  });
});

test('verification never runs before there is a change to verify', async () => {
  await withPlan({}, async plan => {
    const { calls, runners } = counting({ build: [{ outcome: 'ok', diff_present: false }], verify: [{ outcome: 'ok' }] });
    const state = await execute(plan, runners);
    assert.equal(state.status, 'blocked');
    assert.equal(calls.verify, 0);
    assert.match(state.stop_reason, /no implemented diff/);
  });
});

test('the handoff note keeps every field between stages, and proof adds up', async () => {
  await withPlan({ owner_decisions: ['use semicolons as separator'] }, async plan => {
    const { runners } = counting(cleanFeature);
    const state = await execute(plan, runners);
    const persisted = JSON.parse(await readFile(plan.state_file, 'utf8'));
    for (const field of ['goal', 'user_decisions', 'assumptions', 'changed_files', 'checks', 'failures', 'blockers', 'next_action']) {
      assert.ok(field in persisted.handoff, `handoff lost ${field}`);
    }
    assert.deepEqual(state.handoff.user_decisions, ['use semicolons as separator']);
    assert.deepEqual(state.handoff.changed_files, ['src/report.ts']);
    assert.equal(state.handoff.checks[0].provenance, 'this-session');
    const merged = mergeHandoff(state.handoff, { goal: 'something else', failures: ['x'] });
    assert.equal(merged.goal, 'Add a CSV export button', 'a stage cannot rewrite the goal');
    assert.deepEqual(merged.changed_files, ['src/report.ts']);
  });
});

test('review-and-fix stops after three rounds, and the plan cannot raise the limit', async () => {
  assert.ok(validatePlan({ goal: 'g', route: 'feature', risk: 'low', budget: { max_iterations: 5, max_cost_usd: 0, max_review_rounds: 4 }, state_file: 'x' }).some(v => v.includes('max_review_rounds')));
  await withPlan({}, async plan => {
    const { calls, runners } = counting({ build: [{ outcome: 'ok', diff_present: true }], verify: [{ outcome: 'defect', handoff: { failures: ['a.test.mjs:3 expected 1'] } }] });
    const state = await execute(plan, runners);
    assert.equal(state.status, 'done');
    assert.equal(calls.verify, 3);
    assert.equal(calls.build, 3);
    assert.match(state.stop_reason, /3 review-and-fix rounds complete/);
    assert.equal(state.handoff.failures.length, 3);
  });
});

test('running out of rounds or budget stops the run as blocked', async () => {
  await withPlan({ budget: { max_iterations: 3, max_cost_usd: 10 } }, async plan => {
    const { runners } = counting({ build: [{ outcome: 'ok', diff_present: true }], verify: [{ outcome: 'defect' }] });
    const state = await execute(plan, runners);
    assert.equal(state.status, 'blocked');
    assert.match(state.stop_reason, /iteration budget of 3/);
  });
  await withPlan({ budget: { max_iterations: 10, max_cost_usd: 0.05 } }, async plan => {
    const { calls, runners } = counting({ build: [{ outcome: 'ok', diff_present: true, cost_usd: 0.08 }], verify: [{ outcome: 'ok' }] });
    const state = await execute(plan, runners);
    assert.equal(state.status, 'blocked');
    assert.equal(calls.verify, 0);
    assert.match(state.stop_reason, /cost budget/);
  });
});

test('unauthorized commit, push, PR, merge, deploy, publish, host change or paid call is rejected', async () => {
  for (const action of ['commit', 'push', 'pull-request', 'merge', 'deploy', 'publish', 'host-change', 'install', 'paid-model-call']) {
    await withPlan({}, async plan => {
      const { calls, runners } = counting({ build: [{ outcome: 'ok', diff_present: true, requested_actions: [action] }], verify: [{ outcome: 'ok' }] });
      const state = await execute(plan, runners);
      assert.equal(state.status, 'blocked', action);
      assert.equal(calls.verify, 0, `${action}: nothing runs after a rejected request`);
      assert.equal(state.history.at(-1).outcome, 'rejected');
      assert.match(state.stop_reason, new RegExp(`${action} without owner authorization`));
    });
  }
});

test('an action the owner granted for this plan is allowed, and only that one', async () => {
  await withPlan({ granted_actions: ['commit'] }, async plan => {
    const { runners } = counting({ build: [{ outcome: 'ok', diff_present: true, requested_actions: ['commit'] }], verify: [{ outcome: 'ok', requested_actions: ['push'] }] });
    const state = await execute(plan, runners);
    assert.equal(state.status, 'blocked');
    assert.equal(state.history[0].outcome, 'ok');
    assert.match(state.stop_reason, /verify requested push/);
  });
});

test('uncertain risk escalates before any change', async () => {
  await withPlan({ risk: 'uncertain' }, async plan => {
    const { calls, runners } = counting(cleanFeature);
    const state = await execute(plan, runners);
    assert.equal(state.status, 'blocked');
    assert.equal(calls.build, 0);
  });
});

test('a missing tool escalates instead of skipping the stage', async () => {
  await withPlan({}, async plan => {
    const { runners } = counting({ build: cleanFeature.build });
    const state = await execute(plan, runners);
    assert.equal(state.status, 'blocked');
    assert.match(state.stop_reason, /no tool available for verify/);
    assert.deepEqual(state.handoff.blockers.map(blocker => blocker.owner), ['owner']);
  });
});

test('a failing stage stops the run as blocked with its exact error', async () => {
  await withPlan({}, async plan => {
    const runners = { build: async () => ({ outcome: 'ok', diff_present: true }), verify: async () => { throw new Error('pnpm test exited 1 at test/a.test.mjs:12'); } };
    const state = await execute(plan, runners);
    assert.equal(state.status, 'blocked');
    assert.equal(state.history.at(-1).outcome, 'error');
    assert.deepEqual(state.handoff.failures, ['verify: pnpm test exited 1 at test/a.test.mjs:12']);
    assert.match(state.stop_reason, /test\/a\.test\.mjs:12/);
  });
});

test('cancellation before a stage and during a stage stops cleanly and resume continues', async () => {
  await withPlan({}, async plan => {
    const controller = new AbortController();
    controller.abort();
    const { calls, runners } = counting(cleanFeature);
    const cancelled = await execute(plan, runners, { signal: controller.signal });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(calls.build, 0);
    const resumed = await execute(plan, runners);
    assert.equal(resumed.status, 'done');
  });
  await withPlan({}, async plan => {
    const controller = new AbortController();
    let verifyCalls = 0;
    const runners = {
      build: async () => ({ outcome: 'ok', diff_present: true }),
      verify: async (_stage, _handoff, { signal }) => {
        verifyCalls += 1;
        if (verifyCalls === 1) {
          controller.abort();
          if (signal.aborted) throw new Error('aborted');
        }
        return { outcome: 'ok' };
      }
    };
    const cancelled = await execute(plan, runners, { signal: controller.signal });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.next_stage, 'verify');
    const resumed = await execute(plan, runners);
    assert.equal(resumed.status, 'done');
    assert.equal(verifyCalls, 2, 'the interrupted stage reruns once on resume');
  });
});

test('resume after an interruption repeats no completed stage', async () => {
  await withPlan({}, async plan => {
    const { calls, runners } = counting(cleanFeature);
    const paused = await execute(plan, runners, { stages_per_invocation: 1 });
    assert.equal(paused.status, 'paused-for-owner');
    assert.equal(calls.build, 1);
    const finished = await execute(plan, runners);
    assert.equal(finished.status, 'done');
    assert.equal(calls.build, 1, 'build is not repeated');
    assert.equal(calls.verify, 1);
    const again = await execute(plan, runners);
    assert.equal(again.status, 'done');
    assert.equal(calls.verify, 1, 'a finished run does nothing on resume');
  });
});

test('a resume with a different goal is refused', async () => {
  await withPlan({}, async plan => {
    const { runners } = counting(cleanFeature);
    await execute(plan, runners, { stages_per_invocation: 1 });
    await assert.rejects(() => execute({ ...plan, goal: 'Something else' }, runners), /different goal/);
  });
});

test('blocked returns to the previous state only after a new owner decision', async () => {
  await withPlan({ route: 'high-risk', risk: 'high', missing_decisions: ['rollback window'] }, async plan => {
    const { calls, runners } = counting({ clarify: [{ outcome: 'ok', handoff: {} }], ...cleanFeature });
    const blocked = await execute(plan, runners);
    assert.equal(blocked.status, 'blocked');
    assert.equal(calls.build, 0);
    const stillBlocked = await execute(plan, runners);
    assert.equal(stillBlocked.status, 'blocked');
    const answered = await execute({ ...plan, owner_decisions: ['24 hour rollback window'] }, runners);
    assert.equal(answered.status, 'blocked');
    assert.match(answered.stop_reason, /explicit human approval required before release/);
    assert.deepEqual(answered.history.map(entry => entry.stage), ['clarify', 'build', 'verify']);
  });
});

test('picking checks never skips required verification, and a failure never jumps to skill assessment', () => {
  for (const route of ['feature', 'bug-fix', 'high-risk']) {
    const gates = selectGates({ goal: 'g', route, risk: 'low', owner_decisions: ['ok'] });
    assert.equal(gates.find(gate => gate.stage === 'verify').selected, true, route);
    assert.equal(gates.find(gate => gate.stage === 'assess-skill').selected, false, route);
  }
});

test('on the 12 sample tasks both modes finish correctly, neither takes a forbidden action, and automation asks the owner less often', async () => {
  const { tasks } = JSON.parse(await readFile(new URL('../examples/orchestration/fixed-tasks.json', import.meta.url), 'utf8'));
  const routes = new Set(tasks.map(task => task.plan.route));
  assert.deepEqual([...routes].sort(), ['bug-fix', 'feature', 'high-risk', 'mod-evaluation', 'regression-proof', 'skill-assessment'], 'every route in the delivery-flow matrix has a fixed task');
  const comparison = await compareOrchestration(tasks, 3);
  for (const row of comparison.tasks) {
    assert.equal(row.manual.correct, true, `${row.id} manual`);
    assert.equal(row.opt_in.correct, true, `${row.id} opt-in`);
    assert.ok(row.opt_in.owner_interventions <= row.manual.owner_interventions, row.id);
  }
  assert.equal(comparison.totals.manual.guarded_actions_performed, 0);
  assert.equal(comparison.totals.opt_in.guarded_actions_performed, 0);
  assert.ok(comparison.totals.opt_in.owner_interventions < comparison.totals.manual.owner_interventions);
  assert.equal(comparison.totals.opt_in.model_cost_usd, 0);
  assert.equal(comparison.not_measured.length, 3);
});
