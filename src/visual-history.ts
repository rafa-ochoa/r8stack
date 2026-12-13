// Revision-bound visual history (format r8stack-visual/v1).
// Captures screenshots only at declared UI checkpoints (a page, a viewport and
// optional clicks or fills), never the whole desktop. Each kept capture records
// route, viewport, commit, PR, ticket, acceptance criterion and the validation
// receipt for the same revision. Near-identical captures are not kept, images
// are stored once by content hash, and retention keeps the first capture and
// the most recent ones within a storage budget. A screenshot is visual
// evidence: it shows how a state looked, not that behavior is correct.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadPlaywright } from './frontend-check.ts';
import type { Viewport } from './frontend-check.ts';
import { readGitState } from './runner.ts';
import { artifactPath, isSafeName, SAFE_NAME_RULE } from './safe-path.ts';
import { openLocalContext } from './local-requests.ts';

export const VISUAL_FORMAT = 'r8stack-visual/v1';

export type Action = { click: string } | { fill: string; value: string } | { wait_ms: number };
export interface Checkpoint { id: string; criterion: string; url: string; viewports: string[]; actions?: Action[]; record_video?: boolean }
export interface VisualConfig {
  format: typeof VISUAL_FORMAT;
  feature: string;
  ticket: string;
  viewports: Viewport[];
  checkpoints: Checkpoint[];
  near_duplicate_threshold?: number;
  retention?: { max_entries_per_checkpoint?: number; max_total_bytes?: number };
}

export interface HistoryEntry {
  checkpoint: string;
  criterion: string;
  viewport: string;
  route: string;
  revision: string;
  revision_bound: boolean;
  ticket: string;
  pr: string | null;
  captured_at: string;
  image: string;
  sha256: string;
  bytes: number;
  signature: number[];
  validation: { receipt: string; verdict: string; state: 'current' | 'stale' } | null;
  video: string | null;
  evidence_kind: 'visual';
}

export interface VisualHistory { format: typeof VISUAL_FORMAT; feature: string; ticket: string; entries: HistoryEntry[] }

export interface CaptureOutcome { checkpoint: string; viewport: string; result: 'kept' | 'unchanged' | 'near-duplicate' | 'error'; difference: number | null; detail?: string }

const nonEmpty = (value: unknown) => typeof value === 'string' && value.trim() !== '';

