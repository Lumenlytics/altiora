// The clock is the app: it polls PRs, runs the job limit and sends the wake
// queue. Nothing else in Altiora runs on a timer. So the app writes a heartbeat
// every 30 s to <home>\.altiora\heartbeat.json, and anything that needs the
// clock (a build start) checks it first.
//
//   { pid, started, at, commit }
//
// commit is the Altiora commit the app started on. The app keeps its code in
// memory while hooks and the CLI load fresh on every call, so after a pull the
// two can differ until the app is restarted.

import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { home } from './projects.js';
import { readJson, writeJson } from './files.js';

export const ALTIORA = dirname(dirname(fileURLToPath(import.meta.url)));
export const BEAT_MS = 30000;
// Three missed beats and the clock counts as off.
export const FRESH_MS = 90000;
// A gap longer than this between the last beat and a start means the app was off.
export const GAP_MS = 2 * 60000;

export const heartbeatPath = () => join(home(), '.altiora', 'heartbeat.json');

export function readHeartbeat() {
  try {
    return readJson(heartbeatPath());
  } catch {
    return null;
  }
}

export function beat(started, commit, now = new Date()) {
  writeJson(heartbeatPath(), { pid: process.pid, started, at: now.toISOString(), commit });
}

export function clockOn(now = new Date(), hb = readHeartbeat()) {
  return Boolean(hb && now.getTime() - new Date(hb.at).getTime() < FRESH_MS && alive(hb.pid));
}

export function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err).code === 'EPERM';
  }
}

// Where Altiora's own checkout stands: the branch, the commit, and files changed
// by hand. Live sessions run this folder's hooks and skills, so it should sit on
// main with nothing changed (code work on Altiora happens in a worktree).
export function checkout(folder = ALTIORA) {
  const git = args => spawnSync('git', args, { cwd: folder, encoding: 'utf8', windowsHide: true });
  const head = git(['rev-parse', 'HEAD']);
  if (head.status !== 0) return { commit: null, branch: null, changed: [] };
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  const changed = git(['status', '--porcelain']).stdout.split('\n').filter(Boolean).map(l => l.slice(3));
  return { commit: head.stdout.trim(), branch, changed };
}
