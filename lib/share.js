// Files and folders the owner shares with a session from Talk. A file he drops or
// uploads is copied into that session's folder, so its session can open it
// without asking; a folder or file he picks on the PC is shared by its real path,
// nothing copied. The browser never learns a real path on its own, which is
// why picking goes through list() here.

import { readdirSync, statSync, existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, resolve, relative, isAbsolute, parse } from 'node:path';

const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

export const sharedDir = folder => join(folder, '.altiora', 'shared');

// A drop of 40 files is one batch: they land together under one stamp, and a
// dropped folder keeps its own layout under it.
const STAMP = /^\d{8}-\d{6}-[a-z0-9]{4}$/;

export function saveShared(folder, stamp, name, bytes) {
  if (!STAMP.test(String(stamp))) throw new Error('bad batch stamp');
  const parts = String(name ?? '').split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.some(p => p === '.' || p === '..' || /[<>:"|?*]/.test(p))) throw new Error(`bad file name: ${name}`);
  const root = sharedDir(folder);
  // Copies of his files never go into the mod's repo.
  if (!existsSync(join(root, '.gitignore'))) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, '.gitignore'), '*\n');
  }
  const path = join(root, stamp, ...parts);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return path;
}

// A picture from the shared folder, for the small preview in Talk. Nothing else.
export function sharedImage(folder, path) {
  const root = sharedDir(folder);
  const full = resolve(String(path ?? ''));
  const rel = relative(root, full);
  const type = IMAGES[parse(full).ext.toLowerCase()];
  if (!type || !rel || rel.startsWith('..') || isAbsolute(rel) || !existsSync(full)) return null;
  return { type, bytes: readFileSync(full) };
}

// Where the picker starts: the folders he works in, then each drive.
export function places(roots) {
  const user = homedir();
  const named = [
    ...roots,
    user,
    ...['Desktop', 'Documents', 'Downloads', 'Pictures', 'Projects'].map(f => join(user, f)),
  ];
  const drives = process.platform === 'win32'
    ? [...'CDEFGHIJ'].map(d => `${d}:\\`)
    : ['/'];
  const seen = new Set();
  return [...named, ...drives]
    .map(p => resolve(p))
    .filter(p => !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase()) && isFolder(p));
}

function isFolder(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// One folder's contents, folders first. Entries Windows won't let us stat
// (pagefile, locked system folders) are left out rather than failing the list.
export function list(path) {
  const full = resolve(String(path));
  if (!isFolder(full)) return null;
  const folders = [];
  const files = [];
  let names;
  try {
    names = readdirSync(full);
  } catch (err) {
    return { path: full, parent: parentOf(full), folders, files, error: `can't open this folder (${err.code})` };
  }
  for (const name of names) {
    let info;
    try {
      info = statSync(join(full, name));
    } catch {
      continue;
    }
    if (info.isDirectory()) folders.push({ name, path: join(full, name) });
    else if (info.isFile()) files.push({ name, path: join(full, name), size: info.size });
  }
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  folders.sort(byName);
  files.sort(byName);
  return { path: full, parent: parentOf(full), folders, files };
}

const parentOf = path => dirname(path) === path ? null : dirname(path);

// What the session reads at the end of his message. Paths in backticks so a
// space in "Some User" can't split one.
export function sharedLines(items) {
  if (!items.length) return '';
  const lines = items.map(i => `- \`${i.path}\`${i.kind === 'folder' ? ' (folder)' : ''}`);
  return `Shared with you:\n${lines.join('\n')}`;
}
