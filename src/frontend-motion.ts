// Motion quality gate (PER-356). The base frontend checks run with
// prefers-reduced-motion: reduce, which is right for stability but never sees
// the motion most users get. This check loads each page with motion allowed,
// optionally triggers a transition, and observes it:
// - long animation frames (main-thread work that drops frames) and layout
//   shift while animating are deterministic, against stated budgets;
// - animating layout properties and endless loops are heuristic signals;
// - a start, middle and end screenshot give a person the visual evidence to
//   judge whether the motion has a purpose.


import type { Finding, PageConfig, Viewport } from './frontend-check.ts';
import type { StatechartEvent } from './frontend-explore.ts';
import { artifactPath } from './safe-path.ts';
import { openLocalContext } from './local-requests.ts';

export interface MotionConfig {
  pages?: string[];
  trigger?: StatechartEvent;
  observe_ms?: number;
  long_frame_ms?: number;
  max_long_frames?: number;
}

type AddFinding = (finding: Omit<Finding, 'kind'> & { kind?: Finding['kind'] }) => void;

const LAYOUT_PROPERTIES = ['width', 'height', 'top', 'left', 'right', 'bottom', 'margin', 'padding', 'inset', 'font-size', 'min-height', 'max-height', 'min-width', 'max-width'];

export function validateMotionConfig(value: unknown, pageIds: string[]): string[] {
  if (value === undefined) return [];
  const motion = value as Record<string, any>;
  if (motion === null || typeof motion !== 'object') return ['motion must be an object'];
  const violations: string[] = [];
  if (motion.pages !== undefined) {
    if (!Array.isArray(motion.pages)) violations.push('motion.pages must be a list of page ids');
    else for (const id of motion.pages) if (!pageIds.includes(id)) violations.push(`motion.pages names unknown page ${id}`);
  }
  if (motion.trigger !== undefined && [motion.trigger?.click, motion.trigger?.press].filter(item => item !== undefined).length !== 1) violations.push('motion.trigger needs exactly one of click or press');
  if (motion.observe_ms !== undefined && !(Number.isInteger(motion.observe_ms) && motion.observe_ms >= 200 && motion.observe_ms <= 10_000)) violations.push('motion.observe_ms must be an integer between 200 and 10000');
  if (motion.long_frame_ms !== undefined && !(typeof motion.long_frame_ms === 'number' && motion.long_frame_ms >= 50)) violations.push('motion.long_frame_ms must be at least 50 (the browser reports long frames from 50 ms)');
  if (motion.max_long_frames !== undefined && !(Number.isInteger(motion.max_long_frames) && motion.max_long_frames >= 0)) violations.push('motion.max_long_frames must be a non-negative integer');
  return violations;
}

