// Deterministic product demos (PER-358). Replays scripted steps against the
// real UI served locally, with a fixed clock, seeded randomness and outside
// requests blocked, so the same script gives the same frames. Each replay
// starts from a fresh browser context (reset). The run is repeated and the
// frames compared: a difference is a finding, not a flaky asset. Captions
// that make measurable claims need a source. Video capture is optional.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { loadPlaywright } from './frontend-check.ts';
import { resolvePageUrl } from './frontend-explore.ts';
import { openLocalContext } from './local-requests.ts';

export const DEMO_FORMAT = 'r8stack-demo-report/v1';

export interface DemoStep {
  click?: string;
  press?: string;
  fill?: { selector: string; text: string };
  wait_ms?: number;
  caption?: string;
  source?: string;
}
export interface DemoConfig {
  version: 1;
  id: string;
  url: string;
  viewport: { width: number; height: number; mobile?: boolean };
  clock: string;
  seed: number;
  steps: DemoStep[];
  runs?: number;
  reduced_motion?: boolean;
  video?: boolean;
  settle_ms?: number;
}
export interface DemoFinding { rule: string; step: number; message: string }
export interface DemoReport {
  format: typeof DEMO_FORMAT;
  id: string;
  verdict: 'passed' | 'failed' | 'skipped';
  reason?: string;
  runs: number;
  frames: { step: number; caption?: string; source?: string; file: string; sha256: string }[];
  findings: DemoFinding[];
  artifacts: string[];
  created_at: string;
}

// A caption that states a number, a percentage, a ranking or a superlative is a claim.
const CLAIM = /\d|%|\b(fastest|best|only|leading|guarantee[sd]?|zero|instant(ly)?|10x)\b|#1/i;

export function validateDemoConfig(config: unknown): string[] {
  const value = config as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['config must be an object'];
  const violations: string[] = [];
  if (value.version !== 1) violations.push('version must be 1');
  if (typeof value.id !== 'string' || !/^[a-z0-9-]+$/.test(value.id)) violations.push('id must be lowercase letters, digits and dashes');
  if (typeof value.url !== 'string' || !/^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/|file:)/.test(value.url)) violations.push('url must be a local URL (localhost or file:); demos run against the real UI served locally');
  if (!Number.isInteger(value.viewport?.width) || !Number.isInteger(value.viewport?.height)) violations.push('viewport needs width and height');
  if (typeof value.clock !== 'string' || Number.isNaN(Date.parse(value.clock))) violations.push('clock must be a fixed ISO date and time so dates on screen never change');
  if (!Number.isInteger(value.seed)) violations.push('seed must be an integer so Math.random repeats');
  if (value.runs !== undefined && !(Number.isInteger(value.runs) && value.runs >= 2 && value.runs <= 5)) violations.push('runs must be between 2 and 5 (a single run cannot show determinism)');
  if (!Array.isArray(value.steps) || value.steps.length === 0) violations.push('steps must list at least one step');
  else value.steps.forEach((step: any, index: number) => {
    const actions = [step?.click, step?.press, step?.fill, step?.wait_ms].filter(item => item !== undefined).length;
    if (actions > 1) violations.push(`steps[${index}] has more than one action`);
    if (actions === 0 && step?.caption === undefined) violations.push(`steps[${index}] needs an action or a caption`);
    if (step?.fill !== undefined && (typeof step.fill.selector !== 'string' || typeof step.fill.text !== 'string')) violations.push(`steps[${index}].fill needs selector and text`);
    if (step?.wait_ms !== undefined && !(Number.isInteger(step.wait_ms) && step.wait_ms >= 0 && step.wait_ms <= 10_000)) violations.push(`steps[${index}].wait_ms must be 0 to 10000`);
  });
  return violations;
}

export function unsourcedClaims(steps: DemoStep[]): DemoFinding[] {
  return steps.flatMap((step, index) => step.caption !== undefined && CLAIM.test(step.caption) && (step.source ?? '').trim() === ''
    ? [{ rule: 'demo:unsourced-claim', step: index + 1, message: `caption "${step.caption}" states a measurable claim without a source; link the evidence or rephrase` }]
    : []);
}

