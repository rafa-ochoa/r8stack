// Frontend quality verification with Playwright (optional dependency).
// Separates deterministic findings (measured facts with a defined threshold)
// from heuristic findings (signals that need human judgment). Records
// screenshots and traces as artifacts. When Playwright or axe-core is not
// installed, the corresponding checks are reported as skipped, never passed.

import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { checkProperties, checkStatechart, describeStatechart, explore, loadLighthouse, resolvePageUrl, runLighthouse, validateBehaviorConfig } from './frontend-explore.ts';
import type { ExploreConfig, LighthouseConfig, PropertyConfig, StatechartConfig } from './frontend-explore.ts';
import { checkDataStates, validateDataStates } from './frontend-states.ts';
import type { DataStatesConfig } from './frontend-states.ts';
import { checkDesign, validateDesignConfig } from './frontend-design.ts';
import type { DesignConfig } from './frontend-design.ts';
import { renderFrontendMarkdown } from './frontend-markdown.ts';
import { checkMotion, validateMotionConfig } from './frontend-motion.ts';
import type { MotionConfig } from './frontend-motion.ts';
import { artifactPath, isSafeName, SAFE_NAME_RULE } from './safe-path.ts';
import { openLocalContext } from './local-requests.ts';

export const FRONTEND_FORMAT = 'r8stack-frontend-report/v1';

export interface Viewport { name: string; width: number; height: number; mobile?: boolean }
export interface PageConfig { id: string; url: string; viewports?: string[]; settle_ms?: number }
export interface FrontendConfig {
  version: 1;
  viewports: Viewport[];
  pages: PageConfig[];
  layout_shift_threshold?: number;
  min_touch_target_px?: number;
  ignore_errors?: string[];
  explore?: ExploreConfig;
  properties?: PropertyConfig;
  statecharts?: StatechartConfig[];
  lighthouse?: LighthouseConfig;
  data_states?: DataStatesConfig[];
  design?: DesignConfig;
  motion?: MotionConfig;
}

export type FindingKind = 'deterministic' | 'heuristic';
export interface Finding {
  rule: string;
  kind: FindingKind;
  page: string;
  viewport: string;
  message: string;
  value?: number;
  selector?: string;
}

export interface CheckOutcome { rule: string; status: 'ran' | 'skipped'; reason?: string }

export interface FrontendReport {
  format: typeof FRONTEND_FORMAT;
  verdict: 'passed' | 'failed' | 'skipped';
  deterministic_findings: number;
  heuristic_findings: number;
  findings: Finding[];
  checks: CheckOutcome[];
  artifacts: string[];
  behavior?: { explore?: { seed: number; runs: number; steps: number }; properties?: { seed: number; samples: number }; statecharts?: Record<string, number>; data_states?: Record<string, number>; lighthouse?: Record<string, Record<string, number>>; design?: { exceptions_applied: number }; motion?: { observed: number } };
  created_at: string;
}

export const defaultViewports: Viewport[] = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844, mobile: true }
];