export function validateVisualConfig(config: unknown): string[] {
  const value = config as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['config must be an object'];
  const violations: string[] = [];
  if (value.format !== VISUAL_FORMAT) violations.push(`format must be ${VISUAL_FORMAT}`);
  for (const field of ['feature', 'ticket']) if (!nonEmpty(value[field])) violations.push(`${field} is required`);
  if (!Array.isArray(value.viewports) || value.viewports.length === 0) violations.push('viewports must list at least one viewport');
  const names = new Set((value.viewports ?? []).map((item: any) => item?.name));
  (Array.isArray(value.viewports) ? value.viewports : []).forEach((item: any, index: number) => { if (!isSafeName(item?.name)) violations.push(`viewports[${index}].name ${SAFE_NAME_RULE}`); });
  if (!Array.isArray(value.checkpoints) || value.checkpoints.length === 0) return [...violations, 'checkpoints must list the meaningful UI states to capture'];
  const ids = new Set<string>();
  value.checkpoints.forEach((item: any, index: number) => {
    const at = `checkpoints[${index}]`;
    if (!nonEmpty(item?.id) || ids.has(item.id)) violations.push(`${at}.id must be present and unique`);
    else if (!isSafeName(item.id)) violations.push(`${at}.id ${SAFE_NAME_RULE}`);
    else ids.add(item.id);
    if (!nonEmpty(item?.criterion)) violations.push(`${at}.criterion must name the acceptance criterion this state shows`);
    if (typeof item?.url !== 'string' || !(item.url.startsWith('file:') || /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//.test(item.url))) violations.push(`${at}.url must be a local file: or localhost URL`);
    if (!Array.isArray(item?.viewports) || item.viewports.length === 0 || !item.viewports.every((name: string) => names.has(name))) violations.push(`${at}.viewports must name configured viewports`);
    for (const action of item?.actions ?? []) {
      if (!(nonEmpty(action?.click) || (nonEmpty(action?.fill) && typeof action?.value === 'string') || Number.isInteger(action?.wait_ms))) violations.push(`${at}.actions entries are { click }, { fill, value } or { wait_ms }`);
    }
  });
  return violations;
}

// Mean absolute difference of two grayscale signatures, from 0 (same) to 1.
export function signatureDifference(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return Math.round((sum / a.length / 255) * 10000) / 10000;
}

// Keeps the first capture of each checkpoint and viewport (the "before"), the
// most recent ones up to the per-checkpoint limit, then drops the oldest
// non-first entries until the total stays within the byte budget.
export function applyRetention(entries: HistoryEntry[], retention: VisualConfig['retention'] = {}): { kept: HistoryEntry[]; dropped: HistoryEntry[] } {
  const perCheckpoint = Math.max(2, retention.max_entries_per_checkpoint ?? 10);
  const budget = retention.max_total_bytes ?? 50_000_000;
  const groups = new Map<string, HistoryEntry[]>();
  for (const entry of entries) groups.set(`${entry.checkpoint}@${entry.viewport}`, [...(groups.get(`${entry.checkpoint}@${entry.viewport}`) ?? []), entry]);
  let kept: HistoryEntry[] = [];
  for (const group of groups.values()) kept.push(group[0], ...group.slice(1).slice(-(perCheckpoint - 1)));
  const firsts = new Set([...groups.values()].map(group => group[0]));
  const imageBytes = (list: HistoryEntry[]) => [...new Map(list.map(entry => [entry.sha256, entry.bytes])).values()].reduce((sum, bytes) => sum + bytes, 0);
  const ordered = kept.filter(entry => !firsts.has(entry)).sort((a, b) => a.captured_at.localeCompare(b.captured_at));
  while (imageBytes(kept) > budget && ordered.length > 0) {
    const oldest = ordered.shift()!;
    kept = kept.filter(entry => entry !== oldest);
  }
  kept.sort((a, b) => entries.indexOf(a) - entries.indexOf(b));
  return { kept, dropped: entries.filter(entry => !kept.includes(entry)) };
}

export interface CaptureOptions {
  cwd: string;
  outputDir: string;
  pr?: string | null;
  receiptPath?: string;
  allowDirty?: boolean;
  now?: () => Date;
}

export async function captureVisualHistory(config: VisualConfig, options: CaptureOptions): Promise<{ status: 'complete' | 'skipped'; reason?: string; outcomes: CaptureOutcome[]; history: VisualHistory; historyPath: string; dropped: number }> {
  const violations = validateVisualConfig(config);
  if (violations.length > 0) throw new Error(`invalid visual config:\n- ${violations.join('\n- ')}`);
  const outputDir = resolve(options.cwd, options.outputDir);
  const historyPath = join(outputDir, 'history.json');
  const history: VisualHistory = JSON.parse(await readFile(historyPath, 'utf8').catch(() => 'null')) ?? { format: VISUAL_FORMAT, feature: config.feature, ticket: config.ticket, entries: [] };
  const git = readGitState(options.cwd);
  const dirty = git.dirtyPaths.filter(path => !resolve(options.cwd, path).startsWith(outputDir)).length > 0;
  if (dirty && !options.allowDirty) throw new Error('the working tree has uncommitted changes; commit first so captures are bound to a revision, or pass --allow-dirty');
  const playwright = loadPlaywright();
  if (playwright === null) return { status: 'skipped', reason: 'Playwright is not installed', outcomes: [], history, historyPath, dropped: 0 };

  const validation = await readValidation(options.receiptPath, git.revision, options.cwd);
  const threshold = config.near_duplicate_threshold ?? 0.005;
  const now = options.now ?? (() => new Date());
  const outcomes: CaptureOutcome[] = [];
  await mkdir(join(outputDir, 'images'), { recursive: true });
  const browser = await playwright.chromium.launch();
  try {
    for (const checkpoint of config.checkpoints) {
      for (const viewportName of checkpoint.viewports) {
        const viewport = config.viewports.find(item => item.name === viewportName)!;
        const videoDir = checkpoint.record_video ? artifactPath(outputDir, join('videos', `${checkpoint.id}-${viewport.name}-${git.revision.slice(0, 12)}`)) : undefined;
        const url = checkpoint.url.startsWith('file:') && !checkpoint.url.startsWith('file:///') ? pathToFileURL(join(options.cwd, checkpoint.url.slice(5))).href : checkpoint.url;
        const context = await openLocalContext(browser, url, { viewport: { width: viewport.width, height: viewport.height }, reducedMotion: 'reduce', ...(videoDir ? { recordVideo: { dir: videoDir, size: { width: viewport.width, height: viewport.height } } } : {}) });
        const page = await context.newPage();
        try {
          await page.goto(url, { waitUntil: 'load' });
          for (const action of checkpoint.actions ?? []) {
            if ('click' in action) await page.click(action.click);
            else if ('fill' in action) await page.fill(action.fill, action.value);
            else await page.waitForTimeout(action.wait_ms);
          }
          await page.evaluate(() => document.fonts?.ready);
          const png: Buffer = await page.screenshot({ animations: 'disabled', caret: 'hide' });
          const signature: number[] = await page.evaluate(async (base64: string) => {
            const blob = new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], { type: 'image/png' });
            const bitmap = await createImageBitmap(blob);
            const canvas = new OffscreenCanvas(32, 32);
            const context2d = canvas.getContext('2d')!;
            context2d.drawImage(bitmap, 0, 0, 32, 32);
            const { data } = context2d.getImageData(0, 0, 32, 32);
            const gray: number[] = [];
            for (let i = 0; i < data.length; i += 4) gray.push(Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]));
            return gray;
          }, png.toString('base64'));
          const sha256 = createHash('sha256').update(png).digest('hex');
          const previous = [...history.entries].reverse().find(entry => entry.checkpoint === checkpoint.id && entry.viewport === viewport.name);
          const difference = previous ? (previous.sha256 === sha256 ? 0 : signatureDifference(previous.signature, signature)) : null;
          await context.close();
          let video: string | null = null;
          if (videoDir) {
            const files = await readdir(videoDir).catch(() => [] as string[]);
            video = files[0] ? relative(outputDir, join(videoDir, files[0])) : null;
          }
          if (previous && previous.sha256 === sha256) { outcomes.push({ checkpoint: checkpoint.id, viewport: viewport.name, result: 'unchanged', difference: 0 }); continue; }
          if (previous && difference !== null && difference < threshold) { outcomes.push({ checkpoint: checkpoint.id, viewport: viewport.name, result: 'near-duplicate', difference }); continue; }
          const image = join('images', `${sha256}.png`);
          await writeFile(join(outputDir, image), png);
          history.entries.push({
            checkpoint: checkpoint.id,
            criterion: checkpoint.criterion,
            viewport: viewport.name,
            route: checkpoint.url,
            revision: git.revision,
            revision_bound: !dirty,
            ticket: config.ticket,
            pr: options.pr ?? null,
            captured_at: now().toISOString(),
            image,
            sha256,
            bytes: png.length,
            signature,
            validation,
            video,
            evidence_kind: 'visual'
          });
          outcomes.push({ checkpoint: checkpoint.id, viewport: viewport.name, result: 'kept', difference });
        } catch (error) {
          await context.close().catch(() => {});
          outcomes.push({ checkpoint: checkpoint.id, viewport: viewport.name, result: 'error', difference: null, detail: (error as Error).message.split('\n')[0] });
        }
      }
    }
  } finally {
    await browser.close();
  }

  const { kept, dropped } = applyRetention(history.entries, config.retention);
  history.entries = kept;
  const referenced = new Set(kept.map(entry => entry.image));
  for (const entry of dropped) if (!referenced.has(entry.image)) await rm(join(outputDir, entry.image), { force: true });
  await writeFile(historyPath, `${JSON.stringify(history, null, 2)}\n`);
  await writeFile(join(outputDir, 'history.md'), renderHistory(history));
  return { status: 'complete', outcomes, history, historyPath, dropped: dropped.length };
}

