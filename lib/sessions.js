// The Manager's and the leads' Claude Code sessions, from outside them.
//
// Each one is a named background session started in its own folder, so Claude
// Code's supervisor runs it without a terminal and stops its process after about
// an hour idle. Stopped is what the app calls asleep: the conversation stays on
// disk and a new message resumes it. The session's ids are kept in
// <folder>\.altiora\session.json, which never goes into the repo.
//
// Everything here goes through the claude command; `claude agents --json` is the
// supported way to read session state from another program.
//
// A session is kept for one piece of work, not for good. Every step of a session
// re-reads its whole conversation, so one lead resumed for days ended up reading
// about 225k tokens per tool call and outspent everything else Altiora ran
// (measured 2026-12-10). A new spec, build or guided test, or a context past the
// cap, marks the session fresh, and the next wake starts a new one on the model
// for that work. It picks up from its notes and board, which hooks/session-start.js
// hands it before its first turn.

import { spawnSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { readJson, writeJson } from './files.js';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { settings, staff } from './projects.js';
import { stageFor, launchArgs, writeFolderSettings } from './stages.js';
import { deliver } from './inbox.js';
import { liveSession } from './guided.js';

export function sessionFile(folder) {
  return join(folder, '.altiora', 'session.json');
}

export function savedSession(folder) {
  return readJson(sessionFile(folder));
}

export function saveSession(folder, session) {
  writeJson(sessionFile(folder), session);
}

// Windows installs claude as a .cmd shim, which only runs through cmd.exe. The
// settings file (or ALTIORA_CLAUDE) can point at claude.exe to skip the shell,
// or at a .js file, which runs under node; the tests use that for a fake claude
// that works the same on Windows and Linux.
function command(args) {
  const exe = process.env.ALTIORA_CLAUDE ?? settings().claude ?? 'claude';
  if (/\.m?js$/i.test(exe)) return { file: process.execPath, argv: [exe, ...args], shell: false };
  const shell = process.platform === 'win32' && !/\.exe$/i.test(exe);
  return { file: shell ? `"${exe}"` : exe, argv: shell ? args.map(cmdQuote) : args, shell };
}

export function claude(args, cwd) {
  const { file, argv, shell } = command(args);
  return result(spawnSync(file, argv, { cwd, env: cleanEnv(), encoding: 'utf8', shell, windowsHide: true, timeout: 60000 }));
}

// A claude that keeps running, for the live line (lib/live.js).
export function spawnClaude(args, cwd) {
  const { file, argv, shell } = command(args);
  return spawn(file, argv, { cwd, env: cleanEnv(), shell, windowsHide: true });
}

// One -p run to the end, without holding the app: the shot-checker (lib/shotcheck.js).
/** @returns {Promise<{ code: number | null, out: string, err: string }>} */
export function claudeOnce(args, cwd, { input = '', env = {}, timeout = 180000 } = {}) {
  const { file, argv, shell } = command(args);
  return new Promise(done => {
    const child = spawn(file, argv, { cwd, env: { ...cleanEnv(), ...env }, shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', d => { out += d; });
    child.stderr.setEncoding('utf8').on('data', d => { err += d; });
    const timer = setTimeout(() => child.kill(), timeout);
    child.on('error', e => { clearTimeout(timer); done({ code: null, out, err: err + e.message }); });
    child.on('close', code => { clearTimeout(timer); done({ code, out, err }); });
  });
}

// When the Manager runs `altiora wake`, its own Claude Code variables would pass
// down to the lead, which then starts as a child session in "default" mode:
// every edit waits for a person, even its notes. Found on the owner's PC, 2.1.337.
function cleanEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_PID$)/.test(k)));
}

