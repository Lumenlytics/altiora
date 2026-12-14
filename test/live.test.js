// The live line, against a fake claude that speaks stream-json: it answers each
// user line with a reply written in two pieces, then a result.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = file => fileURLToPath(new URL(file, import.meta.url));
const SESSION = '1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5';
let base, home, mod, calls, live;

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'altiora-live-'));
  home = join(base, '_manager');
  mod = join(base, 'Enshrouded', 'LivingLarder');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  mkdirSync(join(mod, '.altiora'), { recursive: true });
  calls = join(base, 'calls.log');
  const fake = join(base, 'fake-claude.js');
  writeFileSync(fake, `
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');
if (args[0] === 'agents') {
  console.log(JSON.stringify([{ id: '7c5dcf5d', sessionId: '${SESSION}', kind: 'background', state: process.env.FAKE_STATE ?? 'working', status: process.env.FAKE_STATUS ?? 'idle', pid: 3256 }]));
  process.exit(0);
}
if (args[0] !== '-p') process.exit(0);
const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
let buf = '';
process.stdin.on('data', d => {
  buf += d;
  let at;
  while ((at = buf.indexOf('\\n')) >= 0) {
    const msg = JSON.parse(buf.slice(0, at));
    buf = buf.slice(at + 1);
    if (msg.type === 'control_request') {
      fs.appendFileSync(${JSON.stringify(calls)}, 'interrupt\\n');
      out({ type: 'result', subtype: 'error_during_execution' });
      continue;
    }
    fs.appendFileSync(${JSON.stringify(calls)}, 'said ' + msg.message.content + '\\n');
    out({ type: 'stream_event', event: { type: 'message_start' } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Fired' } } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: ' it.' } } });
    setTimeout(() => {
      out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Fired it.' }] } });
      out({ type: 'result', usage: {} });
    }, 300);
  }
});
`);
  process.env.ALTIORA_HOME = home;
  process.env.ALTIORA_ROOTS = join(base, 'Enshrouded');
  process.env.ALTIORA_CLAUDE = fake;
  const { createBoard } = await import('../lib/write.js');
  createBoard(join(mod, '.altiora', 'board.md'), { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  writeFileSync(join(mod, '.altiora', 'session.json'), JSON.stringify({ who: 'Hazel', name: 'altiora-hazel', id: '7c5dcf5d', sessionId: SESSION }));
  live = await import('../lib/live.js');
});

const until = async (check, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 25))) if (check()) return;
  assert.fail('timed out');
};

test('a line stops the background session, resumes it on stream-json, and takes his words as user turns', async () => {
  writeFileSync(calls, '');
  const opened = live.openLine(mod, 'Hazel');
  const { line } = opened;
  assert.equal(live.lineFor(mod), line);
  assert.equal(JSON.parse(readFileSync(join(mod, '.altiora', 'session.json'), 'utf8')).line.pid, line.child.pid);
  live.say(line, 'fire step c');
  assert.equal(line.working, true);
  await until(() => line.partial === 'Fired it.');
  await until(() => !line.working);
  assert.equal(line.partial, '', 'the whole reply is in the transcript now');
  const log = readFileSync(calls, 'utf8');
  assert.match(log, /^stop 7c5dcf5d$/m);
  assert.match(log, new RegExp(`^-p .*--permission-mode auto --disallowedTools .*mcp__\\* --resume ${SESSION}$`, 'm'));
  assert.match(log, /^said fire step c$/m);

  const ended = new Promise(r => line.child.on('exit', r));
  line.lastUsed = Date.now() - live.IDLE_MS;
  live.closeIdle();
  await ended;
  await until(() => !live.lineFor(mod));
  assert.equal(JSON.parse(readFileSync(join(mod, '.altiora', 'session.json'), 'utf8')).line, undefined);
});

test('Stop ends the turn the lead is on and keeps the line open', async () => {
  const line = live.lineFor(mod) ?? live.openLine(mod, 'Hazel').line;
  live.say(line, 'fire lines 1 to 6');
  assert.ok(line.since > 0);
  live.interrupt(line);
  await until(() => readFileSync(calls, 'utf8').includes('interrupt'));
  await until(() => !line.working);
  assert.equal(live.lineFor(mod), line);
  live.closeAll();
  await until(() => !live.lineFor(mod));
});

test('a line waits for a lead that is mid-turn rather than cut it off', () => {
  process.env.FAKE_STATUS = 'busy';
  try {
    assert.deepEqual(live.openLine(mod, 'Hazel'), { busy: 'Hazel', state: 'working' });
  } finally {
    delete process.env.FAKE_STATUS;
  }
});

test('while the app holds a lead, a wake never resumes a copy of it', async () => {
  writeFileSync(calls, '');
  const { line } = live.openLine(mod, 'Hazel');
  try {
    const r = spawnSync(process.execPath, [here('../bin/altiora.js'), 'wake', 'Hazel', '--message', 'are you there?', '--now'], { cwd: tmpdir(), encoding: 'utf8', env: process.env });
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stdout, /on a line in the app/);
    assert.doesNotMatch(readFileSync(calls, 'utf8'), /--resume .*--bg|--bg/);
  } finally {
    const ended = new Promise(r => line.child.on('exit', r));
    live.closeAll();
    await ended;
  }
  assert.ok(existsSync(join(mod, '.altiora', 'session.json')));
});
