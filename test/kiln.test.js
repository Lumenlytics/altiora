// The command loop: a .cmd dropped where Kiln reads it, Kiln's answer read
// back with the kiln.log lines since, and a timeout that leaves the command for
// a paused game to run later. A stand-in for Kiln answers here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { send, wait, describe, cleanLines, logSince, pendingNames, folderFor } from '../lib/kiln.js';

const CLI = fileURLToPath(new URL('../bin/altiora.js', import.meta.url));

function game() {
  const dir = mkdtempSync(join(tmpdir(), 'altiora-kiln-'));
  mkdirSync(join(dir, 'control', 'console'), { recursive: true });
  mkdirSync(join(dir, 'logs'));
  const log = join(dir, 'logs', 'kiln.log');
  writeFileSync(log, '[I 20:00:00.000] [kiln] old line\n');
  return { dir, log, console: join(dir, 'control', 'console'), control: join(dir, 'control') };
}

// Answers each .cmd the way Kiln does: one result per command line, comments
// skipped, and the .cmd removed once it has run.
function answerAll(folder, log, reply = line => ({ ok: true, found: true, output: [`did ${line}`] })) {
  for (const f of readdirSync(folder).filter(f => f.endsWith('.cmd'))) {
    const name = f.slice(0, -4);
    if (existsSync(join(folder, `${name}.result.json`))) continue;
    const lines = readFileSync(join(folder, f), 'utf8').split('\n').filter(l => l && !l.startsWith('//'));
    appendFileSync(log, `[I 20:01:00.000] [kiln] ran ${lines.join(', ')}\n`);
    const results = lines.map(line => ({ line, source: 'console as the owner (entity 7)', ...reply(line) }));
    writeFileSync(join(folder, `${name}.result.json`), JSON.stringify({ file: f, ok: results.every(r => r.ok), time: 'now', results }));
    rmSync(join(folder, f));
  }
}

test('a chat-style command loses its slash and blank lines drop', () => {
  assert.deepEqual(cleanLines(['/creative time dusk', '  ', 'creative cycle stopped ']), ['creative time dusk', 'creative cycle stopped']);
});

test('a sent command comes back with Kiln\'s answer and the new log lines, and both files go', () => {
  const g = game();
  const { name, folder } = send(['/creative time dusk', 'creative cycle stopped'], { dir: g.dir, log: g.log });
  assert.equal(folder, g.console);
  const sent = readFileSync(join(folder, `${name}.cmd`), 'utf8');
  assert.equal(sent, 'creative time dusk\ncreative cycle stopped\n');
  answerAll(folder, g.log);
  const got = wait(name, folder, { seconds: 1, log: g.log });
  assert.deepEqual(got.log, ['[I 20:01:00.000] [kiln] ran creative time dusk, creative cycle stopped']);
  assert.deepEqual(readdirSync(folder), []);
  const { ok, text } = describe(got);
  assert.equal(ok, true);
  assert.match(text, /creative time dusk: ok \(console as the owner/);
  assert.match(text, /\n {2}did creative cycle stopped/);
  rmSync(g.dir, { recursive: true });
});

test('a timeout leaves the command for the game, and it is picked up later', () => {
  const g = game();
  const { name, folder } = send(['creative time dusk'], { dir: g.dir, log: g.log });
  assert.equal(wait(name, folder, { seconds: 0.2, log: g.log }), null);
  assert.ok(existsSync(join(folder, `${name}.cmd`)));
  assert.deepEqual(pendingNames(folder), [name]);
  answerAll(folder, g.log);
  const got = wait(name, folder, { seconds: 0, log: g.log });
  assert.equal(got.answer.ok, true);
  assert.equal(got.log.length, 1);
  rmSync(g.dir, { recursive: true });
});

test('an unknown or refused command is not ok', () => {
  const got = { answer: { ok: false, results: [{ line: 'creatve time dusk', ok: false, found: false }, { line: 'ban x', ok: false, found: true, denied: true }] }, log: [] };
  const { ok, text } = describe(got);
  assert.equal(ok, false);
  assert.match(text, /creatve time dusk: no such command/);
  assert.match(text, /ban x: denied/);
  assert.match(text, /kiln.log: nothing new/);
});

test('the loader folder gets the bare command, and its answer shows as Kiln wrote it', () => {
  const g = game();
  const { name, folder } = send(['reload living-larder'], { where: 'control', dir: g.dir, log: g.log });
  assert.equal(folder, g.control);
  assert.equal(readFileSync(join(folder, `${name}.cmd`), 'utf8'), 'reload living-larder\n');
  writeFileSync(join(folder, `${name}.result.json`), JSON.stringify({ ok: true, message: 'reloaded living-larder' }));
  const got = wait(name, folder, { seconds: 1, log: g.log });
  assert.deepEqual(got.log, []);
  assert.match(describe(got).text, /reloaded living-larder/);
  rmSync(g.dir, { recursive: true });
});

test('a log started over by a new launch is read from its start', () => {
  const g = game();
  writeFileSync(g.log, 'fresh\n');
  assert.deepEqual(logSince(g.log, 5000), ['fresh']);
  rmSync(g.dir, { recursive: true });
});

test('no console folder means no game with Kiln there', () => {
  const dir = mkdtempSync(join(tmpdir(), 'altiora-kiln-'));
  assert.throws(() => send(['help'], { dir, log: join(dir, 'kiln.log') }), /Kiln makes it when the game starts/);
  assert.equal(folderFor('console', dir), join(dir, 'control', 'console'));
  rmSync(dir, { recursive: true });
});

function run(args, env) {
  return new Promise(done => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env } });
    let out = '';
    let err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('close', code => done({ code, out, err }));
  });
}

