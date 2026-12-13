// Behavioral frontend checks that need a running product: seeded exploratory
// testing, property-based viewport testing with shrinking, statechart
// transitions (including interruption and repeated input), and an optional
// Lighthouse audit. Every finding carries what is needed to reproduce it:
// seed, run, step and the action log, or the minimal failing input.
// Requests to hosts other than the page's own local origin are blocked, so a
// run never reaches production services.

import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Finding, PageConfig } from './frontend-check.ts';
import { openLocalContext } from './local-requests.ts';

export interface ExploreConfig { seed: number; runs?: number; steps?: number; pages?: string[] }
export interface PropertyConfig { seed: number; samples?: number; width?: [number, number]; text_scale?: number[]; pages?: string[] }
export interface StatechartEvent { click?: string; press?: string; reload?: boolean; wait_ms?: number }
// While a transition with `fail_requests` fires, local requests whose URL
// contains that text answer HTTP 503, so a chart can declare what a failure
// looks like (the error state) and how the user recovers from it (retry).
export interface StatechartTransition { from: string; event: StatechartEvent; to: string; repeat_safe?: boolean; fail_requests?: string; timeout_ms?: number; label?: string }
export interface StatechartConfig {
  id: string;
  page: string;
  viewport?: { width: number; height: number };
  initial: string;
  // after_reload may list several states when either is correct (for example
  // a job still running or already finished, but never lost).
  states: Record<string, { visible: string; hidden?: string[]; after_reload?: string | string[]; description?: string }>;
  transitions: StatechartTransition[];
  forbidden?: { from: string; event: StatechartEvent; reason?: string }[];
}
export interface LighthouseConfig { pages?: string[]; categories?: string[]; min_scores?: Record<string, number> }

export interface Invariants { layoutShiftThreshold: number; ignoreErrors?: RegExp[] }
type AddFinding = (finding: Omit<Finding, 'kind'> & { kind?: Finding['kind'] }) => void;

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function validateBehaviorConfig(value: Record<string, any>, pageIds: string[]): string[] {
  const violations: string[] = [];
  const known = (ids: unknown, field: string) => {
    if (ids === undefined) return;
    if (!Array.isArray(ids)) { violations.push(`${field} must be a list of page ids`); return; }
    for (const id of ids) if (!pageIds.includes(id)) violations.push(`${field} names unknown page ${id}`);
  };
  if (value.explore !== undefined) {
    if (!Number.isInteger(value.explore?.seed)) violations.push('explore.seed must be an integer so runs are reproducible');
    known(value.explore?.pages, 'explore.pages');
  }
  if (value.properties !== undefined) {
    if (!Number.isInteger(value.properties?.seed)) violations.push('properties.seed must be an integer so runs are reproducible');
    const width = value.properties?.width;
    if (width !== undefined && !(Array.isArray(width) && width.length === 2 && Number.isInteger(width[0]) && Number.isInteger(width[1]) && width[0] >= 200 && width[0] <= width[1])) violations.push('properties.width must be [min, max] with 200 <= min <= max');
    known(value.properties?.pages, 'properties.pages');
  }
  if (value.statecharts !== undefined) {
    if (!Array.isArray(value.statecharts)) violations.push('statecharts must be a list');
    else value.statecharts.forEach((chart: any, index: number) => {
      const where = `statecharts[${index}]`;
      if (typeof chart?.id !== 'string' || typeof chart?.initial !== 'string' || typeof chart?.states !== 'object' || chart.states === null) { violations.push(`${where} needs id, initial and states`); return; }
      if (!pageIds.includes(chart.page)) violations.push(`${where}.page names unknown page ${chart.page}`);
      const states = Object.keys(chart.states);
      if (!states.includes(chart.initial)) violations.push(`${where}.initial is not a declared state`);
      for (const [name, state] of Object.entries<any>(chart.states)) {
        if (typeof state?.visible !== 'string') violations.push(`${where}.states.${name}.visible must be a selector`);
        if (state?.after_reload !== undefined && ![state.after_reload].flat().every((target: unknown) => states.includes(target as string))) violations.push(`${where}.states.${name}.after_reload is not a declared state`);
      }
      for (const [list, items] of [['transitions', chart.transitions ?? []], ['forbidden', chart.forbidden ?? []]] as const) {
        if (!Array.isArray(items)) { violations.push(`${where}.${list} must be a list`); continue; }
        items.forEach((item: any, i: number) => {
          if (!states.includes(item?.from) || (list === 'transitions' && !states.includes(item?.to))) violations.push(`${where}.${list}[${i}] uses an undeclared state`);
          const event = item?.event ?? {};
          if ([event.click, event.press, event.reload, event.wait_ms].filter(value => value !== undefined).length !== 1) violations.push(`${where}.${list}[${i}].event needs exactly one of click, press, reload or wait_ms`);
          if (event.reload !== undefined && event.reload !== true) violations.push(`${where}.${list}[${i}].event.reload must be true`);
          if (list === 'transitions' && item?.from === item?.to && states.includes(item?.from)) violations.push(`${where}.transitions[${i}] ends where it starts, so reaching it proves nothing; list an input that must change nothing under forbidden`);
          if (item?.fail_requests !== undefined && (typeof item.fail_requests !== 'string' || item.fail_requests === '')) violations.push(`${where}.${list}[${i}].fail_requests must be a non-empty string`);
          if (list === 'forbidden' && item?.fail_requests !== undefined) violations.push(`${where}.forbidden[${i}].fail_requests is only used on transitions`);
          if (event.wait_ms !== undefined && !(Number.isFinite(event.wait_ms) && event.wait_ms > 0)) violations.push(`${where}.${list}[${i}].event.wait_ms must be a positive number of milliseconds`);
          if (item?.timeout_ms !== undefined && !(Number.isFinite(item.timeout_ms) && item.timeout_ms > 0)) violations.push(`${where}.${list}[${i}].timeout_ms must be a positive number of milliseconds`);
        });
      }
      if (!Array.isArray(chart.transitions) || chart.transitions.length === 0) violations.push(`${where}.transitions must list at least one transition`);
    });
  }
  if (value.lighthouse !== undefined) {
    known(value.lighthouse?.pages, 'lighthouse.pages');
    for (const [category, score] of Object.entries<any>(value.lighthouse?.min_scores ?? {})) if (typeof score !== 'number' || score < 0 || score > 1) violations.push(`lighthouse.min_scores.${category} must be between 0 and 1`);
  }
  return violations;
}

