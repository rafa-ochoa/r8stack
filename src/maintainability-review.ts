// Diff-scoped maintainability signals for independent review (format
// r8stack-maintainability/v1). Each signal looks only at lines the diff adds
// or removes, cites the file and line, and carries a concrete suggestion.
// Nothing here blocks: these are review hints that a reviewer validates like
// any other finding. Style alone never blocks, and removing a test is flagged
// for evidence, never suggested for brevity.

export const MAINTAINABILITY_FORMAT = 'r8stack-maintainability/v1';

export const MAINTAINABILITY_CRITERIA = [
  'needless-abstraction',
  'spaghetti-growth',
  'magical-workaround',
  'redundant-comment',
  'unsafe-typing',
  'low-value-test'
] as const;
export type MaintainabilityCriterion = typeof MAINTAINABILITY_CRITERIA[number];

export const LARGE_FILE_LINES = 1000;
const BRANCHES_PER_HUNK = 3;

export interface DiffLine { kind: 'add' | 'remove' | 'context'; text: string; line: number }
export interface FileDiff { path: string; isNew: boolean; isDeleted: boolean; hunks: DiffLine[][] }

export interface MaintainabilitySignal {
  criterion: MaintainabilityCriterion;
  file: string;
  line: number;
  excerpt: string;
  why: string;
  suggestion: string;
  blocking: false;
}

export interface MaintainabilityReport {
  format: typeof MAINTAINABILITY_FORMAT;
  files: number;
  added_lines: number;
  removed_lines: number;
  signals: MaintainabilitySignal[];
  by_criterion: Record<MaintainabilityCriterion, number>;
  blocking: 0;
}

export interface FileSize { before: number; after: number }

export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let current: FileDiff | undefined;
  let hunk: DiffLine[] | undefined;
  let oldLine = 0;
  let newLine = 0;
  for (const raw of text.split('\n')) {
    if (raw.startsWith('diff --git ')) { current = undefined; hunk = undefined; continue; }
    if (raw.startsWith('--- ')) {
      current = { path: '', isNew: raw.slice(4).trim() === '/dev/null', isDeleted: false, hunks: [] };
      files.push(current);
      hunk = undefined;
      continue;
    }
    if (raw.startsWith('+++ ') && current !== undefined && hunk === undefined) {
      const target = raw.slice(4).trim();
      current.isDeleted = target === '/dev/null';
      current.path = target === '/dev/null' ? '' : target.replace(/^b\//, '');
      continue;
    }
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header !== null && current !== undefined) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      hunk = [];
      current.hunks.push(hunk);
      continue;
    }
    if (hunk === undefined) continue;
    if (raw.startsWith('+')) hunk.push({ kind: 'add', text: raw.slice(1), line: newLine++ });
    else if (raw.startsWith('-')) hunk.push({ kind: 'remove', text: raw.slice(1), line: oldLine++ });
    else if (raw.startsWith(' ') || raw === '') { hunk.push({ kind: 'context', text: raw.slice(1), line: newLine++ }); oldLine++; }
  }
  // A deleted file keeps its old path from the --- line.
  for (const file of files) if (file.path === '') file.path = '(deleted)';
  return files;
}