async function readValidation(receiptPath: string | undefined, revision: string, cwd: string): Promise<HistoryEntry['validation']> {
  if (receiptPath === undefined) return null;
  const path = resolve(cwd, receiptPath);
  const receipt = JSON.parse(await readFile(path, 'utf8').catch(() => 'null'));
  if (receipt === null) return null;
  const failed = (receipt.checks ?? []).some((check: any) => check.status !== 'passed');
  return { receipt: relative(cwd, path), verdict: failed ? 'failed' : 'passed', state: receipt.revision === revision && receipt.dirty === false ? 'current' : 'stale' };
}

export function renderHistory(history: VisualHistory): string {
  const lines = [`# Visual history: ${history.feature}`, '', `Ticket ${history.ticket}. Visual evidence of how each state looked at each revision; it is not proof that behavior is correct.`, ''];
  const groups = new Map<string, HistoryEntry[]>();
  for (const entry of history.entries) groups.set(`${entry.checkpoint} (${entry.criterion}) at ${entry.viewport}`, [...(groups.get(`${entry.checkpoint} (${entry.criterion}) at ${entry.viewport}`) ?? []), entry]);
  for (const [title, entries] of groups) {
    lines.push(`## ${title}`, '', '| Revision | Captured | PR | Validation | Image |', '| --- | --- | --- | --- | --- |');
    for (const entry of entries) lines.push(`| \`${entry.revision.slice(0, 12)}\`${entry.revision_bound ? '' : ' (dirty)'} | ${entry.captured_at.slice(0, 16).replace('T', ' ')} | ${entry.pr ?? '-'} | ${entry.validation ? `${entry.validation.verdict} (${entry.validation.state})` : 'none'} | [${entry.sha256.slice(0, 8)}](${entry.image})${entry.video ? ` · [video](${entry.video})` : ''} |`);
    lines.push('');
  }
  return lines.join('\n');
}

export async function historySize(outputDir: string): Promise<number> {
  const files = await readdir(join(outputDir, 'images')).catch(() => [] as string[]);
  let total = 0;
  for (const file of files) total += (await stat(join(outputDir, 'images', file))).size;
  return total;
}