export async function checkMotion(browser: any, pageConfig: PageConfig, url: string, viewport: Viewport, motion: MotionConfig, options: { layoutShiftThreshold: number; outputDir: string; artifacts: string[]; ignoreErrors: RegExp[] }, add: AddFinding): Promise<'ran' | 'unsupported'> {
  const context = await openLocalContext(browser, url, { viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.mobile === true, reducedMotion: 'no-preference' });
  const page = await context.newPage();
  const where = { page: pageConfig.id, viewport: viewport.name };
  const errors: string[] = [];
  page.on('pageerror', (error: Error) => { if (!options.ignoreErrors.some(pattern => pattern.test(error.message))) errors.push(error.message); });
  await page.addInitScript(() => {
    const state = { since: 0, shift: 0, frames: [] as number[], supported: PerformanceObserver.supportedEntryTypes.includes('long-animation-frame') };
    (window as any).__r8Motion = state;
    new PerformanceObserver(list => {
      for (const entry of list.getEntries() as any[]) if (!entry.hadRecentInput && entry.startTime >= state.since) state.shift += entry.value;
    }).observe({ type: 'layout-shift', buffered: true });
    if (state.supported) new PerformanceObserver(list => {
      for (const entry of list.getEntries()) if (entry.startTime >= state.since) state.frames.push(entry.duration);
    }).observe({ type: 'long-animation-frame', buffered: true });
  });
  const stem = `${pageConfig.id}-${viewport.name}-motion`;
  try {
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForTimeout(pageConfig.settle_ms ?? 500);
    const supported = await page.evaluate(() => (window as any).__r8Motion.supported as boolean);
    // Start observing now; shifts and frames during load belong to the base checks.
    await page.evaluate(() => { (window as any).__r8Motion.since = performance.now(); (window as any).__r8Motion.shift = 0; (window as any).__r8Motion.frames = []; });
    if (motion.trigger?.click !== undefined) await page.click(motion.trigger.click, { noWaitAfter: true });
    if (motion.trigger?.press !== undefined) await page.keyboard.press(motion.trigger.press);
    const observe = motion.observe_ms ?? 1500;
    const shots = [['start', 0], ['middle', Math.round(observe / 2)], ['end', observe]] as const;
    let elapsed = 0;
    let animated: { layout: string[]; infinite: string[] } = { layout: [], infinite: [] };
    for (const [label, at] of shots) {
      await page.waitForTimeout(at - elapsed);
      elapsed = at;
      if (label === 'start' || label === 'middle') {
        const seen = await page.evaluate((layoutProperties: string[]) => {
          const describe = (element: Element | null) => element === null ? 'unknown' : element.tagName.toLowerCase() + (element.id ? `#${element.id}` : '') + (typeof element.className === 'string' && element.className.trim() ? `.${element.className.trim().split(/\s+/).join('.')}` : '');
          const layout: string[] = [];
          const infinite: string[] = [];
          for (const animation of document.getAnimations() as any[]) {
            if (animation.playState !== 'running') continue;
            const target = describe(animation.effect?.target ?? null);
            const properties: string[] = animation.transitionProperty !== undefined
              ? [animation.transitionProperty]
              : (animation.effect?.getKeyframes?.() ?? []).flatMap((frame: Record<string, unknown>) => Object.keys(frame)).map((key: string) => key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`));
            const hits = [...new Set(properties.filter(property => layoutProperties.some(layoutProperty => property === layoutProperty || property.startsWith(`${layoutProperty}-`))))];
            if (hits.length > 0) layout.push(`${target} (${hits.join(', ')})`);
            if (animation.effect?.getComputedTiming?.().iterations === Infinity) infinite.push(target);
          }
          return { layout, infinite };
        }, LAYOUT_PROPERTIES);
        animated = { layout: [...new Set([...animated.layout, ...seen.layout])], infinite: [...new Set([...animated.infinite, ...seen.infinite])] };
      }
      const name = `${stem}-${label}.png`;
      await page.screenshot({ path: artifactPath(options.outputDir, name) });
      options.artifacts.push(name);
    }
    const state = await page.evaluate(() => (window as any).__r8Motion as { shift: number; frames: number[] });
    const longFrame = motion.long_frame_ms ?? 50;
    const long = state.frames.filter((duration: number) => duration >= longFrame);
    const budget = motion.max_long_frames ?? 0;
    if (!supported) add({ ...where, rule: 'motion:frames', kind: 'heuristic', message: 'this browser does not report long animation frames; frame cost was not measured' });
    else if (long.length > budget) add({ ...where, rule: 'motion:frames', message: `${long.length} long animation frame(s) of ${longFrame} ms or more while animating (budget ${budget}); the longest took ${Math.round(Math.max(...long))} ms`, value: long.length });
    if (state.shift > options.layoutShiftThreshold) add({ ...where, rule: 'motion:layout-shift', message: `layout shift ${state.shift.toFixed(3)} while animating exceeds ${options.layoutShiftThreshold}; animate transform or opacity, or reserve the space`, value: Number(state.shift.toFixed(4)) });
    for (const target of animated.layout) add({ ...where, rule: 'motion:layout-property', kind: 'heuristic', message: 'animates a layout property; transform or opacity usually moves the same thing without relayout', selector: target });
    for (const target of animated.infinite) add({ ...where, rule: 'motion:infinite', kind: 'heuristic', message: 'endless animation with motion allowed; keep it only if it tells the user something (for example, real progress)', selector: target });
    for (const error of errors) add({ ...where, rule: 'motion:runtime-errors', message: `uncaught while animating: ${error}` });
    return supported ? 'ran' : 'unsupported';
  } catch (error) {
    add({ ...where, rule: 'motion:page-load', message: `could not observe motion: ${(error as Error).message.split('\n')[0]}` });
    return 'ran';
  } finally {
    await context.close();
  }
}