const isTestPath = (path: string) => /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
const isComment = (text: string) => /^\s*(\/\/|#(?!!)|\*|\/\*)/.test(text);
const codePart = (text: string) => text.replace(/\/\/.*$/, '').replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');

const unsafeTyping: { pattern: RegExp; why: string; suggestion: string }[] = [
  { pattern: /\bas\s+unknown\s+as\b/, why: 'a double assertion forces one type into another without checking it', suggestion: 'Parse or narrow the value where it enters, then use the named type.' },
  { pattern: /(:\s*any\b|<any>|\bas\s+any\b|\bany\[\]|,\s*any>)/, why: 'an explicit any switches off type checking for everything the value touches', suggestion: 'Use unknown and narrow it, or name the type the value really has.' },
  { pattern: /@ts-(ignore|nocheck)\b/, why: 'a TypeScript error is silenced instead of fixed', suggestion: 'Fix the type, or use @ts-expect-error with the reason it is safe.' },
  { pattern: /@ts-expect-error\s*$/, why: 'a TypeScript error is silenced without a reason', suggestion: 'Add the reason after the directive, or fix the type.' }
];

const magic: { pattern: RegExp; why: string; suggestion: string }[] = [
  { pattern: /catch\s*(\([^)]*\))?\s*\{\s*\}/, why: 'an empty catch hides every failure, including the ones nobody expected', suggestion: 'Handle the specific error you expect and rethrow the rest, or let it fail.' },
  { pattern: /new Promise\(\s*\w+\s*=>\s*setTimeout\(\s*\w+\s*,\s*\d{2,}\s*\)\s*\)|\bsleep\(\s*\d{2,}\s*\)/, why: 'a fixed wait hopes the other side is ready instead of checking that it is', suggestion: 'Wait for the condition itself (an event, a poll with a deadline, an awaited promise).' },
  { pattern: /\.message\s*(\.includes\(|===|==|\.startsWith\(|\.match\()/, why: 'behavior depends on the wording of an error message, which changes without notice', suggestion: 'Branch on an error class or code that the callee owns.' }
];

const branchPattern = /^\s*(}\s*)?(else\s+if\s*\(|if\s*\(|case\s+[^:]+:|else\b)|\?[^?:]+:[^:]/;
const stopWords = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'then', 'set', 'get', 'new', 'call', 'value', 'its', 'are', 'all']);
const whyMarker = /\b(because|so that|otherwise|unless|until|workaround|why|note|todo|fixme|see|https?:|per-\d+|issue|bug|safe|must|never|only)\b/i;
const words = (text: string) => text.toLowerCase().replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^a-z0-9]+/i).map(item => item.toLowerCase()).filter(item => item.length >= 3);
const identifierWords = (text: string) => words(text.replace(/([a-z0-9])([A-Z])/g, '$1 $2'));

function signal(criterion: MaintainabilityCriterion, file: string, line: DiffLine, why: string, suggestion: string): MaintainabilitySignal {
  return { criterion, file, line: line.line, excerpt: line.text.trim().slice(0, 160), why, suggestion, blocking: false };
}

export function reviewDiff(diffText: string, sizes: Record<string, FileSize> = {}): MaintainabilityReport {
  const files = parseUnifiedDiff(diffText);
  const signals: MaintainabilitySignal[] = [];
  let added = 0;
  let removed = 0;

  for (const file of files) {
    const testFile = isTestPath(file.path);
    for (const hunk of file.hunks) {
      const adds = hunk.filter(item => item.kind === 'add');
      added += adds.length;
      removed += hunk.filter(item => item.kind === 'remove').length;

      for (const [index, item] of hunk.entries()) {
        if (item.kind !== 'add') continue;
        const code = codePart(item.text);
        if (!isComment(item.text)) {
          for (const rule of unsafeTyping) if (rule.pattern.test(code)) { signals.push(signal('unsafe-typing', file.path, item, rule.why, rule.suggestion)); break; }
          // Tests legitimately assert on error messages, so that rule is for product code only.
          for (const rule of testFile ? magic.slice(0, 2) : magic) if (rule.pattern.test(code)) { signals.push(signal('magical-workaround', file.path, item, rule.why, rule.suggestion)); break; }
        } else {
          for (const rule of unsafeTyping.slice(2)) if (rule.pattern.test(item.text)) { signals.push(signal('unsafe-typing', file.path, item, rule.why, rule.suggestion)); break; }
          const next = hunk[index + 1];
          if (next?.kind === 'add' && !isComment(next.text) && redundantComment(item.text, next.text)) {
            signals.push(signal('redundant-comment', file.path, item, 'the comment repeats what the next line already says', 'Delete it, or say why the line is there instead of what it does.'));
          }
        }
        const wrapper = passThrough(hunk, index);
        if (wrapper !== null) signals.push(signal('needless-abstraction', file.path, item, `${wrapper} only forwards its arguments to another function`, 'Call the underlying function directly, unless the wrapper is a deliberate boundary; then say so in its name or a comment.'));
      }

      // Special cases bolted onto an existing flow: several new branches in one
      // hunk of a file that already existed, between unchanged lines.
      if (!file.isNew && !testFile && hunk.some(item => item.kind === 'context')) {
        const branches = insertedBranches(hunk);
        if (branches.length >= BRANCHES_PER_HUNK) {
          signals.push(signal('spaghetti-growth', file.path, branches[0], `${branches.length} new branches were added inside existing code in one place`, 'Move the special cases behind their own function, table or type, so the existing flow stays readable.'));
        }
      }

      if (testFile) signals.push(...testSignals(file.path, hunk));
    }

    // A test removed without a replacement: more test declarations leave the
    // file than arrive (a renamed test removes one and adds one).
    if (testFile) {
      const lines = file.hunks.flat();
      const removedTests = lines.filter(item => item.kind === 'remove' && testStart.test(item.text));
      const addedTests = lines.filter(item => item.kind === 'add' && testStart.test(item.text)).length;
      for (const item of removedTests.slice(addedTests)) {
        const name = testStart.exec(item.text)?.[2] ?? 'a test';
        signals.push(signal('low-value-test', file.path, item, `the test "${name}" is removed and not replaced`, 'Keep it unless another test is shown to cover the same behavior; brevity alone is not a reason to delete a test.'));
      }
    }

    const size = sizes[file.path];
    if (size !== undefined && size.before <= LARGE_FILE_LINES && size.after > LARGE_FILE_LINES) {
      const first = file.hunks.flat().find(item => item.kind === 'add') ?? { kind: 'add' as const, text: '', line: size.after };
      signals.push(signal('spaghetti-growth', file.path, first, `the change takes the file from ${size.before} to ${size.after} lines, past ${LARGE_FILE_LINES}`, 'Split the new part into its own module before it grows further, or record why this file should stay whole.'));
    }
  }

  const byCriterion = Object.fromEntries(MAINTAINABILITY_CRITERIA.map(criterion => [criterion, signals.filter(item => item.criterion === criterion).length])) as Record<MaintainabilityCriterion, number>;
  return { format: MAINTAINABILITY_FORMAT, files: files.length, added_lines: added, removed_lines: removed, signals, by_criterion: byCriterion, blocking: 0 };
}