export function resolvePageUrl(page: PageConfig, baseDir?: string): string {
  if (!page.url.startsWith('file:') || baseDir === undefined || page.url.startsWith('file:///')) return page.url;
  // Keep a query or fragment (for example ?state=loading on a prototype) out of the path encoding.
  const relative = page.url.slice('file:'.length);
  const cut = relative.search(/[?#]/);
  const [path, suffix] = cut === -1 ? [relative, ''] : [relative.slice(0, cut), relative.slice(cut)];
  return pathToFileURL(join(baseDir, path)).href + suffix;
}

// One browser context with the instrumentation every behavioral check shares.
async function openPage(browser: any, url: string, viewport: { width: number; height: number }, options: { textScale?: number; ignoreErrors?: RegExp[] } = {}) {
  // matched counts the requests failed on purpose, so a failure that matched
  // nothing is not mistaken for one that was handled.
  const network = { fail: null as string | null, matched: 0 };
  const context = await openLocalContext(browser, url, { viewport, reducedMotion: 'reduce' }, target => {
    if (network.fail === null || !target.includes(network.fail)) return null;
    network.matched += 1;
    return { status: 503, body: '{"error":"injected by r8stack"}' };
  });
  const page = await context.newPage();
  const errors: string[] = [];
  const ignored = (text: string) => (options.ignoreErrors ?? []).some(pattern => pattern.test(text));
  page.on('pageerror', (error: Error) => { if (!ignored(error.message)) errors.push(`uncaught: ${error.message}`); });
  page.on('console', (message: any) => {
    // Blocked outside requests surface as console errors; they are the sandbox, not the product.
    if (message.type() === 'error' && !/ERR_FAILED|net::ERR_|Failed to load resource/.test(message.text()) && !ignored(message.text())) errors.push(`console.error: ${message.text()}`);
  });
  await page.addInitScript((scale: number) => {
    (window as any).__r8LayoutShift = 0;
    (window as any).__r8Shifts = [];
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as any[]) {
        if (entry.hadRecentInput) continue;
        (window as any).__r8LayoutShift += entry.value;
        (window as any).__r8Shifts.push(entry.value);
      }
    }).observe({ type: 'layout-shift', buffered: true });
    // Larger default text, like a user's browser text-size setting: applied before the first paint so it is not itself a shift.
    if (scale !== 1) {
      const style = document.createElement('style');
      style.textContent = `html { font-size: ${scale * 100}% !important; }`;
      if (document.documentElement !== null) document.documentElement.appendChild(style);
      else new MutationObserver((_, observer) => {
        if (document.documentElement === null) return;
        document.documentElement.appendChild(style);
        observer.disconnect();
      }).observe(document, { childList: true });
    }
  }, options.textScale ?? 1);
  await page.goto(url, { waitUntil: 'load' });
  return { context, page, errors, network };
}

