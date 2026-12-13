// Shared building blocks for r8stack's static HTML reports.
//
// Every report page answers one question in its first screen: does this pass,
// is it blocked, or does a person need to look? The verdict comes first and
// large; numbers sit in tiles that say what they count; matrices replace
// paragraphs; details stay collapsed.
//
// Rules every page built from this kit keeps:
// - No scripts, no remote resources, works offline (a Content-Security-Policy
//   meta tag allows inline styles and embedded images).
// - A status is never color alone: each one carries an icon and a word.
// - Text contrast is at least 4.5:1 in light and dark mode.
// - Readable at 320 px; wide tables scroll inside a named, focusable region.
// - Nothing moves, and reduced-motion users get no transitions either.

export type Tone = 'pass' | 'warn' | 'block' | 'none';

const ICON: Record<Tone, string> = { pass: '✓', warn: '!', block: '✕', none: '–' };

export function esc(text: unknown): string {
  return String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

// ---------------------------------------------------------------------------
// Page shell

export const KIT_STYLE = `
:root{color-scheme:light dark;
--bg:#f5f5f3;--surface:#ffffff;--ink:#18181b;--muted:#55555c;--line:#e2e2de;--line-strong:#c4c4be;--link:#0b4fa8;--focus:#0b4fa8;--code-bg:#f0f0ec;
--pass-ink:#0b6b2f;--pass-tint:#e2f4e7;--pass-solid:#13803d;
--warn-ink:#704400;--warn-tint:#fff0c7;--warn-solid:#b86e00;
--block-ink:#a10b25;--block-tint:#fde4e7;--block-solid:#c8102e;
--none-ink:#4a4a52;--none-tint:#ececee;--none-solid:#76767e}
@media (prefers-color-scheme:dark){:root{
--bg:#0f0f10;--surface:#1a1a1c;--ink:#ededef;--muted:#a9a9b2;--line:#2e2e32;--line-strong:#4a4a50;--link:#8fbaff;--focus:#8fbaff;--code-bg:#26262a;
--pass-ink:#86e0a5;--pass-tint:#0f2e1b;--pass-solid:#33b866;
--warn-ink:#ffd37a;--warn-tint:#352605;--warn-solid:#e0a020;
--block-ink:#ff9eaa;--block-tint:#3b0e16;--block-solid:#ff5a6e;
--none-ink:#c4c4cc;--none-tint:#29292d;--none-solid:#8a8a94}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{max-width:1120px;margin:0 auto;padding:20px 16px 48px}
h1,h2,h3{line-height:1.25;margin:0}
h2{font-size:1.15rem;margin:0 0 12px}
h3{font-size:1rem;margin:0 0 6px}
p{margin:6px 0;max-width:78ch}
a{color:var(--link);overflow-wrap:anywhere}
a:focus-visible,summary:focus-visible,.scroll:focus-visible{outline:3px solid var(--focus);outline-offset:2px;border-radius:4px}
code{font:0.88em/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--code-bg);border-radius:4px;padding:1px 5px;overflow-wrap:anywhere}
ul{margin:6px 0;padding-left:20px}
li{margin:2px 0;overflow-wrap:anywhere}
.muted{color:var(--muted)}
.small{font-size:.875rem}
.eyebrow{font-size:.8rem;font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);margin:0 0 6px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px;margin:16px 0}
.grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr))}
.foot{margin-top:28px;font-size:.875rem;color:var(--muted)}

/* Verdict: the one thing to read */
.hero{display:grid;grid-template-columns:auto 1fr;gap:18px;align-items:center;border-radius:18px;padding:22px;margin:8px 0 16px;border:1px solid var(--line);background:var(--surface)}
.hero .mark{width:76px;height:76px;border-radius:50%;display:grid;place-items:center;font-size:42px;font-weight:800;color:#fff;line-height:1}
.hero h1{font-size:clamp(1.9rem,6.5vw,3.1rem);font-weight:800;letter-spacing:-.02em;margin:0}
.hero .sub{font-size:1.05rem;margin:6px 0 0;max-width:70ch}
.hero .facts{display:flex;flex-wrap:wrap;gap:6px 18px;margin:12px 0 0;padding:0;list-style:none;font-size:.9rem;color:var(--muted)}
.hero .facts b{color:var(--ink);font-weight:600}
.hero.t-pass{background:var(--pass-tint);border-color:transparent}.hero.t-pass .mark{background:var(--pass-solid)}.hero.t-pass h1{color:var(--pass-ink)}
.hero.t-warn{background:var(--warn-tint);border-color:transparent}.hero.t-warn .mark{background:var(--warn-solid)}.hero.t-warn h1{color:var(--warn-ink)}
.hero.t-block{background:var(--block-tint);border-color:transparent}.hero.t-block .mark{background:var(--block-solid)}.hero.t-block h1{color:var(--block-ink)}
.hero.t-none{background:var(--none-tint);border-color:transparent}.hero.t-none .mark{background:var(--none-solid)}.hero.t-none h1{color:var(--none-ink)}
@media (prefers-color-scheme:dark){.hero .mark{color:#111}}
@media (max-width:520px){.hero{grid-template-columns:1fr;padding:18px}.hero .mark{width:56px;height:56px;font-size:30px}}

/* Next step */
.next{display:flex;gap:12px;align-items:flex-start;border-left:4px solid var(--ink);background:var(--surface);border-radius:0 12px 12px 0;padding:12px 16px;margin:0 0 16px}
.next strong{white-space:nowrap}

/* Pills: icon + word, never color alone */
.pill{display:inline-flex;align-items:center;gap:5px;font-size:.8rem;font-weight:650;line-height:1.2;border-radius:999px;padding:3px 10px 3px 7px;white-space:nowrap;vertical-align:middle}
.pill .ic{font-weight:800}
.t-pass.pill,.cell.t-pass{background:var(--pass-tint);color:var(--pass-ink)}
.t-warn.pill,.cell.t-warn{background:var(--warn-tint);color:var(--warn-ink)}
.t-block.pill,.cell.t-block{background:var(--block-tint);color:var(--block-ink)}
.t-none.pill,.cell.t-none{background:var(--none-tint);color:var(--none-ink)}
.chip{display:inline-block;font-size:.8rem;border:1px solid var(--line-strong);border-radius:6px;padding:1px 7px;margin:2px 4px 2px 0;color:var(--muted);max-width:100%;overflow-wrap:anywhere}

/* Tiles: a number and what it counts */
.tiles{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(min(100%,128px),1fr));margin:0 0 16px}
.tile{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:12px 14px;border-top:4px solid var(--line-strong)}
.tile .v{font-size:1.9rem;font-weight:750;line-height:1.1;letter-spacing:-.01em}
.tile .v small{font-size:.95rem;font-weight:600;color:var(--muted)}
.tile .l{font-size:.875rem;color:var(--muted);margin-top:4px}
.tile.t-pass{border-top-color:var(--pass-solid)}.tile.t-warn{border-top-color:var(--warn-solid)}.tile.t-block{border-top-color:var(--block-solid)}.tile.t-none{border-top-color:var(--none-solid)}

/* Stacked bar with a legend that repeats the counts in words */
.bar{display:flex;height:14px;border-radius:7px;overflow:hidden;background:var(--none-tint);gap:2px;margin:6px 0}
.bar span{display:block;min-width:4px}
.bar .t-pass{background:var(--pass-solid)}.bar .t-warn{background:var(--warn-solid)}.bar .t-block{background:var(--block-solid)}.bar .t-none{background:var(--none-solid)}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;margin:0;padding:0;list-style:none;font-size:.85rem;color:var(--muted)}
.legend li{display:flex;align-items:center;gap:5px}
.legend .sw{width:10px;height:10px;border-radius:3px;display:inline-block}
.sw.t-pass{background:var(--pass-solid)}.sw.t-warn{background:var(--warn-solid)}.sw.t-block{background:var(--block-solid)}.sw.t-none{background:var(--none-solid)}

/* Level meter: three segments, filled up to the level */
.levels{display:grid;gap:10px;margin:0;padding:0;list-style:none}
.level{display:grid;grid-template-columns:minmax(9rem,13rem) 9.5rem 1fr;gap:6px 14px;align-items:center}
.level .name{font-weight:600}
.level .why{color:var(--muted);font-size:.9rem}
.seg{display:flex;gap:3px;align-items:center}
.seg i{display:block;width:22px;height:10px;border-radius:3px;background:var(--none-tint)}
.seg.t-pass i.on{background:var(--pass-solid)}.seg.t-warn i.on{background:var(--warn-solid)}.seg.t-block i.on{background:var(--block-solid)}.seg.t-none i.on{background:var(--none-solid)}
.seg b{font-size:.8rem;margin-left:6px;font-weight:650;white-space:nowrap}
@media (max-width:640px){.level{grid-template-columns:1fr auto}.level .why{grid-column:1/-1}}

/* Matrix / heat map */
.scroll{overflow-x:auto;max-width:100%}
table.matrix{border-collapse:separate;border-spacing:3px;width:100%;font-size:.9rem}
.matrix th{text-align:left;font-weight:600;vertical-align:bottom;padding:4px 6px}
.matrix thead th{font-size:.8rem;color:var(--muted)}
.matrix thead th.group{color:var(--ink);font-size:.85rem;border-bottom:2px solid var(--line-strong)}
.matrix tbody th{vertical-align:top;min-width:12rem;max-width:22rem;font-weight:600;position:sticky;left:0;background:var(--surface);z-index:1}
@media (max-width:520px){.matrix tbody th{min-width:9rem}.matrix td{min-width:6.5rem}}
.matrix tbody th .small{font-weight:400;display:block}
.matrix td{padding:0;vertical-align:stretch;min-width:7.5rem}
.cell{display:flex;align-items:center;gap:6px;height:100%;min-height:44px;border-radius:8px;padding:6px 9px;font-weight:650;font-size:.8rem}
.cell .ic{font-size:1rem;font-weight:800}

/* Lists of items with a status */
.rows{list-style:none;padding:0;margin:0}
.rows>li{display:grid;grid-template-columns:9rem minmax(0,1fr);gap:4px 10px;align-items:start;padding:9px 0;border-top:1px solid var(--line)}
.rows>li:first-child{border-top:0}
.rows .what{min-width:0}
.rows .rnote{display:block;font-size:.875rem;color:var(--muted)}
.rows .pill{white-space:normal;justify-self:start}
@media (max-width:520px){.rows>li{grid-template-columns:1fr}}

/* Three-step chain (regression proof) */
.chain{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:6px 0}
.chain .arrow{color:var(--muted)}

details{border-top:1px solid var(--line);padding:10px 0 0;margin-top:12px}
details>summary{cursor:pointer;font-weight:600;min-height:24px}
details>summary .muted{font-weight:400}
details[open]>summary{margin-bottom:8px}
dl.kv{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:8px 0}
dl.kv dt{color:var(--muted)}dl.kv dd{margin:0;overflow-wrap:anywhere}
@media (max-width:420px){dl.kv{grid-template-columns:1fr}dl.kv dd{margin-bottom:6px}}
.callout{border-radius:12px;padding:12px 16px;margin:0 0 16px}
.callout.t-pass{background:var(--pass-tint);color:var(--pass-ink)}.callout.t-warn{background:var(--warn-tint);color:var(--warn-ink)}.callout.t-block{background:var(--block-tint);color:var(--block-ink)}.callout.t-none{background:var(--none-tint);color:var(--none-ink)}
/* Brand footer */
footer.brand{display:grid;grid-template-columns:auto 1fr;gap:6px 18px;align-items:center;border-top:1px solid var(--line);padding-top:18px;padding-bottom:28px;color:var(--muted);font-size:.85rem}
.brand-label{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.brand-id{display:flex;grid-row:span 2}
.brand-id a{display:inline-flex;align-items:center;gap:9px;min-height:44px;text-decoration:none}
.brand-id a:hover{text-decoration:underline;text-underline-offset:4px}
.brand-mark{width:115px;height:40px;color:var(--ink)}
.brand-meta,.brand-note{margin:0;max-width:none}
.brand-meta{font-variant-numeric:tabular-nums}
@media (max-width:520px){footer.brand{grid-template-columns:1fr}.brand-id{grid-row:auto}}
@media (max-width:720px){.rows a,.hero a,.callout a{display:inline-block;min-height:44px;padding:10px 0}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important;scroll-behavior:auto!important}}
@media print{body{background:#fff}.card,.tile{break-inside:avoid}details{display:block}}
@media (forced-colors:active){.pill,.cell,.tile,.hero,.callout{border:1px solid CanvasText}}
`;

export const CSP = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'`;

// The r8stack version shown in the page footer. test/report-pages.test.mjs
// checks that it matches package.json.
export const R8STACK_VERSION = '0.2.0';

// A fixed vector keeps exported reports independent of a checkout or network.
const mark = '<rect x="1" y="1" width="62" height="62" rx="13" fill="#111823" stroke="#F1F3F7" stroke-opacity=".55" stroke-width="2"/><path d="M14 46V26M14 36Q15 25 25 26 M40 31C28 31 28 17 40 17C52 17 52 31 40 31C26 31 26 47 40 47C54 47 54 31 40 31Z" fill="none" stroke="#F1F3F7" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>';
const wordmark = mark + '<path d="M91 28C88 24 76 24 76 30C76 36 92 33 92 40C92 47 80 48 75 43 M102 19V40Q102 48 110 45M97 26H110 M117 28C123 24 132 25 132 32V46M132 34C124 33 116 34 116 40C116 48 128 48 132 41 M157 29C151 22 140 26 140 36C140 46 151 50 157 43 M165 16V46M165 38L178 26M171 33L180 46" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>';
const favicon = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img"><title>r8stack</title>${mark}</svg>`).toString('base64');

export interface PageOptions { title: string; body: string; extraStyle?: string; revision?: string | null; generatedAt?: string }

export function page(options: PageOptions): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="no-referrer">
<meta name="generator" content="r8stack ${R8STACK_VERSION}">
<link rel="icon" href="data:image/svg+xml;base64,${favicon}">
<title>${esc(options.title)}</title>
<style>${KIT_STYLE}${options.extraStyle ?? ''}</style>
</head>
<body>
<main class="wrap">
${options.body}
</main>
${brandFooter(options)}
</body>
</html>
`;
}

// The footer every page carries: the r8stack mark, then what produced the
// page and when. The only external destination is the fixed repository link.
export function brandFooter(options: { revision?: string | null; generatedAt?: string }): string {
  const generated = (options.generatedAt ?? new Date().toISOString()).slice(0, 16).replace('T', ' ');
  const facts = [`v${R8STACK_VERSION}`, ...(options.revision ? [`revision ${options.revision.slice(0, 12)}`] : []), `generated ${generated} UTC`];
  return `<footer class="brand wrap">
<div class="brand-id"><a rel="noreferrer" href="https://github.com/rafa-ochoa/r8stack"><svg class="brand-mark" viewBox="0 0 184 64" aria-hidden="true">${wordmark}</svg><span class="brand-label">r8stack on GitHub</span><span aria-hidden="true">↗</span></a></div>
<p class="brand-meta">${facts.map(item => `<span>${esc(item)}</span>`).join('<span aria-hidden="true"> · </span>')}</p>
<p class="brand-note">Offline report · No data uploaded.</p>
</footer>`;
}

// ---------------------------------------------------------------------------
// Components

export function icon(tone: Tone): string {
  return `<span class="ic" aria-hidden="true">${ICON[tone]}</span>`;
}

export function pill(tone: Tone, label: string): string {
  return `<span class="pill t-${tone}">${icon(tone)}${esc(label)}</span>`;
}

// The verdict block. `kicker` says what was judged, `verdict` is the answer in
// two or three words, `sub` is the one-line reason.
export function hero(options: { tone: Tone; kicker: string; verdict: string; sub?: string; facts?: Array<[string, string]> }): string {
  const facts = options.facts?.length ? `<ul class="facts">${options.facts.map(([label, value]) => `<li>${esc(label)} <b>${esc(value)}</b></li>`).join('')}</ul>` : '';
  return `<div class="hero t-${options.tone}" role="status">
<div class="mark" aria-hidden="true">${ICON[options.tone]}</div>
<div><p class="eyebrow">${esc(options.kicker)}</p><h1>${esc(options.verdict)}</h1>${options.sub ? `<p class="sub">${esc(options.sub.charAt(0).toUpperCase() + options.sub.slice(1))}</p>` : ''}${facts}</div>
</div>`;
}

export function next(text: string, label = 'Next'): string {
  return `<div class="next"><strong>${esc(label)}:</strong><span>${esc(text)}</span></div>`;
}

export function callout(tone: Tone, html: string): string {
  return `<div class="callout t-${tone}">${icon(tone)} ${html}</div>`;
}

export interface TileItem { value: string | number; of?: string | number; label: string; tone?: Tone }
export function tiles(items: TileItem[]): string {
  return `<div class="tiles">${items.map(item => `<div class="tile${item.tone ? ` t-${item.tone}` : ''}"><div class="v">${esc(item.value)}${item.of !== undefined ? ` <small>of ${esc(item.of)}</small>` : ''}</div><div class="l">${esc(item.label)}</div></div>`).join('')}</div>`;
}

export interface BarPart { tone: Tone; count: number; label: string }
// A stacked bar. The legend repeats every count in words, and the bar itself
// is described for screen readers, so the colors are never the only channel.
export function bar(parts: BarPart[], what: string): string {
  const shown = parts.filter(part => part.count > 0);
  const total = shown.reduce((sum, part) => sum + part.count, 0);
  const words = shown.map(part => `${part.count} ${part.label}`).join(', ');
  if (total === 0) return `<p class="muted small">No ${esc(what)} yet.</p>`;
  return `<div class="bar" role="img" aria-label="${esc(`${total} ${what}: ${words}`)}">${shown.map(part => `<span class="t-${part.tone}" style="flex:${part.count}"></span>`).join('')}</div>
<ul class="legend">${shown.map(part => `<li><span class="sw t-${part.tone}" aria-hidden="true"></span>${esc(`${part.count} ${part.label}`)}</li>`).join('')}</ul>`;
}

// A three-step meter for low / medium / high style ratings.
export function levelMeter(filled: number, tone: Tone, label: string): string {
  return `<span class="seg t-${tone}">${[1, 2, 3].map(step => `<i class="${step <= filled ? 'on' : ''}"></i>`).join('')}<b>${icon(tone)} ${esc(label)}</b></span>`;
}

export function section(title: string, body: string, options: { id?: string; intro?: string } = {}): string {
  const id = options.id ?? title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `<section class="card" aria-labelledby="${esc(id)}"><h2 id="${esc(id)}">${esc(title)}</h2>${options.intro ? `<p class="muted small">${esc(options.intro)}</p>` : ''}${body}</section>`;
}

export function details(summary: string, body: string, count?: number): string {
  return `<details><summary>${esc(summary)}${count !== undefined ? ` <span class="muted">(${count})</span>` : ''}</summary>${body}</details>`;
}

export interface RowItem { tone: Tone; label: string; title: string; note?: string; extra?: string }
export function rows(items: RowItem[]): string {
  return `<ul class="rows">${items.map(item => `<li>${pill(item.tone, item.label)}<div class="what">${item.title}${item.note ? `<span class="rnote">${item.note}</span>` : ''}${item.extra ?? ''}</div></li>`).join('')}</ul>`;
}

// A heat-map table. Columns may be grouped (one header row for groups, one
// for the columns); every cell has an icon and a word as well as a color.
export interface MatrixCell { tone: Tone; label: string; title?: string }
export interface MatrixRow { head: string; sub?: string; cells: Array<MatrixCell | null> }
export function matrix(options: { caption: string; corner: string; groups?: Array<{ label: string; span: number }>; columns: string[]; rows: MatrixRow[] }): string {
  const groupRow = options.groups ? `<tr><td></td>${options.groups.map(group => `<th scope="colgroup" colspan="${group.span}" class="group">${esc(group.label)}</th>`).join('')}</tr>` : '';
  const head = `<thead>${groupRow}<tr><th scope="col">${esc(options.corner)}</th>${options.columns.map(column => `<th scope="col">${esc(column)}</th>`).join('')}</tr></thead>`;
  const body = options.rows.map(row => `<tr><th scope="row">${row.head}${row.sub ? `<span class="small muted">${row.sub}</span>` : ''}</th>${row.cells.map(cell => cell === null ? '<td><div class="cell t-none"><span class="ic" aria-hidden="true">·</span>none</div></td>' : `<td><div class="cell t-${cell.tone}"${cell.title ? ` title="${esc(cell.title)}"` : ''}>${icon(cell.tone)}${esc(cell.label)}</div></td>`).join('')}</tr>`).join('');
  return `<div class="scroll" role="region" aria-label="${esc(`${options.caption}, scrollable`)}" tabindex="0"><table class="matrix"><caption class="muted small" style="text-align:left">${esc(options.caption)}</caption>${head}<tbody>${body}</tbody></table></div>`;
}

export function chips(items: string[]): string {
  return items.map(item => `<span class="chip">${esc(item)}</span>`).join('');
}

export function footer(text: string): string {
  return `<p class="foot">${esc(text)}</p>`;
}
