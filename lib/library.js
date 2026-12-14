// The library: one folder every Altiora session can reach (C:\Dev\_library).
// context\ is the owner's: files he keeps for the bots to read, _all\ for every
// bot and one folder per mod for that mod's lead. made\ is where the bots leave
// the documents they write, one folder each, new files only.
//
// The board guard asks access() on every Read, Write, Edit, Glob, Grep and shell
// call; setup makes the folders and adds the library to each session folder's
// additionalDirectories, which a resumed session keeps too (a flag on --resume
// would start a renamed copy).

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, isAbsolute, extname } from 'node:path';
import { settings, loadAll, modFolder, staff, managerBoard } from './projects.js';
import { appendEntry } from './write.js';

export const ALL = '_all';
const TEXT = new Set(['.md', '.txt', '.json', '.csv', '.log', '.yml', '.yaml', '.xml', '.html', '.css', '.js', '.ts', '.cs', '.lua', '.ps1', '.ini', '.toml']);

export function libraryRoot() {
  const path = process.env.ALTIORA_LIBRARY ?? settings().library;
  return path ? resolve(path) : null;
}

// The name a session's own folders go by: the mod's folder name for a lead
// (LivingLarder), Manager, Publisher or Researcher for staff, so a rename keeps its files.
export function ownName(who) {
  if (!who) return null;
  if (who.role === 'manager') return 'Manager';
  if (who.role === 'publisher') return 'Publisher';
  if (who.role === 'stray') return '';
  if (who.role === 'researcher') return 'Researcher';
  return basename(who.folder);
}

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// Git Bash, WSL and Cygwin spell C:\Dev as /c/Dev, /mnt/c/Dev and /cygdrive/c/Dev.
// On Windows those are the same folder, so the guard reads them as C:/Dev.
export function toWin(path, platform = process.platform) {
  const p = String(path ?? '');
  if (platform !== 'win32') return p;
  const m = /^(?:\/mnt|\/cygdrive)?\/([a-z])(?=\/|$)(.*)$/i.exec(p.replace(/\\/g, '/'));
  if (m) return `${m[1].toUpperCase()}:${m[2] || '/'}`;
  return p.startsWith('~') ? homedir() + p.slice(1) : p;
}

// Who a session is for the library guard: its role, or, when its shell stands
// inside the library where no board says whose it is, a stray.
export function libraryWho(who, cwd) {
  return who ?? (place(cwd) ? { role: 'stray', name: 'this session', folder: cwd } : null);
}

// Where a path sits in the library: null when it's outside it.
export function place(path) {
  const root = libraryRoot();
  if (!root) return null;
  const rel = relative(root, resolve(toWin(path)));
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  return rel ? rel.split(/[\\/]+/) : [];
}

// Why a session may not do this, or null when it may. who is roleFor(cwd);
// helper is the helper's type when a helper makes the call. want is
// 'read', 'search' (Glob, Grep: a whole tree at once) or 'write'.
export function access(who, helper, path, want, { edit = false } = {}) {
  if (!who) return null;
  const parts = place(path);
  // A search from above the library (C:\Dev, say) walks into every mod's context.
  if (!parts) return want === 'search' && who.role === 'lead' && holdsLibrary(path) ? `that search would walk into the library and other mods' context. Search your own folder, or context\${ALL} and context\${ownName(who)} by path.` : null;
  const [top, folder] = parts;
  const own = ownName(who);
  // A shell that cd'd into the library no longer shows whose it is: it gets a
  // lead's reads with no mod of its own, and no writes.
  const lead = who.role === 'lead' || who.role === 'stray';

  if (want !== 'write') {
    if (!lead) return null;
    if (top === 'context' && folder && !same(folder, ALL) && !same(folder, own)) {
      return `context\\${folder} is for ${folder}'s lead. Yours are context\\${ALL} and context\\${own}.`;
    }
    // A search from the top would read every mod's context at once.
    if (want === 'search' && (!top || (top === 'context' && !folder))) {
      return `search context\\${ALL} or context\\${own}, not the whole ${top ? 'context folder' : 'library'}.`;
    }
    return null;
  }

  if (top !== 'made') return 'context is the owner\'s: bots read it and never change it. Write your document to your own made folder.';
  if (helper) return `helpers only read the library. Hand the ${helper}'s result to the lead, who files it.`;
  if (!folder || !same(folder, own)) return `bots write only in their own made folder, made\\${own}.`;
  if (parts.length < 3) return `put a file inside made\\${own}, not the folder itself.`;
  if (edit || existsSync(path)) return 'the library keeps every document as written: write a new file (dated, or with -v2) instead of changing this one.';
  return null;
}