export function validateFrontendConfig(config: unknown): string[] {
  const value = config as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['config must be an object'];
  const violations: string[] = [];
  if (value.version !== 1) violations.push('version must be 1');
  if (!Array.isArray(value.viewports) || value.viewports.length === 0) violations.push('viewports must list at least one viewport');
  else value.viewports.forEach((viewport: any, index: number) => {
    if (typeof viewport?.name !== 'string' || !Number.isInteger(viewport?.width) || !Number.isInteger(viewport?.height)) violations.push(`viewports[${index}] needs name, width and height`);
    else if (!isSafeName(viewport.name)) violations.push(`viewports[${index}].name ${SAFE_NAME_RULE}`);
  });
  if (!Array.isArray(value.pages) || value.pages.length === 0) violations.push('pages must list at least one page');
  else value.pages.forEach((page: any, index: number) => {
    if (typeof page?.id !== 'string' || typeof page?.url !== 'string') violations.push(`pages[${index}] needs id and url`);
    else if (!isSafeName(page.id)) violations.push(`pages[${index}].id ${SAFE_NAME_RULE}`);
    // A page whose screen sizes match none of the configured ones would never be opened, and the run would pass.
    if (page?.viewports !== undefined) {
      if (!Array.isArray(page.viewports) || page.viewports.length === 0) violations.push(`pages[${index}].viewports must list at least one configured screen size (or be left out for all)`);
      else for (const name of page.viewports) if (!Array.isArray(value.viewports) || !value.viewports.some((viewport: any) => viewport?.name === name)) violations.push(`pages[${index}].viewports names unknown screen size ${name}`);
    }
    else if (!/^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/|file:)/.test(page.url)) violations.push(`pages[${index}].url must be a local URL (localhost or file:); r8stack does not test production`);
  });
  if (value.ignore_errors !== undefined && (!Array.isArray(value.ignore_errors) || value.ignore_errors.some((pattern: unknown) => { if (typeof pattern !== 'string') return true; try { new RegExp(pattern); return false; } catch { return true; } }))) violations.push('ignore_errors must be a list of valid regular expressions');
  if (violations.length === 0) violations.push(...validateBehaviorConfig(value, value.pages.map((page: any) => page.id)), ...validateDataStates(value.data_states, value.pages, value.viewports), ...validateDesignConfig(value.design, value.pages.map((page: any) => page.id)), ...validateMotionConfig(value.motion, value.pages.map((page: any) => page.id)));
  return violations;
}

export function loadPlaywright(): any | null {
  try {
    return createRequire(join(process.cwd(), 'noop.js'))('playwright');
  } catch {
    try { return createRequire(import.meta.url)('playwright'); } catch { return null; }
  }
}

function resolveAxeSource(): string | null {
  try { return createRequire(join(process.cwd(), 'noop.js')).resolve('axe-core/axe.min.js'); } catch { return null; }
}

