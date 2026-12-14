// Stage 5 offline: the guided test. Steps from the spec, evidence before a PASS,
// the owner's logged override, critical and non-critical FAILs, carried steps,
// the results mail, and the app side (pasted screenshots, the test panel).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, readdirSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, appendEntry } from '../lib/write.js';
import { loadBoard } from '../lib/projects.js';
import { newSpec } from '../lib/spec.js';
import { parseSteps, liveSession, lastSession, releaseProblems, sessionDir } from '../lib/guided.js';
import { freePort, local } from './local-server.js';

const here = file => fileURLToPath(new URL(file, import.meta.url));
const THREAD = 'lines-1.2';
let base, mod, env, server, port, kilnLog;

// kiln.log as the game writes it: "[I 13:36:18.152] [mod:living-larder] ...".
const stamped = (text, at = new Date()) => `[I ${[at.getHours(), at.getMinutes(), at.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')}.${String(at.getMilliseconds()).padStart(3, '0')}] ${text}`;
const logs = (...lines) => appendFileSync(kilnLog, lines.map(l => `${stamped(l)}\r\n`).join(''));

const SPEC = `# Living Larder 1.2.0 Lines

## What it is
Villagers say food lines.

## Rules
1. Lines. (Q1)

## Known Kiln limits
None.

## Out of scope
None.

## Tests

### Offline
project: tests/LivingLarder.Tests
- LinesLoad: lines load

### In game
- larder lines check

### Your steps
A. Load the world. Hazel fires this: \`larder lines check\`. PASS: kiln.log shows living-larder loaded.
B. Stand by Ada and run \`larder lines random\`. PASS: a bubble over Ada.
C. Turn Salty off with \`larder option salty off\`, then
   \`larder lines random\` twenty times. PASS: no line 5.
D. Stand next to Oswald. No command: he says it on his own at mealtime. PASS: "Here, Biscuit!" once.
`;

