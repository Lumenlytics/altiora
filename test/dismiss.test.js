// The x on a mail card: it clears the mail from "waiting on you" without an answer,
// keeps it on the board as a record, and wakes nobody.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, appendEntry } from '../lib/write.js';
import { loadBoard } from '../lib/projects.js';
import { freePort, local } from './local-server.js';

const here = file => fileURLToPath(new URL(file, import.meta.url));
let base, home, board, server, port, mailId;

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'altiora-dismiss-'));
  const root = join(base, 'Enshrouded');
  home = join(base, '_manager');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  board = join(root, 'LivingLegends', '.altiora', 'board.md');
  createBoard(board, { name: 'Living Legends', project: 'living-legends', lead: 'Blunderbolt' });
  mailId = appendEntry(board, { author: 'Blunderbolt', kind: 'mail', fields: { question: 'Give lead.routine the Agent tool?', proposed: 'A Build thread adds it.', 'why-now': 'Step J', 'why-you': 'Only you choose tools.' } }).id;
  const env = { ...process.env, ALTIORA_ROOTS: root, ALTIORA_HOME: home, ALTIORA_PUBLISHER_HOME: join(base, '_publisher'), ALTIORA_CLAUDE: join(base, 'no-claude.js'), ALTIORA_POLL: '0', ALTIORA_LIBRARY: join(base, '_library'), ALTIORA_PORT: String(port = await freePort()) };
  server = spawn(process.execPath, [here('../app/server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise(/** @param {(v?: unknown) => void} ok */ (ok, bad) => {
    server.stdout.on('data', d => { if (String(d).includes('Altiora on')) ok(); });
    server.on('exit', code => bad(new Error(`server exited ${code}`)));
  });
});

after(() => {
  server?.kill();
  rmSync(base, { recursive: true, force: true });
});

const dismiss = (headers = {}) => local(`http://127.0.0.1:${port}/api/mail/dismiss`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ project: 'living-legends', id: mailId }) });
const waiting = async () => (await (await local(`http://127.0.0.1:${port}/api/state`)).json()).waiting;

test('a session without Origin can\'t dismiss his mail', async () => {
  assert.equal((await dismiss()).status, 403);
  assert.equal(await waiting(), 1);
});

test('dismissing files it as withdrawn by the owner, clears it, and wakes nobody', async () => {
  assert.equal(await waiting(), 1);
  const res = await dismiss({ Origin: `http://127.0.0.1:${port}` });
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.equal(await waiting(), 0);
  const entries = loadBoard(board).entries;
  assert.ok(entries.some(e => e.id === mailId && e.kind === 'mail'), 'the mail stays on the board');
  const reply = entries.at(-1);
  assert.equal(reply.kind, 'reply');
  assert.equal(reply.author, 'Owner');
  assert.equal(reply.fields.re, mailId);
  assert.equal(reply.fields.action, 'dismiss');
  assert.ok(reply.fields.withdrawn);
  const queue = join(home, '.altiora', 'wake-queue');
  assert.equal([queue, join(queue, 'done')].filter(existsSync).flatMap(d => readdirSync(d)).length, 0, 'no wake queued');
  assert.equal((await dismiss({ Origin: `http://127.0.0.1:${port}` })).status, 409, 'a second dismiss is refused');
});
