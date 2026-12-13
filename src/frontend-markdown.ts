// Human-readable frontend report (PER-349): what failed, how severe it is,
// what to do next, and which artifact shows it. Written next to
// frontend-report.json; the JSON stays the source of truth.

import type { FrontendReport } from './frontend-check.ts';

const actions: Record<string, string> = {
  'runtime-errors': 'Fix the exception or console error; reproduce with the trace.',
  'horizontal-overflow': 'Constrain the listed element so content reflows inside the viewport.',
  'layout-shift': 'Reserve space for late content or stop moving content without input.',
  'keyboard-reachability': 'Use a native control or make the element focusable and operable by keyboard.',
  'viewport-meta': 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
  'page-load': 'Make the page load locally; nothing else was measured for it.',
  'design-token': 'Replace the value with a declared token, or record an exception with its reason.',
  'touch-target-size': 'Enlarge the target to the minimum, or record the spacing or inline-text exception.',
  'reduced-motion': 'Stop or simplify the animation under prefers-reduced-motion: reduce.',
  'focus-indicator': 'Confirm another visible focus style exists, or restore the outline.',
  'small-text': 'Raise essential text to at least 12 px; body text around 16 px.',
  'nested-cards': 'Group with whitespace instead of a box inside a box, unless the nesting carries meaning.',
  'decorative-gradient': 'Keep the gradient only if it serves the product; write down why.'
};

function actionFor(rule: string): string {
  if (actions[rule] !== undefined) return actions[rule];
  if (rule.startsWith('axe:')) return 'Fix the accessibility violation; axe names the nodes.';
  if (rule.startsWith('motion:')) return 'See the motion record; check purpose, reduced motion and frame cost.';
  if (rule.startsWith('fidelity:')) return 'Match the approved prototype, or document the deviation with its reason.';
  return 'Review the finding and record the decision.';
}

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function renderFrontendMarkdown(report: FrontendReport): string {
  const lines = [
    '# Frontend report',
    '',
    `Verdict: **${report.verdict}**. ${report.deterministic_findings} blocking finding(s), ${report.heuristic_findings} for human review. Created ${report.created_at}.`,
    '',
    'Blocking findings are measurements against a stated threshold or a declared contract. Review findings need a person; they never fail the verdict. A screenshot alone does not prove design quality.',
    ''
  ];
  for (const [title, kind, severity] of [['Blocking', 'deterministic', 'blocking'], ['For review', 'heuristic', 'review']] as const) {
    const findings = report.findings.filter(finding => finding.kind === kind);
    lines.push(`## ${title} (${findings.length})`, '');
    if (findings.length === 0) { lines.push('None.', ''); continue; }
    lines.push('| Severity | Page @ viewport | Rule | Evidence | Next action | Artifact |', '| --- | --- | --- | --- | --- | --- |');
    for (const finding of findings) {
      const artifact = report.artifacts.find(name => name === `${finding.page}-${finding.viewport}.png`) ?? report.artifacts.find(name => name.startsWith(`${finding.page}-`)) ?? '';
      lines.push(`| ${severity} | ${cell(`${finding.page} @ ${finding.viewport}`)} | \`${finding.rule}\` | ${cell(finding.message + (finding.selector ? ` (${finding.selector})` : ''))} | ${cell(actionFor(finding.rule))} | ${artifact ? `[${artifact}](${artifact})` : '—'} |`);
    }
    lines.push('');
  }
  const skipped = report.checks.filter(check => check.status === 'skipped');
  lines.push(`## Not measured (${skipped.length})`, '');
  if (skipped.length === 0) lines.push('Every configured check ran.', '');
  else { for (const check of skipped) lines.push(`- \`${check.rule}\`: ${check.reason ?? 'skipped'}`); lines.push(''); }
  return `${lines.join('\n')}\n`;
}
