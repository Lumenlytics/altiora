// the owner's rules for what the staff may do without him: the never-list and the
// standing answers. One file, <home>\.altiora\rules.json. Only the app writes it,
// on his say-so; the guard refuses agents that try.

import { readJson, writeJson } from './files.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { home } from './projects.js';

export const NEVER = [
  'Publishing a mod',
  'Deleting anything outside the staging folder',
  'Making a repo public',
  'Sending anything outside this PC',
];

// Enshrouded mods start with one of these words. WoW addons have no families.
export const NAMING = { enshrouded: { families: ['Living', 'Kindle'] } };

export function rulesPath() {
  return join(home(), '.altiora', 'rules.json');
}

export function loadRules() {
  const path = rulesPath();
  if (!existsSync(path)) return { never: NEVER, standing: [], naming: NAMING };
  const rules = readJson(path);
  return { ...rules, never: rules.never ?? NEVER, standing: rules.standing ?? [], naming: rules.naming ?? NAMING };
}

export function saveRules(rules) {
  writeJson(rulesPath(), rules);
}

// Standing answers that apply to one project: its own plus the ones for every mod.
export function standingFor(project) {
  return loadRules().standing.filter(s => s.scope === 'all' || s.scope === project);
}

export function addStanding({ scope, question, answer }) {
  const rules = loadRules();
  const last = rules.standing.reduce((max, s) => Math.max(max, Number(s.id.slice(1))), 0);
  const entry = { id: `S${last + 1}`, scope, question, answer, added: new Date().toISOString().slice(0, 10) };
  rules.standing.push(entry);
  saveRules(rules);
  return entry;
}