// Is the library inside this folder?
export function holdsLibrary(path) {
  const root = libraryRoot();
  if (!root) return false;
  const rel = relative(resolve(toWin(path)), root);
  return !rel.startsWith('..') && !isAbsolute(rel);
}

// Every folder the library should have: context and made for each mod, staff in made.
export function setupLibrary() {
  const root = libraryRoot();
  if (!root) return null;
  const names = loadAll().map(b => basename(modFolder(b)));
  const want = [
    join(root, 'context', ALL),
    ...names.map(n => join(root, 'context', n)),
    ...staff().map(s => join(root, 'made', ownName(s))),
    ...names.map(n => join(root, 'made', n)),
  ];
  for (const dir of want) mkdirSync(dir, { recursive: true });
  // Git can't keep an empty folder; a .keep file holds each one.
  for (const dir of want) if (!readdirSync(dir).length) writeFileSync(join(dir, '.keep'), '');
  const readme = join(root, 'README.txt');
  if (!existsSync(readme)) {
    writeFileSync(readme, [
      'Altiora library',
      '',
      `context\\${ALL}\\       the owner's files every bot reads.`,
      'context\\<Mod>\\       the owner\'s files for one mod: its lead and helpers read them. Manager and Publisher read all.',
      'made\\<Mod or role>\\  Documents the bots write. New files only; nothing is changed or deleted by a bot.',
      '',
      'Bots never change anything under context. Only the owner adds, edits or removes files there.',
      'The folder is a local git repo (no remote). The app saves a snapshot after each add and checks it every hour;',
      'a change made outside the app comes to the owner as a mail with an Undo button.',
      '',
    ].join('\r\n'));
  }
  snapshotLibrary('Library set up');
  return root;
}

// The library's own git: local only, never pushed. It is the undo for anything
// the guard's command lists miss.
function libGit(args) {
  const root = libraryRoot();
  const r = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'user.name=Altiora', '-c', 'user.email=altiora@localhost', ...args], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args[0]} in the library: ${(r.stderr || r.stdout || '').trim()}`);
  return r.stdout;
}

// Saves whatever changed as one commit. Returns { sha, files } or null when
// nothing changed. files are { status, path } from git, path like context/_all/x.md.
export function snapshotLibrary(message) {
  const root = libraryRoot();
  if (!root || !existsSync(root)) return null;
  if (!existsSync(join(root, '.git'))) libGit(['init', '-q', '-b', 'main']);
  libGit(['add', '-A']);
  const files = libGit(['diff', '--cached', '--name-status', '--no-renames']).split('\n').filter(Boolean).map(l => {
    const [status, ...rest] = l.split('\t');
    return { status, path: rest.join('\t') };
  });
  if (!files.length) return null;
  libGit(['commit', '-q', '-m', message]);
  return { sha: libGit(['rev-parse', 'HEAD']).trim(), files };
}

// The hourly check. A change in context is never a bot's to make, and a file in
// made is never changed or deleted once there; those come back flagged. New
// files in made are the bots' documents and are only saved.
export function watchLibrary() {
  const saved = snapshotLibrary('Changed outside the app');
  if (!saved) return null;
  const flagged = saved.files.filter(f => f.path.startsWith('context/') || (f.path.startsWith('made/') && f.status !== 'A'));
  return { ...saved, flagged };
}

// The app's hourly check: save what changed, and mail the owner from the
// Manager's board when it was context, or a document already in made, that
// changed outside the app. Returns the mail entry, or null.
export function checkLibrary() {
  const found = watchLibrary();
  if (!found?.flagged.length) return null;
  const board = managerBoard();
  if (!board) throw new Error(`library files changed outside the app (snapshot ${found.sha.slice(0, 7)}) and there is no Manager board to mail`);
  const list = found.flagged.map(f => `- ${{ A: 'added', M: 'changed', D: 'deleted' }[f.status] ?? f.status} ${f.path}`).join('\n');
  return appendEntry(board.path, {
    author: 'watcher', kind: 'mail',
    fields: {
      library: found.sha, urgency: 'high',
      question: `${found.flagged.length} library ${found.flagged.length === 1 ? 'file' : 'files'} changed outside the app. Undo it?`,
      proposed: 'Undo it',
      option: ['Undo it', 'Keep it'],
      'why-now': 'Context is yours and made only grows; a bot shouldn\'t have been able to do this.',
      'why-you': 'If you made the change yourself, keep it. Undo puts each file back as it was at the last snapshot.',
    },
    body: list,
  });
}

// the owner's Undo on that mail: each flagged file goes back to how it was
// before the snapshot (a file that wasn't there is removed), as a new commit.
export function undoLibrary(sha) {
  if (!/^[0-9a-f]{7,40}$/.test(String(sha))) throw new Error('bad snapshot id');
  const files = libGit(['diff', '--name-status', '--no-renames', `${sha}~1`, sha]).split('\n').filter(Boolean).map(l => {
    const [status, ...rest] = l.split('\t');
    return { status, path: rest.join('\t') };
  }).filter(f => f.path.startsWith('context/') || (f.path.startsWith('made/') && f.status !== 'A'));
  for (const f of files) {
    if (f.status === 'A') libGit(['rm', '-q', '--', f.path]);
    else libGit(['checkout', `${sha}~1`, '--', f.path]);
  }
  return snapshotLibrary(`Undid ${sha.slice(0, 7)} for the owner`);
}

// What a session is told at start: where its library is and what it may do there.
export function libraryText(who) {
  const root = libraryRoot();
  if (!root || !existsSync(root)) return '';
  const own = ownName(who);
  const reads = who.role === 'lead'
    ? `${join(root, 'context', ALL)} and ${join(root, 'context', own)}`
    : `everything under ${join(root, 'context')}`;
  const files = dir => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && e.name !== '.keep').map(e => e.name) : []);
  const mine = [ALL, ...(who.role === 'lead' ? [own] : [])].flatMap(d => files(join(root, 'context', d)).map(f => `${d}\\${f}`));
  return [
    `Library (${root}): the owner's files for you to read are in ${reads}. Read one when the task needs it, not all of them up front.`,
    mine.length ? `In it now: ${mine.slice(0, 20).join(', ')}${mine.length > 20 ? `, and ${mine.length - 20} more` : ''}.` : 'Nothing in it yet.',
    `A document you make for the owner to keep (a plan, a summary, research) goes in ${join(root, 'made', own)} as a new file named with the date, like 2026-12-12-foods-plan.md. You can't change a file once it is there: write a new one. You never change anything under context. Helpers only read.`,
  ].join('\n');
}

