import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';

const catalogPath = join(dirname(fileURLToPath(import.meta.url)), '..');
const repository = 'rafa-ochoa/r8stack';

const skillNames = (await readdir(join(catalogPath, 'skills'), { withFileTypes: true }))
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name);

const readmePaths = [
  join(catalogPath, 'README.md'),
  join(catalogPath, 'docs', 'getting-started.md'),
  ...skillNames.map(skillName => join(catalogPath, 'skills', skillName, 'README.md'))
];

// The repository's own files, from git (tracked plus new, ignored files left
// out). Walking the folder instead enters .git, where other tests create and
// delete worktrees while this one reads, and fails at random with ENOENT.
// Outside a git checkout (an unpacked archive) it walks, skipping .git and
// installed or generated folders.
async function repositoryFiles(extension) {
  const listed = spawnSync('git', ['-c', 'core.quotePath=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: catalogPath, encoding: 'utf8' });
  const skipped = new Set(['.git', 'node_modules', '.r8stack']);
  const paths = listed.status === 0
    ? listed.stdout.split('\0').filter(Boolean).map(path => join(catalogPath, path))
    : (await readdir(catalogPath, { recursive: true, withFileTypes: true }))
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name))
      .filter(filePath => !relative(catalogPath, filePath).split(/[\\/]/).some(part => skipped.has(part)));
  return paths.filter(path => path.endsWith(extension) && existsSync(path));
}

const markdownPaths = await repositoryFiles('.md');

async function readCommands(prefix) {
  const commands = [];

  for (const readmePath of readmePaths) {
    const readme = await readFile(readmePath, 'utf8');
    for (const [command] of readme.matchAll(new RegExp(`${prefix}[^\\n\`]*`, 'g'))) {
      commands.push({ file: relative(catalogPath, readmePath), command: command.trim() });
    }
  }

  return commands;
}

