// The watcher: the part of the app that keeps an eye out so the Manager doesn't
// have to stay awake. It isn't Claude and costs nothing on the plan. When
// something comes in for a mod it wakes that mod's lead; when it comes in with no
// clear owner it wakes the Manager, who routes it.
//
// Events: the owner answers a mail in the app, the owner writes to someone in the
// Talk pane, and (stage 4) a build's pull request changes or its job runs out of
// time. The PR side polls GitHub every 30 s for each mod with a running build.
//
// Every wake goes through the queue on disk (lib/queue.js), which this file
// sends one at a time. Each try is one line in <home>\.altiora\watcher.log.

import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { home, findProject, modFolder, loadAll, findStaff, staffBoard } from '../lib/projects.js';
import { appendEntry } from '../lib/write.js';
import { readJob, updateJob, overLimit, stats } from '../lib/build.js';
import { parsePr, readPr, prEvents, readWatch, markSeen } from '../lib/prwatch.js';
import { readSpec, isTestPath } from '../lib/spec.js';
import { enqueue, pending, reschedule, finish, backoff, ERRORS_BEFORE_MAIL, BUSY_MS } from '../lib/queue.js';
import { savedSession, landed } from '../lib/sessions.js';
import { lineFor, openLine, say, closeIdle } from '../lib/live.js';
import { weeklyTick } from '../lib/weekly.js';

let draining = false;

export function target(who) {
  const own = findStaff(who || 'manager');
  if (own) return { who: own.who, folder: own.folder, role: own.role };
  const board = findProject(who);
  return board ? { who: board.lead, folder: modFolder(board), role: 'lead', project: board.project, name: board.name } : null;
}

export function mailAnswered(board, mailEntry, answer) {
  send(target(board.project), `The owner answered your mail ${mailEntry.id} ("${mailEntry.question}") in the app: ${answer}`, `reply to ${mailEntry.id}`, { from: 'Owner' });
}

// Messages the app writes for him (screenshots, attachments, overrides) go once.
// A bug that repeats one woke the lead every 2 s and burned his plan, so the
// same text to the same lead within 10 minutes is dropped. What he types
// himself always goes.
const REPEAT_MS = 10 * 60 * 1000;
const lastSent = new Map();

// Logged on arrival, before the wake, so a message that never got through still
// shows it reached the app.
export function talk(who, text, { once = false } = {}) {
  const to = target(who) ?? target(null);
  const now = Date.now();
  if (once) {
    const key = `${to.who}
${text}`;
    if (now - (lastSent.get(key) ?? 0) < REPEAT_MS) {
      log({ time: new Date(now).toISOString(), to: to.who, why: 'Talk pane', dropped: 'same message within 10 minutes', text: text.slice(0, 80) });
      return to;
    }
    lastSent.set(key, now);
  }
  log({ time: new Date(now).toISOString(), to: to.who, why: 'Talk pane', received: text.slice(0, 80) });
  send(to, text, 'Talk pane', { from: 'Owner' });
  return to;
}

function send(to, message, why, opts = {}) {
  const item = enqueue({ to, message, why, ...opts });
  if (!draining) setImmediate(() => drainQueue().catch(err => logError('queue', err)));
  return item;
}

function wakeOffThread(to, message, patient, inbox) {
  return new Promise(done => {
    const worker = new Worker(new URL('./wake-worker.js', import.meta.url), { workerData: { folder: to.folder, who: to.who, message, patient, inbox } });
    worker.once('message', done);
    worker.once('error', err => done({ error: err instanceof Error ? err.message : String(err) }));
  });
}

