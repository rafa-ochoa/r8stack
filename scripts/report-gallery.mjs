// Builds every r8stack report page from the repository's own examples and
// test fixtures, plus an index page that links them. Fixed revisions, no git
// and no network; the footers show when the gallery was built, so pages differ
// between builds only in that time.
//
//   node scripts/report-gallery.mjs [out-dir]     (default .r8stack/gallery)
//
// test/report-pages.test.mjs opens these pages in a browser (320 px and
// desktop, light and dark) and runs axe-core on them when it is installed.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditModules, collectModules, renderArchitectureHtml } from '../src/architecture-audit.ts';
import { checkContract } from '../src/contract.ts';
import { collectDashboard, renderDashboardHtml } from '../src/dashboard.ts';
import { assessFeasibility, renderFeasibilityHtml } from '../src/feasibility.ts';
import { planReview } from '../src/guardrail-review.ts';
import { reviewDiff } from '../src/maintainability-review.ts';
import { assessMergeRisk } from '../src/merge-risk.ts';
import { buildSummary } from '../src/receipt-summary.ts';
import { esc, page, pill, rows, section } from '../src/report-kit.ts';
import { renderContractHtml, renderGuardrailReviewHtml, renderMaintainabilityHtml, renderMergeRiskHtml } from '../src/report-pages.ts';
import { buildReviewReport } from '../src/review-triggers.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const now = new Date('2026-12-11T10:00:00.000Z');
const json = async path => JSON.parse(await readFile(join(root, path), 'utf8'));

