// SOPs: named ways of working that the owner tries on a lead to find the fastest
// way to ship a mod. Each is a Markdown file in the library's context\_all\sops
// (his files, every bot reads them). /restart <who> <sop> in Talk puts one on a
// session's folder (prefs.json) and its text goes into every start of that
// session until another is picked or it's taken off with "none".

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { libraryRoot, ALL } from './library.js';
import { readPrefs } from './sessions.js';

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function sopDir() {
  const root = libraryRoot();
  return root ? join(root, 'context', ALL, 'sops') : null;
}

export const validSop = name => NAME.test(String(name ?? ''));

export function sopPath(name) {
  const dir = sopDir();
  return dir && validSop(name) ? join(dir, `${name}.md`) : null;
}

export function readSop(name) {
  const path = sopPath(name);
  return path && existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n') : null;
}

// The line under the title, or the first line that isn't a heading.
export function sopSummary(text) {
  const front = /^---\n[\s\S]*?^description:\s*(.+)$[\s\S]*?^---$/m.exec(text);
  if (front) return front[1].trim();
  return text.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#') && l !== '---') ?? '';
}

export function listSops() {
  const dir = sopDir();
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(f => f.endsWith('.md') && validSop(f.slice(0, -3)))
    .sort()
    .map(f => {
      const name = f.slice(0, -3);
      return { name, summary: sopSummary(readSop(name) ?? '') };
    });
}

// A copy of `from`, or a skeleton to fill in. Never overwrites.
export function newSop(name, from = null) {
  if (!validSop(name)) throw new Error(`"${name}" won't do as an SOP name: lower case letters, digits and dashes, up to 40`);
  const dir = sopDir();
  if (!dir) throw new Error('no library in settings.json, so there is nowhere to keep SOPs');
  const path = join(dir, `${name}.md`);
  if (existsSync(path)) throw new Error(`there is already an SOP called ${name}`);
  mkdirSync(dir, { recursive: true });
  if (from) {
    const base = sopPath(from);
    if (!base || !existsSync(base)) throw new Error(`no SOP called ${from}`);
    copyFileSync(base, path);
  } else {
    writeFileSync(path, `# ${name}\n\nOne line on what this way of working tries.\n\n## How to work\n\n- \n`);
  }
  return path;
}

// What a session started in `folder` is told, or '' with no SOP on it.
export function sopText(folder) {
  const name = readPrefs(folder).sop;
  if (!name) return '';
  const text = readSop(name);
  if (!text) return `The owner put the SOP "${name}" on you, but ${sopPath(name) ?? 'its file'} isn't there. Tell him in one line and work as usual.`;
  return `The owner is trying a way of working on you, the SOP "${name}". Follow it over your usual habits where they differ; his standing rules and the never-list still come first.\n\n${text.trim()}`;
}
