#!/usr/bin/env node
// Runs the three content demos (PER-346) against a disposable copy of
// examples/content/sample-shop and records real terminal output. Each demo
// follows one arc: the agent says it is done, an r8stack gate catches the
// problem, and the fixed result verifies. Only the temporary folder path is
// normalized to <sample>; everything else is printed as it came out.
//
// Usage: node scripts/content-demos.mjs [--out docs/content/transcripts]
//        node scripts/content-demos.mjs --print   (pnpm run try: show them, write nothing)

import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'bin', 'r8stack.ts');

async function sample() {
  const directory = await mkdtemp(join(tmpdir(), 'r8-sample-shop-'));
  await cp(join(root, 'examples/content/sample-shop'), directory, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'sample@example.invalid');
  git('config', 'user.name', 'Sample');
  await writeFile(join(directory, '.gitignore'), '.r8stack/\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'sample shop');
  return { directory, git };
}

function recorder(directory) {
  const lines = [];
  const steps = [];
  const normalize = text => text.replaceAll(directory, '<sample>').replace(/\s+$/, '');
  return {
    lines,
    steps,
    note(text) { lines.push(`# ${text}`); },
    shell(display, command, args) {
      const result = spawnSync(command, args, { cwd: directory, encoding: 'utf8' });
      lines.push(`$ ${display}`);
      const output = normalize(`${result.stdout}${result.stderr}`);
      if (output) lines.push(output);
      lines.push(`[exit ${result.status}]`, '');
      steps.push({ command: display, exit: result.status, output });
      return result.status;
    },
    r8(args) { return this.shell(`r8stack ${args.join(' ')}`, process.execPath, ['--no-warnings', cli, ...args]); }
  };
}

async function staleReceipt() {
  const { directory, git } = await sample();
  const run = recorder(directory);
  run.note('Demo 1: the agent verified, then kept editing, and says it is done.');
  run.r8(['verify']);
  run.note('The agent changes price.mjs after the receipt was written and reports "tests pass".');
  const source = await readFile(join(directory, 'price.mjs'), 'utf8');
  await writeFile(join(directory, 'price.mjs'), source.replace('0);', '0) * 1;'));
  git('commit', '-q', '-am', 'tidy total');
  run.r8(['assess']);
  run.note('Re-running verification on the new revision gives a receipt that matches what will be reviewed.');
  run.r8(['verify']);
  run.r8(['assess']);
  return { id: 'stale-receipt', directory, ...run };
}

async function weakTest() {
  const { directory, git } = await sample();
  const run = recorder(directory);
  run.note('Demo 2: the agent says the cart total is covered by a test.');
  run.shell('node --test price.test.mjs', process.execPath, ['--test', 'price.test.mjs']);
  run.note('r8stack breaks total() on purpose (drop-quantity.patch) and checks whether that test notices.');
  run.r8(['proof', '--config', 'proof.json']);
  run.note('The test is strengthened to cover quantities, then the same proof runs again.');
  await cp(join(directory, 'price.strong.test.mjs'), join(directory, 'price.test.mjs'));
  git('commit', '-q', '-am', 'test quantities');
  run.r8(['proof', '--config', 'proof.json']);
  return { id: 'weak-test', directory, ...run };
}

async function layoutShift() {
  const { directory, git } = await sample();
  const run = recorder(directory);
  run.note('Demo 3: the agent added a promo banner and says the checkout page looks fine.');
  run.r8(['frontend', '--config', 'frontend.json']);
  run.note('The fix reserves the banner\'s space before it arrives.');
  await cp(join(directory, 'checkout.fixed.html'), join(directory, 'checkout.html'));
  git('commit', '-q', '-am', 'reserve promo space');
  run.r8(['frontend', '--config', 'frontend.json']);
  return { id: 'layout-shift', directory, ...run };
}

export async function runContentDemos(outDir) {
  const demos = [];
  for (const demo of [staleReceipt, weakTest, layoutShift]) {
    const result = await demo();
    demos.push({ id: result.id, steps: result.steps });
    if (outDir !== undefined) {
      await mkdir(outDir, { recursive: true });
      await writeFile(join(outDir, `${result.id}.txt`), `${result.lines.join('\n')}\n`);
    }
    await rm(result.directory, { recursive: true, force: true });
  }
  return demos;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, print: { type: 'boolean' } } });
  if (values.print) {
    // `pnpm run try`: show the demos in the terminal and write nothing.
    const printDir = await mkdtemp(join(tmpdir(), 'r8-try-'));
    await runContentDemos(printDir);
    for (const id of ['stale-receipt', 'weak-test', 'layout-shift']) console.log(`${await readFile(join(printDir, `${id}.txt`), 'utf8')}`);
    await rm(printDir, { recursive: true, force: true });
    console.log('Each demo ran for real in a throwaway copy of examples/content/sample-shop. Nothing in this folder changed.');
    process.exit(0);
  }
  const outDir = resolve(values.out ?? join(root, 'docs/content/transcripts'));
  const demos = await runContentDemos(outDir);
  for (const demo of demos) console.log(`${demo.id}: ${demo.steps.map(step => step.exit).join(' → ')}`);
  console.log(`transcripts: ${outDir}`);
}
