// Prototype-to-production fidelity (PER-357). Loads the approved prototype
// variant and the implementation side by side at each viewport and state,
// optionally after the same interaction steps, and compares the elements the
// team named: presence, position and size within a tolerance, and selected
// computed styles. Every difference is a deterministic finding unless a
// deviation with a reason is recorded. Screenshots of both sides are kept.
// Only approved prototypes are compared (see prototype-record.ts).

import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { loadPlaywright } from './frontend-check.ts';
import type { Viewport } from './frontend-check.ts';
import { resolvePageUrl } from './frontend-explore.ts';
import { approvedVariant, validatePrototypeRecord } from './prototype-record.ts';
import type { PrototypeRecord } from './prototype-record.ts';
import { openLocalContext } from './local-requests.ts';

export const FIDELITY_FORMAT = 'r8stack-fidelity-report/v1';

export interface FidelityStep { click?: string; press?: string }
export interface FidelityState { id: string; steps?: FidelityStep[] }
export interface FidelityElement { id: string; prototype: string; implementation?: string; states?: string[] }
export interface FidelityDeviation { element: string; property: string; reason: string; viewport?: string; state?: string }
export interface FidelityConfig {
  version: 1;
  prototype_record: string;
  prototype: string;
  implementation: string;
  viewports: Viewport[];
  states: (string | FidelityState)[];
  elements: FidelityElement[];
  properties?: string[];
  compare_text?: boolean;
  tolerance_px?: number;
  settle_ms?: number;
  deviations?: FidelityDeviation[];
}

export interface FidelityFinding { rule: string; element: string; property: string; viewport: string; state: string; prototype: string; implementation: string; message: string }
export interface FidelityReport {
  format: typeof FIDELITY_FORMAT;
  verdict: 'passed' | 'failed' | 'skipped';
  reason?: string;
  variant: string | null;
  compared: number;
  findings: FidelityFinding[];
  accepted: (FidelityFinding & { reason: string })[];
  artifacts: string[];
  created_at: string;
}

const DEFAULT_PROPERTIES = ['color', 'background-color', 'font-size', 'font-weight', 'border-top-left-radius'];
const local = (url: unknown) => typeof url === 'string' && /^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/|file:)/.test(url);

export function validateFidelityConfig(config: unknown): string[] {
  const value = config as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['config must be an object'];
  const violations: string[] = [];
  if (value.version !== 1) violations.push('version must be 1');
  if (typeof value.prototype_record !== 'string') violations.push('prototype_record must point to the prototype decision record');
  for (const side of ['prototype', 'implementation']) if (!local(value[side])) violations.push(`${side} must be a local URL (localhost or file:); {variant} and {state} are filled in`);
  if (!Array.isArray(value.viewports) || value.viewports.length === 0 || value.viewports.some((viewport: any) => typeof viewport?.name !== 'string' || !Number.isInteger(viewport?.width) || !Number.isInteger(viewport?.height))) violations.push('viewports must list name, width and height');
  if (!Array.isArray(value.states) || value.states.length === 0) violations.push('states must list at least one state');
  else value.states.forEach((state: any, index: number) => {
    const id = typeof state === 'string' ? state : state?.id;
    if (typeof id !== 'string' || id === '') violations.push(`states[${index}] needs an id`);
    for (const step of (typeof state === 'object' ? state?.steps ?? [] : [])) if ([step?.click, step?.press].filter(item => item !== undefined).length !== 1) violations.push(`states[${index}].steps need exactly one of click or press each`);
  });
  if (!Array.isArray(value.elements) || value.elements.length === 0) violations.push('elements must name at least one element to compare');
  else value.elements.forEach((element: any, index: number) => { if (typeof element?.id !== 'string' || typeof element?.prototype !== 'string') violations.push(`elements[${index}] needs id and a prototype selector`); });
  if (value.tolerance_px !== undefined && !(typeof value.tolerance_px === 'number' && value.tolerance_px >= 0)) violations.push('tolerance_px must be a non-negative number');
  for (const [index, deviation] of (Array.isArray(value.deviations) ? value.deviations : []).entries()) {
    if (typeof deviation?.element !== 'string' || typeof deviation?.property !== 'string') violations.push(`deviations[${index}] needs element and property`);
    if (typeof deviation?.reason !== 'string' || deviation.reason.trim().length < 10) violations.push(`deviations[${index}].reason must explain the deviation`);
  }
  return violations;
}

interface Measured { present: boolean; visible: boolean; rect: { x: number; y: number; width: number; height: number }; styles: Record<string, string>; text: string }

async function measure(page: any, selectors: string[], properties: string[]): Promise<Measured[]> {
  return page.evaluate(({ selectors, properties }: { selectors: string[]; properties: string[] }) => selectors.map(selector => {
    const element = document.querySelector(selector);
    if (element === null) return { present: false, visible: false, rect: { x: 0, y: 0, width: 0, height: 0 }, styles: {}, text: '' };
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      present: true,
      visible: box.width > 0 && box.height > 0 && style.visibility !== 'hidden',
      rect: { x: Math.round(box.left + scrollX), y: Math.round(box.top + scrollY), width: Math.round(box.width), height: Math.round(box.height) },
      styles: Object.fromEntries(properties.map(property => [property, style.getPropertyValue(property)])),
      text: (element.textContent ?? '').replace(/\s+/g, ' ').trim()
    };
  }), { selectors, properties });
}