export async function buildGallery(outDir) {
  await mkdir(outDir, { recursive: true });
  const pages = [];
  const add = async (file, title, what, tone, html) => { await writeFile(join(outDir, file), html); pages.push({ file, title, what, tone }); };

  // Verification receipt: the fixture pull request, verified and blocked.
  const fixture = 'test/fixtures/receipt-pr';
  const fixtureHead = 'c0ffee0000000000000000000000000000000263';
  const frontendFile = async path => { const content = await readFile(join(root, path)); return { report: JSON.parse(content.toString('utf8')), sha256: createHash('sha256').update(content).digest('hex') }; };
  const receiptInput = async frontend => ({
    headSha: fixtureHead,
    receipt: await json(`${fixture}/evidence/receipt.json`),
    baselineReceipt: await json(`${fixture}/baseline-receipt.json`),
    proofs: [await json(`${fixture}/proof.json`)],
    acceptance: await json(`${fixture}/acceptance.json`),
    authorNotes: await json(`${fixture}/notes.json`),
    frontend: await frontendFile(frontend),
    artifactRoot: join(root, fixture, 'evidence')
  });
  const verified = await buildSummary(await receiptInput(`${fixture}/evidence/frontend-report.json`));
  await add('receipt-verified.html', 'Verification receipt', 'every check passed', 'pass', verified.html);
  const blocked = await buildSummary(await receiptInput(`${fixture}/frontend-report-blocking.json`));
  await add('receipt-blocked.html', 'Verification receipt', 'a blocking browser finding', 'block', blocked.html);

  // Merge risk: a docs change and an auth change.
  const config = await json('examples/merge-risk/review-config.json');
  const head = 'a'.repeat(40);
  const base = 'b'.repeat(40);
  const mergeInput = (files, rollback = null) => ({
    revision: head, base, scope: 'sample change', assessed_by: 'r8stack', findings: [], rollback,
    review: buildReviewReport({ files: files.map(path => ({ path, added_lines: [] })), config, base, head, authors: ['author'] }),
    diff: { files, added_lines: 40, removed_lines: 6, test_added_lines: 12, test_removed_lines: 0, shared_paths_touched: [] },
    evidence: { state: 'current', verdict: 'passed' }
  });
  await add('merge-risk-low.html', 'Merge risk', 'a documentation change', 'pass', renderMergeRiskHtml(assessMergeRisk(mergeInput(['docs/guide.md', 'README.md'], { steps: 'revert the commit', tested: true }))));
  await add('merge-risk-blocked.html', 'Merge risk', 'a change to sign-in code', 'block', renderMergeRiskHtml(assessMergeRisk(mergeInput(['src/auth/session.ts', 'src/auth/session.test.ts']))));

  // Feasibility: the recording example (blocked while the owner decides).
  const record = await json('examples/feasibility/recording-lifecycle.feasibility.json');
  const requirements = await json(record.requirements);
  await add('feasibility.html', 'Feasibility gate', 'web app or native app for long recordings', 'block', renderFeasibilityHtml(assessFeasibility(record, requirements, { now, revision: head }), record, requirements));

  // Contract check: the example contract with no receipts yet.
  const contract = await json('examples/contract/r8stack.contract.json');
  const contractResult = checkContract({ head: contract, base: contract, headRevision: head, receipts: [], verifyConfig: await json('examples/contract/r8stack.verify.json'), changedFiles: [{ path: 'src/export/csv.ts', added_lines: [] }], changedSince: () => [], authors: ['Dev Person'], now });
  await add('contract.html', 'Contract check', 'the example contract before any proof', 'block', renderContractHtml(contractResult));

  // Architecture audit of this repository's own source.
  const audit = auditModules(await collectModules(root, ['src', 'bin']), '.', { revision: head });
  await add('architecture.html', 'Architecture audit', 'this repository', 'warn', renderArchitectureHtml(audit));

  // Maintainability: every seeded example diff at once.
  const cases = ['seeded-spaghetti-growth', 'seeded-redundant-comment', 'seeded-unsafe-typing', 'seeded-magical-workaround'];
  const diff = (await Promise.all(cases.map(name => readFile(join(root, 'examples/maintainability-review/cases', `${name}.diff`), 'utf8')))).join('\n');
  await add('maintainability.html', 'Maintainability review', 'seeded example diffs', 'warn', renderMaintainabilityHtml(reviewDiff(diff)));

  // Guardrail review with a few observations.
  const registry = await json('examples/guardrails/invariants.json');
  const observations = [
    { rule: 'frontend.touch-target-min-size', kind: 'missed-regression', at: '2026-12-01', ref: 'bug-7' },
    { rule: 'frontend.no-horizontal-overflow', kind: 'hit', at: '2026-11-20', ref: 'pr-3' },
    { rule: 'frontend.no-horizontal-overflow', kind: 'hit', at: '2026-11-28', ref: 'pr-5' },
    { rule: 'frontend.visible-focus-indicator', kind: 'false-positive', at: '2026-12-03', ref: 'pr-9' }
  ];
  await add('guardrails.html', 'Guardrail review', 'one month of observations', 'warn', renderGuardrailReviewHtml(planReview({ registry, observations }, { now })));

  // Dashboard from the test fixture.
  const dashboard = await collectDashboard({ dir: join(root, 'test/fixtures/dashboard/loaded'), head: `c0ffee${'0'.repeat(34)}`, now, linkBase: outDir });
  await add('dashboard.html', 'Local dashboard', 'records from the test fixture', 'pass', renderDashboardHtml(dashboard));

  const index = page({
    title: 'r8stack report gallery',
    body: `<h1>r8stack report gallery</h1><p class="muted">Every report page, built from the repository's examples and fixtures. Static files: no scripts, nothing uploaded.</p>${section('Pages', rows(pages.map(item => ({ tone: item.tone, label: item.tone === 'pass' ? 'pass' : item.tone === 'block' ? 'blocked' : 'needs a look', title: `<a href="${esc(item.file)}">${esc(item.title)}</a>`, note: esc(item.what) }))))}<p class="small muted">Status words: ${pill('pass', 'pass')} ${pill('warn', 'needs a person')} ${pill('block', 'blocked')} ${pill('none', 'not applicable')}</p>`
  });
  await writeFile(join(outDir, 'index.html'), index);
  return pages.map(item => item.file);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve(process.argv[2] ?? '.r8stack/gallery');
  const files = await buildGallery(out);
  console.log(`${files.length} report pages in ${out}; open ${join(out, 'index.html')}`);
}
