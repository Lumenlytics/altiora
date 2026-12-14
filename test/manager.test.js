// The Manager's own mail and the weekly wake, offline. claude isn't there, so a
// wake only shows as a file in the queue.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard } from '../lib/write.js';
import { loadBoard } from '../lib/projects.js';
import { freePort, local } from './local-server.js';

const here = file => fileURLToPath(new URL(file, import.meta.url));
let base, home, pub, mod, env, server, port;

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'altiora-manager-'));
  const root = join(base, 'Enshrouded');
  home = join(base, '_manager');
  pub = join(base, '_publisher');
  mod = join(root, 'LivingLarder');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  createBoard(join(mod, '.altiora', 'board.md'), { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  env = { ...process.env, ALTIORA_ROOTS: root, ALTIORA_HOME: home, ALTIORA_MANAGER: 'Bossbot 9000', ALTIORA_PUBLISHER_HOME: pub, ALTIORA_CLAUDE: join(base, 'no-claude.js'), ALTIORA_POLL: '0', ALTIORA_LIBRARY: join(base, '_library') };
  Object.assign(process.env, env);
});

after(() => {
  server?.kill();
  rmSync(base, { recursive: true, force: true });
});

function cli(args, cwd = home) {
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), ...args], { cwd, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

async function startServer() {
  port = await freePort();
  server = spawn(process.execPath, [here('../app/server.js')], { env: { ...env, ALTIORA_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise(/** @param {(v?: unknown) => void} ok */ (ok, bad) => {
    server.stdout.on('data', d => { if (String(d).includes('Altiora on')) ok(); });
    server.on('exit', code => bad(new Error(`server exited ${code}`)));
  });
}

const queued = () => {
  const dir = join(home, '.altiora', 'wake-queue');
  const files = [dir, join(dir, 'done')].filter(existsSync).flatMap(d => readdirSync(d).filter(f => f.endsWith('.json')).map(f => join(d, f)));
  return files.map(f => JSON.parse(readFileSync(f, 'utf8')));
};

test('setup gives the Manager a board, and the Manager mails the owner from it', () => {
  assert.equal(cli(['board', 'add', 'mail', '--question', 'x', '--proposed', 'y', '--why-now', 'a', '--why-you', 'b']).code, 1, 'no board before setup');
  const s = cli(['setup']);
  assert.equal(s.code, 0, s.err);
  assert.match(s.out, /Board/);
  const m = cli(['board', 'add', 'mail', '--urgency', 'high', '--question', 'Living Larder 1.3 slips a week. Move the public date?', '--proposed', 'Move it', '--option', 'Move it', '--option', 'Keep the date', '--why-now', 'The roadmap shows the old date.', '--why-you', 'Public dates are yours.']);
  assert.equal(m.code, 0, m.err);
  const board = loadBoard(join(home, '.altiora', 'board.md'));
  assert.equal(board.entries.at(-1).author, 'Bossbot 9000');
  assert.equal(board.entries.at(-1).kind, 'mail');
  // An action field stays the owning command's, on the Manager's board too.
  assert.equal(cli(['board', 'add', 'mail', '--publish', 'x.md', '--question', 'x', '--proposed', 'y', '--why-now', 'a', '--why-you', 'b']).code, 1);
  const waiting = cli(['waiting'], mod);
  assert.match(waiting.out, /Move the public date/);
  // Setup twice leaves the board as it is.
  assert.equal(cli(['setup']).code, 0);
  assert.equal(loadBoard(join(home, '.altiora', 'board.md')).entries.length, board.entries.length);
});

test('the Publisher gets a board too, and mails a Nexus post from it', () => {
  const board = join(pub, '.altiora', 'board.md');
  assert.ok(existsSync(board), 'setup made it');
  mkdirSync(join(pub, '.altiora', 'outbox'), { recursive: true });
  writeFileSync(join(pub, '.altiora', 'outbox', 'news.md'), 'kind: nexus-news\npage: nexusmods.com/enshrouded/mods/123\ntitle: Living Larder 1.3 is out\n\nFoods.\n');
  const r = cli(['outbox', 'send', '.altiora/outbox/news.md', '--why', 'The 1.3 news post.'], pub);
  assert.equal(r.code, 0, r.err);
  const m = loadBoard(board).entries.at(-1);
  assert.equal(m.author, 'Sir Beeps-a-lot');
  assert.equal(m.fields['publish-kind'], 'nexus-news');
});

test('his button on the Manager\'s mail is recorded on its board and wakes the Manager', async () => {
  await startServer();
  const state = await (await local(`http://127.0.0.1:${port}/api/state`)).json();
  const m = state.mail.find(x => x.projectId === 'manager');
  assert.ok(m, 'the Manager\'s mail is in the mailbox');
  assert.deepEqual(m.options, ['Move it', 'Keep the date']);
  assert.equal(state.waiting, 2, 'Bossbot 9000\'s mail and the Publisher\'s');
  assert.ok(state.mail.some(x => x.projectId === 'publisher' && x.publish), 'the Publisher\'s send mail is in the mailbox');
  assert.equal(state.team.rows.find(r => r.role === 'publisher').mailWaiting, 1);
  assert.equal(state.boards.find(b => b.project === 'manager').lead, 'Bossbot 9000');
  assert.equal(state.team.rows[0].project, 'manager');
  assert.equal(state.team.rows[0].mailWaiting, 1);
  assert.equal(state.team.rows.filter(r => r.role === 'lead').length, 1, 'the Manager is not counted as a mod');

  const res = await local(`http://127.0.0.1:${port}/api/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'manager', id: m.id, option: 0 }) });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const reply = loadBoard(join(home, '.altiora', 'board.md')).entries.at(-1);
  assert.equal(reply.kind, 'reply');
  assert.equal(reply.fields.answer, 'Move it');
  const wake = queued().find(q => q.why === `reply to ${m.id}`);
  assert.ok(wake, 'a wake was queued');
  assert.equal(wake.to.role, 'manager');
  assert.equal(wake.to.who, 'Bossbot 9000');
  assert.match(wake.message, /Move it/);
  server.kill();
  server = null;
});

test('the weekly wake fires once per slot, never for a slot from before it was on, and skips one a day late', async () => {
  const { weeklyTick, weeklySetting, lastSlot } = await import('../lib/weekly.js');
  assert.equal(weeklySetting(null), null);
  assert.equal(weeklySetting({ day: 'Someday', time: '09:00' }), null);
  assert.equal(weeklySetting({ day: 'Monday', time: '25:00' }), null);
  const cfg = weeklySetting({ day: 'Monday', time: '09:00' });
  assert.equal(cfg.day, 1);

  // Monday 2026-12-14 09:00 local.
  const slot = new Date(2026, 11, 14, 9, 0);
  assert.equal(lastSlot(new Date(2026, 11, 14, 9, 0), cfg).getTime(), slot.getTime());
  assert.equal(lastSlot(new Date(2026, 11, 14, 8, 59), cfg).getTime(), new Date(2026, 11, 7, 9, 0).getTime());
  assert.equal(lastSlot(new Date(2026, 11, 17, 12, 0), cfg).getTime(), slot.getTime());

  const fired = [];
  const fire = msg => fired.push(msg);
  assert.equal(weeklyTick(fire, new Date(2026, 11, 10, 12, 0), cfg), null, 'switched on midweek: remembers, doesn\'t fire');
  assert.equal(weeklyTick(fire, new Date(2026, 11, 14, 8, 59), cfg), null);
  assert.ok(weeklyTick(fire, new Date(2026, 11, 14, 9, 0, 30), cfg));
  assert.equal(weeklyTick(fire, new Date(2026, 11, 14, 9, 1), cfg), null, 'once per slot');
  assert.equal(fired.length, 1);
  assert.match(fired[0], /weekly review/);
  // The app was off from before the next slot until two days after it.
  assert.equal(weeklyTick(fire, new Date(2026, 11, 23, 10, 0), cfg), null, 'more than a day late waits for next week');
  assert.equal(fired.length, 1);
  // Off a few hours over the next one: it fires when the app comes back.
  assert.ok(weeklyTick(fire, new Date(2026, 11, 28, 13, 0), cfg));
  assert.equal(fired.length, 2);
});

test('the app\'s round queues the weekly wake for the Manager, from the timer', async () => {
  const { weekly } = await import('../app/watcher.js');
  rmSync(join(home, '.altiora', 'weekly.json'), { force: true });
  // settings.json: Sunday 09:00. Sunday 2026-12-13.
  assert.equal(weekly(new Date(2026, 11, 13, 8, 0)), null);
  assert.ok(weekly(new Date(2026, 11, 13, 9, 0, 30)));
  const wake = queued().find(q => q.why === 'weekly review');
  assert.ok(wake);
  assert.equal(wake.to.role, 'manager');
  assert.equal(wake.from, 'timer', 'never as the owner\'s words');
});

test('doctor shows the weekly wake and the Manager\'s board', () => {
  const d = cli(['doctor']);
  assert.match(d.out, /Weekly review\s+Sunday 09:00/);
  assert.match(d.out, /Bossbot 9000's board\s+\S/);
});

test('a library change made outside the app mails the owner, and his Undo puts it back', async () => {
  if (!server) await startServer();
  const { checkLibrary, addContext } = await import('../lib/library.js');
  const lib = join(base, '_library');
  addContext('_all', 'notes.md', Buffer.from('his words'));
  writeFileSync(join(lib, 'context', '_all', 'notes.md'), 'a bot was here');
  const m = checkLibrary();
  assert.ok(m, 'mailed');
  assert.equal(checkLibrary(), null, 'once');
  const res = await local(`http://127.0.0.1:${port}/api/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'manager', id: m.id, option: 0 }) });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(readFileSync(join(lib, 'context', '_all', 'notes.md'), 'utf8'), 'his words');
  const board = loadBoard(join(home, '.altiora', 'board.md'));
  assert.match(board.entries.at(-1).body, /Put back: context\/_all\/notes\.md/);
  assert.equal(queued().filter(q => /library/i.test(q.message ?? '')).length, 0, 'nobody woken');
});