async function measure(page: any): Promise<{ overflow: number; shift: number }> {
  return page.evaluate(() => ({
    overflow: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
    shift: (window as any).__r8LayoutShift as number
  }));
}

function violated(state: { overflow: number; shift: number }, errors: string[], invariants: Invariants): string | null {
  if (errors.length > 0) return errors[0];
  if (state.overflow > 1) return `horizontal overflow of ${state.overflow}px`;
  if (state.shift > invariants.layoutShiftThreshold) return `layout shift ${state.shift.toFixed(3)} without user input exceeds ${invariants.layoutShiftThreshold}`;
  return null;
}

// Seeded exploratory testing: random but reproducible sequences of clicks and
// keys over the page's own controls, checking the invariants after each step.
export async function explore(browser: any, page: PageConfig, url: string, viewport: { name: string; width: number; height: number }, config: ExploreConfig, invariants: Invariants, add: AddFinding): Promise<{ runs: number; steps: number }> {
  const runs = config.runs ?? 3;
  const steps = config.steps ?? 15;
  let executed = 0;
  for (let run = 0; run < runs; run += 1) {
    const random = mulberry32(config.seed + run);
    const { context, page: tab, errors } = await openPage(browser, url, viewport, { ignoreErrors: invariants.ignoreErrors });
    const log: string[] = [];
    try {
      await tab.waitForTimeout(page.settle_ms ?? 800);
      const initial = violated(await measure(tab), errors, invariants);
      if (initial !== null) { add({ rule: 'explore', page: page.id, viewport: viewport.name, message: `before any action: ${initial}` }); continue; }
      for (let step = 0; step < steps; step += 1) {
        const candidates: string[] = await tab.evaluate(() => {
          const origin = location.origin;
          const elements = [...document.querySelectorAll('a[href], button, [role="button"], [role="tab"], [role="switch"], input[type="checkbox"], input[type="radio"], summary, select')]
            .filter(element => {
              const rect = element.getBoundingClientRect();
              if (rect.width === 0 || rect.height === 0 || (element as HTMLButtonElement).disabled) return false;
              if (element instanceof HTMLAnchorElement) {
                if (element.target === '_blank' || element.hasAttribute('download')) return false;
                try { const target = new URL(element.href, location.href); if (target.origin !== origin && location.protocol !== 'file:') return false; if (!/^https?:|^file:/.test(target.protocol)) return false; } catch { return false; }
              }
              return true;
            });
          elements.forEach((element, index) => element.setAttribute('data-r8-explore', String(index)));
          return elements.map((element, index) => `${index}|${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}|${(element.getAttribute('aria-label') ?? element.textContent ?? '').trim().slice(0, 40)}`);
        });
        const keys = ['Tab', 'Escape', 'Enter', 'ArrowDown'];
        const choice = Math.floor(random() * (candidates.length + keys.length));
        let action: string;
        if (choice < candidates.length) {
          const [index, selector, label] = candidates[choice].split('|');
          action = `click ${selector}${label ? ` "${label}"` : ''}`;
          await tab.click(`[data-r8-explore="${index}"]`, { timeout: 2000 }).catch((error: Error) => { action += ` (not clickable: ${error.message.split('\n')[0]})`; });
        } else {
          const key = keys[choice - candidates.length];
          action = `press ${key}`;
          await tab.keyboard.press(key);
        }
        log.push(action);
        executed += 1;
        await tab.waitForTimeout(400);
        const problem = violated(await measure(tab).catch(() => ({ overflow: 0, shift: 0 })), errors, invariants);
        if (problem !== null) {
          add({ rule: 'explore', page: page.id, viewport: viewport.name, message: `seed ${config.seed + run}, step ${step + 1}: ${problem}. Reproduce: ${log.join(' → ')}` });
          break;
        }
      }
    } finally {
      await context.close();
    }
  }
  return { runs, steps: executed };
}

