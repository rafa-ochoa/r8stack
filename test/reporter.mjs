// Test reporter for `pnpm test`: groups results under a plain-language
// heading per test file and shows durations in seconds.
// Usage: node --test --test-reporter=./test/reporter.mjs test/*.test.mjs
import { basename } from 'node:path';
import { inspect } from 'node:util';

// One line per test file: what the area is, for someone new to the repository.
export const AREAS = {
  'agent-adapters': 'Paid agent runs: running Claude Code or Codex on a case and recording what happened',
  'architecture-audit': 'Architecture audit: coupling, shallow modules and test seams, with each refactor as a hypothesis to validate',
  autonomy: 'Opt-in autonomy: least-privilege rules for workers and a coordinator that writes no code',
  build: 'Build: turning the TypeScript CLI into plain JavaScript for installs',
  feasibility: 'Feasibility gate: can each candidate architecture do what the approved requirements need, proven on real devices',
  'content-demos': 'Demos: the scripted stories shown by `pnpm run try`',
  'content-report': 'Weekly content report: views, stars and installs, with no tracking of users',
  'context-audit': 'Instruction audit: what CLAUDE.md, AGENTS.md and skills cost, and what is stale, duplicated or contradictory',
  'context-bundle': 'Context bundles: picking approved decisions to hand an agent before a task',
  contract: 'Project contracts: which capabilities need which proof, and who may change the rules',
  corpus: 'Evaluation cases: the example tasks used to compare runs with and without a skill',
  dashboard: 'Dashboard: the static page built from local records',
  'decision-index': 'Decision index: finding past decisions by date and theme',
  decisions: 'Decision notes: capturing decisions from drafts and commits',
  'delivery-executor': 'Delivery-flow automation: the opt-in mode that moves a task through its stages',
  'deployment-smoke': 'Post-deploy check: confirming the site serves the approved commit',
  'doc-pilot': 'Documentation pilot: the 8-week trial log and its continue/stop rules',
  doctor: '`r8stack doctor`: checking that a project is ready to use r8stack',
  evidence: 'Receipts: deciding whether a recorded check still proves anything for this commit',
  feasibility: 'Feasibility: checking that what a plan depends on really works before building it',
  'feature-map': 'Feature maps: describing a feature as states, actions and rules',
  fidelity: 'Design fidelity: comparing the built screen with the approved prototype',
  'frontend-check': 'Browser checks: opening real pages to find layout, accessibility and behavior bugs',
  'frontend-regressions': 'Frontend regressions: sanitized product defects and a processing flow, checked in a real browser',
  'github-action': 'GitHub Action: running r8stack on pull requests',
  'guardrail-pilot': 'Guardrail pilot: code rules with a list of known old violations',
  'guardrail-review': 'Guardrail review: the regular check-up of every code rule',
  'independent-review': 'Independent review: a second agent reviewing the work, scored on evidence',
  'lifecycle-hooks': 'Agent hooks: lint after an edit, tests when the agent says it is done, nothing at session end',
  'init-config': '`r8stack init`: creating the list of allowed checks from package.json',
  'installation-docs': 'Install docs: every install command and manifest points at something real',
  'maintainability-review': 'Maintainability review: spotting needless abstractions, workarounds and weak tests in a diff',
  'merge-risk': 'Merge risk: five separate risk ratings and where a change should go next (advisory only)',
  'merge-risk-policy': 'Merge-risk policy: whether a change is ready for a person to decide, needs a look, or must stop, measured in trial mode',
  'oxlint-candidates': 'Lint rule trial: measuring single Oxlint rules before any of them can block',
  'intent-drift': 'Scope drift: noticing when a branch strays from the approved ticket',
  invariants: 'Project rules: the registry of rules that must always hold',
  prototype: 'Prototypes: design variants and which one a person approved',
  provenance: 'Third-party code and assets: licenses, credit and reasons for each one',
  'receipt-summary': 'PR summary: the text posted on a pull request from a receipt',
  'regression-proof': 'Regression proof: breaking the code on purpose to show a test catches it',
  'review-packet': 'Reviewer packet: what an independent reviewer sees, how findings are settled, who must approve',
  'repository-audit': 'Repository audit: broken paths, commands and links in the docs',
  'review-mining': 'Review comment mining: turning repeated review feedback into rule ideas',
  'review-triggers': 'Required human review: which changes need a named person to look',
  runner: '`r8stack verify` and `next`: running allowed checks and saying what to do next',
  'shadow-mode': 'Trial mode: running a new rule quietly before it can block anything',
  'validate-skill-evaluations': 'Skill validator: each skill has the tests and docs it needs',
  requirements: 'Requirement refinement: questions for the owner, one at a time, before any code',
  'report-pages': 'Report pages: every report as a static page with the verdict first, checked at 320 px, in dark mode and with axe',
  reporter: 'Test output: the headings and timings you are reading now',
  'verification-trust': 'Verification integrity: the trusted config decides what must run, and policy changes need someone else',
  'visual-history': 'Screenshot history: saving how a feature looked at each commit',
};