export async function runFrontendChecks(config: FrontendConfig, options: { outputDir: string; baseDir?: string }): Promise<FrontendReport> {
  const violations = validateFrontendConfig(config);
  if (violations.length > 0) throw new Error(`invalid frontend config:\n- ${violations.join('\n- ')}`);
  const outputDir = resolve(options.outputDir);
  await mkdir(outputDir, { recursive: true });
  const report: FrontendReport = { format: FRONTEND_FORMAT, verdict: 'skipped', deterministic_findings: 0, heuristic_findings: 0, findings: [], checks: [], artifacts: [], created_at: new Date().toISOString() };

  const playwright = loadPlaywright();
  if (playwright === null) {
    report.checks.push({ rule: 'all', status: 'skipped', reason: 'Playwright is not installed; install it to run frontend checks' });
    return report;
  }
  // Defense behind validation: never report base checks as run when no page and screen size pair exists.
  const pairs = config.pages.reduce((count, page) => count + config.viewports.filter(viewport => page.viewports === undefined || page.viewports.includes(viewport.name)).length, 0);
  if (pairs === 0) {
    report.checks.push({ rule: 'all', status: 'skipped', reason: 'no page and screen size pair to check' });
    return report;
  }
  const axePath = resolveAxeSource();
  report.checks.push(
    { rule: 'runtime-errors', status: 'ran' },
    { rule: 'horizontal-overflow', status: 'ran' },
    { rule: 'layout-shift', status: 'ran' },
    { rule: 'keyboard-reachability', status: 'ran' },
    { rule: 'touch-target-size', status: 'ran' },
    { rule: 'reduced-motion', status: 'ran' },
    { rule: 'focus-indicator', status: 'ran' },
    { rule: 'viewport-meta', status: 'ran' },
    { rule: 'small-text', status: 'ran' },
    axePath === null ? { rule: 'axe', status: 'skipped', reason: 'axe-core is not installed' } : { rule: 'axe', status: 'ran' }
  );
  const lighthouseEntry = config.lighthouse === undefined ? null : loadLighthouse();
  report.checks.push(
    config.explore === undefined ? { rule: 'explore', status: 'skipped', reason: 'no explore seed configured' } : { rule: 'explore', status: 'ran' },
    config.properties === undefined ? { rule: 'properties', status: 'skipped', reason: 'no property seed configured' } : { rule: 'properties', status: 'ran' },
    config.statecharts === undefined ? { rule: 'statecharts', status: 'skipped', reason: 'no statechart configured' } : { rule: 'statecharts', status: 'ran' },
    config.data_states === undefined ? { rule: 'data-states', status: 'skipped', reason: 'no loading, error or empty states configured; review them manually' } : { rule: 'data-states', status: 'ran' },
    config.lighthouse === undefined ? { rule: 'lighthouse', status: 'skipped', reason: 'not configured' } : lighthouseEntry === null ? { rule: 'lighthouse', status: 'skipped', reason: 'lighthouse is not installed in this project' } : { rule: 'lighthouse', status: 'ran' },
    config.design?.tokens === undefined ? { rule: 'design-token', status: 'skipped', reason: 'no design tokens declared' } : { rule: 'design-token', status: 'ran' },
    config.design?.composition !== true ? { rule: 'composition', status: 'skipped', reason: 'composition review not enabled' } : { rule: 'composition', status: 'ran' }
  );
  if (config.motion === undefined) report.checks.push({ rule: 'motion', status: 'skipped', reason: 'motion not configured; the base checks only see reduced motion' });

  const browser = await playwright.chromium.launch();
  const design = { exceptionsApplied: 0 };
  try {
    for (const page of config.pages) {
      const viewports = config.viewports.filter(viewport => page.viewports === undefined || page.viewports.includes(viewport.name));
      for (const viewport of viewports) {
        report.findings.push(...await checkPage(browser, page, viewport, config, { outputDir, baseDir: options.baseDir, axePath, artifacts: report.artifacts, design }));
      }
    }
    const invariants = { layoutShiftThreshold: config.layout_shift_threshold ?? 0.1, ignoreErrors: (config.ignore_errors ?? []).map(pattern => new RegExp(pattern)) };
    const add = (finding: Omit<Finding, 'kind'> & { kind?: FindingKind }) => report.findings.push({ kind: 'deterministic', ...finding });
    const pagesFor = (ids?: string[]) => config.pages.filter(page => ids === undefined || ids.includes(page.id));
    report.behavior = {};
    if (config.design !== undefined) report.behavior.design = { exceptions_applied: design.exceptionsApplied };
    if (config.explore !== undefined) {
      let runs = 0; let steps = 0;
      for (const page of pagesFor(config.explore.pages)) {
        for (const viewport of config.viewports.filter(item => page.viewports === undefined || page.viewports.includes(item.name))) {
          const result = await explore(browser, page, resolvePageUrl(page, options.baseDir), viewport, config.explore, invariants, add);
          runs += result.runs; steps += result.steps;
        }
      }
      report.behavior.explore = { seed: config.explore.seed, runs, steps };
    }
    if (config.properties !== undefined) {
      let samples = 0;
      for (const page of pagesFor(config.properties.pages)) samples += (await checkProperties(browser, page, resolvePageUrl(page, options.baseDir), config.properties, invariants, add)).samples;
      report.behavior.properties = { seed: config.properties.seed, samples };
    }
    if (config.statecharts !== undefined) {
      report.behavior.statecharts = {};
      for (const chart of config.statecharts) {
        const page = config.pages.find(item => item.id === chart.page)!;
        report.behavior.statecharts[chart.id] = (await checkStatechart(browser, chart, resolvePageUrl(page, options.baseDir), invariants, add, page.settle_ms)).checked;
        const readable = `statechart-${chart.id.replace(/[^\w.-]/g, '_')}.md`;
        await writeFile(artifactPath(outputDir, readable), describeStatechart(chart));
        report.artifacts.push(readable);
      }
    }
    if (config.data_states !== undefined) {
      const totals: Record<string, number> = Object.create(null);
      report.behavior.data_states = totals;
      for (const entry of config.data_states) {
        const page = config.pages.find(item => item.id === entry.page)!;
        const viewports = config.viewports.filter(viewport => page.viewports === undefined || page.viewports.includes(viewport.name));
        const { checked } = await checkDataStates(browser, entry, page, resolvePageUrl(page, options.baseDir), viewports, add);
        totals[entry.id] = (totals[entry.id] ?? 0) + checked;
      }
    }
    if (config.motion !== undefined) {
      let observed = 0; let unsupported = false;
      for (const page of pagesFor(config.motion.pages)) {
        for (const viewport of config.viewports.filter(item => page.viewports === undefined || page.viewports.includes(item.name))) {
          const outcome = await checkMotion(browser, page, resolvePageUrl(page, options.baseDir), viewport, config.motion, { layoutShiftThreshold: invariants.layoutShiftThreshold, outputDir, artifacts: report.artifacts, ignoreErrors: invariants.ignoreErrors }, add);
          observed += 1; if (outcome === 'unsupported') unsupported = true;
        }
      }
      report.checks.push(unsupported ? { rule: 'motion', status: 'ran', reason: 'long animation frames not reported by this browser' } : { rule: 'motion', status: 'ran' });
      report.behavior.motion = { observed };
    }
    if (config.lighthouse !== undefined && lighthouseEntry !== null) {
      report.behavior.lighthouse = {};
      for (const page of pagesFor(config.lighthouse.pages)) report.behavior.lighthouse[page.id] = await runLighthouse(lighthouseEntry, playwright.chromium.executablePath(), page, resolvePageUrl(page, options.baseDir), config.lighthouse, add);
    }
  } finally {
    await browser.close();
  }
  report.deterministic_findings = report.findings.filter(finding => finding.kind === 'deterministic').length;
  report.heuristic_findings = report.findings.length - report.deterministic_findings;
  report.verdict = report.deterministic_findings > 0 ? 'failed' : 'passed';
  return report;
}