test('altiora kiln runs a command end to end and exits 0', async () => {
  const g = game();
  const env = { ALTIORA_KILN_DIR: g.dir, ALTIORA_KILN_LOG: g.log };
  const kiln = setInterval(() => answerAll(g.console, g.log), 50);
  const r = await run(['kiln', 'creative', 'time', 'dusk', '--then', '/creative cycle stopped', '--wait', '5'], env);
  clearInterval(kiln);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /creative time dusk: ok/);
  assert.match(r.out, /creative cycle stopped: ok/);
  assert.match(r.out, /ran creative time dusk, creative cycle stopped/);
  rmSync(g.dir, { recursive: true });
});

test('altiora kiln exits 3 on a timeout and names the command to check later', async () => {
  const g = game();
  const env = { ALTIORA_KILN_DIR: g.dir, ALTIORA_KILN_LOG: g.log };
  const r = await run(['kiln', 'creative', 'time', 'dusk', '--wait', '0.2'], env);
  assert.equal(r.code, 3);
  const name = r.err.match(/altiora kiln result (\S+)/)[1];
  assert.ok(existsSync(join(g.console, `${name}.cmd`)));
  answerAll(g.console, g.log, () => ({ ok: false, found: false, output: [] }));
  const later = await run(['kiln', 'result', name, '--wait', '1'], env);
  assert.equal(later.code, 1);
  assert.match(later.out, /no such command/);
  rmSync(g.dir, { recursive: true });
});

test('altiora chat shows the line through "altiora say" and says so', async () => {
  const g = game();
  const env = { ALTIORA_KILN_DIR: g.dir, ALTIORA_KILN_LOG: g.log };
  const kiln = setInterval(() => answerAll(g.console, g.log), 50);
  const r = await run(['chat', 'Dusk', 'is', 'set.', 'Does', 'it', 'look', 'right?'], env);
  clearInterval(kiln);
  assert.equal(r.code, 0, r.err);
  assert.match(readFileSync(g.log, 'utf8'), /ran altiora say Altiora Dusk is set\. Does it look right\?/);
  assert.match(r.out, /Shown in his chat as Altiora/);
  rmSync(g.dir, { recursive: true });
});

test('altiora chat without the mod loaded says so', async () => {
  const g = game();
  const env = { ALTIORA_KILN_DIR: g.dir, ALTIORA_KILN_LOG: g.log };
  const kiln = setInterval(() => answerAll(g.console, g.log, () => ({ ok: false, found: false, output: [] })), 50);
  const r = await run(['chat', 'hello'], env);
  clearInterval(kiln);
  assert.equal(r.code, 1);
  assert.match(r.err, /Altiora Link mod isn't loaded/);
  rmSync(g.dir, { recursive: true });
});