// the owner's own words go on a live line (lib/live.js), opened by his first
// message, so they arrive as his and with no restart. Null leaves the item to
// the usual wake: news (which wake() sends to a line's inbox), a session not
// started yet, or a line that couldn't open. Opening one stops the background
// session here on the main thread, about 2 s, once per line.
function toLine(item) {
  if (item.from !== 'Owner') return null;
  // The Manager stays a background session: on the owner's PC the claude-artifacts
  // server loads only there, never on a -p line, resumed or fresh (tested with
  // Claude Code 2.1.341, 2026-12-10), and Bossbot 9000 publishes artifacts. His words
  // reach it by a resume instead, a few seconds slower.
  if (item.to.role === 'manager') return null;
  let line = lineFor(item.to.folder);
  // A session marked fresh is ended, not talked to: close its line once the turn
  // is over and let the usual wake start the new one.
  if (savedSession(item.to.folder)?.fresh) {
    if (!line) return null;
    if (!line.working) line.child.stdin.end();
    return { busy: item.to.who, state: 'closing its line for a fresh start' };
  }
  if (!line) {
    let opened;
    try {
      opened = openLine(item.to.folder, item.to.who, lineEnded, lineReady);
    } catch (err) {
      return { error: err.message };
    }
    if (!opened || opened.busy) return opened;
    line = opened.line;
    log({ time: new Date().toISOString(), to: item.to.who, line: 'opened', pid: line.child.pid });
  }
  say(line, item.message);
  return { woke: item.to.who, via: 'line' };
}

function lineReady(line, init) {
  log({ time: new Date().toISOString(), to: line.who, line: 'tools', model: init.model ?? '', mcp: (init.mcp_servers ?? []).map(s => `${s.name}: ${s.status}`) });
}

function lineEnded(line, code) {
  log({ time: new Date().toISOString(), to: line.who, line: 'closed', code, ...(code ? { error: line.errors.trim().split('\n').at(-1) } : {}) });
}

// One pass over the queue, oldest first, one wake at a time. A wake that has to
// wait holds back the later ones for the same session, so they land in order.
// A sent wake stays in the queue until a turn in the session's transcript has
// taken it: on the owner's PC (2026-12-08) "woke" was all the record said, and
// nothing showed whether the message ever became a turn.
// A stand-in wake (the tests) gets a stand-in for the live line too, or none.
export async function drainQueue(now = new Date(), wakeFn = wakeOffThread, landedFn = landed, lineFn = wakeFn === wakeOffThread ? toLine : () => null) {
  if (draining) return;
  draining = true;
  try {
    const held = new Set();
    for (const item of pending()) {
      const key = String(item.to.folder).toLowerCase();
      if (held.has(key)) continue;
      if (item.sent) {
        // On a line his words are in its input already, so the next can follow.
        if (!confirm(item, now, landedFn) && item.outcome?.via !== 'line') held.add(key);
        continue;
      }
      if (item.nextAt > now.getTime()) {
        held.add(key);
        continue;
      }
      const stale = noLongerNeeded(item);
      if (stale) {
        finish(item, { dropped: stale });
        log({ time: now.toISOString(), to: item.to.who, why: item.why, dropped: stale });
        continue;
      }
      const outcome = lineFn(item) ?? await wakeFn(item.to, item.message, item.patient, item.from !== 'Owner');
      handle(item, outcome, now);
      held.add(key);
    }
  } finally {
    draining = false;
  }
}

// A resumed session writes the message to its transcript within a few seconds.
export const LAND_MS = 90000;

// True once the wake has ended, landed or given up on.
function confirm(item, now, landedFn) {
  const sessionId = savedSession(item.to.folder)?.sessionId;
  const at = sessionId ? landedFn(sessionId, item.message, item.sent) : null;
  if (at) {
    finish(item, { ...item.outcome, landed: at }, now);
    log({ time: now.toISOString(), to: item.to.who, why: item.why, from: item.from, landed: at });
    return true;
  }
  // His own words wait in Talk, where he sees they're waiting and can stop the
  // lead's turn, for as long as anything waits on a busy lead. Live chat never
  // turns into mail.
  const wait = item.from === 'Owner' ? BUSY_MS : LAND_MS;
  if (now.getTime() - Date.parse(item.sent) < wait) return false;
  finish(item, { ...item.outcome, unconfirmed: true }, now);
  log({ time: now.toISOString(), to: item.to.who, why: item.why, from: item.from, unconfirmed: true });
  if (item.from !== 'Owner') couldNotReach(item, `${item.to.who} was woken at ${item.sent}, but no turn took the message within ${wait / 1000} s`);
  return true;
}

