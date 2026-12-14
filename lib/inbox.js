// A live session's inbox: Claude Code's cross-session messaging pipe. A message
// written there joins the running session's queue (between tool calls if it's
// working, a new turn if it's idle), so a wake no longer has to stop the
// session and resume it, which cost a process start, a reload of the whole
// transcript and the start-of-session context again on every message.
//
// Only the session's own hooks see the pipe's path and token
// (CLAUDE_CODE_MESSAGING_SOCKET and _TOKEN), so the SessionStart hook records
// them in <home>\.altiora\inbox\<session id>.json. That folder is outside every
// mod's repo, since the token is a credential. Each new process (a resume, a
// respawn) gets a new pipe and the hook writes the file again.
//
// The wire format is the one Claude Code's own --debug help prints: an auth line,
// then one JSON line per message, each sent whole.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { home } from './projects.js';
import { readJson, writeJson } from './files.js';

export const inboxFile = sessionId => join(home(), '.altiora', 'inbox', `${sessionId}.json`);

export function recordInbox(sessionId, env = process.env) {
  if (!sessionId || !env.CLAUDE_CODE_MESSAGING_SOCKET || !env.CLAUDE_CODE_MESSAGING_TOKEN) return false;
  writeJson(inboxFile(sessionId), { socket: env.CLAUDE_CODE_MESSAGING_SOCKET, token: env.CLAUDE_CODE_MESSAGING_TOKEN, at: new Date().toISOString() });
  return true;
}

export function readInbox(sessionId) {
  return sessionId && existsSync(inboxFile(sessionId)) ? readJson(inboxFile(sessionId)) : null;
}

const SENDER = fileURLToPath(new URL('./inbox-send.js', import.meta.url));

// True once the pipe took the whole message. False when there's no pipe (the
// process it belonged to has ended) or it refused, and the caller falls back to
// a resume. Runs as its own small process so wake() stays synchronous.
export function deliver(sessionId, message) {
  const inbox = readInbox(sessionId);
  if (!inbox) return false;
  const lines = JSON.stringify({ type: 'auth', token: inbox.token }) + '\n' +
    JSON.stringify({ type: 'user', message: { role: 'user', content: message } }) + '\n';
  const r = spawnSync(process.execPath, [SENDER, inbox.socket], { input: lines, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  return r.status === 0;
}