// Property-based testing over viewport width and text scale. The property:
// for every sampled width and scale, the page loads without runtime errors,
// horizontal overflow or layout shift. A failing width is shrunk to the
// narrowest boundary between passing and failing, the minimal counterexample.
export async function checkProperties(browser: any, page: PageConfig, url: string, config: PropertyConfig, invariants: Invariants, add: AddFinding): Promise<{ samples: number }> {
  const random = mulberry32(config.seed);
  const [min, max] = config.width ?? [320, 1440];
  const scales = config.text_scale ?? [1];
  const samples = config.samples ?? 10;
  const check = async (width: number, scale: number) => {
    const { context, page: tab, errors } = await openPage(browser, url, { width, height: 800 }, { textScale: scale, ignoreErrors: invariants.ignoreErrors });
    try {
      await tab.waitForTimeout(page.settle_ms ?? 800);
      return violated(await measure(tab), errors, invariants);
    } finally {
      await context.close();
    }
  };
  const inputs = [[min, scales[0]], [max, scales[scales.length - 1]]];
  while (inputs.length < samples) inputs.push([min + Math.floor(random() * (max - min + 1)), scales[Math.floor(random() * scales.length)]]);
  const reported = new Set<number>();
  for (const [width, scale] of inputs) {
    const problem = await check(width, scale);
    if (problem === null || reported.has(scale)) continue;
    reported.add(scale);
    // Shrink toward a passing width on the side that passes, if any, to find the boundary.
    let failing = width;
    const atMax = width === max ? problem : await check(max, scale);
    const atMin = width === min ? problem : await check(min, scale);
    const passingWidth = atMax === null ? max : atMin === null ? min : null;
    if (passingWidth !== null) {
      let passing = passingWidth;
      while (Math.abs(passing - failing) > 1) {
        const middle = Math.round((passing + failing) / 2);
        if (await check(middle, scale) === null) passing = middle; else failing = middle;
      }
    }
    add({ rule: 'property:no-overflow-shift-or-error', page: page.id, viewport: `${failing}px@${scale * 100}%`, message: `fails at width ${failing}px with text at ${scale * 100}%${passingWidth === null ? ` (no passing end to shrink toward: at ${min}px ${atMin}; at ${max}px ${atMax})` : ` (passes at ${failing < passingWidth ? failing + 1 : failing - 1}px)`}: ${problem}`, value: failing });
  }
  return { samples: inputs.length };
}

async function inState(tab: any, state: { visible: string; hidden?: string[] }): Promise<boolean> {
  const visible = await tab.locator(state.visible).first().isVisible().catch(() => false);
  if (!visible) return false;
  for (const selector of state.hidden ?? []) if (await tab.locator(selector).first().isVisible().catch(() => false)) return false;
  return true;
}

// Waits up to timeoutMs for any of the states; asynchronous transitions
// (a request finishing) settle within that window or count as missed.
async function waitForState(tab: any, states: { visible: string; hidden?: string[] }[], timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const state of states) if (await inState(tab, state)) return true;
    if (Date.now() >= deadline) return false;
    await tab.waitForTimeout(100);
  }
}