// Checked just before sending: a PR wake queued while the build ran is not
// wanted once the build is stuck, left, at its limit or finished.
function noLongerNeeded(item) {
  if (!item.job) return null;
  const job = readJob(item.job.mod);
  if (!job || job.thread !== item.job.thread) return `the build of ${item.job.thread} is gone`;
  if (item.job.while && !item.job.while.includes(job.status)) return `the build of ${item.job.thread} is ${job.status} now`;
  return null;
}

// A session with no inbox can't take a message mid-turn. The owner's own words
// are tried again every 5 s, so they go in the moment it's free; news from a PR
// can wait 30.
const retryIn = item => item.from === 'Owner' ? 5000 : 30000;

function handle(item, outcome, now) {
  const line = { time: now.toISOString(), to: item.to.who, why: item.why, from: item.from, ...outcome };
  if (outcome.woke || outcome.started) {
    reschedule(item, { sent: now.toISOString(), outcome });
    log(line);
    return;
  }
  if (outcome.busy) {
    // Waiting on the owner: no limit, his answer can take all evening.
    if (outcome.state === 'waiting on you') {
      reschedule(item, { waits: item.waits + 1, nextAt: now.getTime() + 30000 });
      log(line);
      return;
    }
    if (now.getTime() - Date.parse(item.created) >= BUSY_MS) {
      finish(item, { ...outcome, gaveUp: true }, now);
      log({ ...line, gaveUp: true });
      couldNotReach(item, `${item.to.who} was working the whole hour it was tried`);
      return;
    }
    reschedule(item, { tries: item.tries + 1, nextAt: now.getTime() + retryIn(item) });
    log(line);
    return;
  }
  // An error (claude stop worked and the resume didn't, a timeout, claude agents
  // hiccuped) is retried like a busy, spaced out, and comes to the owner after five.
  const errors = item.errors + 1;
  if (errors >= ERRORS_BEFORE_MAIL) {
    finish(item, { ...outcome, failed: true }, now);
    log({ ...line, failed: true });
    couldNotReach(item, `the wake failed ${errors} times in a row; last error: ${outcome.error ?? 'unknown'}`);
    return;
  }
  reschedule(item, { errors, nextAt: now.getTime() + backoff(errors), lastError: outcome.error ?? '' });
  log(line);
}

// The message never reached its session. The owner hears about it, with the text,
// so nothing is lost. A Manager wake goes on the Manager's board, or to the log
// only where that board hasn't been made yet.
function couldNotReach(item, why) {
  const board = item.to.project ? findProject(item.to.project) : item.to.role ? staffBoard(item.to.role) : null;
  if (!board) {
    log({ time: new Date().toISOString(), to: item.to.who, why: item.why, undelivered: why });
    return;
  }
  appendEntry(board.path, {
    author: 'watcher', kind: 'mail',
    fields: {
      ...(item.job?.thread ? { thread: item.job.thread } : {}),
      urgency: 'normal',
      question: `Couldn't reach ${item.to.who}. Look in?`,
      proposed: 'I\'ll look',
      option: ['I\'ll look'],
      'why-now': `A message for ${item.to.who} (${item.why}) didn't get through: ${why}.`,
      'why-you': 'The app can\'t deliver it on its own any more.',
    },
    body: `The message, as it was queued ${item.created}:\n\n${item.message}`,
  });
}