function result(r) {
  if (r.error) throw new Error(`couldn't run claude: ${r.error.message}`);
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

// cmd.exe expands %VAR% even inside quotes, and a newline ends the command.
function cmdQuote(arg) {
  return `"${String(arg).replace(/\r?\n/g, ' ').replace(/"/g, '""').replace(/%/g, '% ')}"`;
}

export function listSessions() {
  const r = claude(['agents', '--json', '--all']);
  if (r.code !== 0) throw new Error(`claude agents --json failed: ${r.err.trim()}`);
  return JSON.parse(r.out || '[]');
}

// One session's live state, matched by the id we saved for its folder. Goes by
// `status` first: right after a respawn Claude Code can list a session as
// state "working" while its status is idle and no turn is running.
export function sessionState(folder, all) {
  const saved = savedSession(folder) ?? byFolder(folder, all);
  if (!saved) return { state: 'not started' };
  const row = all.find(s => s.id === saved.id || (saved.sessionId && s.sessionId === saved.sessionId));
  if (!row || !row.pid || row.state === 'stopped') return { state: 'asleep', saved, row };
  // A finished turn that asked the owner something lists as state "blocked",
  // status "idle", no waitingFor (seen on the owner's PC, 2.1.337). Only that
  // shape counts as waiting for his answer; any other block, a permission
  // prompt included, is left for him in Claude Code.
  if (row.state === 'blocked' && row.status === 'idle' && !row.waitingFor) return { state: 'waiting on you', waitingFor: 'your answer', answerable: true, saved, row };
  if (row.status === 'waiting' || row.state === 'blocked') return { state: 'waiting on you', waitingFor: row.waitingFor ?? 'input needed', saved, row };
  if (row.status === 'busy') return { state: 'working', saved, row };
  return { state: 'idle', saved, row };
}

// A background session running in this folder, for when session.json is missing:
// it's written only after `claude --bg` returns and the full id shows up, and
// the session is already working by then. Newest wins if there are several.
function byFolder(folder, all) {
  const row = all
    .filter(s => s.kind === 'background' && s.cwd && samePath(s.cwd, folder))
    .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
  return row ? { name: row.name, id: row.id, sessionId: row.sessionId ?? null } : null;
}

function samePath(a, b) {
  const norm = p => p.replace(/[\\/]+/g, '/').replace(/\/$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

const name = who => `altiora-${who.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

// The leads only coordinate: a spec lead asks from the Spec interviewer's plan,
// a build lead hands out work and reacts to PR news, and every wake reloads its
// whole conversation. The judgment runs in the helpers, on their own models
// (spec-interviewer and Builder on Opus). settings.json "models" overrides these.
const MODELS = { spec: 'sonnet', build: 'sonnet', test: 'sonnet', routine: 'sonnet' };

// A folder's own choices, set from Talk with /model, /cap and /restart <sop>,
// win over settings.json for that session only. They outlive fresh starts.
export const prefsFile = folder => join(folder, '.altiora', 'prefs.json');
export const readPrefs = folder => (folder && readJson(prefsFile(folder))) || {};

export function savePrefs(folder, change) {
  const next = { ...readPrefs(folder), ...change };
  for (const [k, v] of Object.entries(next)) if (v == null) delete next[k];
  writeJson(prefsFile(folder), next);
  return next;
}

export function modelFor(phase, folder = null) {
  const own = readPrefs(folder);
  return own.models?.[phase] ?? own.model ?? settings().models?.[phase] ?? MODELS[phase] ?? MODELS.routine;
}

// Tokens of context past which the session is restarted at its next wake.
export const contextCap = (folder = null) => readPrefs(folder).cap ?? settings().contextCap ?? 150000;

// The next wake starts a new session for `phase` instead of resuming this one.
// A folder with no session yet needs nothing: its first wake starts one anyway.
export function markFresh(folder, phase, why) {
  const saved = savedSession(folder);
  if (!saved) return false;
  saveSession(folder, { ...saved, fresh: { phase, why, at: new Date().toISOString() } });
  return true;
}

// Wakes a session with a message, or starts it the first time. Returns what happened.
//
// inbox: a running session gets the message through its inbox (lib/inbox.js),
// even mid-turn: it reads it between tool calls, and nothing restarts. Claude
// Code hands it over as a message from another Claude session, "not typed by
// your user" (checked on the owner's PC, 2.1.337), which is true of the
// watcher's news and of one lead writing another, and false of the owner's own
// words. Those stay a resume, so they arrive as his.
//
// A session the app holds on a live line (lib/live.js) is never resumed from
// here, which would start a second copy: news goes through its inbox, and
// anything else waits for the app, which writes the owner's words to the line.
//
// Without an inbox, resuming a session whose process is still running doesn't
// reach it: Claude Code starts a copy instead (checked on the owner's PC,
// 2.1.337). So a live idle session is stopped first, which is the same as it
// falling asleep, and then resumed with the message in the same conversation.
// One waiting for the owner's answer is treated the same, since the message is
// the answer. A session that is busy or held on anything else is left alone and
// the caller tries again later.
// patient: a session waiting on the owner is left alone (news from a PR can wait;
// his own answer can't, so answers go in without it).
export function wake(folder, who, message, { patient = false, inbox = false } = {}) {
  let saved = savedSession(folder);
  if (!saved) {
    // Started once already but never recorded: keep that session instead of starting a second one.
    const found = byFolder(folder, listSessions());
    if (found) saved = fillSessionId(folder, { who, name: found.name, id: found.id, sessionId: found.sessionId, started: new Date().toISOString() });
  }
  if (saved && !saved.sessionId) saved = fillSessionId(folder, saved);
  if (!saved?.sessionId) return start(folder, who, message, 'routine');
  // A fresh start waits for the line to close (watcher.js closes it) rather than
  // slipping news into a session that is about to end.
  if (saved.line && running(saved.line.pid)) {
    if (!saved.fresh && inbox && deliver(saved.sessionId, message)) return { woke: who, via: 'inbox' };
    return { busy: who, state: 'on a line in the app' };
  }
  const now = sessionState(folder, listSessions());
  if (now.state === 'waiting on you' && (patient || !now.answerable)) return { busy: who, state: now.state };
  if (saved.fresh) {
    if (now.state === 'working' || now.state === 'waiting on you' && !now.answerable) return { busy: who, state: now.state };
    if (now.row?.pid) {
      const stop = claude(['stop', now.row.id], folder);
      if (stop.code !== 0) throw new Error(`couldn't stop ${who} for a fresh start: ${(stop.err || stop.out).trim()}`);
    }
    const { phase, why } = saved.fresh;
    return start(folder, who, `(A fresh session for the ${phase} work, started because ${why}. Your notes and the end of your board were loaded above; read the files of the thread you're on before acting.)\n\n${message}`, phase);
  }
  if (inbox && now.state !== 'asleep' && deliver(saved.sessionId, message)) return { woke: who, via: 'inbox' };
  if (now.state === 'working') return { busy: who, state: now.state };
  if (now.state === 'idle' || now.answerable) {
    const stop = claude(['stop', now.row.id], folder);
    if (stop.code !== 0) throw new Error(`couldn't stop ${who} to wake it: ${(stop.err || stop.out).trim()}`);
  }
  // No --model here: a background session keeps its own saved options, and any
  // flag makes Claude Code start a copy under another name, which then drops
  // the lead off ListAgents (seen on the owner's PC, 2026-12-11).
  const r = claude(['--resume', saved.sessionId, '--bg', message], folder);
  if (r.code !== 0) throw new Error(`couldn't wake ${who}: ${(r.err || r.out).trim()}`);
  const started = parseStarted(r.out + r.err);
  // If Claude Code started a copy anyway, the copy is the session from now on.
  const copy = Boolean(started.id && started.id !== saved.id && /copy/i.test(started.note ?? ''));
  if (copy) fillSessionId(folder, { ...saved, id: started.id, sessionId: null, copied: new Date().toISOString() });
  return { woke: who, copy, note: started.note };
}

