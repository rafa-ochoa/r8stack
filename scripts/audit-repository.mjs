// Reproducible part of the repository audit (PER-255): context cost of the
// skill contracts, a minimal catalog compared with direct discovery, and stale
// references in Markdown (paths, commands and heading anchors).
import { access, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ignoredDirectories = new Set(['.git', 'node_modules', 'dist', 'fixtures']);
const pathRoots = ['scripts', 'src', 'test', 'skills', 'docs', 'examples', 'schemas', 'bin', '.github'];
const pathPattern = new RegExp(`^(?:\\./)?((?:${pathRoots.map(root => root.replace('.', '\\.')).join('|')})/[A-Za-z0-9._/-]+)$`);

export async function auditRepository(root) {
  const skills = await skillContracts(root);
  const catalog = skills.map(({ name, description, path }) => ({ name, description, path }));
  const catalogBytes = Buffer.byteLength(JSON.stringify(catalog, null, 2));
  const discoveryBytes = skills.reduce((total, skill) => total + skill.frontMatterBytes, 0)
    + Buffer.byteLength(skills.map(skill => skill.name).join('\n'));
  const markdown = await markdownFiles(root);
  const staleReferences = [];
  let referencesChecked = 0;
  for (const file of markdown) {
    const result = await checkReferences(root, file);
    referencesChecked += result.checked;
    staleReferences.push(...result.stale);
  }

  return {
    skills: skills.map(({ name, entryBytes, referenceBytes }) => ({
      name,
      entry_bytes: entryBytes,
      entry_tokens_estimate: Math.round(entryBytes / 4),
      reference_bytes: referenceBytes
    })),
    totals: {
      entry_bytes: sum(skills.map(skill => skill.entryBytes)),
      reference_bytes: sum(skills.map(skill => skill.referenceBytes)),
      entry_tokens_estimate: Math.round(sum(skills.map(skill => skill.entryBytes)) / 4)
    },
    catalog_comparison: {
      catalog_bytes: catalogBytes,
      direct_discovery_bytes: discoveryBytes,
      catalog_fields_duplicated_from_front_matter: catalog.every(entry => skills.some(skill => skill.name === entry.name && skill.description === entry.description))
    },
    ownership: { codeowners: await exists(join(root, '.github', 'CODEOWNERS')) || await exists(join(root, 'CODEOWNERS')) },
    markdown_files_checked: markdown.length,
    references_checked: referencesChecked,
    stale_references: staleReferences
  };
}

async function skillContracts(root) {
  const skillsPath = join(root, 'skills');
  const names = (await readdir(skillsPath, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const skills = [];
  for (const directory of names) {
    const entry = await readFile(join(skillsPath, directory, 'SKILL.md'), 'utf8');
    const frontMatter = /^---\n([\s\S]*?)\n---/.exec(entry)?.[1] ?? '';
    const name = /^name:\s*(.+)$/m.exec(frontMatter)?.[1].trim();
    const description = /^description:\s*"?(.*?)"?$/m.exec(frontMatter)?.[1];
    skills.push({
      name,
      description,
      path: `skills/${directory}/SKILL.md`,
      entryBytes: Buffer.byteLength(entry),
      frontMatterBytes: Buffer.byteLength(frontMatter),
      referenceBytes: await directoryBytes(join(skillsPath, directory, 'references'))
    });
  }
  return skills;
}

export async function checkReferences(root, file) {
  const source = await readFile(join(root, file), 'utf8');
  const stale = [];
  let checked = 0;
  const lines = source.split('\n');
  let inFence = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    const candidates = [];
    for (const match of line.matchAll(/`([^`]+)`/g)) candidates.push(...match[1].split(/\s+/));
    if (inFence) candidates.push(...line.split(/\s+/));
    for (const raw of candidates) {
      const token = raw.replace(/[),.;:]+$/, '').replace(/:\d+$/, '');
      const match = pathPattern.exec(token);
      if (!match || /[*<>{}$]/.test(token) || token.endsWith('/...')) continue;
      checked += 1;
      if (!await exists(join(root, match[1]))) stale.push({ file, line: index + 1, kind: 'path', reference: match[1] });
    }
    for (const match of line.matchAll(/\]\(([^)\s]+\.md)#([^)\s]+)\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(match[1])) continue;
      const target = posix.normalize(posix.join(posix.dirname(file), match[1]));
      if (!await exists(join(root, target))) continue; // missing files are the evaluation validator's job
      checked += 1;
      const anchors = headingAnchors(await readFile(join(root, target), 'utf8'));
      if (!anchors.has(decodeURIComponent(match[2]).toLowerCase())) {
        stale.push({ file, line: index + 1, kind: 'anchor', reference: `${match[1]}#${match[2]}` });
      }
    }
    for (const match of line.matchAll(/\]\(#([^)\s]+)\)/g)) {
      checked += 1;
      if (!headingAnchors(source).has(decodeURIComponent(match[1]).toLowerCase())) {
        stale.push({ file, line: index + 1, kind: 'anchor', reference: `#${match[1]}` });
      }
    }
  }
  return { checked, stale };
}

// GitHub-style heading slugs, including -1, -2 suffixes for duplicates.
export function headingAnchors(markdown) {
  const anchors = new Set();
  const seen = new Map();
  let inFence = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    const heading = !inFence && /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!heading) continue;
    const base = heading[1].toLowerCase().replace(/<[^>]+>/g, '').replace(/[`*_~[\]()]/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');
    const count = seen.get(base) ?? 0;
    anchors.add(count === 0 ? base : `${base}-${count}`);
    seen.set(base, count + 1);
  }
  return anchors;
}

async function markdownFiles(root, directory = root) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (ignoredDirectories.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await markdownFiles(root, path));
    else if (entry.name.endsWith('.md')) files.push(relative(root, path).split(sep).join('/'));
  }
  return files.sort();
}

async function directoryBytes(path) {
  if (!await exists(path)) return 0;
  let total = 0;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    total += entry.isDirectory() ? await directoryBytes(child) : (await stat(child)).size;
  }
  return total;
}

async function exists(path) {
  try { await access(path); return true; } catch { return false; }
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..');
  const report = await auditRepository(root);
  console.log(JSON.stringify(report, null, 2));
  if (report.stale_references.length > 0) process.exitCode = 1;
}