// the owner's pick (watcher plan, 2026-12-07): every 30 s. onTick runs first on
// each round (the app writes its heartbeat there).
export function startPolling(every = 30000, onTick = () => {}, { prs = true } = {}) {
  const round = () => {
    try {
      onTick();
    } catch (err) {
      logError('heartbeat', err);
    }
    if (prs) tick().catch(err => logError('poll', err));
    try {
      weekly();
    } catch (err) {
      logError('weekly', err);
    }
    drainQueue().catch(err => logError('queue', err));
    closeIdle();
  };
  const timer = setInterval(round, every);
  timer.unref();
  // The queue is checked more often than GitHub: a wake to a session that just
  // went idle shouldn't wait out a whole PR round.
  const queueTimer = setInterval(() => drainQueue().catch(err => logError('queue', err)), Math.min(every, 5000));
  queueTimer.unref();
  return timer;
}

// The weekly review: settings.json "weekly" says when (lib/weekly.js). The
// wake goes through the queue like any other, from "timer", so it reaches the
// Manager's inbox or resumes it, and never arrives as the owner's words.
export function weekly(now = new Date()) {
  return weeklyTick(message => {
    const to = target(null);
    log({ time: now.toISOString(), to: to.who, why: 'weekly review', queued: true });
    send(to, message, 'weekly review', { from: 'timer' });
  }, now);
}

// One mod's trouble never stops the round for the others.
export async function tick(now = new Date()) {
  for (const board of loadAll()) {
    try {
      watchMod(board, now);
    } catch (err) {
      logError(`watch ${board.name}`, err);
    }
  }
}

function watchMod(board, now) {
  const mod = modFolder(board);
  const job = readJob(mod);
  if (!job) return;
  if (job.status === 'running') checkLimit(board, mod, job, now);
  if (!job.pr || job.prDone) return;
  const id = parsePr(job.pr);
  let pr;
  try {
    pr = readPr(id);
  } catch (err) {
    log({ time: now.toISOString(), why: `PR ${job.pr}`, error: err.message });
    return;
  }
  const seen = new Set(readWatch(mod).seen);
  const spec = readSpec(mod, job.thread);
  const fresh = prEvents(pr, { isTest: f => isTestPath(mod, spec, join(mod, f)) }).filter(e => !seen.has(e.sig));
  if (!fresh.length) return;
  // Handed over to the queue on disk, then marked seen: a wake that has to wait
  // keeps trying there, and the next round doesn't write the same note again.
  deliver(board, mod, readJob(mod), pr, fresh);
  markSeen(mod, fresh.map(e => e.sig));
}

function deliver(board, mod, job, pr, events) {
  const lead = target(board.project);
  const record = body => appendEntry(board.path, { author: 'watcher', kind: 'note', fields: { thread: job.thread, pr: pr.url }, body });
  const end = events.find(e => ['merged', 'closed'].includes(e.kind));
  if (end) {
    updateJob(mod, j => ({ ...j, merged: end.kind === 'merged', prDone: true }));
    record(end.text);
    const next = end.kind === 'merged'
      ? 'Run `altiora build finish`. It checks out main, runs build, lint and the offline tests there, and makes the zip itself.'
      : 'Find out why before anything else happens on this build, and tell the owner.';
    send(lead, `The watcher: ${end.text} ${next}`, `PR #${pr.number} ${end.kind}`, { patient: true, sigs: events.map(e => e.sig), job: { mod, thread: job.thread, while: ['running'] } });
    return;
  }

  const testEdit = events.find(e => e.kind === 'test-edit');
  if (testEdit) {
    appendEntry(board.path, {
      author: 'watcher', kind: 'mail',
      fields: {
        thread: job.thread, urgency: 'high', pr: pr.url,
        question: `A build changed test files on ${job.thread}. Put them back?`,
        proposed: 'Put the tests back',
        option: ['Put the tests back', 'Let me look first'],
        'why-now': 'The PR can\'t be merged while it changes the tests it is judged by.',
        'why-you': 'Only you or the Spec interviewer change tests. A build that does it is grading its own homework.',
        proof: [`The pull request | ${pr.url}`],
      },
      body: testEdit.text,
    });
  }

  const lines = events.map(e => `- ${e.text}${e.problem ? ` (problem id: ${e.problem})` : ''}`);
  record(`PR #${pr.number}, commit ${pr.head.slice(0, 7)}:\n${lines.join('\n')}`);
  const problems = events.filter(e => e.problem);
  const asks = [];
  if (testEdit) asks.push('Test files changed: don\'t merge. The owner has a mail about it; wait for his answer.');
  if (problems.length) asks.push('For each problem, run `altiora build try --problem <problem id>` and hand it to whoever that names. The Fixer starts fresh with the problem text and the failing test.');
  if (events.some(e => e.kind === 'ready')) asks.push('If the Reviewer passed it, record that (`altiora build check review pass`) and merge with `altiora build merge`. It merges only when build, lint, tests and review all passed on this commit.');
  send(lead, `The watcher, PR #${pr.number} on ${job.thread}:\n${lines.join('\n')}\n\n${asks.join('\n')}`, `PR #${pr.number}`, { patient: true, sigs: events.map(e => e.sig), job: { mod, thread: job.thread, while: ['running'] } });
}