function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// A session saved before models went per phase has none, and keeps what it had.
export const modelArgs = saved => saved?.model ? ['--model', saved.model] : [];

function start(folder, who, message, phase) {
  // A lead started fresh for routine work while a guided test runs in its folder
  // (past the context cap, /restart, a first wake) is a test lead: it gets the
  // test's tools and helpers, the log-reader among them. Blunderbolt came back on
  // lead.routine mid-test on 2026-12-12, with no Agent tool at all.
  if ((phase ?? 'routine') === 'routine' && roleOf(folder) === 'lead' && liveSession(folder)) phase = 'test';
  const before = savedSession(folder);
  const model = modelFor(phase, folder);
  const stage = stageFor(roleOf(folder), phase);
  writeFolderSettings(folder, stage, { plugins: pluginIds(folder) });
  const r = claude(['--bg', '--name', name(who), ...launchArgs(stage), '--model', model, message], folder);
  if (r.code !== 0) throw new Error(`couldn't start ${who}: ${(r.err || r.out).trim()}`);
  const started = parseStarted(r.out + r.err);
  if (!started.id) throw new Error(`started ${who} but couldn't read its id from: ${r.out.trim()}`);
  fillSessionId(folder, { who, name: name(who), id: started.id, sessionId: started.sessionId, phase, stage, model, started: new Date().toISOString(), past: pastWith(before) });
  return { started: who, id: started.id, model, stage };
}

export function roleOf(folder) {
  return staff().find(s => s.folder && samePath(s.folder, folder))?.role ?? 'lead';
}

// Every installed plugin, the ones synced from claude.ai included, so the
// folder's settings can turn off all but Altiora. An older claude without
// --json gives nothing, and the plugins stay as they were.
function pluginIds(folder) {
  const r = claude(['plugin', 'list', '--json'], folder);
  if (r.code !== 0) return [];
  try {
    return JSON.parse(r.out).map(p => p.id).filter(Boolean);
  } catch {
    return [];
  }
}