export function seconds(ms) {
  if (typeof ms !== 'number' || Number.isNaN(ms)) return '';
  const s = ms / 1000;
  if (s < 0.01) return '<0.01s';
  if (s < 10) return `${s.toFixed(2)}s`;
  return `${s.toFixed(1)}s`;
}

function area(file) {
  if (!file) return undefined;
  const name = basename(file).replace(/\.test\.mjs$/, '');
  return AREAS[name] ?? name;
}

const color = process.stdout.isTTY && !process.env.NO_COLOR
  ? { green: s => `\x1b[32m${s}\x1b[39m`, red: s => `\x1b[31m${s}\x1b[39m`, gray: s => `\x1b[90m${s}\x1b[39m`, yellow: s => `\x1b[33m${s}\x1b[39m`, bold: s => `\x1b[1m${s}\x1b[22m` }
  : { green: s => s, red: s => s, gray: s => s, yellow: s => s, bold: s => s };

export default async function* reporter(source) {
  let currentArea;
  const failures = [];
  const summary = {};
  for await (const { type, data } of source) {
    if (type === 'test:pass' || type === 'test:fail') {
      if (data.details?.type === 'suite' && data.nesting === 0 && !data.file) continue;
      const heading = area(data.file);
      if (data.nesting === 0 && heading && heading !== currentArea) {
        currentArea = heading;
        yield `\n${color.bold(heading)}\n`;
      }
      const indent = '  '.repeat(data.nesting + 1);
      const time = color.gray(`(${seconds(data.details?.duration_ms)})`);
      if (data.skip !== undefined) {
        yield `${indent}${color.yellow('-')} ${data.name} ${color.gray(`skipped${typeof data.skip === 'string' ? `: ${data.skip}` : ''}`)}\n`;
      } else if (data.todo !== undefined) {
        yield `${indent}${color.yellow('-')} ${data.name} ${color.gray('todo')}\n`;
      } else if (type === 'test:pass') {
        yield `${indent}${color.green('✔')} ${data.name} ${time}\n`;
      } else {
        yield `${indent}${color.red('✖')} ${data.name} ${time}\n`;
        failures.push({ heading, name: data.name, file: data.file, error: data.details?.error });
      }
    } else if (type === 'test:stderr' || type === 'test:stdout') {
      yield data.message;
    } else if (type === 'test:diagnostic' && data.nesting === 0) {
      const match = /^(\w+) (.+)$/.exec(data.message);
      if (match) summary[match[1]] = match[2];
      else yield `${color.gray(data.message)}\n`;
    }
  }
  for (const failure of failures) {
    yield `\n${color.red('✖ Failed:')} ${failure.heading ?? ''}\n  ${failure.name}\n  ${color.gray(failure.file ?? '')}\n`;
    const error = failure.error?.cause ?? failure.error;
    yield `${inspect(error, { colors: Boolean(process.stdout.isTTY), depth: 4 }).replace(/^/gm, '    ')}\n`;
  }
  const n = key => Number(summary[key] ?? 0);
  const parts = [`${n('pass')} passed`];
  if (n('fail')) parts.push(color.red(`${n('fail')} failed`));
  if (n('skipped')) parts.push(`${n('skipped')} skipped`);
  if (n('todo')) parts.push(`${n('todo')} todo`);
  if (n('cancelled')) parts.push(color.red(`${n('cancelled')} cancelled`));
  yield `\n${color.bold(`${n('tests')} tests:`)} ${parts.join(', ')} in ${seconds(Number(summary.duration_ms))}\n`;
}
