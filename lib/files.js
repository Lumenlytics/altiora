// Safe writes for the files more than one program touches: boards, build.json,
// watch.json, session.json, the test session and the wake queue.
//
// writeAtomic writes a temp file next to the real one and renames it over, so a
// reader never sees half a file. readJson retries once on a parse error, for a
// reader that still lands between two writes on a slow disk.
//
// withLock is for read-change-write (an appended board entry needs the last id,
// a counter needs the last count). The lock is <file>.writing, holding the
// holder's process id and the time. A lock older than 10 seconds is taken over,
// since a killed hook or a restart can leave one behind. A write that can't get
// the lock in 5 seconds fails loudly; it never goes ahead unlocked.
// (Not <file>.lock: spec.lock is a real, committed file.)

import { writeFileSync, readFileSync, renameSync, existsSync, mkdirSync, openSync, closeSync, unlinkSync, statSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';

const STALE_MS = 10000;
const WAIT_MS = 5000;

export function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, text);
  // Windows refuses a rename over a file another program has open for a moment.
  for (let tries = 0; ; tries++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (err) {
      if (tries >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) {
        try { unlinkSync(tmp); } catch { /* already gone */ }
        throw err;
      }
      pause(25);
    }
  }
}

export function writeJson(path, value) {
  writeAtomic(path, JSON.stringify(value, null, 2) + '\n');
}

export function readJson(path, fallback = null) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    pause(50);
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, 'utf8'));
  }
}

export function withLock(path, fn) {
  const lock = `${path}.writing`;
  mkdirSync(dirname(path), { recursive: true });
  const until = Date.now() + WAIT_MS;
  while (true) {
    try {
      const fd = openSync(lock, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      closeSync(fd);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (staleLock(lock)) {
        try { unlinkSync(lock); } catch { /* someone else took it over first */ }
        continue;
      }
      if (Date.now() > until) throw new Error(`couldn't write ${path}: ${lock} has been held for over ${WAIT_MS / 1000} s`);
      pause(20);
    }
  }
  try {
    return fn();
  } finally {
    try { unlinkSync(lock); } catch { /* taken over as stale */ }
  }
}

function staleLock(lock) {
  try {
    return Date.now() - statSync(lock).mtimeMs > STALE_MS;
  } catch {
    return true;
  }
}

// A short wait without an event loop: the CLI and hooks are plain scripts.
export function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

