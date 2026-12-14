// A correction from the owner becomes a check first. A written lesson is only
// sent when the lead says why no check fits.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard } from '../lib/write.js';
import { loadBoard } from '../lib/projects.js';

const here = file => fileURLToPath(new URL(file, import.meta.url));
let mod, env;

before(() => {
  const base = mkdtempSync(join(tmpdir(), 'altiora-lesson-'));
  const root = join(base, 'Enshrouded');
  const home = join(base, '_manager');
  mod = join(root, 'LivingLarder');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  createBoard(join(mod, '.altiora', 'board.md'), { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  writeFileSync(join(mod, 'BannedSymbols.txt'), 'M:System.Threading.Thread.Sleep(System.Int32);Use Context.Tasks\n');
  writeFileSync(join(mod, 'banned-sleep.log'), "Lines.cs(12,5): error RS0030: The symbol 'Thread.Sleep' is banned\n");
  env = { ...process.env, ALTIORA_ROOTS: root, ALTIORA_HOME: home, ALTIORA_MANAGER: 'Ora' };
});

function cli(args) {
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), 'lesson', ...args], { cwd: mod, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const mails = () => loadBoard(join(mod, '.altiora', 'board.md')).entries.filter(e => e.kind === 'mail');

test('a written lesson is refused unless it says why no check fits', () => {
  const r = cli(['--correction', 'Stop using Thread.Sleep', '--written', 'Never call Thread.Sleep']);
  assert.equal(r.code, 1);
  assert.match(r.err, /--why-no-check/);
  assert.equal(mails().length, 0);
});

test('a check lesson needs the check to exist and proof that it catches the old mistake', () => {
  let r = cli(['--correction', 'Stop using Thread.Sleep', '--check', 'analyzer', '--where', 'NotThere.txt', '--proof', 'x | banned-sleep.log']);
  assert.match(r.err, /doesn't exist yet/);
  r = cli(['--correction', 'Stop using Thread.Sleep', '--check', 'analyzer', '--where', 'BannedSymbols.txt']);
  assert.match(r.err, /--proof/);
  r = cli(['--correction', 'Stop using Thread.Sleep', '--check', 'analyzer', '--where', 'BannedSymbols.txt', '--proof', 'Build stops on it | missing.log']);
  assert.match(r.err, /proof file missing.log/);
  r = cli(['--correction', 'Stop using Thread.Sleep', '--check', 'vibes', '--where', 'BannedSymbols.txt', '--proof', 'x']);
  assert.match(r.err, /must be one of/);
  assert.equal(mails().length, 0);
});

test('a check lesson goes to the owner with its proof', () => {
  const r = cli(['--correction', 'Stop using Thread.Sleep', '--check', 'analyzer', '--where', 'BannedSymbols.txt', '--proof', 'Build stops on the old code | banned-sleep.log']);
  assert.equal(r.code, 0, r.err);
  const m = mails().at(-1);
  assert.equal(m.fields.lesson, 'analyzer');
  assert.equal(m.fields.where, 'BannedSymbols.txt');
  assert.match(m.fields.question, /analyzer check/);
});

test('a written lesson with its reason goes to the owner', () => {
  const r = cli(['--correction', 'Ask before renaming a food', '--written', 'Ask the owner before renaming any food', '--why-no-check', 'Names are free text in the catalog; nothing in code can tell a rename from a new food.']);
  assert.equal(r.code, 0, r.err);
  const m = mails().at(-1);
  assert.equal(m.fields.lesson, 'written');
  assert.match(m.fields['why-now'], /No check fits/);
  assert.match(m.body, /Why it isn't a check/);
});