test('every published install command targets this repository and an existing skill', async () => {
  const commands = [...await readCommands('npx skills add '), ...await readCommands('pnpm dlx skills add ')];
  const readme = await readFile(join(catalogPath, 'README.md'), 'utf8');
  assert.equal(readme.match(/```bash\n([^\n]+)/)?.[1], `npx skills add ${repository}`);

  assert.ok(commands.some(({ file }) => file === 'README.md'), 'README.md must publish a collection install command');

  for (const { file, command } of commands) {
    assert.ok(command.split(/\s+/).includes(repository), `${file}: "${command}" must reference ${repository}`);

    for (const [, skillName] of command.matchAll(/--skill\s+(\S+)/g)) {
      assert.ok(skillNames.includes(skillName), `${file}: "${command}" names missing skill ${skillName}`);
    }
  }
});

test('every published single-skill update command names an existing skill', async () => {
  const commands = await readCommands('pnpm dlx skills update ');

  for (const { file, command } of commands) {
    const [skillName] = command.replace('pnpm dlx skills update ', '').split(/\s+/);
    if (skillName.startsWith('-')) continue;

    assert.ok(skillNames.includes(skillName), `${file}: "${command}" names missing skill ${skillName}`);
  }
});

test('active documentation does not reference former project names', async () => {
  for (const markdownPath of markdownPaths) {
    const lines = (await readFile(markdownPath, 'utf8')).split('\n');

    lines.forEach((line, index) => {
      assert.ok(
        !line.includes('r8a-skills') && !line.includes('r8-skills'),
        `${relative(catalogPath, markdownPath)}:${index + 1} references a former project name`
      );
    });
  }
});

test('every published image has alt text, and every SVG asset is titled and static', async () => {
  for (const markdownPath of markdownPaths) {
    const text = await readFile(markdownPath, 'utf8');
    for (const [, alt, target] of text.matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)) {
      if (target.startsWith('http')) continue;
      assert.ok(alt.trim().length >= 5, `${relative(catalogPath, markdownPath)}: image ${target} needs descriptive alt text`);
    }
  }
  const svgPaths = await repositoryFiles('.svg');
  assert.ok(svgPaths.length > 0);
  for (const svgPath of svgPaths) {
    const svg = await readFile(svgPath, 'utf8');
    assert.match(svg, /<title[^>]*>[^<]{3,}<\/title>/, `${relative(catalogPath, svgPath)} needs a <title> for screen readers`);
    assert.doesNotMatch(svg, /<animate|@keyframes|<script/, `${relative(catalogPath, svgPath)} must stay static: no animation or script in documentation images`);
  }
});

test('the Claude Code plugin and marketplace manifests agree with the package', async () => {
  const [plugin, marketplace, pkg] = await Promise.all(['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', 'package.json']
    .map(async path => JSON.parse(await readFile(join(catalogPath, path), 'utf8'))));
  assert.equal(plugin.name, 'r8stack');
  assert.equal(plugin.version, pkg.version, 'plugin.json version must match package.json');
  const entry = marketplace.plugins.find(item => item.name === plugin.name);
  assert.ok(entry, 'marketplace.json must list the plugin under the same name as plugin.json');
  assert.equal(entry.source, './', 'the repository root is the plugin, so its skills/ folder is what Claude Code loads');
  const readme = await readFile(join(catalogPath, 'README.md'), 'utf8');
  assert.ok(readme.includes(`/plugin install ${plugin.name}@${marketplace.name}`), 'README must show the plugin install id');
});

test('every skill has Codex display metadata, and only delivery-flow opts out of implicit use', async () => {
  for (const skillName of skillNames) {
    const yaml = await readFile(join(catalogPath, 'skills', skillName, 'agents', 'openai.yaml'), 'utf8');
    assert.match(yaml, /display_name: "[^"]+"/, `${skillName}: openai.yaml needs a display_name`);
    assert.ok(yaml.includes(`$${skillName} `), `${skillName}: default_prompt must name $${skillName}`);
    assert.equal(/allow_implicit_invocation:\s*false/.test(yaml), skillName === 'delivery-flow', `${skillName}: implicit invocation policy`);
  }
});

test('each skill works as a standalone directory with local graphics and references', async () => {
  for (const name of skillNames) {
    const directory = join(catalogPath, 'skills', name);
    const guide = await readFile(join(directory, 'README.md'), 'utf8');
    assert.ok(guide.includes(`--skill ${name} `), name);
    assert.ok(guide.includes(`$${name}`) && guide.includes(`/${name}`), name);
    assert.match(guide, /!\[[^\]]+\]\(cover\.svg\)/);
    const metadata = await readFile(join(directory, 'agents/openai.yaml'), 'utf8');
    for (const field of ['icon_large', 'icon_small']) {
      const icon = metadata.match(new RegExp(`${field}: "([^"]+)"`))?.[1];
      assert.ok(icon?.startsWith('./assets/') && existsSync(join(directory, icon)), `${name} missing ${field}`);
    }
    for (const file of await readdir(directory, { recursive: true })) {
      if (!file.endsWith('.md')) continue;
      const source = await readFile(join(directory, file), 'utf8');
      for (const [, target] of source.matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^https?:|^#/.test(target)) continue;
        const resource = join(directory, dirname(file), target.split('#')[0]);
        assert.ok(!relative(directory, resource).startsWith('..') && existsSync(resource), `${name}/${file} requires ${target}`);
      }
    }
  }
});

test('first-use prompts copy directly into each agent and never combine update with removal', async () => {
  for (const file of readmePaths) {
    const source = await readFile(file, 'utf8');
    const skill = dirname(dirname(file)) === join(catalogPath, 'skills') ? relative(join(catalogPath, 'skills'), dirname(file)) : 'verified-delivery';
    const prompts = [...source.matchAll(/```text\n([\s\S]+?)\n```/g)].map(match => match[1]);
    for (const prefix of ['$', '/']) {
      assert.ok(prompts.some(prompt => prompt.startsWith(prefix + skill + ' ')), file + ' needs a prompt for ' + prefix + skill);
    }
    for (const [, command] of source.matchAll(/```bash\n([\s\S]*?)```/g)) {
      assert.ok(!command.includes('<sha>') && !(command.includes('skills update') && command.includes('skills remove')), file);
    }
  }
});

test('the README offers a copyable example for every skill without leaving the page', async () => {
  const readme = await readFile(join(catalogPath, 'README.md'), 'utf8');
  const prompts = [...readme.matchAll(/```text\n([\s\S]+?)\n```/g)].map(match => match[1]);
  for (const name of skillNames) {
    assert.ok(readme.includes(`skills/${name}/cover.svg`), `missing illustration for ${name}`);
    assert.ok(prompts.some(prompt => prompt.startsWith('Use ' + name + ' ') || prompt.startsWith('$' + name + ' ')), name);
  }
});