export async function checkFidelity(config: FidelityConfig, options: { outputDir: string; baseDir: string }): Promise<FidelityReport> {
  const violations = validateFidelityConfig(config);
  if (violations.length > 0) throw new Error(`invalid fidelity config:\n- ${violations.join('\n- ')}`);
  const report: FidelityReport = { format: FIDELITY_FORMAT, verdict: 'skipped', variant: null, compared: 0, findings: [], accepted: [], artifacts: [], created_at: new Date().toISOString() };
  const record = JSON.parse(await readFile(resolve(options.baseDir, config.prototype_record), 'utf8')) as PrototypeRecord;
  const recordViolations = validatePrototypeRecord(record);
  if (recordViolations.length > 0) throw new Error(`invalid prototype record:\n- ${recordViolations.join('\n- ')}`);
  report.variant = approvedVariant(record);
  if (report.variant === null) { report.reason = `prototype decision is ${record.decision.status}; fidelity is only checked against an approved variant`; return report; }
  const playwright = loadPlaywright();
  if (playwright === null) { report.reason = 'Playwright is not installed'; return report; }

  const outputDir = resolve(options.outputDir);
  await mkdir(outputDir, { recursive: true });
  const properties = config.properties ?? DEFAULT_PROPERTIES;
  const tolerance = config.tolerance_px ?? 2;
  const states = config.states.map(state => typeof state === 'string' ? { id: state } : state);
  const fill = (template: string, state: string) => template.replaceAll('{variant}', encodeURIComponent(report.variant!)).replaceAll('{state}', encodeURIComponent(state));
  const browser = await playwright.chromium.launch();
  try {
    for (const viewport of config.viewports) {
      for (const state of states) {
        const sides: Measured[][] = [];
        for (const side of ['prototype', 'implementation'] as const) {
          const sideUrl = resolvePageUrl({ id: side, url: fill(config[side], state.id) }, options.baseDir);
          const context = await openLocalContext(browser, sideUrl, { viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.mobile === true, reducedMotion: 'reduce' });
          try {
            const page = await context.newPage();
            await page.goto(sideUrl, { waitUntil: 'load' });
            await page.waitForTimeout(config.settle_ms ?? 300);
            // "@<element id>" in a step means that element's selector on this side.
            const target = (selector: string) => {
              if (!selector.startsWith('@')) return selector;
              const element = config.elements.find(item => item.id === selector.slice(1));
              if (element === undefined) throw new Error(`step names unknown element ${selector}`);
              return side === 'prototype' ? element.prototype : element.implementation ?? element.prototype;
            };
            for (const step of state.steps ?? []) {
              if (step.click !== undefined) await page.click(target(step.click), { timeout: 2000 });
              if (step.press !== undefined) await page.keyboard.press(step.press);
              await page.waitForTimeout(150);
            }
            sides.push(await measure(page, config.elements.map(element => side === 'prototype' ? element.prototype : element.implementation ?? element.prototype), [...properties]));
            const shot = `${side}-${viewport.name}-${state.id}.png`;
            await page.screenshot({ path: join(outputDir, shot), fullPage: true });
            report.artifacts.push(shot);
          } finally {
            await context.close();
          }
        }
        const [prototype, implementation] = sides;
        config.elements.forEach((element, index) => {
          if (element.states !== undefined && !element.states.includes(state.id)) return;
          report.compared += 1;
          const differences: [string, string, string, string][] = [];
          const a = prototype[index]; const b = implementation[index];
          if (!a.present || !a.visible) differences.push(['fidelity:prototype-missing', 'presence', a.present ? 'hidden' : 'absent', b.visible ? 'visible' : 'not visible']);
          else if (!b.present || !b.visible) differences.push(['fidelity:missing', 'presence', 'visible', b.present ? 'hidden' : 'absent']);
          else {
            for (const key of ['x', 'y', 'width', 'height'] as const) if (Math.abs(a.rect[key] - b.rect[key]) > tolerance) differences.push(['fidelity:geometry', key, `${a.rect[key]}px`, `${b.rect[key]}px`]);
            for (const property of properties) if (a.styles[property] !== b.styles[property]) differences.push(['fidelity:style', property, a.styles[property], b.styles[property]]);
            if (config.compare_text === true && a.text !== b.text) differences.push(['fidelity:text', 'text', a.text, b.text]);
          }
          for (const [rule, property, expected, actual] of differences) {
            const finding: FidelityFinding = { rule, element: element.id, property, viewport: viewport.name, state: state.id, prototype: expected, implementation: actual, message: `${element.id} ${property}: prototype ${expected}, implementation ${actual}` };
            const deviation = (config.deviations ?? []).find(item => item.element === element.id && (item.property === property || item.property === '*') && (item.viewport === undefined || item.viewport === viewport.name) && (item.state === undefined || item.state === state.id));
            if (deviation !== undefined) report.accepted.push({ ...finding, reason: deviation.reason });
            else report.findings.push(finding);
          }
        });
      }
    }
  } finally {
    await browser.close();
  }
  report.verdict = report.findings.length > 0 ? 'failed' : 'passed';
  return report;
}

export async function writeFidelityReport(report: FidelityReport, outputDir: string): Promise<string> {
  const path = join(resolve(outputDir), 'fidelity-report.json');
  await mkdir(resolve(outputDir), { recursive: true });
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
}