// 1x1 PNG.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'altiora-s5-'));
  const root = join(base, 'Enshrouded');
  const home = join(base, '_manager');
  mod = join(root, 'LivingLarder');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  const boardPath = join(mod, '.altiora', 'board.md');
  createBoard(boardPath, { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  appendEntry(boardPath, { author: 'Hazel', kind: 'thread', fields: { thread: THREAD, title: 'Living Larder 1.2 Lines' } });
  newSpec(mod, THREAD, 'Living Larder 1.2.0 Lines');
  writeFileSync(join(mod, '.altiora', 'specs', THREAD, 'SPEC.md'), SPEC);
  kilnLog = join(base, 'kiln.log');
  writeFileSync(kilnLog, `${stamped('[kiln] Kiln 0.2.0-dev.32.16 starting (pid 9920)', new Date(Date.now() - 3 * 3600 * 1000))}\r\n${stamped('[host] mod living-larder 1.2.0-test.6 loaded in 37.6 ms', new Date(Date.now() - 3 * 3600 * 1000))}\r\n`);
  writeFileSync(join(mod, 'LivingLarder.csproj'), '<Project Sdk="Kiln.Sdk/0.2.0-dev.31.19">\n  <PropertyGroup>\n    <KilnModId>living-larder</KilnModId>\n    <Version>1.2.0-test.7</Version>\n  </PropertyGroup>\n</Project>\n');
  // A claude that only answers as the shot-checker (lib/shotcheck.js), one line per picture.
  const fake = join(base, 'fake-claude.js');
  writeFileSync(join(base, 'package.json'), '{"type":"commonjs"}');
  writeFileSync(fake, `
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (!args.includes('--system-prompt')) process.exit(1);
let ask = '';
process.stdin.on('data', d => { ask += d; }).on('end', () => {
  appendFileSync(${JSON.stringify(join(base, 'checker.log'))}, JSON.stringify({ args, ask }) + '\\n');
  for (const line of ask.split('\\n').filter(l => /\\.png$/.test(l))) console.log(line.split(/[\\\\/]/).pop() + ' | A speech bubble over Ada reads "Fresh bread!" | **MATCHES**');
});
`);
  env = { ...process.env, ALTIORA_KILN_LOG: kilnLog, ALTIORA_ROOTS: root, ALTIORA_HOME: home, ALTIORA_MANAGER: 'Ora', ALTIORA_CLAUDE: fake, ALTIORA_POLL: '0', ALTIORA_SHOTS: join(base, 'Screenshots'), ALTIORA_FOREGROUND: 'enshrouded' };
  mkdirSync(join(base, 'Screenshots'));
  port = await freePort();
  server = spawn(process.execPath, [here('../app/server.js')], { env: { ...env, ALTIORA_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise(/** @param {(v?: unknown) => void} ok */ (ok, bad) => {
    server.stdout.on('data', d => { if (String(d).includes('Altiora on')) ok(); });
    server.on('exit', code => bad(new Error(`server exited ${code}`)));
  });
});

after(() => {
  server?.kill();
  rmSync(base, { recursive: true, force: true });
});

function cli(...args) {
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), ...args], { cwd: mod, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

async function post(path, body) {
  const res = await local(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

const state = async () => (await (await local(`http://127.0.0.1:${port}/api/state`)).json()).boards[0];
const board = () => loadBoard(join(mod, '.altiora', 'board.md'));
const last = () => board().entries.at(-1);

test('steps are read from "A. what. PASS: what he sees" lines', () => {
  const steps = parseSteps('Intro\nA. Load. Hazel fires this. PASS: loaded\n- B) Look around: `larder lines random`\n   then `larder lines 5`.\n   PASS: a bubble\nnot a step\n  not part of B');
  assert.deepEqual(steps, [
    { letter: 'A', what: 'Load. Hazel fires this.', pass: 'loaded', type: [], fires: true, none: '' },
    { letter: 'B', what: 'Look around: `larder lines random` then `larder lines 5`.', pass: 'a bubble', type: ['larder lines random', 'larder lines 5'], fires: false, none: '' },
  ]);
});

test('test start takes the steps from the spec and logs the start', () => {
  let r = cli('test', 'start', '--build', '1.2.0-test.7', '--thread', THREAD);
  assert.equal(r.code, 1, 'Altiora checks the build is in before step A');
  assert.match(r.err, /the game has living-larder 1\.2\.0-test\.6 \(loaded\), not 1\.2\.0-test\.7/);
  assert.equal(liveSession(mod), null);
  logs('[host] mod living-larder 1.2.0-test.7 loaded in 36.1 ms (layout check 0.1 ms, assemblies 2.5 ms, OnLoad 33.5 ms)');
  r = cli('test', 'start', '--build', '1.2.0-test.7', '--thread', THREAD);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Installed: living-larder 1\.2\.0-test\.7 loaded \(kiln\.log line 3\)/);
  assert.match(last().body, /Installed and loaded, checked in kiln\.log: .*living-larder 1\.2\.0-test\.7 loaded/);
  assert.match(r.out, /4 steps. Start with A: Load the world./);
  assert.equal(last().fields.state, 'testing');
  assert.match(cli('test', 'start', '--build', '1.2.0-test.8', '--thread', THREAD).err, /still being tested/);
});

test('a PASS needs evidence; a log line counts and goes on the board with the result', () => {
  let r = cli('test', 'step', 'A', 'pass');
  assert.equal(r.code, 1);
  assert.match(r.err, /PASS needs evidence/);
  logs('[kiln] living-larder 1.2.0-test.7 loaded');
  r = cli('test', 'evidence', 'A', '--log', '[kiln] living-larder 1.2.0-test.7 loaded');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Line 4 of kiln.log, copied to evidence\/kiln-1.log/);
  r = cli('test', 'step', 'A', 'pass');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Next B/);
  const e = last();
  assert.equal(e.fields.step, 'A');
  assert.equal(e.fields.result, 'PASS');
  assert.match(e.body, /Evidence: kiln\.log line 4: \[I [\d:.]+\] \[kiln\] living-larder/);
});

test('a screenshot pasted in the app is kept with the test records and becomes the proof', async () => {
  const r = await post('/api/test/evidence', { project: 'living-larder', letter: 'B', name: 'shot.png', data: PNG });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(existsSync(join(mod, r.body.file)));
  assert.match(r.body.file, /^\.altiora\/tests\/1\.2\.0-test\.7\/evidence\/B-\d+\.png$/);
  const note = last();
  assert.equal(note.author, 'Owner');
  assert.match(note.fields.proof[0], /^Step B \| /);
  const shot = await local(`http://127.0.0.1:${port}/api/evidence?project=living-larder&build=1.2.0-test.7&file=${encodeURIComponent(r.body.file.split('/').pop())}`);
  assert.equal(shot.headers.get('content-type'), 'image/png');
  const outside = await local(`http://127.0.0.1:${port}/api/evidence?project=living-larder&build=1.2.0-test.7&file=..%2F..%2Fboard.md`);
  assert.equal(outside.status, 404);
  assert.equal(cli('test', 'step', 'B', 'pass').code, 0);

  // The app runs the shot-checker itself and wakes the lead once, with its line,
  // never with the picture to open. Talk finds the same line and shows the picture.
  const queue = join(env.ALTIORA_HOME, '.altiora', 'wake-queue');
  const find = () => [queue, join(queue, 'done')].filter(existsSync)
    .flatMap(dir => readdirSync(dir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8'))))
    .find(item => /attached a screenshot for step B/.test(item.message));
  let queued;
  for (const end = Date.now() + 10000; !(queued = find()) && Date.now() < end;) await new Promise(r => setTimeout(r, 100));
  assert.ok(queued, 'the lead was sent the shot-checker\'s line');
  assert.match(queued.message, /The shot-checker looked at it for you/);
  assert.match(queued.message, /B-\d+\.png: MATCHES\. A speech bubble over Ada reads "Fresh bread!"/);
  assert.match(queued.message, /Don't open it yourself/);
  assert.doesNotMatch(queued.message, /send the shot-checker helper/);
  const checked = JSON.parse(readFileSync(join(base, 'checker.log'), 'utf8').trim().split('\n').at(-1));
  assert.deepEqual(checked.args.slice(0, 7), ['-p', '--model', 'haiku', '--tools', 'Read', '--allowedTools', 'Read']);
  assert.match(checked.ask, /^Step B: Stand by Ada and run `larder lines random`\.\nPASS: a bubble over Ada\./);
  const kept = liveSession(mod).steps.find(x => x.letter === 'B').evidence.find(e => e.kind === 'screenshot');
  assert.equal(kept.seen.verdict, 'matches');
  assert.match(readFileSync(join(sessionDir(mod, '1.2.0-test.7'), 'RESULTS.md'), 'utf8'), /Checked by the shot-checker [\d: -]+: MATCHES\. A speech bubble over Ada/);
  const app = readFileSync(here('../app/public/app.js'), 'utf8');
  const header = new RegExp(app.match(/const ATTACHED = \/(.+)\/;/)[1]);
  const shotPath = new RegExp(app.match(/const SHOT = \/(.+)\/g;/)[1], 'g');
  assert.equal(queued.message.match(header)[1], 'B');
  assert.deepEqual([...queued.message.matchAll(shotPath)].map(m => [m[1], m[2]]), [['1.2.0-test.7', r.body.file.split('/').pop()]]);
});

test('the shot-checker\'s line on a picture is kept beside it in RESULTS.md', () => {
  const shot = liveSession(mod).steps.find(x => x.letter === 'B').evidence.find(e => e.kind === 'screenshot');
  const rel = join('.altiora', 'tests', '1.2.0-test.7', shot.file);
  let r = cli('test', 'seen', 'B', '--file', rel, '--verdict', 'maybe', '--says', 'x');
  assert.notEqual(r.code, 0);
  assert.match(r.err, /--verdict is matches, differs, unclear/);
  r = cli('test', 'seen', 'C', '--file', rel, '--verdict', 'matches', '--says', 'x');
  assert.notEqual(r.code, 0);
  assert.match(r.err, /isn't evidence for C/);
  r = cli('test', 'seen', 'B', '--file', rel, '--verdict', 'matches', '--says', 'A speech bubble over Ada reads "Fresh bread!"');
  assert.equal(r.code, 0, r.out + r.err);
  const e = liveSession(mod).steps.find(x => x.letter === 'B').evidence.find(x => x.file === shot.file);
  assert.equal(e.seen.verdict, 'matches');
  assert.equal(e.seen.by, 'shot-checker');
  const sheet = readFileSync(join(sessionDir(mod, '1.2.0-test.7'), 'RESULTS.md'), 'utf8');
  assert.match(sheet, /Screenshot from Owner: \[evidence\/B-\d+\.png\][^\n]*\n\n {4}Checked by the shot-checker [\d: -]+: MATCHES\. A speech bubble over Ada reads "Fresh bread!"/);
});

// the owner's PC, 2026-12-09: he caught five bubbles and pasting each was tedious.
test('screenshots he takes during a test go to the step he\'s on, a burst in one message', async () => {
  const dir = join(base, 'Screenshots');
  writeFileSync(join(dir, 'Screenshot before.png'), Buffer.from(PNG.split(',')[1], 'base64'));
  // Dated an hour back: the app may have marked where "new" starts before this
  // file landed, and then it counted as a fourth shot (The owner's PC, 2 of 45 runs).
  const hourAgo = (Date.now() - 3600e3) / 1000;
  utimesSync(join(dir, 'Screenshot before.png'), hourAgo, hourAgo);
  const startedAt = Date.now();
  // The first look only marks where "new" starts.
  for (const end = Date.now() + 8000; !liveSession(mod).shotsSince && Date.now() < end;) await new Promise(r => setTimeout(r, 200));
  assert.ok(liveSession(mod).shotsSince, 'the app looked at the folder');
  for (const n of [1, 2, 3]) {
    const file = join(dir, `Screenshot ${n}.png`);
    writeFileSync(file, Buffer.from(PNG.split(',')[1], 'base64'));
    // A part of a millisecond in the mtime, as Windows writes it, once made the
    // newest shot count as new on every look.
    const at = (Date.now() + 0.4567) / 1000;
    utimesSync(file, at, at);
  }
  const shots = () => liveSession(mod).steps.find(x => x.letter === 'C').evidence.filter(e => e.kind === 'screenshot');
  for (const end = Date.now() + 15000; shots().length < 3 && Date.now() < end;) await new Promise(r => setTimeout(r, 200));
  assert.equal(shots().length, 3, 'all three, none written over');
  // Two more looks of the folder: nothing goes again.
  await new Promise(r => setTimeout(r, 5000));
  assert.equal(shots().length, 3, 'sent once, not again on the next look');
  assert.equal(new Set(shots().map(e => e.file)).size, 3);
  const queue = join(env.ALTIORA_HOME, '.altiora', 'wake-queue');
  const told = [queue, join(queue, 'done')].filter(existsSync)
    .flatMap(d => readdirSync(d).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(d, f), 'utf8'))))
    .filter(item => /took .*screenshots? for step C/.test(item.message) && Date.parse(item.created) >= startedAt);
  assert.equal(told.length, 1);
  assert.match(told[0].message, /^The owner took 3 screenshots for step C:/);
  assert.equal(told[0].message.match(/: MATCHES\./g).length, 3, 'one wake with a line for each, not a wake per picture');
  // Off C again, for the tests after this one.
  for (const e of shots()) assert.equal(cli('test', 'evidence', 'B', '--file', join('.altiora', 'tests', '1.2.0-test.7', e.file)).code, 0);
});

// the owner's PC, 2026-12-09: Hazel ran C again while the app pointed at D, and
// his screenshot of C was filed under D.
test('a step run again takes his pictures, and a picture filed under the wrong step moves', async () => {
  assert.match(cli('test', 'now', 'B').out, /Now B:/);
  assert.equal(liveSession(mod).focus, 'B');
  assert.equal(cli('test', 'step', 'B', 'pass').code, 0);
  assert.equal(liveSession(mod).focus, undefined);

  const r = await post('/api/test/evidence', { project: 'living-larder', name: 'shot.png', data: PNG });
  assert.match(r.body.file, /evidence\/C-\d+\.png$/);
  assert.equal(cli('test', 'evidence', 'B', '--file', r.body.file).code, 0);
  const steps = liveSession(mod).steps;
  assert.equal(steps.find(x => x.letter === 'C').evidence.length, 0);
  assert.ok(steps.find(x => x.letter === 'B').evidence.some(e => e.kind === 'file'));
});

test('a FAIL that isn\'t critical is recorded and the test carries on', () => {
  const r = cli('test', 'step', 'C', 'fail', '--note', 'line 5 came up on try 13');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Next D/);
  assert.match(last().body, /Not critical: recorded, and it goes on the next test sheet/);
});

test('The owner\'s override lets a step pass without proof, logged, but it blocks a release', async () => {
  assert.equal(cli('test', 'step', 'D', 'pass').code, 1);
  const r = await post('/api/test/override', { project: 'living-larder', letter: 'D' });
  assert.equal(r.status, 200);
  assert.equal(last().fields.override, 'proof');
  assert.match(last().body, /blocks a release/);
  assert.equal(cli('test', 'step', 'D', 'pass').code, 0);
  const problems = releaseProblems(liveSession(mod));
  assert.deepEqual(problems, ['C FAIL', 'D passed on an override, no evidence yet']);
});

test('a log line Altiora can\'t find in kiln.log is refused, and nothing is kept', () => {
  let r = cli('test', 'evidence', 'C', '--log', '[mod:living-larder] Salty off, 20 lines, no line 5');
  assert.equal(r.code, 1);
  assert.match(r.err, /not in the log/);
  r = cli('test', 'evidence', 'C', '--log', 'living-larder');
  assert.match(r.err, /not in the log/, 'a piece of a line doesn\'t count');
  r = cli('test', 'evidence', 'C', '--log', '[kiln] Kiln 0.2.0-dev.32.16 starting (pid 9920)');
  assert.match(r.err, /written at .* before this step opened/, 'an old line from before the step is refused');
  assert.equal(liveSession(mod).steps.find(s => s.letter === 'C').evidence.length, 0);
});

test('a kept log line carries its line number and time; the stamp may be left off', () => {
  logs('[mod:living-larder] Oswald: Here, Biscuit!');
  const r = cli('test', 'evidence', 'C', '--log', '[mod:living-larder] Oswald: Here, Biscuit!');
  assert.equal(r.code, 0, r.err);
  const e = liveSession(mod).steps.find(s => s.letter === 'C').evidence[0];
  assert.equal(e.line, 5);
  assert.match(e.log, /^\[I \d\d:\d\d:\d\d\.\d{3}\] \[mod:living-larder\] Oswald: Here, Biscuit!$/);
  assert.ok(Math.abs(Date.parse(e.written) - Date.now()) < 60000);
  assert.equal(e.copy, 'evidence/kiln-1.log', 'the log only grew, so the same copy is brought up to date');
});

test('the app shows the session: dots, last result and counts', async () => {
  const t = (await state()).test;
  assert.equal(t.build, '1.2.0-test.7');
  assert.deepEqual(t.steps.map(s => s.result), ['PASS', 'PASS', 'FAIL', 'PASS']);
  assert.deepEqual(t.counts, { pass: 3, fail: 1, left: 0 });
  assert.equal(t.now, null);
});

test('test end sends the results mail and the failed step joins the next sheet', async () => {
  const r = cli('test', 'end');
  assert.equal(r.code, 0, r.err);
  const mail = board().entries.filter(e => e.kind === 'mail').at(-1);
  assert.equal(mail.fields.question, 'Test results: 1.2.0-test.7, 3 pass, 1 fail. Fix build started');
  assert.deepEqual(mail.fields.option, ['Nothing needed', 'Stop the fix build']);
  assert.match(mail.body, /C\. Turn Salty off with `larder option salty off`, then `larder lines random` twenty times\.: FAIL/);
  assert.match(mail.body, /Proof overridden by you: D/);
  assert.equal(lastSession(mod).status, 'ended');
  assert.equal(last().fields.state, 'building');
  assert.match(mail.fields.proof[0], /^Results, 4 of 4 steps with checked proof \| \.altiora\/tests\/1\.2\.0-test\.7\/RESULTS\.md$/);
  assert.match(mail.body, /kiln-1\.log SHA-256 [0-9a-f]{64}/);

  // A result, not a question: in the mailbox, but not waiting on him.
  const all = await (await local(`http://127.0.0.1:${port}/api/state`)).json();
  assert.equal(all.mail.find(m => m.id === mail.id).fyi, true);
  assert.equal(all.waiting, all.mail.filter(m => !m.reply && !m.fyi).length);
  assert.ok(all.waiting < all.mail.filter(m => !m.reply).length);

  const sheet = readFileSync(join(sessionDir(mod, '1.2.0-test.7'), 'RESULTS.md'), 'utf8');
  assert.match(sheet, /### A\. Load the world\. Hazel fires this: `larder lines check`\. \*\*PASS\*\*/);
  assert.match(sheet, /Log line 4 of evidence\/kiln-1\.log, written \d{4}-\d\d-\d\d \d\d:\d\d:\d\d:/);
  assert.match(sheet, /Screenshot from Owner: \[evidence\/B-\d+\.png\]/);
  assert.match(sheet, /Proof overridden by the owner/);
  assert.match(sheet, /\| evidence\/kiln-1\.log \| `[0-9a-f]{64}` \|/);
  const ok = cli('test', 'verify', '--build', '1.2.0-test.7');
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.match(ok.out, /A: line 4 of kiln-1\.log matches/);
  assert.match(ok.out, /the proof checks out/);

  assert.match(sheet, /## Installed\n\nliving-larder 1\.2\.0-test\.7, loaded, checked by Altiora before step A\. Line 3 of evidence\/kiln-1\.log/);
  assert.match(ok.out, /Install: line 3 of kiln-1\.log matches/);

  logs('[host] mod living-larder 1.2.0-test.8 loaded in 30.0 ms');
  const next = cli('test', 'start', '--build', '1.2.0-test.8', '--thread', THREAD);
  assert.equal(next.code, 0, next.err);
  assert.match(next.out, /5 steps, 1 carried from the last test/);
  const carried = liveSession(mod).steps.at(-1);
  assert.equal(carried.letter, 'E');
  assert.equal(carried.from, '1.2.0-test.7 C');
});

test('a critical FAIL pauses the session for a fix; resume retries the step', () => {
  logs('loaded');
  assert.equal(cli('test', 'evidence', 'A', '--log', 'loaded').code, 0);
  assert.equal(cli('test', 'step', 'A', 'pass').code, 0);
  const r = cli('test', 'step', 'B', 'fail', '--critical', 'yes', '--note', 'game froze');
  assert.match(r.out, /critical. The session is paused/);
  assert.equal(liveSession(mod).status, 'paused for a fix');
  assert.match(cli('test', 'step', 'C', 'pass').err, /paused for a fix/);
  assert.equal(cli('test', 'resume').code, 0);
  assert.match(cli('test', 'now').out, /Now B:/);
});

test('the lead hears where the test stands when it wakes', async () => {
  const { startContext } = await import('../lib/roles.js');
  Object.assign(process.env, env);
  const text = startContext({ role: 'lead', name: 'Hazel', folder: mod, board: board() });
  assert.match(text, /Test session 1\.2\.0-test\.8: running, 1 pass, 0 fail, 4 to go\. The owner is on B/);
  assert.ok(existsSync(join(sessionDir(mod, '1.2.0-test.8'), 'session.json')));
});

test('a sheet with a step that says nothing to type is refused before the test starts', () => {
  const sheet = join(mod, 'TEST-bare.md');
  writeFileSync(sheet, 'A. Wait two in-game days until Ada is hungry. PASS: she asks for food.\nB. `larder lines random`. PASS: a bubble.\n');
  const r = cli('test', 'start', '--build', '1.2.0-test.9', '--sheet', sheet);
  assert.equal(r.code, 1);
  assert.match(r.err, /steps with no command: A\. .*backticks.*fires this.*No command:.*game time/);
});

test('each step tells the owner what to type, on the CLI and in the test panel', async () => {
  assert.match(cli('test', 'now').out, /Now B: .*\nHe types: `larder lines random`\./);
  const now = (await state()).test.now;
  assert.deepEqual(now.type, ['larder lines random']);
  assert.equal(now.fires, false);
});
