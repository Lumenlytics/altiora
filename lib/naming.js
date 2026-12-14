// Rule project-naming: what a new project may be called. The folder is
// <root>\<Name> and the repo RyrinsRealm/<Name>, the same word for both. A
// section can also require a family word up front; its list lives in
// rules.json under naming.<section>.families, so only the owner changes it.

import { readdirSync, existsSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const SHAPE = /^[A-Z][A-Za-z0-9]{2,29}$/;

// Everything wrong with the name, so the owner hears it all at once.
export function nameProblems({ folder, name, repo, roots, naming, repos }) {
  const word = basename(folder);
  const parent = roots.find(r => resolve(r).toLowerCase() === dirname(resolve(folder)).toLowerCase());
  if (!parent) return [`${folder} isn't directly inside ${roots.join(' or ')}`];

  const problems = [];
  if (!SHAPE.test(word)) problems.push(`"${word}" isn't PascalCase: letters and digits only, starting with a capital, 3 to 30 characters`);
  if (word !== name.replace(/\s+/g, '')) problems.push(`the folder "${word}" should be the display name "${name}" with the spaces taken out`);

  const section = basename(resolve(parent));
  const families = naming?.[section.toLowerCase()]?.families ?? [];
  // "Living" alone isn't a name; the family word needs a word after it.
  if (families.length && !families.some(f => word.startsWith(f) && /^[A-Z0-9]/.test(word.slice(f.length)))) {
    problems.push(`${section} projects start with a family word: ${families.join(' or ')}`);
  }

  if (repo && repo !== `RyrinsRealm/${word}`) problems.push(`the repo should be RyrinsRealm/${word}, the same word as the folder, not ${repo}`);

  for (const root of roots) {
    if (!existsSync(root)) continue;
    const taken = readdirSync(root, { withFileTypes: true }).find(d => d.isDirectory() && d.name.toLowerCase() === word.toLowerCase());
    if (taken) problems.push(`${resolve(root, taken.name)} already exists`);
  }
  const repoTaken = repos?.find(r => r.toLowerCase() === word.toLowerCase());
  if (repoTaken) problems.push(`RyrinsRealm/${repoTaken} already exists`);
  return problems;
}

// The RyrinsRealm repo names, or why they couldn't be read. ALTIORA_GH points at
// another gh, or a .js run under node; the tests use that.
export function ryrinsRepos() {
  const exe = process.env.ALTIORA_GH ?? 'gh';
  const args = ['repo', 'list', 'RyrinsRealm', '--limit', '1000', '--json', 'name', '-q', '.[].name'];
  const opts = { encoding: /** @type {const} */ ('utf8'), windowsHide: true, timeout: 30000 };
  const r = /\.m?js$/i.test(exe) ? spawnSync(process.execPath, [exe, ...args], opts) : spawnSync(exe, args, opts);
  if (r.error || r.status !== 0) return { repos: null, skipped: (r.error?.message ?? r.stderr ?? '').trim() || `gh exited ${r.status}` };
  return { repos: r.stdout.split('\n').map(s => s.trim()).filter(Boolean) };
}