// For the app's Library tab: every folder with its files, newest first.
export function libraryList() {
  const root = libraryRoot();
  if (!root) return null;
  const folders = [];
  for (const top of ['context', 'made']) {
    const base = join(root, top);
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      folders.push({ top, name: d.name, files: walk(join(base, d.name)).sort((a, b) => b.at.localeCompare(a.at)) });
    }
  }
  folders.sort((a, b) => a.top.localeCompare(b.top) || (a.name === ALL ? -1 : b.name === ALL ? 1 : a.name.localeCompare(b.name)));
  return { root, exists: existsSync(root), folders };
}

function walk(dir, rel = '') {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    const name = rel ? `${rel}/${e.name}` : e.name;
    if (e.name === '.keep' || e.name === '.git') continue;
    if (e.isDirectory()) out.push(...walk(path, name));
    else if (e.isFile()) {
      const s = statSync(path);
      out.push({ name, bytes: s.size, at: s.mtime.toISOString(), text: TEXT.has(extname(e.name).toLowerCase()) });
    }
  }
  return out;
}

// One text file from the library, for the app to show. Nothing outside it.
export function libraryFile(path) {
  const root = libraryRoot();
  const full = root && resolve(root, String(path ?? ''));
  const parts = full && place(full);
  if (!parts?.length || !existsSync(full) || !statSync(full).isFile()) return null;
  if (!TEXT.has(extname(full).toLowerCase())) return null;
  return readFileSync(full, 'utf8');
}

// the owner's drop from the app into a context folder. Bots can't reach this;
// it is the app's own route, which only the page calls.
export function addContext(folder, name, bytes) {
  const root = libraryRoot();
  if (!root) throw new Error('no library set in settings.json');
  const parts = String(name ?? '').split(/[\\/]+/).filter(Boolean);
  const bad = p => p === '.' || p === '..' || /[<>:"|?*]/.test(p);
  if (!folder || bad(folder) || /[\\/]/.test(folder)) throw new Error(`bad folder: ${folder}`);
  if (!parts.length || parts.some(bad)) throw new Error(`bad file name: ${name}`);
  const path = join(root, 'context', folder, ...parts);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  snapshotLibrary(`The owner added context/${folder}/${parts.join('/')}`);
  return path;
}
