#!/usr/bin/env node
// PreToolUse hook: keeps every .altiora\board.md add-only, keeps the owner's
// rules file (.altiora\rules.json) his, keeps an approved spec and its tests
// as he approved them, keeps the Builder and Fixer out of the tests, and keeps
// the Builder from starting before the spec gate opens, and keeps the build job's
// record (.altiora\build.json, watch.json) in Altiora's own hands, and keeps a
// lead's guided-test pictures with the shot-checker helper, out of its own context,
// and keeps the library's context folders the owner's and its made folders add-only,
// and keeps the Researcher look-only outside his own folder.
//
// Reads the tool call as JSON on stdin. Exit 0 lets it through; exit 2 refuses it
// and the reason on stderr goes back to the agent. A refusal is also written to
// guard.log next to the board, as the record that the gate fired.
//
// Known limit: a shell command can write a file in ways no pattern list will
// catch (a script, an interpreter one-liner). This stops the usual ones.

import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { readJson, writeJson, withLock } from '../lib/files.js';
import { dirname, resolve, basename, join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lockedPaths, specThreads, readSpec, isTestPath } from '../lib/spec.js';
import { allowList, repoName } from '../lib/publish.js';
import { liveSession } from '../lib/guided.js';
import { access, libraryRoot, holdsLibrary, place, toWin, libraryWho } from '../lib/library.js';
import { settings } from '../lib/projects.js';
import { roleFor } from '../lib/roles.js';

const BOARD = /[\\/]\.altiora[\\/]board\.md$/i;
const RULES_FILE = /[\\/]\.altiora[\\/]rules\.json$/i;
const JOB_FILE = /[\\/]\.altiora[\\/](build|watch|usage)\.json$/i;
const HOW = {
  'board-add-only': 'Add a new entry instead (`altiora board add`, see the board skill).',
  'rules-owner-only': 'Ask the owner. He changes the never-list and standing answers in the app.',
  'spec-locked': 'If the spec or a test is wrong, stop and mail the owner with the change you need. Approving that change unlocks it.',
  'tests-not-builders': 'Make the code pass the test. If the test itself looks wrong, stop and tell the lead, who asks the owner.',
  'job-record': 'Record results with the altiora build commands (check, test, try, finish). They are the only writers of the job file.',
  'spec-gate': 'The lead runs `altiora build start --thread <name>` first; it opens only when the owner has approved the spec and its offline tests exist and fail.',
  'publish-press': 'Draft it in .altiora\\outbox and run `altiora outbox send <file> --why "..."`. The Publisher posts it when the owner presses Approve and send.',
  'shots-by-helper': 'Send the shot-checker helper the step, what PASS looks like and the picture\'s path, then keep its line with `altiora test seen`.',
  'app-press': 'Ask the owner to press it in the app.',
  'library': 'Read what your library line at session start lists. A document you make goes in your own made folder as a new file. Ask the owner if you need a file from another mod\'s context.',
  'look-only': 'Write it in your own folder or your made folder in the library, and tell the owner what you think should change. If he wants it passed on, wake the lead with it.',
  'merge-gate': 'Run `altiora build merge`. It merges once build, lint, the offline tests and the review all passed on the PR\'s current commit, and says which one is missing if not.',
};
const CREW_BUILDS = /(^|:)(builder|fixer)$/i;
const SHOT_CHECKER = /(^|:)shot-checker$/i;
const IMAGE_FILE = /\.(png|jpe?g|webp|gif|bmp)$/i;
// gh commands that write to a repo (checked against the Publisher's allow-list).
const GH_WRITES = /\bgh(\.exe)?\s+(issue|pr|release|label|repo)\s+(create|comment|close|reopen|edit|merge|review|delete|lock|unlock|transfer|pin|unpin|ready|upload|fork|develop)\b/;
const GH_API_WRITES = /\bgh(\.exe)?\s+api\b.*(\s-x\s*(post|put|patch|delete)\b|--method\s*(post|put|patch|delete)\b|\s-f\s|--(raw-)?field\b|--input\b)/;
const WRITES = /(^|\s)(set-content|sc|out-file|tee|tee-object|clear-content|clc|copy|cp|copy-item|cpi|perl|awk|python|py|node|pwsh|powershell|rm|del|erase|remove-item|ri|mv|move|move-item|mi|ren|rename-item|truncate|git\s+(checkout|restore|rm|mv|reset|stash))(\s|$)/;
// Shell searches, and the flags that make one walk a whole tree (library guard).
const SEARCH = /(^|\s)(grep|egrep|rg|ag|find|findstr|select-string|sls|get-childitem|gci|ls|dir|tree|where)(\s|$)/;
const DEEP = /(^|\s)(rg|ag|find|tree)(\s|$)|\s-[a-z]*r|\s--recursive|\s-recurse|\s\/s(\s|$)|select-string|sls/;
// Shell commands allowed to touch the library: plain reads (library guard).
const READS = new Set(['cat', 'type', 'get-content', 'gc', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls',
  'ls', 'dir', 'gci', 'get-childitem', 'get-item', 'gi', 'test-path', 'resolve-path', 'find', 'tree', 'wc', 'stat', 'file', 'du', 'pwd', 'realpath', 'basename', 'dirname',
  'sha256sum', 'md5sum', 'get-filehash', 'diff', 'cmp', 'sort', 'uniq', 'cut', 'jq', 'echo', 'write-output', 'select-object', 'where-object', 'measure-object', 'format-list', 'format-table', 'out-string']);