// Special cases inserted into existing code: a short run of added lines
// (at most twelve) between unchanged lines, holding several new branches.
// Longer runs are new code in their own right (a new function, a rewrite), and
// optional-input plumbing (`x === undefined ? undefined : ...`) is not a special case.
const optionalPlumbing = /===?\s*(undefined|null)\s*\?\s*(undefined|null)\s*:/;
function insertedBranches(hunk: DiffLine[]): DiffLine[] {
  let best: DiffLine[] = [];
  let run: DiffLine[] = [];
  const flush = (closed: boolean) => {
    const code = run.filter(item => !isComment(item.text));
    const branches = code.filter(item => branchPattern.test(codePart(item.text)) && !optionalPlumbing.test(item.text));
    if (closed && code.length <= 12 && branches.length > best.length) best = branches;
    run = [];
  };
  let seenContext = false;
  for (const item of hunk) {
    if (item.kind === 'add') run.push(item);
    else if (item.kind === 'context') { if (run.length > 0) flush(seenContext); seenContext = true; }
  }
  run = [];
  return best;
}

function redundantComment(comment: string, nextLine: string): boolean {
  const text = comment.replace(/^\s*(\/\/+|#|\/\*+|\*)\s*/, '').replace(/\*\/\s*$/, '');
  if (whyMarker.test(text)) return false;
  const content = words(text).filter(item => !stopWords.has(item));
  if (content.length < 2 || content.length > 8) return false;
  const code = new Set(identifierWords(codePart(nextLine)));
  const covered = content.filter(item => code.has(item) || code.has(item.replace(/s$/, '')) || [...code].some(token => token.startsWith(item.slice(0, 5)) && item.length >= 5));
  return covered.length / content.length >= 0.6;
}

// `function name(a, b) { return other(a, b); }` or `const name = (a, b) => other(a, b);`
function passThrough(hunk: DiffLine[], index: number): string | null {
  const text = hunk[index].text;
  const arrow = /^\s*(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s+)?\(([^)]*)\)(?:\s*:\s*[^=]+)?\s*=>\s*(?:await\s+)?([\w.]+)\(([^)]*)\);?\s*$/.exec(text);
  if (arrow !== null) return sameArguments(arrow[2], arrow[4]) && arrow[3] !== arrow[1] ? arrow[1] : null;
  const declaration = /^\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)[^{]*\{\s*$/.exec(text);
  if (declaration === null) return null;
  const body = hunk.slice(index + 1, index + 3);
  if (body.length < 2 || body.some(item => item.kind !== 'add')) return null;
  const call = /^\s*return\s+(?:await\s+)?([\w.]+)\(([^)]*)\);?\s*$/.exec(body[0].text);
  if (call === null || !/^\s*}\s*$/.test(body[1].text)) return null;
  return sameArguments(declaration[2], call[2]) && call[1] !== declaration[1] ? declaration[1] : null;
}

