// Proof of capability for the recording-lifecycle example (r8stack-feasibility/v1).
// Runs a minimal recorder page in headless Chromium with a fake microphone,
// moves the page to the background (another tab in front) for a fixed time,
// brings it back, stops, then reloads and reads what was persisted.
//
// This is a desktop-browser proof. It can refute a web-platform assumption
// (for example, that MediaRecorder keeps delivering chunks in a hidden tab, or
// that chunks written to IndexedDB survive a reload), but it cannot prove
// phone behaviour with the screen locked: record it as kind desktop-browser.
//
// Usage: node examples/feasibility/proofs/recording-lifecycle-browser.mjs [--background-ms 8000]
import http from 'node:http';
import { createRequire } from 'node:module';

// Resolved like r8stack frontend checks: from the working directory, then NODE_PATH.
const { chromium } = createRequire(`${process.cwd()}/noop.js`)('playwright');

const flag = process.argv.indexOf('--background-ms');
const backgroundMs = flag === -1 ? 8000 : Number(process.argv[flag + 1]);
const page = `<!doctype html><meta charset="utf-8"><title>recorder proof</title><script>
const log = [];
let recorder, started, chunks = 0, bytes = 0, db;
const open = () => new Promise((resolve, reject) => { const r = indexedDB.open('proof', 1); r.onupgradeneeded = () => r.result.createObjectStore('chunks', { autoIncrement: true }); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const put = blob => new Promise((resolve, reject) => { const tx = db.transaction('chunks', 'readwrite'); tx.objectStore('chunks').add({ at: performance.now() - started, size: blob.size, blob }); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
document.addEventListener('visibilitychange', () => log.push({ at: performance.now() - started, visibility: document.visibilityState }));
document.addEventListener('freeze', () => log.push({ at: performance.now() - started, lifecycle: 'freeze' }));
document.addEventListener('resume', () => log.push({ at: performance.now() - started, lifecycle: 'resume' }));
window.start = async () => {
  db = await open();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  recorder = new MediaRecorder(stream);
  started = performance.now();
  recorder.ondataavailable = event => { chunks += 1; bytes += event.data.size; log.push({ at: performance.now() - started, chunk: event.data.size, visibility: document.visibilityState }); put(event.data); };
  recorder.start(1000);
  return recorder.state;
};
window.stop = () => new Promise(resolve => { recorder.onstop = () => { recorder.stream.getTracks().forEach(track => track.stop()); setTimeout(() => resolve({ chunks, bytes, elapsed: performance.now() - started, log, tracks: recorder.stream.getTracks().map(t => t.readyState) }), 300); }; recorder.stop(); });
window.chunkCount = () => chunks;
window.persisted = async () => { db = await open(); return new Promise(resolve => { const r = db.transaction('chunks').objectStore('chunks').getAll(); r.onsuccess = () => resolve({ chunks: r.result.length, bytes: r.result.reduce((n, c) => n + c.size, 0), last_at: r.result.at(-1)?.at ?? 0 }); }); };
</script>`;

const server = http.createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end(page); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
try {
  const context = await browser.newContext({ permissions: ['microphone'] });
  const recorderPage = await context.newPage();
  await recorderPage.goto(url);
  await recorderPage.evaluate(() => window.start());
  await recorderPage.waitForTimeout(3000);
  const other = await context.newPage();
  await other.goto('about:blank');
  await other.bringToFront();
  const hiddenAt = await recorderPage.evaluate(() => document.visibilityState);
  await other.waitForTimeout(backgroundMs);
  await recorderPage.bringToFront();
  await recorderPage.waitForTimeout(2000);
  // Headless Chromium may keep every tab visible, so the tab switch alone can
  // show nothing. Freezing the page is what a phone does to a backgrounded web
  // app; Chromium exposes it through the DevTools protocol.
  const cdp = await context.newCDPSession(recorderPage);
  const frozenFrom = await recorderPage.evaluate(() => window.chunkCount());
  await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
  await new Promise(resolve => setTimeout(resolve, backgroundMs));
  await cdp.send('Page.setWebLifecycleState', { state: 'active' });
  const frozenTo = await recorderPage.evaluate(() => window.chunkCount());
  await recorderPage.waitForTimeout(2000);
  const stopped = await recorderPage.evaluate(() => window.stop());
  await recorderPage.reload();
  const persisted = await recorderPage.evaluate(() => window.persisted());
  const chunksWhileHidden = stopped.log.filter(entry => entry.chunk !== undefined && entry.visibility === 'hidden').length;
  console.log(JSON.stringify({
    browser: 'chromium', browser_version: browser.version(), platform: process.platform,
    // false when this environment never hid or froze the page: then the run
    // says nothing about background behaviour, only about recording and storage.
    lifecycle_reproduced: stopped.log.some(entry => entry.visibility === 'hidden' || entry.lifecycle === 'freeze'),
    background_ms: backgroundMs, visibility_while_background: hiddenAt,
    elapsed_ms: Math.round(stopped.elapsed), chunks: stopped.chunks, chunks_while_hidden: chunksWhileHidden,
    chunks_during_freeze: frozenTo - frozenFrom, freeze_ms: backgroundMs,
    tracks_after_stop: stopped.tracks, persisted_after_reload: persisted,
    events: stopped.log.filter(entry => entry.chunk === undefined),
    chunk_times_ms: stopped.log.filter(entry => entry.chunk !== undefined).map(entry => Math.round(entry.at))
  }, null, 2));
} finally {
  await browser.close();
  server.close();
}
