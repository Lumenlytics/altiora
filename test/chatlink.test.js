// His game chat lines, as the Altiora Link mod logs them, read from kiln.log.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readChat, chatMessage, commandNames } from '../lib/chatlink.js';

function logFile(text) {
  const dir = mkdtempSync(join(tmpdir(), 'altiora-chat-'));
  const log = join(dir, 'kiln.log');
  writeFileSync(log, text);
  return { dir, log };
}

test('only the mod\'s chat lines are read, from where the last read stopped', () => {
  const { dir, log } = logFile('[I 17:30:00.000] [mod:altiora-link] chat {"to":"Hazel","text":"old"}\n');
  const from = statSync(log).size;
  appendFileSync(log, [
    '[I 17:30:01.000] [mod:living-larder] chat {"to":"x","text":"not ours"}',
    '[I 17:30:02.114] [mod:altiora-link] chat {"to":"Hazel","text":"looks dark enough"}',
    '[I 17:30:03.000] [mod:altiora-link] chat {"to":"Bossbot9000","text":"he said \\"hi\\""}',
    '[I 17:30:04.000] [mod:altiora-link] chat {"to":"Bossbot9000","text":"   "}',
    '',
  ].join('\r\n'));
  const { lines, next } = readChat(log, from);
  assert.deepEqual(lines, [{ to: 'Hazel', text: 'looks dark enough' }, { to: 'Bossbot9000', text: 'he said "hi"' }]);
  assert.equal(next, statSync(log).size);
  assert.deepEqual(readChat(log, next).lines, []);
  rmSync(dir, { recursive: true });
});

test('a line still being written waits for the next read', () => {
  const { dir, log } = logFile('[I 17:30:02.114] [mod:altiora-link] chat {"to":"Hazel","te');
  const first = readChat(log, 0);
  assert.deepEqual(first.lines, []);
  assert.equal(first.next, 0);
  appendFileSync(log, 'xt":"done"}\n');
  assert.deepEqual(readChat(log, first.next).lines, [{ to: 'Hazel', text: 'done' }]);
  rmSync(dir, { recursive: true });
});

test('a log started over by a new launch is read from its start', () => {
  const { dir, log } = logFile('[I 09:00:00.000] [mod:altiora-link] chat {"to":"Bossbot9000","text":"new game"}\n');
  assert.deepEqual(readChat(log, 99999).lines, [{ to: 'Bossbot9000', text: 'new game' }]);
  rmSync(dir, { recursive: true });
});

test('the message tells the agent to answer in Talk, and who he meant when no one has that name', () => {
  assert.match(chatMessage('pass', { asked: 'Hazel', found: true }), /answer here as usual/);
  assert.match(chatMessage('ok', { asked: 'Haze', found: false }), /sent it to "Haze", which is no one here/);
});

test('the mod saying ready is seen, so the app can send it the names', () => {
  const { dir, log } = logFile('[I 18:06:10.000] [mod:altiora-link] ready: waiting for Altiora\'s names\n');
  assert.equal(readChat(log, 0).ready, true);
  assert.equal(readChat(log, statSync(log).size).ready, false);
  rmSync(dir, { recursive: true });
});

test('each agent gets one command word, spaces taken out', () => {
  assert.deepEqual(commandNames(['Bossbot 9000', 'Blunderbolt', 'Sir Beeps-a-lot', 'Hazel', 'hazel', '7up', '']), ['Bossbot9000', 'Blunderbolt', 'SirBeeps-a-lot', 'Hazel', 'hazel']);
});
