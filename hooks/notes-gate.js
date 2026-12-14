#!/usr/bin/env node
// The stage 2 gate: a lead or the Manager can't lose what it knows to compaction.
//
// PreCompact: if the notes file is behind (see lib/notes.js), compaction is
// refused until the session updates it. Stop: at the end of a reply that used
// tools, a session whose notes are behind is sent back once to update them, so
// compaction rarely finds them stale. Not while a guided test is running. A
// session ending can't be held up (SessionEnd can't block), which is why the
// Stop check exists.
//
// Stop also keeps a session from growing without end: past the context cap
// (lib/sessions.js) the session is marked fresh, so its next wake starts a new
// one from the notes instead of re-reading the whole conversation on every step.
//
// Every refusal goes to guard.log next to the notes.

import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { roleFor } from '../lib/roles.js';
import { notesState, turnUsedTools } from '../lib/notes.js';
import { liveSession } from '../lib/guided.js';
import { specThreads, interviewOpen } from '../lib/spec.js';
import { contextSize, contextCap, savedSession, markFresh } from '../lib/sessions.js';

const RULE = 'notes-before-compaction';
// An automatic compaction refused this recently is let through the second time,
// so a session that can't act on the refusal isn't left with a full context.
const AUTO_RETRY_MS = 10 * 60 * 1000;

const call = JSON.parse(readFileSync(0, 'utf8'));
const who = roleFor(call.cwd ?? process.cwd());
if (!who) process.exit(0);

const log = join(who.folder, '.altiora', 'guard.log');
const notes = notesState(who.folder, call.transcript_path);
const fix = `Update ${notes.path} now (Open now, Decided by the owner, Parked, Next session, first thing), then carry on.`;

if (call.hook_event_name === 'Stop') {
  capContext();
  if (call.stop_hook_active || !notes.stale) process.exit(0);
  // During a guided test every step adds to the board, and a notes pass after
  // each reply kept the lead busy when the owner's next "done" came in. The test's
  // own record (session.json, RESULTS.md) holds where it is; the gate comes back
  // when the test ends, and compaction is still refused while the notes are behind.
  // The same goes for a spec interview: interview.md holds every answer, and a
  // notes pass every few answers put an extra turn before his next question.
  if (!turnUsedTools(call.transcript_path) || (who.role === 'lead' && (liveSession(who.folder) || specThreads(who.folder).some(t => interviewOpen(who.folder, t))))) process.exit(0);
  write('sent back to update notes');
  process.stdout.write(JSON.stringify({ decision: 'block', reason: `Your notes are behind: ${notes.why}. ${fix}` }));
  process.exit(0);
}

if (call.hook_event_name === 'PreCompact') {
  if (!notes.stale) {
    // Not blocking: stdout becomes instructions for the compaction summary.
    process.stdout.write(`You are ${who.name}. Your durable state is in ${notes.path}; keep a pointer to it and to the open threads in the summary.`);
    process.exit(0);
  }
  if (call.trigger === 'auto' && refusedRecently()) {
    write('auto compaction let through with stale notes after one refusal');
    process.exit(0);
  }
  write('compaction refused');
  process.stderr.write(`Altiora refused compaction: ${who.name}'s notes are behind (${notes.why}).\nRule ${RULE}: before compacting, a lead or the Manager writes what it must keep to its notes file.\n${fix}\n`);
  process.exit(2);
}

function capContext() {
  const size = contextSize(call.transcript_path);
  if (size < contextCap(who.folder)) return;
  const saved = savedSession(who.folder);
  // Only the session Altiora started here; one the owner opened in a terminal is his.
  if (!saved || saved.fresh || saved.sessionId !== call.session_id) return;
  markFresh(who.folder, saved.phase ?? 'routine', `the last one reached ${Math.round(size / 1000)}k tokens of context`);
  write(`context at ${size} tokens, past the cap: the next wake starts a fresh session`);
}

function write(what) {
  const line = {
    time: new Date().toISOString(),
    rule: RULE,
    event: call.hook_event_name,
    trigger: call.trigger ?? null,
    who: who.name,
    session: call.session_id ?? null,
    what,
    why: notes.why,
  };
  appendFileSync(log, JSON.stringify(line) + '\n');
}

function refusedRecently() {
  if (!existsSync(log)) return false;
  const now = Date.now();
  return readFileSync(log, 'utf8').trim().split('\n').some(l => {
    try {
      const row = JSON.parse(l);
      return row.rule === RULE && row.what === 'compaction refused' && row.session === call.session_id && now - Date.parse(row.time) < AUTO_RETRY_MS;
    } catch {
      return false;
    }
  });
}