export async function runDemo(config: DemoConfig, options: { outputDir: string; baseDir: string }): Promise<DemoReport> {
  const violations = validateDemoConfig(config);
  if (violations.length > 0) throw new Error(`invalid demo config:\n- ${violations.join('\n- ')}`);
  const report: DemoReport = { format: DEMO_FORMAT, id: config.id, verdict: 'skipped', runs: 0, frames: [], findings: unsourcedClaims(config.steps), artifacts: [], created_at: new Date().toISOString() };
  const playwright = loadPlaywright();
  if (playwright === null) { report.reason = 'Playwright is not installed'; return report; }
  const outputDir = resolve(options.outputDir);
  await mkdir(outputDir, { recursive: true });
  const url = resolvePageUrl({ id: config.id, url: config.url }, options.baseDir);
  const runs = config.runs ?? 2;
  const hashes: string[][] = [];
  const browser = await playwright.chromium.launch();
  try {
    for (let run = 1; run <= runs; run += 1) {
      const recordVideo = config.video === true && run === 1 ? { dir: outputDir, size: { width: config.viewport.width, height: config.viewport.height } } : undefined;
      const context = await openLocalContext(browser, url, { viewport: { width: config.viewport.width, height: config.viewport.height }, hasTouch: config.viewport.mobile === true, reducedMotion: config.reduced_motion === false ? 'no-preference' : 'reduce', recordVideo });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error: Error) => errors.push(error.message));
      await page.clock.setFixedTime(new Date(config.clock));
      await page.addInitScript((seed: number) => {
        let state = seed >>> 0;
        Math.random = () => {
          state = (state + 0x6d2b79f5) >>> 0;
          let t = state;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }, config.seed);
      const runHashes: string[] = [];
      try {
        await page.goto(url, { waitUntil: 'load' });
        await page.waitForTimeout(config.settle_ms ?? 300);
        for (const [index, step] of config.steps.entries()) {
          if (step.click !== undefined) await page.click(step.click, { timeout: 3000 });
          if (step.press !== undefined) await page.keyboard.press(step.press);
          if (step.fill !== undefined) await page.fill(step.fill.selector, step.fill.text, { timeout: 3000 });
          await page.waitForTimeout(step.wait_ms ?? 200);
          const file = `${config.id}-run${run}-step${String(index + 1).padStart(2, '0')}.png`;
          const image = await page.screenshot({ path: join(outputDir, file) });
          const sha256 = createHash('sha256').update(image).digest('hex');
          runHashes.push(sha256);
          report.artifacts.push(file);
          if (run === 1) report.frames.push({ step: index + 1, caption: step.caption, source: step.source, file, sha256 });
        }
      } catch (error) {
        report.findings.push({ rule: 'demo:step-failed', step: runHashes.length + 1, message: `run ${run}: ${(error as Error).message.split('\n')[0]}` });
      } finally {
        const video = page.video();
        await context.close();
        if (video !== null) report.artifacts.push((await video.path()).slice(outputDir.length + 1));
      }
      for (const error of errors) report.findings.push({ rule: 'demo:runtime-errors', step: 0, message: `run ${run}: ${error}` });
      hashes.push(runHashes);
      report.runs = run;
    }
  } finally {
    await browser.close();
  }
  const first = hashes[0];
  for (let step = 0; step < first.length; step += 1) {
    const differing = hashes.slice(1).filter(run => run[step] !== first[step]).length;
    if (differing > 0) report.findings.push({ rule: 'demo:nondeterministic', step: step + 1, message: `frame differs between replays (${differing} of ${hashes.length - 1}); something on screen depends on time, randomness, network or animation` });
  }
  report.verdict = report.findings.length > 0 ? 'failed' : 'passed';
  await writeFile(join(outputDir, `${config.id}-storyboard.md`), storyboard(report));
  report.artifacts.push(`${config.id}-storyboard.md`);
  return report;
}

function storyboard(report: DemoReport): string {
  const lines = [`# Demo storyboard: ${report.id}`, '', `Verdict: **${report.verdict}** after ${report.runs} replays. Frames are from run 1; captions with a number or ranking carry their source.`, '', '| Step | Frame | Caption | Source |', '| --- | --- | --- | --- |'];
  for (const frame of report.frames) lines.push(`| ${frame.step} | ![step ${frame.step}](${frame.file}) | ${(frame.caption ?? '').replace(/\|/g, '\\|')} | ${frame.source ?? ''} |`);
  if (report.findings.length > 0) lines.push('', '## Findings', '', ...report.findings.map(finding => `- step ${finding.step}, \`${finding.rule}\`: ${finding.message}`));
  return `${lines.join('\n')}\n`;
}

export async function writeDemoReport(report: DemoReport, outputDir: string): Promise<string> {
  const path = join(resolve(outputDir), `${report.id}-demo-report.json`);
  await mkdir(resolve(outputDir), { recursive: true });
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
}

export async function readDemoConfig(path: string): Promise<DemoConfig> {
  return JSON.parse(await readFile(resolve(path), 'utf8')) as DemoConfig;
}
