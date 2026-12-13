// Loading, error and empty state checks for data-driven views. The page's own
// data request is intercepted, so each state is forced deterministically
// instead of waiting for a slow or broken backend:
//   loading  the request is held open; the loading indicator must be visible
//   error    the request fails with an HTTP status; the error message must be
//            visible, and when `recover` is given, using it after the backend
//            recovers must bring the ready view back
//   empty    the request returns an empty body; the empty-state message must
//            be visible
//   ready    the request returns `body` (or reaches the local server); the
//            normal view must be visible
// `actions` run after load and before the state is judged, for views whose
// request starts on input (a search field, a tab). Service workers are blocked
// so the interception sees every request, and requests to hosts other than the
// page's local origin are aborted unless they match `request` (which is then
// answered locally), so a run never reaches production services.
// Each state is also checked for horizontal overflow, because error and empty
// states are where long messages break mobile layouts. A missing state is a
// deterministic finding: the selector either appears or it does not.

import type { Finding, PageConfig, Viewport } from './frontend-check.ts';
import { openLocalContext } from './local-requests.ts';

export type StateAction = { click: string } | { fill: string; text: string } | { press: string };
export interface StateExpectation { visible: string; body?: string; status?: number; recover?: string | StateAction[] }
export interface DataStatesConfig {
  id: string;
  page: string;
  request: string;
  actions?: StateAction[];
  viewports?: string[];
  timeout_ms?: number;
  ready?: StateExpectation;
  loading?: StateExpectation;
  error?: StateExpectation;
  empty?: StateExpectation;
}

function actionViolations(actions: unknown, where: string): string[] {
  if (!Array.isArray(actions) || actions.length === 0) return [`${where} must be a non-empty list of actions`];
  return actions.flatMap((action: any, index: number) => {
    const valid = (typeof action?.click === 'string' && Object.keys(action).length === 1)
      || (typeof action?.press === 'string' && Object.keys(action).length === 1)
      || (typeof action?.fill === 'string' && typeof action?.text === 'string' && Object.keys(action).length === 2);
    return valid ? [] : [`${where}[${index}] must be one of {click}, {press} or {fill, text}`];
  });
}

async function perform(tab: any, actions: StateAction[]): Promise<void> {
  for (const action of actions) {
    if ('click' in action) await tab.locator(action.click).first().click();
    else if ('fill' in action) await tab.locator(action.fill).first().fill(action.text);
    else await tab.keyboard.press(action.press);
  }
}

const describeActions = (actions: StateAction[]) => actions.map(action => 'click' in action ? `click ${action.click}` : 'fill' in action ? `fill ${action.fill}` : `press ${action.press}`).join(', ');

type AddFinding = (finding: Omit<Finding, 'kind'> & { kind?: Finding['kind'] }) => void;
const STATES = ['ready', 'loading', 'error', 'empty'] as const;

export function validateDataStates(value: unknown, pages: PageConfig[], viewports: Viewport[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length === 0) return ['data_states must be a non-empty list'];
  const violations: string[] = [];
  value.forEach((entry: any, index: number) => {
    const where = `data_states[${index}]`;
    if (typeof entry?.id !== 'string' || typeof entry?.page !== 'string' || typeof entry?.request !== 'string' || entry.request === '') { violations.push(`${where} needs id, page and request (a URL glob for the view's data request)`); return; }
    const page = pages.find(candidate => candidate.id === entry.page);
    if (!page) violations.push(`${where}.page names unknown page ${entry.page}`);
    const available = page?.viewports ?? viewports.map(viewport => viewport.name);
    if (entry.viewports !== undefined && (!Array.isArray(entry.viewports) || entry.viewports.length === 0 || entry.viewports.some((name: unknown) => typeof name !== 'string' || !available.includes(name)))) {
      violations.push(`${where}.viewports must name at least one configured viewport on this page`);
    }
    const declared = STATES.filter(state => entry[state] !== undefined);
    if (!declared.some(state => state !== 'ready')) violations.push(`${where} must declare at least one of loading, error or empty`);
    for (const state of declared) {
      if (typeof entry[state]?.visible !== 'string' || entry[state].visible === '') violations.push(`${where}.${state}.visible must be a selector`);
      if (entry[state]?.body !== undefined && typeof entry[state].body !== 'string') violations.push(`${where}.${state}.body must be a string`);
    }
    if (entry.empty !== undefined && typeof entry.empty?.body !== 'string') violations.push(`${where}.empty.body is required: the response that means "no data" (for example "[]")`);
    if (entry.error?.status !== undefined && !(Number.isInteger(entry.error.status) && entry.error.status >= 400 && entry.error.status <= 599)) violations.push(`${where}.error.status must be an HTTP error status (400-599)`);
    if (entry.error?.recover !== undefined && entry.ready === undefined) violations.push(`${where}.error.recover needs a ready state to recover to`);
    if (entry.error?.recover !== undefined && typeof entry.error.recover !== 'string') violations.push(...actionViolations(entry.error.recover, `${where}.error.recover`));
    if (entry.actions !== undefined) violations.push(...actionViolations(entry.actions, `${where}.actions`));
  });
  return violations;
}

