// Trials: one run of a lead on an SOP, timed and costed, so the owner can pick the
// SOP that ships mods fastest on numbers. Kept one JSON line each in the
// Manager's home, <home>\.altiora\trials.jsonl; a trial is never rewritten, its
// end is a second line with the same id.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { home } from './projects.js';

export const trialsPath = () => join(home(), '.altiora', 'trials.jsonl');

function lines() {
  const path = trialsPath();
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap(l => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
}

function add(row) {
  const path = trialsPath();
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(row) + '\n');
}

// Starts and ends merged, newest start first.
export function trials() {
  const byId = new Map();
  for (const row of lines()) {
    if (row.kind === 'start') byId.set(row.id, { ...row });
    else if (row.kind === 'end' && byId.has(row.id)) Object.assign(byId.get(row.id), { end: row });
  }
  return [...byId.values()].sort((a, b) => b.at.localeCompare(a.at));
}

export const openTrial = who => trials().find(t => t.who === who && !t.end) ?? null;

export function startTrial({ who, label, project = null, sop = null, model = null, usage = null, now = new Date() }) {
  if (openTrial(who)) throw new Error(`${who} already has a trial running. End it with /trial end pass or /trial end fail first`);
  const row = { kind: 'start', id: `${now.getTime().toString(36)}-${who.toLowerCase().replace(/[^a-z0-9]+/g, '')}`, at: now.toISOString(), who, label, project, sop, model, usage: usage?.percent ?? null, resetsAt: usage?.resetsAt ?? null };
  add(row);
  return row;
}

// usage is the 5-hour window reading now. Spent is only known while the window
// hasn't reset since the start; after a reset it's left blank, not guessed.
export function endTrial({ who, result, note = '', tries = null, steps = null, usage = null, now = new Date() }) {
  const t = openTrial(who);
  if (!t) throw new Error(`${who} has no trial running. Start one with /trial start <label>`);
  const sameWindow = usage?.percent != null && t.usage != null && usage.resetsAt === t.resetsAt;
  const row = {
    kind: 'end',
    id: t.id,
    at: now.toISOString(),
    result,
    note,
    minutes: Math.round((now.getTime() - Date.parse(t.at)) / 60000),
    spent: sameWindow ? Math.max(0, Math.round(usage.percent - t.usage)) : null,
    windowReset: usage?.resetsAt != null && t.resetsAt != null && usage.resetsAt !== t.resetsAt,
    tries,
    steps,
  };
  add(row);
  return { ...t, end: row };
}