function checkLimit(board, mod, job, now) {
  const why = overLimit(job, now);
  if (!why || job.limit.mailed) return;
  updateJob(mod, j => ({ ...j, status: 'limit', limit: { ...j.limit, mailed: true } }));
  appendEntry(board.path, {
    author: 'watcher', kind: 'mail',
    fields: {
      thread: job.thread, 'job-limit': job.thread, urgency: 'normal',
      question: `Hit the job limit on ${job.thread}. Give it more time?`,
      proposed: 'Give it 45 more minutes',
      option: ['Give it 45 more minutes', 'Leave it'],
      'why-now': 'The crew has stopped and is waiting.',
      'why-you': 'The job limit is your setting; only you go past it.',
      ...(job.pr ? { proof: [`The pull request so far | ${job.pr}`] } : {}),
    },
    body: `The build ${why}. ${stats(job, now)}`,
  });
  send(target(board.project), `The watcher: the build of ${job.thread} hit the job limit (${why}). Stop the crew at a clean point: commit and push what you have, no new tries, update your notes. The owner has a mail asking whether to give it 45 more minutes.`, 'job limit', { patient: true, job: { mod, thread: job.thread, while: ['limit'] } });
}

export function log(line) {
  const dir = join(home(), '.altiora');
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'watcher.log'), JSON.stringify(line) + '\n');
}

export function logError(where, err) {
  try {
    log({ time: new Date().toISOString(), why: where, error: err instanceof Error ? err.message : String(err) });
  } catch {
    console.error(`${where}: ${err instanceof Error ? err.message : err}`);
  }
}

// After a gap in the heartbeat (a restart, a sleep, the app closed): each running
// build gets a note with the two times. Only a build with no PR yet wakes its
// lead, since the crew was mid-build. One with a PR is picked up by the next poll.
export function afterGap(lastBeat, now = new Date()) {
  for (const board of loadAll()) {
    try {
      const mod = modFolder(board);
      const job = readJob(mod);
      if (!job || job.status !== 'running') continue;
      appendEntry(board.path, { author: 'watcher', kind: 'note', fields: { thread: job.thread, interrupted: 'yes' }, body: `The app was off from ${lastBeat} to ${now.toISOString()}. Nothing watched this build or its job limit in that time.` });
      if (!job.pr) {
        send(target(board.project), `The watcher: the app was off from ${lastBeat} to ${now.toISOString()}, while the build of ${job.thread} was running with no PR yet. Check where the crew got to (\`altiora build status\`, the branch, your notes) and carry on or tell the owner.`, 'app restart', { job: { mod, thread: job.thread, while: ['running'] } });
      }
    } catch (err) {
      logError(`after restart ${board.name}`, err);
    }
  }
}