// The stage's tools for a session the app runs on a Talk line. -p takes flags
// on a resume without starting a copy.
export const stageArgs = (folder, saved) => launchArgs(saved?.stage ?? stageFor(roleOf(folder), saved?.phase));

// The sessions this folder ran before the current one, oldest first. A fresh
// start used to overwrite the id, and Talk lost the conversation before it even
// though its transcript was still on disk (The owner, 2026-12-12). Talk reads
// these back when he scrolls up; nothing here goes to the session itself.
function pastWith(before) {
  const past = before?.past ?? [];
  if (!before?.sessionId || past.some(p => p.sessionId === before.sessionId)) return past;
  return [...past, { sessionId: before.sessionId, started: before.started ?? null, ended: new Date().toISOString(), why: before.fresh?.why ?? null }].slice(-100);
}

// The folder's sessions, oldest first, the current one last.
export function sessionChain(saved) {
  if (!saved) return [];
  const chain = (saved.past ?? []).filter(p => p.sessionId && p.sessionId !== saved.sessionId);
  return saved.sessionId ? [...chain, { sessionId: saved.sessionId, started: saved.started ?? null, ended: null, why: null }] : chain;
}

// A page of older turns for Talk's scroll-back: the turns of session `at` in
// the chain that come before `end` (all of them when end is missing), at most
// `limit`. `start` says where the page begins, so the next ask can go on from
// there, and `ended`/`why` are for the divider above the session after it.
export function earlier(saved, at, end, limit = 40) {
  const chain = sessionChain(saved);
  const k = Number(at);
  if (!Number.isInteger(k) || k < 0 || k >= chain.length) return null;
  const all = readTurns(transcriptPath(chain[k].sessionId)).turns;
  const stop = end === null || end === undefined || end === '' ? all.length : Math.max(0, Math.min(all.length, Number(end) || 0));
  const start = Math.max(0, stop - limit);
  return { session: k, start, turns: all.slice(start, stop), started: chain[k].started, ended: chain[k].ended, why: chain[k].why };
}

// The full session id, which --resume needs, can take a moment to show up in the
// listing after a start.
function fillSessionId(folder, saved) {
  for (let tries = 0; !saved.sessionId && tries < 5; tries++) {
    if (tries) spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 1000)']);
    saved.sessionId = listSessions().find(s => s.id === saved.id)?.sessionId ?? null;
  }
  saveSession(folder, saved);
  return saved;
}

// `claude --bg` prints "backgrounded · <short id> · <name>", older builds a
// "claude attach <id>" hint, and a "note:" line when it woke a stopped session
// or had to start a copy.
function parseStarted(text) {
  const id = text.match(/backgrounded\s*·\s*([0-9a-f]{6,})/i)?.[1] ?? text.match(/claude attach ([0-9a-f]{6,})/i)?.[1] ?? null;
  const sessionId = text.match(/\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i)?.[1] ?? null;
  const note = text.match(/^note:.*$/im)?.[0] ?? null;
  return { id, sessionId, note };
}

// The conversation as the owner would read it: his words and the session's
// replies, newest last. Tool calls and results are left out of the turns; the
// newest one since the last reply is `doing`, so Talk can show what the session
// is busy with instead of nothing until the reply lands.
//
// from: once Talk has loaded older turns, it asks for everything from that
// turn on, so a long reply landing can't push a turn out between the two.
export function conversation(sessionId, limit = 40, from = null) {
  const { turns, doing } = readTurns(transcriptPath(sessionId));
  const start = from === null ? Math.max(0, turns.length - limit) : Math.max(0, Math.min(turns.length, from));
  return { turns: turns.slice(start), doing, start };
}

function readTurns(path) {
  if (!path) return { turns: [], doing: null };
  const turns = [];
  let doing = null;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row.type === 'system' && row.subtype === 'turn_duration') doing = null;
    // His words taken mid-turn are a queued command in the transcript, not a
    // user row. Without this Talk showed "I am ready for D" as never picked up
    // while Hazel had answered it (2026-12-09).
    if (row.type === 'attachment' && row.attachment?.type === 'queued_command' && row.attachment.commandMode === 'prompt') {
      turns.push({ from: 'you', text: String(row.attachment.prompt ?? ''), time: row.timestamp });
      continue;
    }
    // When a lead's context fills up, Claude Code writes its summary as a user
    // row. It's the lead's own notes, not something he said (2026-12-10).
    if (row.isCompactSummary) continue;
    if (row.isMeta || !['user', 'assistant'].includes(row.type)) continue;
    const content = row.message?.content;
    if (row.type === 'assistant' && Array.isArray(content)) {
      const step = content.findLast(c => c.type === 'tool_use' || c.type === 'thinking');
      if (step) doing = { what: step.type === 'thinking' ? 'thinking' : describe(step), time: row.timestamp };
    }
    const text = textOf(content);
    if (!text) continue;
    if (row.type === 'assistant') doing = null;
    turns.push({ from: row.type === 'user' ? 'you' : 'them', text, time: row.timestamp });
  }
  return { turns, doing };
}

