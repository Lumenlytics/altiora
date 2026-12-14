// Finds every board under the roots in settings.json: any <root>\<folder>\.altiora\board.md.
// ALTIORA_ROOTS (paths joined with ";") and ALTIORA_HOME override the file, which the tests use.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseBoard, currentLead } from './board.js';

const HOME = dirname(dirname(fileURLToPath(import.meta.url)));

// settings.json is tracked; settings.local.json (git ignores it) holds what is
// only true on this PC, such as the path to claude.exe, and wins key by key.
export function settings() {
  const shared = JSON.parse(readFileSync(join(HOME, 'settings.json'), 'utf8'));
  const localPath = join(HOME, 'settings.local.json');
  if (!existsSync(localPath)) return shared;
  const local = JSON.parse(readFileSync(localPath, 'utf8'));
  return { ...shared, ...local, app: { ...shared.app, ...local.app }, jobs: { ...shared.jobs, ...local.jobs } };
}

export const localSettingsPath = () => join(HOME, 'settings.local.json');

export function roots() {
  if (process.env.ALTIORA_ROOTS) return process.env.ALTIORA_ROOTS.split(';').filter(Boolean);
  return settings().roots;
}

// The Manager's own folder. Its notes and the owner's rules live in <home>\.altiora.
export function home() {
  return process.env.ALTIORA_HOME ?? settings().home;
}

export function managerName() {
  return process.env.ALTIORA_MANAGER ?? settings().manager ?? 'Manager';
}

// The Publisher (who is also the Producer) has his own home and his own Talk
// session, like the Manager. Off when settings.json has no "publisher".
export function publisher() {
  const own = settings().publisher;
  const folder = process.env.ALTIORA_PUBLISHER_HOME ?? own?.home;
  return folder ? { name: own?.name ?? 'Publisher', folder } : null;
}

// The Researcher is the owner's sounding board: web research, and a look at any
// mod's board and files when he wants a second opinion on a build. He reads
// everything and writes only in his own home and his made folder. Off when
// settings.json has no "researcher".
export function researcher() {
  const own = settings().researcher;
  const folder = process.env.ALTIORA_RESEARCHER_HOME ?? own?.home;
  return folder ? { name: own?.name ?? 'Researcher', folder } : null;
}

// Altiora's own staff, as opposed to the mod leads: who they are and where they live.
export function staff() {
  const p = publisher();
  const r = researcher();
  return [
    { who: managerName(), folder: home(), role: 'manager', what: 'Manager' },
    ...(p ? [{ who: p.name, folder: p.folder, role: 'publisher', what: 'Publisher and Producer' }] : []),
    ...(r ? [{ who: r.name, folder: r.folder, role: 'researcher', what: 'Researcher and sounding board' }] : []),
  ];
}

// "manager", "publisher", "producer" or the name itself, with or without its spaces
// ("Bossbot 9000" or "Bossbot9000", as the in-game command spells it).
export function findStaff(who) {
  const key = String(who ?? '').toLowerCase();
  const bare = key.replace(/\s+/g, '');
  return staff().find(s => s.who.toLowerCase() === key || s.who.toLowerCase().replace(/\s+/g, '') === bare || s.role === key || (s.role === 'publisher' && key === 'producer')) ?? null;
}

export function boardPaths() {
  const found = [];
  for (const root of roots()) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory() || dir.name.startsWith('_')) continue;
      const path = join(root, dir.name, '.altiora', 'board.md');
      if (existsSync(path)) found.push(path);
    }
  }
  return found;
}

export function loadBoard(path) {
  const board = parseBoard(readFileSync(path, 'utf8'));
  const folder = basename(dirname(dirname(path)));
  board.path = path;
  board.project = board.meta.project ?? folder.toLowerCase();
  board.name = board.meta.name ?? folder;
  board.lead = currentLead(board) ?? 'lead';
  return board;
}

export function loadAll() {
  return boardPaths().map(loadBoard);
}

// Altiora's staff (the Manager, the Publisher) each have a board of their own,
// at <their home>\.altiora\board.md. It holds no mod work, only their mail to
// the owner (the weekly review, a slip, a public post to approve), so his
// buttons work for it the same as for a lead's. Not one of loadAll()'s mods:
// builds, tests and the PR watcher never look at it. Its project id is the
// staff member's role: "manager", "publisher" or "researcher".
export const MANAGER_PROJECT = 'manager';
export const staffBoardPath = s => join(s.folder, '.altiora', 'board.md');

export function staffBoards() {
  return staff().filter(s => s.folder && existsSync(staffBoardPath(s))).map(s => {
    const board = loadBoard(staffBoardPath(s));
    board.project = s.role;
    board.name = s.who;
    board.lead = s.who;
    board.staff = s.role;
    return board;
  });
}

export const staffBoard = role => staffBoards().find(b => b.staff === role) ?? null;
export const managerBoard = () => staffBoard(MANAGER_PROJECT);

// Every board that can carry mail: the mods', then the staff's.
export function mailBoards() {
  return [...loadAll(), ...staffBoards()];
}

// A board by project id, folder name, mod name or lead name, the way the owner or the Manager would say it.
export function findProject(name) {
  const want = String(name ?? '').toLowerCase();
  return loadAll().find(b =>
    [b.project, b.name, b.lead, basename(dirname(dirname(b.path)))].some(n => String(n).toLowerCase() === want));
}

export function modFolder(board) {
  return dirname(dirname(board.path));
}

// The board for the folder an agent is working in: walks up to the first .altiora\board.md.
export function boardFor(start) {
  let dir = start;
  while (true) {
    const path = join(dir, '.altiora', 'board.md');
    if (existsSync(path)) return path;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
