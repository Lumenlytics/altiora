// One build job per mod at a time, kept in <mod>\.altiora\build.json (never in
// the repo). The job is the crew's scorecard: the four checks a zip waits on,
// the PR, the tries per problem, and the clock it runs against.
//
//   status: running, ready (zip made, waiting on his in-game test), unverified,
//   stuck, limit (stopped at the job limit, waiting on him), left (he said leave it)

import { join, resolve, sep } from 'node:path';
import { readJson, writeJson, withLock } from './files.js';
import { settings, home } from './projects.js';

export const CHECKS = [
  { id: 'build', label: 'Build' },
  { id: 'lint', label: 'Lint' },
  { id: 'tests', label: 'Offline tests' },
  { id: 'review', label: 'Review' },
];

// the owner 2026-12-06: two Fixer tries per problem, then the Builder once on
// Fable for the failing step only, then his mailbox.
export const FIXER_TRIES = 2;

export function jobPath(mod) {
  return join(mod, '.altiora', 'build.json');
}

export function readJob(mod) {
  return readJson(jobPath(mod));
}

export function saveJob(mod, job) {
  writeJson(jobPath(mod), job);
}

// Read, change and save under the job's lock, for writers that run beside the
// lead's CLI: the watcher, the app and the guard. change() returns the new job,
// or nothing to leave the file as it was.
export function updateJob(mod, change) {
  return withLock(jobPath(mod), () => {
    const job = readJob(mod);
    if (!job) return null;
    const next = change(job);
    if (next) saveJob(mod, next);
    return next ?? job;
  });
}

// A user setting in settings.json "jobs". Stock: 90 minutes or 10% of the
// 5-hour usage window, whichever comes first.
export function limits() {
  let jobs = {};
  try {
    jobs = settings().jobs ?? {};
  } catch {
    // No settings file in a test folder: the stock limits apply.
  }
  return { minutes: jobs.minutes ?? 90, percent: jobs.percent ?? 10 };
}

// Written by the status line script every time a session redraws it
// (hooks/usage-line.js). Missing until a lead session has run with it.
export function usage() {
  return readJson(join(home(), '.altiora', 'usage.json'));
}

export function staging() {
  if (process.env.ALTIORA_STAGING) return process.env.ALTIORA_STAGING;
  try {
    return settings().staging ?? 'C:/Dev/Enshrouded/_staging';
  } catch {
    return 'C:/Dev/Enshrouded/_staging';
  }
}

export function inStaging(file) {
  const root = resolve(staging()).toLowerCase() + sep;
  return resolve(file).toLowerCase().startsWith(root);
}

export function newJob(thread, now = new Date()) {
  const { minutes, percent } = limits();
  return {
    thread,
    status: 'running',
    started: now.toISOString(),
    branch: `build/${thread}`,
    pr: null,
    limit: { minutes, percent, extra: 0, startUsage: usage()?.percent ?? null, startResets: usage()?.resetsAt ?? null, mailed: false },
    checks: {},
    tries: {},
    refusals: 0,
  };
}

// where: the commit the check ran on, and whether the folder had changes on
// top of it. `altiora build merge` merges only when every check passed on the
// PR's current head with nothing uncommitted.
export function recordCheck(job, id, ok, detail, where = {}) {
  if (!CHECKS.some(c => c.id === id)) throw new Error(`check must be one of: ${CHECKS.map(c => c.id).join(', ')}`);
  job.checks[id] = { ok, detail, at: new Date().toISOString(), ...where };
}

// The checks that don't count for this commit: not passed, run on another
// commit, or run with uncommitted changes in the folder.
export function checksFor(job, commit) {
  return CHECKS.map(c => {
    const r = job.checks[c.id];
    const why = !r ? 'not run' : !r.ok ? `failed: ${r.detail}` : !r.commit ? 'passed, but on no recorded commit' : r.commit !== commit ? `passed on ${r.commit.slice(0, 7)}, but the PR is at ${commit.slice(0, 7)}` : r.dirty ? `passed on ${commit.slice(0, 7)} with uncommitted changes in the folder` : null;
    return { id: c.id, label: c.label, why };
  }).filter(c => c.why);
}

export function allPass(job) {
  return CHECKS.every(c => job.checks[c.id]?.ok);
}

// Who takes the next try at a problem. A problem is one red check, one review
// comment or one conflict, named by the watcher's signature or the lead's own id.
export function nextTry(job, problem, what = '') {
  const t = job.tries[problem] ??= { fixer: 0, fable: false, what };
  if (t.fixer < FIXER_TRIES) {
    t.fixer++;
    return { who: 'fixer', n: t.fixer };
  }
  if (!t.fable) {
    t.fable = true;
    return { who: 'fable' };
  }
  return { who: 'mailbox', tries: t };
}

export function minutesRun(job, now = new Date()) {
  return Math.round((now.getTime() - new Date(job.started).getTime()) / 60000);
}

// Over the limit when either side is spent. Once the 5-hour window rolls over
// the two readings can't be compared, so only time counts after that.
// A usage reading older than this is not counted: nothing has redrawn a status
// line since, and two-hour-old numbers would stop a build on stale news.
export const USAGE_FRESH_MS = 10 * 60000;

export function overLimit(job, now = new Date(), reading = usage()) {
  const { minutes, percent, extra, startUsage, startResets } = job.limit;
  if (minutesRun(job, now) >= minutes + extra) return `ran ${minutesRun(job, now)} minutes of ${minutes + extra}`;
  if (startUsage == null || reading?.percent == null) return null;
  if (reading.at && now.getTime() - new Date(reading.at).getTime() > USAGE_FRESH_MS) return null;
  if (reading.resetsAt !== startResets || reading.percent < startUsage) return null;
  const used = reading.percent - startUsage;
  return used >= percent ? `used ${used}% of the 5-hour window (limit ${percent}%)` : null;
}

export function stats(job, now = new Date()) {
  const fixer = Object.values(job.tries).reduce((n, t) => n + t.fixer, 0);
  const fable = Object.values(job.tries).filter(t => t.fable).length;
  const spent = job.limit.startUsage != null && usage()?.percent != null ? `${Math.max(0, usage().percent - job.limit.startUsage)}% of the 5-hour window` : 'usage not read';
  return `Time ${minutesRun(job, now)} min, ${spent}, Fixer tries ${fixer}${fable ? `, Fable tries ${fable}` : ''}, guard refusals ${job.refusals}.`;
}