// One tool call in a few plain words. Bash calls carry the session's own
// description of the command, which reads better than the command.
/** @param {{ name: string, input?: Record<string, any> }} step */
function describe({ name, input = {} }) {
  const file = input.file_path ? basename(input.file_path) : '';
  if (name === 'Bash' || name === 'PowerShell') return input.description || `running ${String(input.command ?? '').split('\n')[0].slice(0, 60)}`;
  if (name === 'Read') return `reading ${file}`;
  if (['Edit', 'Write', 'MultiEdit'].includes(name)) return `editing ${file}`;
  if (['Grep', 'Glob'].includes(name)) return 'searching';
  if (['Agent', 'Task'].includes(name)) return `asked a helper: ${input.description ?? ''}`.trim();
  return `using ${name}`;
}

function textOf(content) {
  if (typeof content === 'string') return content.startsWith('<') ? '' : content;
  if (!Array.isArray(content) || content.some(c => c.type === 'tool_result')) return '';
  return content.filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
}

// Transcripts live in ~/.claude/projects/<folder, made safe>/<session id>.jsonl.
export function transcriptPath(sessionId) {
  if (!sessionId) return null;
  const base = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');
  if (!existsSync(base)) return null;
  for (const dir of readdirSync(base)) {
    const path = join(base, dir, `${sessionId}.jsonl`);
    if (existsSync(path)) return path;
  }
  return null;
}

// When a turn took this message: the time on the transcript's user row for it,
// or null while there's none. A message through the inbox is a meta row with
// Claude Code's own words around it. Only rows from `since` on count, so the
// same words sent twice wait for the second. cmd.exe turns newlines into spaces
// and "%" into "% " on the way in, so whitespace isn't compared.
export function landed(sessionId, message, since) {
  const path = transcriptPath(sessionId);
  if (!path) return null;
  const flat = text => text.replace(/\s+/g, '');
  const want = flat(message);
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.includes('"type":"user"') && !line.includes('"queued_command"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row.timestamp < since) continue;
    // Written to a line while the lead is mid-turn, his words reach that turn as
    // a queued command, not as a user row of their own (Hazel, 2026-12-09).
    if (row.type === 'attachment' && row.attachment?.type === 'queued_command') {
      if (holds(String(row.attachment.prompt ?? ''), want)) return row.timestamp;
      continue;
    }
    if (row.type !== 'user') continue;
    const content = row.message?.content;
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.filter(c => c.type === 'text').map(c => c.text).join('\n') : '';
    const fromInbox = row.isMeta && text.startsWith('Another Claude session sent a message');
    // A fresh start puts a line of its own before the message.
    if (fromInbox ? flat(text).includes(want) : !row.isMeta && holds(text, want)) return row.timestamp;
  }
  return null;
}

// Messages written to a line while the lead is mid-turn can reach the next
// turn joined into one, a line each. So a message counts as taken when whole
// lines of a turn make it up, wherever they sit. On the owner's PC 9 of his
// messages (a "pass", 8 screenshot notes) were marked never delivered that way
// while Hazel answered them (2026-12-09 and 12-10).
function holds(text, want) {
  const flat = t => t.replace(/\s+/g, '');
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    let run = '';
    for (let j = i; j < lines.length && run.length < want.length; j++) {
      run += flat(lines[j]);
      if (run === want) return true;
    }
  }
  return false;
}

export function lastActive(sessionId) {
  const path = transcriptPath(sessionId);
  return path ? statSync(path).mtimeMs : null;
}

// How much context the session's last reply was sent with. Only the tail of the
// transcript is read: a long session's file runs to tens of megabytes.
export function contextSize(file) {
  if (!file || !existsSync(file)) return 0;
  const size = statSync(file).size;
  const want = Math.min(size, 512 * 1024);
  const buf = Buffer.alloc(want);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buf, 0, want, size - want);
  } finally {
    closeSync(fd);
  }
  const lines = buf.toString('utf8').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    let row;
    try {
      row = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    const u = row.type === 'assistant' && row.message?.usage;
    if (u) return (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  }
  return 0;
}