function sameArguments(parameters: string, argumentsText: string): boolean {
  const names = parameters.split(',').map(item => item.replace(/[:=].*$/, '').replace(/^\.\.\./, '').trim()).filter(Boolean);
  const args = argumentsText.split(',').map(item => item.replace(/^\.\.\./, '').trim()).filter(Boolean);
  return names.length > 0 && names.length === args.length && names.every((name, i) => name === args[i]);
}

const testStart = /^\s*(?:test|it)(?:\.only|\.skip)?\(\s*(['"`])(.+?)\1/;
const assertion = /\b(assert(\.\w+)?\(|expect\(|t\.(equal|deepEqual|ok|throws|rejects|assert)|should\.)/;
const trivialAssertion = /(assert\.ok\(\s*true\s*\)|assert\(\s*true\s*\)|expect\(\s*true\s*\)|\.toBeDefined\(\)|\.toBeTruthy\(\)\s*;?\s*$|assert\.ok\(\s*\w+\s*\)\s*;?\s*$)/;

function testSignals(path: string, hunk: DiffLine[]): MaintainabilitySignal[] {
  const found: MaintainabilitySignal[] = [];
  for (const [index, item] of hunk.entries()) {
    if (item.kind !== 'add' || !testStart.test(item.text)) continue;
    const body: string[] = [];
    let depth = 0;
    for (const line of hunk.slice(index)) {
      if (line.kind === 'remove') continue;
      body.push(line.text);
      depth += (codePart(line.text).match(/[{(]/g) ?? []).length - (codePart(line.text).match(/[})]/g) ?? []).length;
      if (depth <= 0 && body.length > 1) break;
    }
    // The diff does not show the whole test (a renamed test, for example): no judgment.
    if (depth > 0) continue;
    const asserts = body.filter(line => assertion.test(line));
    const name = testStart.exec(item.text)?.[2] ?? 'test';
    if (asserts.length === 0) found.push(signal('low-value-test', path, item, `the new test "${name}" asserts nothing`, 'Assert the behavior the test is named after; a test that cannot fail proves nothing.'));
    else if (asserts.every(line => trivialAssertion.test(line))) found.push(signal('low-value-test', path, item, `the new test "${name}" only checks that something exists`, 'Assert the value or effect that matters, so the test fails when the behavior breaks.'));
  }
  return found;
}

// For the independent-review harness: a maintainability finding must carry a
// concrete suggestion, cannot block on style alone, and cannot ask to delete a
// test without evidence that another test covers it.
export interface MaintainabilityClaim {
  criterion: MaintainabilityCriterion;
  suggestion?: string;
  blocking?: boolean;
  behavior_evidence?: boolean;   // a failing test or reproduction backs the claim
  removes_tests?: boolean;
  redundancy_evidence?: string;  // the test that already covers the behavior
}

export function maintainabilityClaimProblem(claim: MaintainabilityClaim): string | null {
  if (!MAINTAINABILITY_CRITERIA.includes(claim.criterion)) return `unknown maintainability criterion ${String(claim.criterion)}`;
  if (typeof claim.suggestion !== 'string' || claim.suggestion.trim().length < 10) return 'a maintainability finding needs an actionable suggestion';
  if (claim.blocking === true && claim.behavior_evidence !== true) return 'a maintainability finding cannot block without a failing test or reproduction; style alone never blocks';
  if (claim.removes_tests === true && (typeof claim.redundancy_evidence !== 'string' || claim.redundancy_evidence.trim() === '')) return 'removing a test needs the test that already covers the same behavior';
  return null;
}
