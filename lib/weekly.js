// The weekly wake: once a week, at the day and time in settings.json "weekly",
// the app wakes the Manager to write the owner's weekly review. The app is
// Altiora's only clock (lib/clock.js), so this runs on its rounds; no Windows
// scheduled task is needed.
//
//   "weekly": { "day": "Monday", "time": "09:00", "message": "..." }
//
// No "weekly" (or "day": "off") and nothing ever fires. The last slot that fired
// is kept in <home>\.altiora\weekly.json, so a restart doesn't fire it again. If
// the app was off at the slot, it fires on the next round, once, as long as that
// is within a day of the slot; later than that it waits for next week.

import { join } from 'node:path';
import { home, settings } from './projects.js';
import { readJson, writeJson } from './files.js';

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const LATE_MS = 24 * 60 * 60000;

export const DEFAULT_MESSAGE = 'The weekly review is due. Write it and mail it to the owner from your board (the manager skill, "Mailing the owner"): what shipped, what is next, and what slipped with the new date. With nothing changed, say "nothing new". News only, so --proposed "Nothing needed"; a slip that moves a public date gets its own mail with buttons.';

export const weeklyPath = () => join(home(), '.altiora', 'weekly.json');

// { day: 0-6, hour, minute, message } or null when it is off or unreadable.
export function weeklySetting(raw = settings().weekly) {
  if (!raw || typeof raw !== 'object') return null;
  const day = DAYS.indexOf(String(raw.day ?? '').trim().toLowerCase());
  const time = String(raw.time ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (day < 0 || !time) return null;
  const hour = Number(time[1]);
  const minute = Number(time[2]);
  if (hour > 23 || minute > 59) return null;
  return { day, hour, minute, message: String(raw.message ?? '').trim() || DEFAULT_MESSAGE };
}

// The latest slot at or before `now`, in this PC's local time.
export function lastSlot(now, { day, hour, minute }) {
  const slot = new Date(now);
  slot.setHours(hour, minute, 0, 0);
  slot.setDate(slot.getDate() - ((slot.getDay() - day + 7) % 7));
  if (slot > now) slot.setDate(slot.getDate() - 7);
  return slot;
}

export function readWeekly() {
  try {
    return readJson(weeklyPath());
  } catch {
    return null;
  }
}

// Called on every app round. `fire(message)` queues the wake; it runs at most
// once per slot. Returns the slot it fired for, or null.
export function weeklyTick(fire, now = new Date(), cfg = weeklySetting()) {
  if (!cfg) return null;
  const slot = lastSlot(now, cfg);
  const at = slot.toISOString();
  const kept = readWeekly();
  // The first round after it is switched on only remembers where the week
  // stands; it never fires for a slot from before.
  if (!kept) {
    writeJson(weeklyPath(), { last: at, firstSeen: now.toISOString() });
    return null;
  }
  if (Date.parse(kept.last) >= slot.getTime()) return null;
  if (now.getTime() - slot.getTime() > LATE_MS) {
    writeJson(weeklyPath(), { ...kept, last: at, skipped: at });
    return null;
  }
  // Written before the wake is queued: a crash in between loses one review
  // rather than sending two.
  writeJson(weeklyPath(), { ...kept, last: at, fired: now.toISOString() });
  fire(cfg.message);
  return at;
}
