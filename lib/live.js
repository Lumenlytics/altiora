// The live line: while the owner is talking to a lead (Talk, a mail answer, a
// guided test), the app runs that lead itself as `claude -p` with stream-json in
// and out, and writes his words to it as real user turns. Nothing restarts per
// message: on the owner's PC (2026-12-08) first words came 0.4 to 0.7 s after a
// message, against about 3 s for a stop and resume. The stream also carries the
// reply as it's written, which Talk shows word by word.
//
// One process per session, so the background session is stopped first and
// can't be attached to while the line is open. session.json records the line's
// pid; wake() sees it and leaves the session to the app. After an hour with
// nothing said the line closes, and the next wake resumes the background
// session as before. News for a lead on a line goes through its inbox, which a
// -p session binds like any other, so it never arrives as the owner's words.
//
// Lives in the app's main thread: the children have to outlive any one request.

import { claude, spawnClaude, listSessions, sessionState, savedSession, saveSession, modelArgs, stageArgs } from './sessions.js';

export const IDLE_MS = 60 * 60000;

// -p doesn't read the folder's defaultMode: without this the lead ran in
// "default" mode, where every edit asks and -p refuses (seen on the owner's PC).
// Leads are made with defaultMode auto (altiora project new).
const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'auto'];

const lines = new Map();
const key = folder => String(folder).toLowerCase();

export const lineFor = folder => lines.get(key(folder)) ?? null;

// Opens a line, stopping the background session first. Null when there's no
// session to resume yet (a first wake starts one the usual way); busy when the
// session is mid-turn or held on a prompt, since stopping it would cut that off.
// onInit gets the session's start message: its MCP servers and their status.
// Logged, because a connector missing on a line (the Manager's artifacts, 2026-12-10)
// showed nowhere else.
/**
 * @param {(line: any, code: number | null) => void} [onEnd]
 * @param {(line: any, init: any) => void} [onInit]
 */
export function openLine(folder, who, onEnd = () => {}, onInit = () => {}) {
  const saved = savedSession(folder);
  // Marked fresh: the usual wake starts the new session, and the next message opens a line on it.
  if (!saved?.sessionId || saved.fresh) return null;
  const now = sessionState(folder, listSessions());
  if (now.state === 'working' || (now.state === 'waiting on you' && !now.answerable)) return { busy: who, state: now.state };
  if (now.row?.pid) {
    const stop = claude(['stop', now.row.id], folder);
    if (stop.code !== 0) throw new Error(`couldn't stop ${who} to open a line: ${(stop.err || stop.out).trim()}`);
  }
  const child = spawnClaude([...ARGS, ...stageArgs(folder, saved), '--resume', saved.sessionId, ...modelArgs(saved)], folder);
  const line = { folder, who, child, working: false, since: 0, partial: '', lastUsed: Date.now(), errors: '', onInit, mcp: null };
  lines.set(key(folder), line);
  saveSession(folder, { ...saved, line: { pid: child.pid, since: new Date().toISOString() } });

  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buf += chunk;
    let at;
    while ((at = buf.indexOf('\n')) >= 0) {
      read(line, buf.slice(0, at));
      buf = buf.slice(at + 1);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', text => { line.errors = (line.errors + text).slice(-2000); });
  child.on('exit', code => {
    lines.delete(key(folder));
    const now = savedSession(folder);
    if (now?.line?.pid === child.pid) {
      delete now.line;
      saveSession(folder, now);
    }
    onEnd(line, code);
  });
  return { line };
}

function read(line, text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (msg.type === 'system' && msg.subtype === 'init' && !line.mcp) {
    line.mcp = msg.mcp_servers ?? [];
    try {
      line.onInit(line, msg);
    } catch {
      // A log line is never worth stopping the line for.
    }
  }
  // News from the inbox starts a turn too, with nothing written by say().
  if ((msg.type === 'stream_event' || msg.type === 'assistant') && !line.working) {
    line.working = true;
    line.since = Date.now();
  }
  if (msg.type === 'stream_event') {
    const e = msg.event;
    if (e?.type === 'message_start') line.partial = '';
    if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') line.partial += e.delta.text;
  }
  // A whole message is in the transcript by now, which Talk reads anyway.
  if (msg.type === 'assistant') line.partial = '';
  if (msg.type === 'result') {
    line.working = false;
    line.lastUsed = Date.now();
  }
}

// His words, as a user turn. Written while the lead is working, it waits in the
// line's input and is taken when the turn ends.
export function say(line, text) {
  line.child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n');
  if (!line.working) line.since = Date.now();
  line.working = true;
  line.lastUsed = Date.now();
}

// His Stop in Talk, the same as Esc in a terminal: the turn ends at once and
// the line stays open. Checked on the owner's PC (2026-12-09): a 40 s sleep
// stopped within 0.1 s, and the next message was answered 0.4 s after it.
export function interrupt(line) {
  line.child.stdin.write(JSON.stringify({ type: 'control_request', request_id: `stop-${Date.now()}`, request: { subtype: 'interrupt' } }) + '\n');
}

// Ending its input lets the session finish what it's doing and exit.
export function closeIdle(now = Date.now()) {
  for (const line of lines.values()) {
    if (!line.working && now - line.lastUsed >= IDLE_MS) line.child.stdin.end();
  }
}

export function closeAll() {
  for (const line of lines.values()) line.child.stdin.end();
}