// A readable version of the chart for the person who owns the flow: a Mermaid
// state diagram plus one line per declared rule, in plain words.
export function describeStatechart(chart: StatechartConfig): string {
  const lines = [`# ${chart.id}`, '', '```mermaid', 'stateDiagram-v2', `  [*] --> ${chart.initial}`];
  for (const transition of chart.transitions) lines.push(`  ${transition.from} --> ${transition.to}: ${transition.label ?? describe(transition.event)}${transition.fail_requests ? ' (request fails)' : ''}`);
  lines.push('```', '');
  for (const [name, state] of Object.entries(chart.states)) if (state.description !== undefined) lines.push(`- **${name}**: ${state.description}`);
  for (const transition of chart.transitions) {
    const notes = [transition.repeat_safe ? 'doing it twice quickly must still land there' : '', transition.fail_requests ? `when requests to ${transition.fail_requests} fail` : ''].filter(Boolean);
    lines.push(`- From **${transition.from}**, ${transition.label ?? describe(transition.event)} leads to **${transition.to}**${notes.length ? ` (${notes.join('; ')})` : ''}.`);
  }
  for (const forbidden of chart.forbidden ?? []) lines.push(`- From **${forbidden.from}**, ${describe(forbidden.event)} must change nothing${forbidden.reason ? `: ${forbidden.reason}` : ''}.`);
  for (const [name, state] of Object.entries(chart.states)) if (state.after_reload !== undefined) lines.push(`- Reloading in **${name}** lands in ${[state.after_reload].flat().map(target => `**${target}**`).join(' or ')}.`);
  return `${lines.join('\n')}\n`;
}

async function fire(tab: any, event: StatechartEvent, timeout = 3000): Promise<void> {
  if (event.click !== undefined) await tab.click(event.click, { timeout });
  else if (event.press !== undefined) await tab.keyboard.press(event.press);
  else if (event.reload === true) await tab.reload({ waitUntil: 'load' });
  else if (event.wait_ms !== undefined) await tab.waitForTimeout(event.wait_ms);
}

function describe(event: StatechartEvent): string {
  return event.click !== undefined ? `click ${event.click}` : event.press !== undefined ? `press ${event.press}` : event.wait_ms !== undefined ? `wait ${event.wait_ms} ms` : 'reload';
}

