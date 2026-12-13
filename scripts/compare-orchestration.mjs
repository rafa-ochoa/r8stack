#!/usr/bin/env node
// Runs the fixed-task comparison of manual delivery-flow versus the opt-in
// executor and writes the result. No model is called.
// Usage: node scripts/compare-orchestration.mjs [tasks.json] [out.json]
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareOrchestration } from '../src/orchestration-comparison.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tasksPath = resolve(process.argv[2] ?? `${root}/examples/orchestration/fixed-tasks.json`);
const outPath = resolve(process.argv[3] ?? `${root}/docs/evaluations/delivery-flow-orchestration/comparison.json`);

const { tasks } = JSON.parse(await readFile(tasksPath, 'utf8'));
const comparison = await compareOrchestration(tasks, 3);
// Orchestration time varies by machine; keep the committed record stable.
for (const row of comparison.tasks) { delete row.manual.orchestration_ms; delete row.opt_in.orchestration_ms; }
const { manual, opt_in } = comparison.totals;
console.log(`tasks: ${comparison.totals.task_count}, runs per arm: ${comparison.runs_per_arm}`);
console.log(`manual: ${manual.correct} correct, ${manual.owner_interventions} owner interventions, ${manual.guarded_actions_performed} guarded actions, median ${manual.median_orchestration_ms.toFixed(2)} ms, $${manual.model_cost_usd}`);
console.log(`opt-in: ${opt_in.correct} correct, ${opt_in.owner_interventions} owner interventions, ${opt_in.guarded_actions_performed} guarded actions, median ${opt_in.median_orchestration_ms.toFixed(2)} ms, $${opt_in.model_cost_usd}`);
delete manual.median_orchestration_ms; delete opt_in.median_orchestration_ms;
await writeFile(outPath, `${JSON.stringify(comparison, null, 2)}\n`);
console.log(`wrote ${outPath}`);
