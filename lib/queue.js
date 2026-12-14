// The wake queue: one small file per wake in <home>\.altiora\wake-queue\, moved
// to done\ when it ends. It replaces the list the app kept in memory, so a wake
// survives an app restart, and anything can drop one in (the app, the watcher,
// `altiora wake`) without a shared file or a lock.
//
// A queue file holds the whole message, who it is for, who sent it, why, and
// the PR events it carries. The done\ files are the record of every wake: where
// an instruction came from and how it ended.
//
//   { id, to: { who, folder, role, project }, message, why, from, patient,
//     sigs, job: { mod, thread, while: [statuses] }, created, nextAt,
//     tries, waits, errors, sent, outcome }
//
// job.while: the wake is only still wanted while the build is in one of those
// states. Checked again just before sending, since a wake can wait a long time.
// sent: when claude took the message. The file stays here until the session's
// transcript shows a turn took it, then done\ records `landed` (or
// `unconfirmed` if none did).

import { readdirSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { home } from './projects.js';
import { readJson, writeJson } from './files.js';

export const queueDir = () => join(home(), '.altiora', 'wake-queue');
export const doneDir = () => join(queueDir(), 'done');

export function enqueue({ to, message, why, from = 'watcher', patient = false, sigs = [], job = null }, now = new Date()) {
  const id = `${now.getTime()}-${randomBytes(3).toString('hex')}`;
  const item = { id, to, message, why, from, patient, sigs, job, created: now.toISOString(), nextAt: now.getTime(), tries: 0, waits: 0, errors: 0 };
  writeJson(join(queueDir(), `${id}.json`), item);
  return item;
}

// Oldest first. A file that can't be read is left for the next pass.
export function pending() {
  const dir = queueDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .sort()
    .map(f => {
      try {
        return readJson(join(dir, f));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

export function reschedule(item, patch) {
  Object.assign(item, patch);
  writeJson(join(queueDir(), `${item.id}.json`), item);
}

export function finish(item, outcome, now = new Date()) {
  writeJson(join(doneDir(), `${item.id}.json`), { ...item, ended: now.toISOString(), outcome });
  try {
    unlinkSync(join(queueDir(), `${item.id}.json`));
  } catch {
    // Already moved by an earlier pass that died after writing done\.
  }
}

export function done() {
  const dir = doneDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => readJson(join(dir, f)));
}

// Retry spacing for a wake that errored: 30 s, 1, 2, 4, 8 minutes.
export const backoff = errors => Math.min(30000 * 2 ** Math.max(0, errors - 1), 10 * 60000);

export const ERRORS_BEFORE_MAIL = 5;
// A session working for an hour straight is given up on. One waiting on
// the owner never is: his answer can take all evening.
export const BUSY_MS = 60 * 60000;

// Where the owner's newest message to someone stands, for the Talk pane.
export function delivery(who) {
  const mine = item => item.to.who === who && item.from === 'Owner';
  const item = pending().filter(mine).at(-1) ?? done().filter(mine).at(-1);
  if (!item) return null;
  const at = { text: item.message, time: item.created };
  const outcome = item.outcome ?? {};
  if (outcome.landed) return { ...at, state: 'landed', landed: outcome.landed };
  if (outcome.unconfirmed) return { ...at, state: 'unconfirmed' };
  if (outcome.failed || outcome.gaveUp || outcome.dropped) return { ...at, state: 'failed' };
  // Wakes recorded before landings were checked end with only `woke`.
  if (item.sent || outcome.woke || outcome.started) return { ...at, state: 'sent' };
  if (item.errors) return { ...at, state: 'retrying' };
  if (item.tries || item.waits) return { ...at, state: 'waiting' };
  return { ...at, state: 'queued' };
}