// Commands whose quoted words are data they store or print, never code or a path.
const STORES = new Set(['echo', 'printf', 'write-output', 'write-host', 'write', 'add-content', 'ac', 'set-content', 'sc', 'out-file', 'tee', 'tee-object', 'altiora']);
const CD = new Set(['cd', 'pushd', 'popd', 'set-location', 'sl', 'chdir', 'push-location', 'pop-location']);
const GIT_READS = /^git\s+(-c\s+\S+\s+)*(log|show|diff|status|ls-files|blame)\b/;
// Git commands that change a repo (the Researcher's look-only rule).
const GIT_WRITES = /(^|\s)git(\s+-{1,2}[a-z-]+(=\S+)?(\s+("[^"]*"|'[^']*'|[^\s"'-]\S*))?)*\s+(add|commit|push|pull|merge|rebase|reset|checkout|switch|restore|rm|mv|stash|tag|branch\s+-[dDmM]|clean|cherry-pick|revert|am|apply|init|clone|fetch)\b/;
// The CLI commands he may run: reading, his own board and notes, and reaching
// the others. Builds, tests, specs, Kiln, the game chat and posting are not his.
const CLI_LOOK_ONLY = ['board', 'waiting', 'mail', 'check', 'notes', 'wake', 'team', 'doctor', 'need'];
const isBuildCrew = () => CREW_BUILDS.test(call.agent_type ?? '');
const ontology = JSON.parse(readFileSync(fileURLToPath(new URL('../ontology.json', import.meta.url)), 'utf8'));
let RULE = ontology.rules.find(r => r.id === 'board-add-only');

const call = JSON.parse(readFileSync(0, 'utf8'));
const input = call.tool_input ?? {};
const cwd = call.cwd ?? process.cwd();

const reason = check(call.tool_name, input);
if (reason) refuse(reason);
process.exit(0);

function check(tool, input) {
  if (tool === 'Task' || tool === 'Agent') return checkSpawn(input);
  if (tool === 'Bash' || tool === 'PowerShell') return checkShell(input.command ?? '');
  if (tool === 'Glob' || tool === 'Grep') return checkSearch(input);
  if (!input.file_path) return null;
  const path = resolve(cwd, toWin(input.file_path));
  const libraryWhy = checkLibrary(path, tool === 'Read' ? 'read' : 'write', { edit: tool === 'Edit' || tool === 'MultiEdit' });
  if (libraryWhy) return libraryWhy;
  if (tool !== 'Read') {
    const lookWhy = checkLookOnly(path);
    if (lookWhy) return lookWhy;
  }
  if (/[\\/]\.altiora[\\/]nexus\.key$/i.test(path)) return useRule('publish-press', 'the Nexus key is the Publisher\'s alone.');
  if (tool === 'Read') return checkShot(path);
  if (RULES_FILE.test(path)) return rulesRefusal('only the owner changes his rules.');
  if (JOB_FILE.test(path)) return useRule('job-record', `${path} is the build's own record; nobody edits it by hand.`);
  const specWhy = checkSpecFile(path);
  if (specWhy) return specWhy;
  if (!BOARD.test(path)) return null;
  // One route onto a board: Altiora's own CLI, which takes the board's lock and
  // refuses fields only Altiora's commands may set. Edit and Write never took
  // the lock and could write any field, so they are refused outright.
  return 'boards are written only with `altiora board add`, never with Edit or Write.';
}

// A locked file is refused to everyone. A file in a spec's test project is
// refused to the Builder and the Fixer even before the lock.
function checkSpecFile(path) {
  const board = findBoard(path);
  if (!board) return null;
  const mod = dirname(dirname(board));
  const lower = path.toLowerCase();
  const locked = lockedPaths(mod).find(l => l.path.toLowerCase() === lower);
  if (locked) return useRule('spec-locked', `${locked.path} is part of the approved spec for ${locked.thread}, locked when the owner approved it.`);
  if (!isBuildCrew()) return null;
  for (const thread of specThreads(mod)) {
    if (isTestPath(mod, readSpec(mod, thread), path)) return useRule('tests-not-builders', `the ${call.agent_type} may not change a test (${path}).`);
  }
  return null;
}

// While a guided test runs in the mod, its pictures go to the shot-checker. A
// picture opened in the lead's own session stays in its context to the end.
function checkShot(path) {
  if (!IMAGE_FILE.test(path) || SHOT_CHECKER.test(call.agent_type ?? '')) return null;
  const board = findBoard(cwd);
  if (!board) return null;
  if (!liveSession(dirname(dirname(board)))) return null;
  return useRule('shots-by-helper', `a picture opened here stays in your context for the rest of the session (about 4k tokens each), and a guided test is running.`);
}

function checkSpawn(input) {
  const kind = input.subagent_type ?? '';
  if (!CREW_BUILDS.test(kind)) return null;
  const board = findBoard(cwd);
  if (!board) return null;
  const job = resolve(dirname(board), 'build.json');
  const running = readJson(job)?.status === 'running';
  if (running) return null;
  return useRule('spec-gate', `no build is running in this mod, so the ${kind} can't start.`);
}

// Glob and Grep: the folder searched, and for a pattern, the folder its fixed
// part points at (context/OtherMod/*.md from the library, ../OtherMod/* from _all).
function checkSearch(input) {
  const base = resolve(cwd, toWin(input.path ?? '.'));
  const why = checkLibrary(base, 'search');
  if (why) return why;
  // Glob's pattern is a path; Grep's pattern is text, and its glob a file filter.
  const patterns = (call.tool_name === 'Glob' ? [input.pattern] : [input.glob]).filter(p => typeof p === 'string' && p);
  for (const pattern of patterns) {
    const fixed = [];
    for (const piece of toWin(pattern).split(/[\\/]/)) {
      if (/[*?[\]{}]/.test(piece)) break;
      fixed.push(piece);
    }
    const target = resolve(base, fixed.join('/') || '.');
    const deep = checkLibrary(target, fixed.length && /[*?[{]/.test(pattern) ? 'search' : 'read');
    if (deep) return deep;
    // A pattern that names another mod's context folder further down.
    const named = /(?:^|[\\/])context[\\/]([^\\/*?[\]{}]+)/i.exec(pattern);
    if (named && (place(base) || holdsLibrary(base))) {
      const root = libraryRoot();
      const other = checkLibrary(join(root, 'context', named[1]), 'read');
      if (other) return other;
    }
  }
  return null;
}

function checkLibrary(path, want, opts) {
  const why = access(libraryWho(roleFor(cwd), cwd), call.agent_type ?? null, path, want, opts);
  return why ? useRule('library', why) : null;
}

// The shell side. A command that touches the library (names it in any spelling,
// C:\Dev\_library, /c/Dev/_library, a relative path, or a cd that lands in it)
// may only read: every part of it must be one of READS, with no redirect into a
// file, no subshell, no xargs or -exec. Anything else is refused, a robocopy,
// an [IO.File] call or a path held in a variable included, because the guard
// can't see what those touch. A lead's command also may not reach another mod's
// context, nor search a tree that holds the library (grep -r /c/Dev).
// Quoted text a command only stores (an echo, a note, a commit message, a
// heredoc fed to cat) is words, not a path, so naming the library there doesn't
// count, unless the whole quote is itself a path into the library.
// Known limit: a path built from pieces ("_lib" + "rary") isn't seen; the
// library's own git (lib/library.js) is the undo for that.
function checkShellLibrary(command) {
  const root = libraryRoot();
  if (!root) return null;
  const who = libraryWho(roleFor(cwd), cwd);
  if (!who) return null;
  const norm = s => toWin(s).toLowerCase().replace(/\\/g, '/');
  const name = basename(root).toLowerCase();
  const strip = t => t.replace(/^["'(]+|["');,]+$/g, '');
  const words = part => part.trim().split(/\s+/).map(strip).filter(Boolean);

  let here = cwd;
  let touches = Boolean(place(cwd));
  const checks = [];
  for (const segs of shellParts(command)) {
    const part = codeOf(segs, here).trim();
    if (!part) continue;
    if (norm(part).includes(name)) touches = true;
    const w = words(part);
    const verb = (w[0] ?? '').toLowerCase().replace(/\.exe$/, '');
    if (CD.has(verb)) {
      const to = w.slice(1).find(t => !t.startsWith('-'));
      // A cd the guard can't follow ($var, cd -) might land anywhere.
      if (!to || /[$`%]/.test(to) || to === '-') { if (to) touches = true; continue; }
      here = resolve(here, toWin(to));
      if (place(here)) touches = true;
      continue;
    }
    checks.push({ part, w, verb, here });
  }
  if (!touches) return searchCheck(who, checks);

  for (const { part, w, verb } of checks) {
    const lower = part.toLowerCase();
    const reads = READS.has(verb) || GIT_READS.test(lower);
    const writes = !reads
      || /(^|[^0-9&])>{1,2}(?!\s*(&\d|\/dev\/null|\$null|nul\b))/.test(part)
      || /\$\(|`|-exec\b|-execdir\b|-delete\b|-fprint|\bxargs\b|-outfile\b|-o\s/.test(lower);
    if (writes) return useRule('library', `"${w.slice(0, 3).join(' ')}" can't run on the library: shell commands there may only read (cat, Get-Content, grep, ls and the like). A document goes in your own made folder with the Write tool, as a new file.`);
  }
  if (who.role !== 'lead' && who.role !== 'stray') return null;
  for (const { part, w, here: at } of checks) {
    for (const t of w.slice(1)) {
      if (t.startsWith('-') && !t.includes('/')) continue;
      const path = resolve(at, toWin(t));
      if (!place(path)) continue;
      const why = access(who, call.agent_type ?? null, path, 'read');
      if (why) return useRule('library', why);
    }
    for (const m of norm(part).matchAll(new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/context/([^/\\s"']+)`, 'g'))) {
      const why = access(who, call.agent_type ?? null, join(root, 'context', m[1]), 'read');
      if (why) return useRule('library', why);
    }
  }
  return searchCheck(who, checks);
}

// A command split into its parts (at && || ; | and line ends outside quotes),
// each a list of pieces: plain text, or a quote with its kind. A bash heredoc
// body and a PowerShell here-string count as quotes too.
function shellParts(command) {
  const parts = [];
  let segs = [], plain = '';
  const flush = () => { if (plain) segs.push({ text: plain }); plain = ''; };
  const end = () => { flush(); if (segs.length) parts.push(segs); segs = []; };
  const heredocs = [];
  let i = 0;
  while (i < command.length) {
    const c = command[i], rest = command.slice(i);
    const here = /^@(['"])\r?\n/.exec(rest);
    if (here) {
      const close = command.indexOf(`\n${here[1]}@`, i);
      const stop = close < 0 ? command.length : close + 3;
      flush();
      segs.push({ text: command.slice(i + here[0].length, close < 0 ? stop : close), q: here[1], raw: command.slice(i, stop), open: close < 0 });
      i = stop;
      continue;
    }
    const doc = /^<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/.exec(rest);
    if (doc) {
      heredocs.push({ word: doc[2], q: doc[1] ? "'" : '"' });
      plain += doc[0];
      i += doc[0].length;
      continue;
    }
    // A quote left open is read as plain text, so what follows it still splits.
    const close = c === "'" || c === '"' ? command.indexOf(c, i + 1) : -1;
    if (close > 0) {
      flush();
      segs.push({ text: command.slice(i + 1, close), q: c, raw: command.slice(i, close + 1) });
      i = close + 1;
      continue;
    }
    if (c === '\n' && heredocs.length) {
      // The heredoc bodies start on the next line and end at their word alone on a line.
      for (const h of heredocs) {
        const lines = command.slice(i + 1).split('\n');
        const at = lines.findIndex(l => l.replace(/^\t+/, '').trimEnd() === h.word);
        const body = (at < 0 ? lines : lines.slice(0, at)).join('\n');
        const raw = at < 0 ? command.slice(i) : command.slice(i, i + 1 + lines.slice(0, at + 1).join('\n').length);
        flush();
        segs.push({ text: body, q: h.q, raw, open: at < 0 });
        i += raw.length;
      }
      heredocs.length = 0;
      end();
      continue;
    }
    const sep = /^(&&|\|\||[;\n|])/.exec(rest);
    if (sep) { end(); i += sep[0].length; continue; }
    plain += c;
    i++;
  }
  end();
  return parts;
}

// A part's text as the guard judges it: quotes a storing command keeps as words
// are emptied. A double quote that runs code ($(...) or a backtick), a heredoc
// left open, or a quote that is a library path as a whole keeps its text.
function codeOf(segs, here) {
  const plain = segs.map(s => s.q ? s.q + s.q : s.text).join('');
  const verb = (plain.trim().split(/\s+/)[0] ?? '').toLowerCase().replace(/\.(exe|cmd)$/, '');
  const stores = STORES.has(verb) || /^git\s+commit\b/i.test(plain.trim());
  return segs.map(s => {
    if (!s.q) return s.text;
    const heredoc = s.raw.startsWith('\n');
    const words = (stores || (heredoc && verb === 'cat'))
      && !s.open
      && !(s.q === '"' && /\$\(|`/.test(s.text))
      && !place(resolve(here, toWin(s.text.trim())));
    return words ? s.q + s.q : s.raw;
  }).join('');
}

// A lead's deep search (grep -r, rg, dir /s, Get-ChildItem -Recurse) from a
// folder that holds the library walks every mod's context.
function searchCheck(who, checks) {
  if (who.role !== 'lead' && who.role !== 'stray') return null;
  for (const { part, w, here: at } of checks) {
    const lower = part.toLowerCase();
    if (!SEARCH.test(lower) || !DEEP.test(lower)) continue;
    const paths = w.slice(1).filter(t => !t.startsWith('-') && /[\\/:.~]/.test(t));
    const from = paths.length ? paths.map(t => resolve(at, toWin(t))) : [at];
    const why = from.map(p => access(who, call.agent_type ?? null, p, 'search')).find(Boolean);
    if (why) return useRule('library', why);
  }
  return null;
}

// Only the owner presses buttons in the app. A bot that called the app's own
// address could answer a mail, approve a spec or change the library. The owner's
// own sessions (Altiora's code folder, say) aren't bots and may read it.
function checkAppCall(lower) {
  if (!roleFor(cwd)) return null;
  const port = settings().app?.port ?? 4417;
  if (new RegExp(`(localhost|127\\.0\\.0\\.1|\\[::1\\]|0\\.0\\.0\\.0)\\s*:\\s*${port}\\b`).test(lower)) {
    return useRule('app-press', 'the app is the owner\'s: sessions never call its address. Use the altiora commands, and leave the buttons to him.');
  }
  return null;
}

function useRule(id, why) {
  RULE = ontology.rules.find(r => r.id === id);
  return why;
}

// Shell commands that touch a board are allowed only if they read it, append to it,
// commit it, or go through Altiora's own CLI.
function checkShell(command) {
  const lower = command.toLowerCase();
  const appWhy = checkAppCall(lower);
  if (appWhy) return appWhy;
  const libraryWhy = checkShellLibrary(command);
  if (libraryWhy) return libraryWhy;
  const lookWhy = checkShellLookOnly(lower);
  if (lookWhy) return lookWhy;
  if (findBoard(cwd)) {
    for (const part of lower.split(/&&|\|\||[;\n|]/)) {
      const seg = part.trim();
      if (/(^|\s)gh\s+pr\s+merge\b/.test(seg) || /(^|\s)gh\s+api\b.*\/pulls\/\d+\/merge\b/.test(seg)) {
        return useRule('merge-gate', 'a build PR is merged only through `altiora build merge`.');
      }
    }
  }
  const publishWhy = checkPublishRepo(lower);
  if (publishWhy) return publishWhy;
  // Nexus is public. Only the Publisher calls its API, on his press, and the
  // key stays where only the Publisher reads it.
  if (/api\.nexusmods\.com|nexus\.key|nexusmods_api_key/.test(lower)) return useRule('publish-press', 'only the Publisher talks to Nexus or reads its key, and only on the owner\'s press.');
  if (lower.includes('rules.json')) {
    for (const part of lower.split(/&&|\|\||[;\n|]/)) {
      const seg = part.trim();
      if (!seg.includes('rules.json')) continue;
      if (/(^|\s)(cat|type|get-content|gc|more|less|head|tail|findstr|select-string|grep)(\s|$)/.test(seg) && !/>/.test(seg)) continue;
      return rulesRefusal('only the owner changes his rules; agents may read rules.json, nothing else.');
    }
  }
  const specWhy = checkShellSpec(command);
  if (specWhy) return specWhy;
  for (const part of lower.split(/&&|\|\||[;\n|]/)) {
    const seg = part.trim();
    if (!/(build|watch|usage)\.json/.test(seg) || /altiora(\.js)?["']?\s+build\b/.test(seg)) continue;
    const writes = WRITES.test(seg) || /(^|[^>])>{1,2}/.test(seg) || (/(^|\s)sed(\s|$)/.test(seg) && /\s-[a-z]*i|--in-place/.test(seg));
    if (writes) return useRule('job-record', 'that command could change the build\'s record.');
  }
  if (!lower.includes('.altiora') && !lower.includes('board.md')) return null;

  for (const part of lower.split(/&&|\|\||[;\n|]/)) {
    const seg = part.trim();
    const touchesBoard = /board\.md/.test(seg);
    if (!touchesBoard && !seg.includes('.altiora')) continue;

    if (/(^|\s)(rm|del|erase|rmdir|rd|remove-item|ri|mv|move|move-item|mi|ren|rename-item|truncate|shred)(\s|$)/.test(seg)) {
      return 'deleting or moving anything in a .altiora folder is refused.';
    }
    if (/git\s+(rm|mv|checkout|restore|reset|clean|stash)\b/.test(seg)) {
      return `"${seg.split(/\s+/).slice(0, 2).join(' ')}" could undo board entries.`;
    }
    if (!touchesBoard) continue;
    if (/altiora(\.js)?["']?\s+(board|mail|waiting)\b/.test(seg)) continue;
    if (/>{1,2}\s*\S*board\.md/.test(seg)) return 'a redirect would write the board around `altiora board add`.';
    // sed only writes the file with -i; without it, it prints, like cat.
    if (/(^|\s)sed(\s|$)/.test(seg) && !/\s-[a-z]*i|--in-place/.test(seg)) continue;
    if (/(^|\s)(set-content|sc|add-content|ac|out-file|tee|tee-object|clear-content|clc|copy|cp|copy-item|cpi|sed|perl|awk|python|py|node|pwsh|powershell)(\s|$)/.test(seg)) {
      return 'that command could write the board around `altiora board add`.';
    }
  }
  return null;
}

// The Researcher reads any mod to give the owner a second opinion, and changes
// none of them. His Write goes only to his own folder (the library has its own
// rule, which keeps him to his made folder).
function checkLookOnly(path) {
  const who = roleFor(cwd);
  if (who?.role !== 'researcher' || place(path)) return null;
  const rel = relative(who.folder, path);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return null;
  return useRule('look-only', `${who.name} writes only in ${who.folder} and his made folder in the library, not ${path}.`);
}

// On the shell he reads. Part of the altiora CLI (wake, mail, board add on his
// own board) is his one way to act. Same known limit as the board: a script can
// write without naming a write command.
function checkShellLookOnly(lower) {
  const who = roleFor(cwd);
  if (who?.role !== 'researcher') return null;
  let moved = false;
  for (const part of lower.split(/&&|\|\||[;\n|]/)) {
    const seg = part.trim();
    if (!seg) continue;
    const cli = seg.match(/altiora(\.js)?["']?\s+([a-z-]+)/);
    if (/^(cd|chdir|pushd|set-location|sl)(\s|$)/.test(seg)) moved = true;
    if (cli) {
      // board add writes to the board of the folder it runs in: his, unless he moved.
      if (cli[2] === 'board' && moved) return useRule('look-only', 'board commands run only from his own folder; boards elsewhere belong to their leads.');
      if (CLI_LOOK_ONLY.includes(cli[2])) continue;
      return useRule('look-only', `\`altiora ${cli[2]}\` belongs to the leads, the Manager or the Publisher.`);
    }
    const writes = WRITES.test(seg) || GIT_WRITES.test(seg) || /(^|[^>2])>{1,2}(?!\s*&?\s*(\$null|nul|\/dev\/null)\b)/.test(seg) ||
      /(^|\s)(add-content|ac|new-item|ni|mkdir|md|rmdir|rd|shred|touch|chmod|icacls|start-process|saps|dotnet|npm|npx)(\s|$)/.test(seg) || GH_WRITES.test(seg) || GH_API_WRITES.test(seg) ||
      (/(^|\s)sed(\s|$)/.test(seg) && /\s-[a-z]*i|--in-place/.test(seg));
    if (writes) return useRule('look-only', `${who.name}'s shell commands only read. "${seg.split(/\s+/).slice(0, 2).join(' ')}" could change something.`);
  }
  return null;
}

// Repos on the Publisher's allow-list belong to other people. A session may
// read them with its own gh (watching for a reply), but anything that writes
// there (an issue, PR, comment, close, label, merge, or a gh api call that
// sends fields or a method) goes only through the Publisher, on the owner's press.
function checkPublishRepo(lower) {
  for (const part of lower.split(/&&|\|\||[;\n|]/)) {
    const seg = part.trim();
    if (!GH_WRITES.test(seg) && !GH_API_WRITES.test(seg)) continue;
    const repo = allowList().map(repoName).find(r => seg.includes(r));
    if (repo) return useRule('publish-press', `${repo} is someone else's repo; only the Publisher writes there, and only on the owner's press.`);
  }
  return null;
}


// The shell side of the spec lock: a command that names a locked file, or (for the
// Builder and Fixer) a test file, and could write it.
function checkShellSpec(command) {
  const board = findBoard(cwd);
  if (!board) return null;
  const mod = dirname(dirname(board));
  const locked = lockedPaths(mod);
  const tests = isBuildCrew() ? specThreads(mod).map(t => readSpec(mod, t)?.offline.project).filter(Boolean) : [];
  if (!locked.length && !tests.length) return null;
  for (const part of command.split(/&&|\|\||[;\n|]/)) {
    const seg = part.trim().toLowerCase();
    const writes = WRITES.test(seg) || /(^|[^>])>{1,2}/.test(seg) || (/(^|\s)sed(\s|$)/.test(seg) && /\s-[a-z]*i|--in-place/.test(seg));
    if (!writes) continue;
    const hit = locked.find(l => seg.includes(l.path.split(/[\\/]/).pop().toLowerCase()));
    if (hit) return useRule('spec-locked', `that command could change ${hit.path}, part of the approved spec for ${hit.thread}.`);
    const test = tests.find(t => seg.includes(t.replace(/\\/g, '/').toLowerCase()) || seg.includes(t.replace(/\//g, '\\').toLowerCase()));
    if (test) return useRule('tests-not-builders', `the ${call.agent_type} may not change the tests in ${test}.`);
  }
  return null;
}

function rulesRefusal(why) {
  RULE = ontology.rules.find(r => r.id === 'rules-owner-only');
  return why;
}

function refuse(why) {
  const target = input.file_path ?? input.command ?? '';
  const path = input.file_path ? resolve(cwd, input.file_path) : null;
  const board = path && RULES_FILE.test(path) ? path : findBoard(path ?? cwd);
  if (board) {
    // Claude Code names the session, and the helper's type when a helper made the call.
    const line = JSON.stringify({
      time: new Date().toISOString(),
      rule: RULE.id,
      who: call.agent_type ?? 'main session',
      session: call.session_id ?? null,
      cwd,
      tool: call.tool_name,
      target: String(target).slice(0, 300),
      why,
    });
    appendFileSync(resolve(dirname(board), 'guard.log'), line + '\n');
    countRefusal(resolve(dirname(board), 'build.json'));
  }
  process.stderr.write(`Altiora refused this: ${why}\nRule ${RULE.id}: ${RULE.rule}\n${HOW[RULE.id]}\n`);
  process.exit(2);
}

// The job's stats show how often the crew ran into the guard.
function countRefusal(jobFile) {
  if (!existsSync(jobFile)) return;
  withLock(jobFile, () => {
    const job = readJson(jobFile);
    if (job?.status !== 'running') return;
    job.refusals = (job.refusals ?? 0) + 1;
    writeJson(jobFile, job);
  });
}

function findBoard(from) {
  if (BOARD.test(from)) return from;
  let dir = from;
  while (true) {
    const path = resolve(dir, '.altiora', 'board.md');
    if (existsSync(path)) return path;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
