#!/usr/bin/env node
// Weekly content-to-install report (PER-347). Reads JSON the owner saved from
// GitHub's REST API (traffic is kept for 14 days, so it must be saved weekly)
// and a registry of the links used in posts. Makes no network request and
// adds no telemetry: r8stack itself never reports anything about its users.
//
// Usage: node scripts/content-report.mjs --data <snapshot dir> [--previous <snapshot dir>]
//
// Snapshot files (all optional except repo.json):
//   repo.json      gh api repos/OWNER/REPO                      (stargazers_count, forks_count)
//   views.json     gh api repos/OWNER/REPO/traffic/views
//   clones.json    gh api repos/OWNER/REPO/traffic/clones
//   referrers.json gh api repos/OWNER/REPO/traffic/popular/referrers
//   paths.json     gh api repos/OWNER/REPO/traffic/popular/paths
//   links.json     [{ "post": "...", "channel": "linkedin", "path": "/OWNER/REPO/blob/main/docs/..." }]
//   installs.json  { "count": n, "source": "where the number was read", "as_of": "YYYY-MM-DD" } (only if a real source exists)

import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

async function readJson(dir, name) {
  try { return JSON.parse(await readFile(join(dir, name), 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`${name}: ${error.message}`);
  }
}

export async function loadSnapshot(dir) {
  const snapshot = {};
  for (const name of ['repo', 'views', 'clones', 'referrers', 'paths', 'links', 'installs']) snapshot[name] = await readJson(dir, `${name}.json`);
  if (snapshot.repo === null || typeof snapshot.repo.stargazers_count !== 'number') throw new Error('repo.json with stargazers_count is required');
  return snapshot;
}

const sum = (items, key) => items.reduce((total, item) => total + (item[key] ?? 0), 0);
const day = timestamp => timestamp.slice(0, 10);

function lastDays(series, days, end) {
  if (!Array.isArray(series) || series.length === 0) return null;
  const endDate = end ?? series.map(item => day(item.timestamp)).sort().at(-1);
  const start = new Date(Date.parse(`${endDate}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const window = series.filter(item => day(item.timestamp) >= start && day(item.timestamp) <= endDate);
  // Daily uniques cannot be added up into weekly uniques: the same person on two days counts twice.
  return { start, end: endDate, count: sum(window, 'count'), days: window.length };
}

export function buildReport(current, previous = null, options = {}) {
  const views = lastDays(current.views?.views, 7, options.weekEnding);
  const end = views?.end ?? options.weekEnding;
  const clones = lastDays(current.clones?.clones, 7, end);
  const stars = current.repo.stargazers_count;
  const starDelta = previous === null ? null : stars - previous.repo.stargazers_count;
  const paths = Array.isArray(current.paths) ? current.paths : [];
  const links = Array.isArray(current.links) ? current.links : [];
  const lines = [
    `# Content report, week ending ${end ?? 'unknown'}`,
    '',
    'Built from saved GitHub API responses. r8stack collects no telemetry; nothing here is about individual people.',
    '',
    '## Separate measures (never added together)',
    '',
    '| Measure | This week | What it is | What it is not |',
    '| --- | --- | --- | --- |',
    `| Repository views | ${views === null ? 'not saved' : `${views.count} over ${views.days} day(s)`} | Page views on github.com for this repository | People, readers or interest; one person can view many times |`,
    `| Clones | ${clones === null ? 'not saved' : `${clones.count} over ${clones.days} day(s)`} | \`git clone\` and fetches of the repository | Installs; CI, bots and mirrors clone too |`,
    `| Stars (total) | ${stars}${starDelta === null ? '' : ` (${starDelta >= 0 ? '+' : ''}${starDelta} since the previous snapshot)`} | People who starred, at snapshot time | Use or installs |`,
    `| Forks (total) | ${current.repo.forks_count ?? 'not saved'} | Copies on GitHub | Contributions or use |`,
    `| Installs | ${current.installs === null ? '**not observable**' : `${current.installs.count} (source: ${current.installs.source}, as of ${current.installs.as_of})`} | ${current.installs === null ? 'Skills install through a third-party installer and the CLI from git; neither reports installs to the owner' : 'As reported by the named source'} | ${current.installs === null ? 'Estimated from clones or stars: not done' : 'Verified by r8stack'} |`,
    ''
  ];
  if (views !== null || clones !== null) lines.push('Weekly unique visitors and cloners are not shown: GitHub gives daily uniques, which cannot be added into weekly ones.', '');
  lines.push('## Where views came from (GitHub referrers, last 14 days)', '');
  if (!Array.isArray(current.referrers) || current.referrers.length === 0) lines.push('Not saved or none reported.', '');
  else {
    lines.push('| Referrer | Views | Unique visitors |', '| --- | --- | --- |');
    for (const referrer of current.referrers) lines.push(`| ${referrer.referrer} | ${referrer.count} | ${referrer.uniques} |`);
    lines.push('');
  }
  lines.push('## Docs and install intent (top paths, last 14 days)', '');
  const docs = paths.filter(item => /\/(docs|skills)\//.test(item.path) || /\/blob\/[^/]+\/README\.md$/.test(item.path));
  if (docs.length === 0) lines.push('No documentation page in the saved top paths.', '');
  else {
    lines.push('| Page | Views | Unique visitors |', '| --- | --- | --- |');
    for (const item of docs) lines.push(`| \`${item.path}\` | ${item.count} | ${item.uniques} |`);
    lines.push('');
  }
  lines.push('Install intent is not observable: the install commands are copied from the README, and copying is not reported. A skill README view is the closest signal.', '');
  lines.push('## Posts (by their landing path, last 14 days)', '');
  if (links.length === 0) lines.push('No link registry saved.', '');
  else {
    lines.push('| Post | Channel | Landing path | Views | Unique visitors |', '| --- | --- | --- | --- | --- |');
    for (const link of links) {
      const hit = paths.find(item => item.path === link.path);
      lines.push(`| ${link.post} | ${link.channel} | \`${link.path}\` | ${hit === undefined ? 'not in top 10' : hit.count} | ${hit === undefined ? '—' : hit.uniques} |`);
    }
    lines.push('');
  }
  lines.push(
    '## Limitations',
    '',
    '- GitHub keeps traffic for 14 days and lists only the top 10 referrers and paths. A post whose landing page is not in the top 10 shows as "not in top 10", not as zero.',
    '- Query strings (for example `?utm_source=linkedin`) are not reported by GitHub traffic. Posts are told apart by linking each one to its own landing path.',
    '- Referrers depend on what the browser sends; many apps and link shorteners send none, so those views are missing or attributed elsewhere.',
    '- Views and clones include the owner, bots and CI. Clones are not installs.',
    '- Correlation only: a rise after a post does not show the post caused it.',
    ''
  );
  return lines.join('\n');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { data: { type: 'string' }, previous: { type: 'string' }, 'week-ending': { type: 'string' } } });
  if (values.data === undefined) { console.error('usage: node scripts/content-report.mjs --data <snapshot dir> [--previous <snapshot dir>] [--week-ending YYYY-MM-DD]'); process.exit(3); }
  const current = await loadSnapshot(resolve(values.data));
  const previous = values.previous === undefined ? null : await loadSnapshot(resolve(values.previous));
  process.stdout.write(buildReport(current, previous, { weekEnding: values['week-ending'] }));
}