async function checkPage(browser: any, pageConfig: PageConfig, viewport: Viewport, config: FrontendConfig, context: { outputDir: string; baseDir?: string; axePath: string | null; artifacts: string[]; design: { exceptionsApplied: number } }): Promise<Finding[]> {
  const findings: Finding[] = [];
  const add = (rule: string, kind: FindingKind, message: string, extra: Partial<Finding> = {}) => findings.push({ rule, kind, page: pageConfig.id, viewport: viewport.name, message, ...extra });
  const url = resolvePageUrl(pageConfig, context.baseDir === undefined ? undefined : resolve(context.baseDir));

  // isMobile is deliberately not emulated: with it, Chromium reports no
  // layout-shift entries, which would hide the defect this check exists to find.
  const browserContext = await openLocalContext(browser, url, {
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.mobile === true,
    reducedMotion: 'reduce'
  });
  await browserContext.tracing.start({ screenshots: true, snapshots: true });
  const page = await browserContext.newPage();
  const errors: string[] = [];
  const ignored = (text: string) => (config.ignore_errors ?? []).some(pattern => new RegExp(pattern).test(text));
  page.on('pageerror', (error: Error) => { if (!ignored(error.message)) errors.push(`uncaught: ${error.message}`); });
  page.on('console', (message: any) => { if (message.type() === 'error' && !ignored(message.text())) errors.push(`console.error: ${message.text()}`); });
  await page.addInitScript(() => {
    (window as any).__r8LayoutShift = 0;
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as any[]) if (!entry.hadRecentInput) (window as any).__r8LayoutShift += entry.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });

  const stem = `${pageConfig.id}-${viewport.name}`;
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForTimeout(pageConfig.settle_ms ?? 1000);

    for (const error of errors) add('runtime-errors', 'deterministic', error);

    const overflow = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const offenders = [...document.querySelectorAll('body *')]
        .filter(element => element.getBoundingClientRect().right > width + 1)
        .filter(element => !element.parentElement || element.parentElement.getBoundingClientRect().right <= width + 1)
        .slice(0, 5)
        .map(element => element.tagName.toLowerCase() + (element.id ? `#${element.id}` : '') + (element.className && typeof element.className === 'string' ? `.${element.className.trim().split(/\s+/).join('.')}` : ''));
      return { scrollWidth: document.documentElement.scrollWidth, width, offenders };
    });
    if (overflow.scrollWidth > overflow.width + 1) add('horizontal-overflow', 'deterministic', `page is ${overflow.scrollWidth}px wide in a ${overflow.width}px viewport`, { value: overflow.scrollWidth - overflow.width, selector: overflow.offenders.join(', ') });

    const shift = await page.evaluate(() => (window as any).__r8LayoutShift as number);
    const threshold = config.layout_shift_threshold ?? 0.1;
    if (shift > threshold) add('layout-shift', 'deterministic', `cumulative layout shift ${shift.toFixed(3)} exceeds ${threshold}`, { value: Number(shift.toFixed(4)) });

    // Keyboard: every visible, enabled native control should be reachable by Tab.
    const focusable = await page.evaluate(() => {
      const elements = [...document.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]')]
        .filter(element => !(element as HTMLButtonElement).disabled && element.getAttribute('tabindex') !== '-1')
        .filter(element => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; })
        // Content of a closed <details> is not in the Tab order; its own <summary> is.
        .filter(element => { const closed = element.closest('details:not([open])'); return closed === null || element.parentElement === closed && element.tagName === 'SUMMARY'; })
        // A named radio group is one Tab stop (arrow keys move inside it): keep the checked radio, or the first.
        .filter((element, _index, all) => {
          if (!(element instanceof HTMLInputElement) || element.type !== 'radio' || element.name === '') return true;
          const group = all.filter(other => other instanceof HTMLInputElement && other.type === 'radio' && other.name === element.name && other.form === element.form) as HTMLInputElement[];
          return element === (group.find(radio => radio.checked) ?? group[0]);
        });
      elements.forEach((element, index) => element.setAttribute('data-r8-focus', String(index)));
      const clickableNonFocusable = [...document.querySelectorAll('[onclick], [role="button"]')]
        .filter(element => !elements.includes(element) && !(element instanceof HTMLButtonElement) && !(element instanceof HTMLAnchorElement))
        .map(element => element.tagName.toLowerCase() + (element.id ? `#${element.id}` : ''));
      return { count: elements.length, clickableNonFocusable };
    });
    const reached = new Set<string>();
    const withoutFocusIndicator = new Set<string>();
    for (let index = 0; index < focusable.count + 2; index += 1) {
      await page.keyboard.press('Tab');
      const focus = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        const marker = element?.getAttribute('data-r8-focus') ?? null;
        if (element === null || marker === null) return { marker: null, visible: true, selector: '' };
        const style = getComputedStyle(element);
        const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0;
        const visible = outline || style.boxShadow !== 'none';
        return { marker, visible, selector: element.tagName.toLowerCase() + (element.id ? `#${element.id}` : '') };
      });
      if (focus.marker !== null) {
        reached.add(focus.marker);
        if (!focus.visible) withoutFocusIndicator.add(focus.selector);
      }
    }
    for (const selector of withoutFocusIndicator) add('focus-indicator', 'heuristic', 'focused control shows no outline or shadow; check for another visible focus style', { selector });
    if (reached.size < focusable.count) add('keyboard-reachability', 'deterministic', `${focusable.count - reached.size} of ${focusable.count} focusable controls were not reached by Tab`);
    for (const selector of focusable.clickableNonFocusable) add('keyboard-reachability', 'heuristic', 'element looks clickable but cannot receive keyboard focus', { selector });

    if (viewport.mobile === true) {
      const meta = await page.evaluate(() => document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? null);
      if (meta === null || !/width\s*=\s*device-width/.test(meta)) add('viewport-meta', 'deterministic', 'no viewport meta tag with width=device-width; mobile browsers will render a zoomed-out desktop layout');
      const smallText = await page.evaluate(() => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const sizes = new Map<string, number>();
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          const parent = node.parentElement;
          if (parent === null || node.textContent?.trim() === '') continue;
          const rect = parent.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const size = parseFloat(getComputedStyle(parent).fontSize);
          if (size < 12) sizes.set(parent.tagName.toLowerCase() + (parent.id ? `#${parent.id}` : ''), size);
        }
        return [...sizes.entries()].slice(0, 5);
      });
      for (const [selector, size] of smallText) add('small-text', 'heuristic', `text renders at ${size}px on a mobile viewport`, { selector, value: size });
      const minimum = config.min_touch_target_px ?? 44;
      const small = await page.evaluate((min: number) => [...document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, [role="button"]')]
        .map(element => {
          // A control wrapped in (or named by) a label is tapped through the label's whole box.
          const label = element.closest('label') ?? ((element as HTMLInputElement).labels?.[0] ?? null);
          const own = element.getBoundingClientRect();
          const labelRect = label?.getBoundingClientRect();
          const rect = labelRect !== undefined && labelRect.width >= own.width && labelRect.height >= own.height ? labelRect : own;
          return { element, rect: own.width > 0 && own.height > 0 ? rect : own };
        })
        .filter(({ rect }) => rect.width > 0 && rect.height > 0 && (rect.width < min || rect.height < min))
        .slice(0, 10)
        .map(({ element, rect }) => ({ selector: element.tagName.toLowerCase() + (element.id ? `#${element.id}` : ''), width: Math.round(rect.width), height: Math.round(rect.height) })), minimum);
      for (const target of small) add('touch-target-size', 'heuristic', `touch target ${target.width}×${target.height}px is below ${minimum}px; check spacing and inline-text exceptions`, { selector: target.selector, value: Math.min(target.width, target.height) });
    }

    const running = await page.evaluate(() => document.getAnimations().filter(animation => {
      const timing = animation.effect?.getComputedTiming();
      return animation.playState === 'running' && timing !== undefined && (timing.iterations === Infinity || Number(timing.duration) > 1000);
    }).length);
    if (running > 0) add('reduced-motion', 'heuristic', `${running} long or infinite animation(s) still run with prefers-reduced-motion: reduce`, { value: running });

    if (config.design !== undefined && (config.design.pages === undefined || config.design.pages.includes(pageConfig.id))) {
      context.design.exceptionsApplied += (await checkDesign(page, config.design, add)).exceptionsApplied;
    }

    if (context.axePath !== null) {
      await page.addScriptTag({ path: context.axePath });
      const violations = await page.evaluate(async () => (await (window as any).axe.run()).violations.map((violation: any) => ({ id: violation.id, impact: violation.impact, nodes: violation.nodes.length })));
      for (const violation of violations) add(`axe:${violation.id}`, 'deterministic', `axe ${violation.impact ?? ''} violation on ${violation.nodes} node(s)`.replace('  ', ' '));
    }

    const screenshot = `${stem}.png`;
    await page.screenshot({ path: artifactPath(context.outputDir, screenshot), fullPage: true });
    context.artifacts.push(screenshot);
  } catch (error) {
    add('page-load', 'deterministic', `could not load or inspect the page: ${(error as Error).message.split('\n')[0]}`);
  } finally {
    const trace = `${stem}-trace.zip`;
    await browserContext.tracing.stop({ path: artifactPath(context.outputDir, trace) });
    context.artifacts.push(trace);
    await browserContext.close();
  }
  return findings;
}

export async function writeFrontendReport(report: FrontendReport, outputDir: string): Promise<string> {
  const path = join(resolve(outputDir), 'frontend-report.json');
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(resolve(outputDir), 'frontend-report.md'), renderFrontendMarkdown(report));
  return path;
}