function fulfil(route: any, status: number, body: string): Promise<void> {
  let contentType = 'text/plain';
  try { JSON.parse(body); contentType = 'application/json'; } catch { /* plain text */ }
  return route.fulfill({ status, contentType, body });
}

export async function checkDataStates(browser: any, entry: DataStatesConfig, page: PageConfig, url: string, viewports: Viewport[], add: AddFinding): Promise<{ checked: number }> {
  const timeout = entry.timeout_ms ?? 3000;
  const targets = viewports.filter(viewport => entry.viewports === undefined ? true : entry.viewports.includes(viewport.name));
  let checked = 0;
  for (const viewport of targets) {
    for (const state of STATES) {
      const expectation = entry[state];
      if (expectation === undefined) continue;
      const context = await openLocalContext(browser, url, { viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.mobile === true, reducedMotion: 'reduce' });
      const tab = await context.newPage();
      const report = (rule: string, message: string, extra: Partial<Finding> = {}) => add({ rule, page: page.id, viewport: viewport.name, message: `${entry.id}: ${message}`, ...extra });
      let healthy = state !== 'error';
      const held: any[] = [];
      // Wait for the route itself, including requests that started during navigation.
      // A selector already visible on the page is not evidence of a forced state.
      let markMatched!: () => void;
      const matched = new Promise<void>(resolve => { markMatched = resolve; });
      await tab.route(entry.request, async (route: any) => {
        markMatched();
        if (healthy) {
          if (state === 'loading') { held.push(route); return; }
          if (state === 'empty') return fulfil(route, 200, expectation.body!);
          if (entry.ready?.body !== undefined) return fulfil(route, 200, entry.ready.body);
          return route.fallback();
        }
        return fulfil(route, expectation.status ?? 500, expectation.body ?? '{"error":"r8stack forced failure"}');
      });
      const visible = async (selector: string) => {
        try { await tab.locator(selector).first().waitFor({ state: 'visible', timeout }); return true; } catch { return false; }
      };
      try {
        await tab.goto(url, { waitUntil: state === 'loading' && entry.actions === undefined ? 'domcontentloaded' : 'load' });
        if (entry.actions !== undefined) await perform(tab, entry.actions);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const expired = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeout); });
        const observed = await Promise.race([matched.then(() => true), expired]);
        clearTimeout(timer);
        if (!observed) {
          report(`state-${state}`, `no request matched ${entry.request}; the ${state} state could not be checked`);
          continue;
        }
        checked += 1;
        if (!await visible(expectation.visible)) {
          report(`state-${state}`, `${state} state not shown: ${expectation.visible} did not become visible within ${timeout} ms${state === 'loading' ? ' while the data request was pending' : state === 'error' ? ` after the data request failed with ${expectation.status ?? 500}` : state === 'empty' ? ' for an empty response' : ''}`, { selector: expectation.visible });
          continue;
        }
        const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (overflow > 1) report('horizontal-overflow', `${state} state is ${overflow}px wider than the viewport`, { value: overflow });
        if (state === 'error' && expectation.recover !== undefined) {
          const recover = expectation.recover;
          if (typeof recover === 'string') {
            const control = tab.locator(recover).first();
            if (!await visible(recover) || !await control.isEnabled()) { report('state-recovery', `error state offers no usable recovery control (${recover})`, { selector: recover }); continue; }
            healthy = true;
            await control.click();
          } else {
            healthy = true;
            await perform(tab, recover);
          }
          const how = typeof recover === 'string' ? recover : describeActions(recover);
          if (!await visible(entry.ready!.visible)) report('state-recovery', `${how} after the backend recovered did not bring back ${entry.ready!.visible}`, { selector: entry.ready!.visible });
        }
      } catch (error) {
        report(`state-${state}`, `could not check the ${state} state: ${(error as Error).message.split('\n')[0]}`);
      } finally {
        for (const route of held) await route.abort().catch(() => {});
        await context.close();
      }
    }
  }
  return { checked };
}