// Statechart checks: every declared transition reaches its target state,
// forbidden events leave the state unchanged, a reload in a state lands where
// the chart says, and a transition marked repeat_safe survives a double input.
export async function checkStatechart(browser: any, chart: StatechartConfig, url: string, invariants: Invariants, add: AddFinding, settleMs = 500): Promise<{ checked: number }> {
  const viewport = chart.viewport ?? { width: 1280, height: 800 };
  const viewportName = `${viewport.width}x${viewport.height}`;
  // Shortest event path from the initial state to each state.
  const paths = new Map<string, StatechartTransition[]>([[chart.initial, []]]);
  const queue = [chart.initial];
  while (queue.length > 0) {
    const from = queue.shift()!;
    for (const transition of chart.transitions.filter(item => item.from === from)) {
      if (!paths.has(transition.to)) { paths.set(transition.to, [...paths.get(from)!, transition]); queue.push(transition.to); }
    }
  }
  for (const state of Object.keys(chart.states)) if (!paths.has(state)) add({ rule: `statechart:${chart.id}`, page: chart.page, viewport: viewportName, message: `state ${state} is unreachable from ${chart.initial} through the declared transitions` });

  let checked = 0;
  const reach = async (target: string) => {
    const session = await openPage(browser, url, viewport, { ignoreErrors: invariants.ignoreErrors });
    await session.page.waitForTimeout(settleMs);
    for (const step of paths.get(target) ?? []) {
      session.network.fail = step.fail_requests ?? null;
      await fire(session.page, step.event);
      await waitForState(session.page, [chart.states[step.to]], step.timeout_ms ?? 2000);
      session.network.fail = null;
    }
    return session;
  };
  const report = (message: string) => add({ rule: `statechart:${chart.id}`, page: chart.page, viewport: viewportName, message });
  const run = async (from: string, label: string, body: (tab: any, errors: string[], network: { fail: string | null; matched: number }) => Promise<void>) => {
    if (!paths.has(from)) return;
    const { context, page: tab, errors, network } = await reach(from);
    try {
      // An app that boots after load needs time before its first state shows.
      if (!await waitForState(tab, [chart.states[from]], 3000)) { report(`${label}: could not reach state ${from} (path: ${(paths.get(from) ?? []).map(step => describe(step.event)).join(' → ') || 'initial load'})`); return; }
      // Measure only what this check causes; a shift during load is the base checks' finding.
      await tab.evaluate(() => { (window as any).__r8LayoutShift = 0; });
      await body(tab, errors, network);
      checked += 1;
    } catch (error) {
      report(`${label}: ${(error as Error).message.split('\n')[0]}`);
    } finally {
      await context.close();
    }
  };

  for (const transition of chart.transitions) {
    const label = `${transition.from} --${describe(transition.event)}${transition.fail_requests ? ` [requests to ${transition.fail_requests} fail]` : ''}--> ${transition.to}`;
    await run(transition.from, label, async (tab, errors, network) => {
      network.fail = transition.fail_requests ?? null;
      network.matched = 0;
      await fire(tab, transition.event);
      // The second input comes right away, like an impatient double click; if the
      // control is already gone it simply cannot be repeated.
      if (transition.repeat_safe === true) await fire(tab, transition.event, 250).catch(() => undefined);
      const reached = await waitForState(tab, [chart.states[transition.to]], transition.timeout_ms ?? 2000);
      // A state reached only for a moment is not reached: check it holds.
      await tab.waitForTimeout(400);
      network.fail = null;
      if (transition.fail_requests !== undefined && network.matched === 0) throw new Error(`no request matched ${transition.fail_requests}, so the failure was never injected and this check proves nothing`);
      if (!reached || !await inState(tab, chart.states[transition.to])) report(`${label}${transition.repeat_safe ? ' (event fired twice)' : ''}: did not reach ${transition.to}`);
      const problem = violated(await measure(tab), errors, invariants);
      if (problem !== null) report(`${label}: ${problem}`);
    });
  }
  for (const forbidden of chart.forbidden ?? []) {
    const label = `${forbidden.from} --${describe(forbidden.event)}--> (forbidden)`;
    await run(forbidden.from, label, async (tab, errors) => {
      await fire(tab, forbidden.event).catch(() => undefined);
      await tab.waitForTimeout(400);
      if (!await inState(tab, chart.states[forbidden.from])) report(`${label}: left state ${forbidden.from}${forbidden.reason ? ` (${forbidden.reason})` : ''}`);
      const problem = violated(await measure(tab), errors, invariants);
      if (problem !== null) report(`${label}: ${problem}`);
    });
  }
  for (const [name, state] of Object.entries(chart.states)) {
    if (state.after_reload === undefined) continue;
    const targets = [state.after_reload].flat();
    const label = `${name} --reload--> ${targets.join(' or ')}`;
    await run(name, label, async (tab, errors) => {
      await tab.reload({ waitUntil: 'load' });
      await tab.waitForTimeout(600);
      if (!await waitForState(tab, targets.map(target => chart.states[target]), 1000)) report(`${label}: interrupted by a reload, did not land in ${targets.join(' or ')}`);
      const problem = violated(await measure(tab), errors, invariants);
      if (problem !== null) report(`${label}: ${problem}`);
    });
  }
  return { checked };
}

export function loadLighthouse(): string | null {
  try { return createRequire(join(process.cwd(), 'noop.js')).resolve('lighthouse'); } catch { return null; }
}

// Lighthouse, when installed in the target project. Scores are recorded; only
// configured minimum scores turn into deterministic findings.
export async function runLighthouse(entry: string, chromePath: string, page: PageConfig, url: string, config: LighthouseConfig, add: AddFinding): Promise<Record<string, number>> {
  const { default: lighthouse } = await import(pathToFileURL(entry).href);
  const launcherEntry = createRequire(entry).resolve('chrome-launcher');
  const { launch } = await import(pathToFileURL(launcherEntry).href);
  const chrome = await launch({ chromePath, chromeFlags: ['--headless=new', '--no-sandbox'] });
  try {
    const categories = config.categories ?? ['performance', 'accessibility', 'best-practices'];
    const result = await lighthouse(url, { port: chrome.port, output: 'json', logLevel: 'error', onlyCategories: categories });
    const scores: Record<string, number> = {};
    for (const category of categories) {
      const score = result?.lhr?.categories?.[category]?.score;
      if (typeof score === 'number') scores[category] = score;
    }
    for (const [category, minimum] of Object.entries(config.min_scores ?? {})) {
      const score = scores[category];
      if (score !== undefined && score < minimum) add({ rule: `lighthouse:${category}`, page: page.id, viewport: 'lighthouse-default', message: `score ${score.toFixed(2)} is below the configured minimum ${minimum}`, value: score });
    }
    return scores;
  } finally {
    await chrome.kill();
  }
}
