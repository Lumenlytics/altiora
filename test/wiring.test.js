// The plumbing under every stage: safe writes, the wake queue on disk, the
// heartbeat and what happens after the app was off. No claude, no gh: the wake
// is a stand-in function so every outcome can be tried.

import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, utimesSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort, local } from './local-server.js';

const here = file => fileURLToPath(new URL(file, import.meta.url));
let base, root, home, mod, boardPath;
let files, write, queue, watcher, build, projects, clock;

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'altiora-wiring-'));
  root = join(base, 'Enshrouded');
  home = join(base, '_manager');
  mod = join(root, 'LivingLarder');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  process.env.ALTIORA_ROOTS = root;
  process.env.ALTIORA_HOME = home;
  process.env.ALTIORA_MANAGER = 'Bossbot 9000';
  files = await import('../lib/files.js');
  write = await import('../lib/write.js');
  queue = await import('../lib/queue.js');
  watcher = await import('../app/watcher.js');
  build = await import('../lib/build.js');
  projects = await import('../lib/projects.js');
  clock = await import('../lib/clock.js');
  boardPath = join(mod, '.altiora', 'board.md');
  write.createBoard(boardPath, { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
});

beforeEach(() => {
  rmSync(queue.queueDir(), { recursive: true, force: true });
  rmSync(build.jobPath(mod), { force: true });
});

const lead = () => ({ who: 'Hazel', folder: mod, role: 'lead', project: 'living-larder' });
const entries = () => projects.loadBoard(boardPath).entries;

test('a write lands whole: a reader never sees half a file', () => {
  const path = join(base, 'job.json');
  files.writeJson(path, { status: 'running', big: 'x'.repeat(100000) });
  assert.equal(files.readJson(path).status, 'running');
  assert.deepEqual(readdirSync(base).filter(f => f.endsWith('.tmp')), []);
});

test('a lock left by a killed writer is taken over after 10 seconds; a live one makes the write fail loudly', () => {
  const path = join(base, 'counter.json');
  writeFileSync(`${path}.writing`, '{"pid":1}');
  const old = new Date(Date.now() - 20000);
  utimesSync(`${path}.writing`, old, old);
  assert.equal(files.withLock(path, () => 'done'), 'done');
  assert.equal(existsSync(`${path}.writing`), false);

  writeFileSync(`${path}.writing`, '{"pid":1}');
  const started = Date.now();
  assert.throws(() => files.withLock(path, () => 'never'), /held for over 5 s/);
  assert.ok(Date.now() - started >= 4900);
  rmSync(`${path}.writing`);
});

test('board entries written side by side get different ids', () => {
  const runs = Array.from({ length: 6 }, (_, i) => spawnSync(process.execPath, ['-e', `
    import('${new URL('../lib/write.js', import.meta.url).href}').then(w => w.appendEntry(${JSON.stringify(boardPath)}, { author: 'Hazel', kind: 'note', body: 'parallel ${i}' }));
  `], { encoding: 'utf8' }));
  for (const r of runs) assert.equal(r.status, 0, r.stderr);
  const ids = entries().map(e => e.id);
  assert.equal(new Set(ids).size, ids.length);
});

const SESSION = '1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5';
const saveLead = () => files.writeJson(join(mod, '.altiora', 'session.json'), { who: 'Hazel', id: '1f0e2c9a', sessionId: SESSION });

test('a wake is a file on disk until a turn takes it, then it moves to done with how it ended', async () => {
  saveLead();
  queue.enqueue({ to: lead(), message: 'hello', why: 'Talk pane', from: 'Owner' });
  assert.equal(queue.pending().length, 1);
  const asked = [];
  await watcher.drainQueue(new Date(), async () => ({ woke: 'Hazel' }), (...args) => { asked.push(args); return null; });
  assert.equal(queue.pending().length, 1, 'sent is not landed');
  assert.equal(queue.delivery('Hazel').state, 'sent');
  assert.deepEqual(asked, [], 'the landing is checked from the next pass on');

  await watcher.drainQueue(new Date(), async () => assert.fail('sent twice'), (id, message) => id === SESSION && message === 'hello' ? '2026-12-08T17:52:21.743Z' : null);
  assert.equal(queue.pending().length, 0);
  const done = queue.done().at(-1);
  assert.equal(done.message, 'hello');
  assert.equal(done.from, 'Owner');
  assert.equal(done.outcome.woke, 'Hazel');
  assert.equal(done.outcome.landed, '2026-12-08T17:52:21.743Z');
  assert.equal(queue.delivery('Hazel').state, 'landed');
});

// the owner's PC, 2026-12-08: three "fire step c" wakes logged as "woke" and the
// record had no way to show whether any became a turn.
// the owner's PC, 2026-12-09: "pass" waited on a 70 s turn and came back as a mail.
test('The owner\'s own words never become a mail; they wait in Talk while the lead is busy', async () => {
  saveLead();
  queue.enqueue({ to: lead(), message: 'pass', why: 'Talk pane', from: 'Owner' });
  const sent = Date.now();
  await watcher.drainQueue(new Date(sent), async () => ({ woke: 'Hazel' }), () => null);
  await watcher.drainQueue(new Date(sent + watcher.LAND_MS * 5), async () => assert.fail('sent twice'), () => null);
  assert.equal(queue.pending().length, 1);
  assert.equal(queue.delivery('Hazel').state, 'sent');
  await watcher.drainQueue(new Date(sent + queue.BUSY_MS), async () => assert.fail('sent twice'), () => null);
  assert.equal(queue.done().at(-1).outcome.unconfirmed, true);
  assert.ok(!entries().some(e => e.kind === 'mail' && /pass/.test(e.body)), 'no mail');
});

test('news no turn takes within 90 s ends unconfirmed, and the owner gets a mail with the message', async () => {
  saveLead();
  queue.enqueue({ to: lead(), message: 'fire step c', why: 'PR #12' });
  const sent = Date.now();
  await watcher.drainQueue(new Date(sent), async () => ({ woke: 'Hazel' }), () => null);
  await watcher.drainQueue(new Date(sent + watcher.LAND_MS - 1000), async () => assert.fail('sent twice'), () => null);
  assert.equal(queue.pending().length, 1);
  await watcher.drainQueue(new Date(sent + watcher.LAND_MS), async () => assert.fail('sent twice'), () => null);
  assert.equal(queue.pending().length, 0);
  assert.equal(queue.done().at(-1).outcome.unconfirmed, true);
    const mail = entries().filter(e => e.kind === 'mail').at(-1);
  assert.match(mail.fields.question, /Couldn't reach Hazel/);
  assert.match(mail.fields['why-now'], /no turn took the message/);
  assert.match(mail.body, /fire step c/);
});

test('only news goes through the inbox; the owner\'s words go as his own turn', async () => {
  saveLead();
  queue.enqueue({ to: lead(), message: 'fire step c', why: 'Talk pane', from: 'Owner' }, new Date(Date.now() - 2));
  queue.enqueue({ to: { ...lead(), folder: join(base, 'OtherMod') }, message: 'PR news', why: 'PR #12' }, new Date(Date.now() - 1));
  const asked = [];
  await watcher.drainQueue(new Date(), async (to, message, patient, inbox) => { asked.push([message, inbox]); return { woke: 'Hazel' }; }, () => null);
  assert.deepEqual(asked, [['fire step c', false], ['PR news', true]]);
});

test('the next message to a session waits until the one before it has landed', async () => {
  saveLead();
  queue.enqueue({ to: lead(), message: 'first', why: 'a', from: 'Owner' }, new Date(Date.now() - 2));
  queue.enqueue({ to: lead(), message: 'second', why: 'b', from: 'Owner' }, new Date(Date.now() - 1));
  const tried = [];
  const wakeFn = async (to, message) => { tried.push(message); return { woke: 'Hazel' }; };
  await watcher.drainQueue(new Date(), wakeFn, () => null);
  await watcher.drainQueue(new Date(), wakeFn, () => null);
  assert.deepEqual(tried, ['first']);
  await watcher.drainQueue(new Date(), wakeFn, (id, message) => message === 'first' ? new Date().toISOString() : null);
  assert.deepEqual(tried, ['first', 'second']);
});

test('Talk shows what the session is doing until its reply lands', async () => {
  const sessions = await import('../lib/sessions.js');
  const config = join(base, 'claude-config-doing');
  const dir = join(config, 'projects', 'C--Dev-Enshrouded-LivingLarder');
  mkdirSync(dir, { recursive: true });
  /** @type {any[]} */
  const rows = [
    { type: 'user', timestamp: '2026-12-08T17:43:26.374Z', message: { role: 'user', content: 'Done (step A)' } },
    { type: 'assistant', timestamp: '2026-12-08T17:43:30.391Z', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'grep -a "loaded" kiln.log', description: 'Find the load line in kiln.log' } }] } },
    { type: 'user', timestamp: '2026-12-08T17:43:31.137Z', message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } },
  ];
  const path = join(dir, `${SESSION}.jsonl`);
  writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  try {
    let talk = sessions.conversation(SESSION);
    assert.deepEqual(talk.turns.map(t => t.from), ['you']);
    assert.equal(talk.doing.what, 'Find the load line in kiln.log');
    rows.push({ type: 'assistant', timestamp: '2026-12-08T17:43:54.493Z', message: { role: 'assistant', content: [{ type: 'text', text: 'A: PASS.' }] } });
    writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    talk = sessions.conversation(SESSION);
    assert.deepEqual(talk.turns.map(t => t.text), ['Done (step A)', 'A: PASS.']);
    assert.equal(talk.doing, null);
    rows.splice(2, 0, { type: 'attachment', timestamp: '2026-12-08T17:43:30.500Z', attachment: { type: 'queued_command', prompt: 'I am ready for D', commandMode: 'prompt' } });
    writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    talk = sessions.conversation(SESSION);
    assert.deepEqual(talk.turns.map(t => [t.from, t.text]), [['you', 'Done (step A)'], ['you', 'I am ready for D'], ['them', 'A: PASS.']], 'taken mid-turn');
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test('Talk scrolls back through this session, then the sessions before it', async () => {
  const sessions = await import('../lib/sessions.js');
  const config = join(base, 'claude-config-back');
  const dir = join(config, 'projects', 'C--Dev-Enshrouded-LivingLarder');
  mkdirSync(dir, { recursive: true });
  const OLD = '11111111-2222-3333-4444-555555555555';
  const say = (n, from) => JSON.stringify({ type: from, timestamp: `2026-12-12T10:${String(n).padStart(2, '0')}:00.000Z`, message: { role: from, content: from === 'user' ? `you ${n}` : [{ type: 'text', text: `them ${n}` }] } });
  writeFileSync(join(dir, `${OLD}.jsonl`), [say(1, 'user'), say(2, 'assistant')].join('\n') + '\n');
  writeFileSync(join(dir, `${SESSION}.jsonl`), Array.from({ length: 50 }, (_, i) => say(i + 3, i % 2 ? 'assistant' : 'user')).join('\n') + '\n');
  const saved = { sessionId: SESSION, past: [{ sessionId: OLD, started: null, ended: '2026-12-12T10:02:30.000Z', why: 'its context passed the cap' }] };
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  try {
    const now = sessions.conversation(SESSION);
    assert.equal(now.turns.length, 40);
    assert.equal(now.start, 10);
    assert.equal(sessions.sessionChain(saved).length, 2);
    const page = sessions.earlier(saved, 1, now.start);
    assert.deepEqual([page.start, page.turns.length, page.turns[0].text], [0, 10, 'you 3']);
    const old = sessions.earlier(saved, 0, null);
    assert.deepEqual(old.turns.map(t => t.text), ['you 1', 'them 2']);
    assert.equal(old.why, 'its context passed the cap');
    assert.equal(sessions.earlier(saved, 2, null), null, 'only the sessions this folder kept');
    assert.equal(sessions.conversation(SESSION, 40, 5).turns.length, 45, 'from holds the page still');
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test('a landing is read from the transcript: newest copy only, whitespace aside', async () => {
  const sessions = await import('../lib/sessions.js');
  const config = join(base, 'claude-config');
  const dir = join(config, 'projects', 'C--Dev-Enshrouded-LivingLarder');
  mkdirSync(dir, { recursive: true });
  const rows = [
    { type: 'user', timestamp: '2026-12-08T17:49:34.808Z', message: { role: 'user', content: 'fire step c' } },
    { type: 'user', isMeta: true, timestamp: '2026-12-08T17:50:00.000Z', message: { role: 'user', content: 'line one line two' } },
    { type: 'assistant', timestamp: '2026-12-08T17:50:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'fire step c' }] } },
    { type: 'user', timestamp: '2026-12-08T17:51:00.000Z', message: { role: 'user', content: [{ type: 'text', text: 'line one line two' }] } },
    { type: 'user', isMeta: true, timestamp: '2026-12-08T17:52:00.000Z', message: { role: 'user', content: 'Another Claude session sent a message:\nThe watcher: PR #12 merged.\n\nThis came from another Claude session.' } },
    { type: 'attachment', timestamp: '2026-12-08T17:53:00.000Z', attachment: { type: 'queued_command', prompt: 'pass', commandMode: 'prompt' } },
    { type: 'attachment', timestamp: '2026-12-08T17:54:00.000Z', attachment: { type: 'queued_command', prompt: 'The owner took a screenshot for step D:\nC:\\shot1.png\nThe owner took a screenshot for step D:\nC:\\shot2.png', commandMode: 'prompt' } },
    { type: 'user', timestamp: '2026-12-08T17:55:00.000Z', message: { role: 'user', content: 'screenshot attached\nfail\nnext step' } },
  ];
  writeFileSync(join(dir, `${SESSION}.jsonl`), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  try {
    assert.equal(sessions.landed(SESSION, 'fire step c', '2026-12-08T17:49:31.685Z'), '2026-12-08T17:49:34.808Z');
    assert.equal(sessions.landed(SESSION, 'fire step c', '2026-12-08T17:51:09.682Z'), null, 'an earlier copy of the same words is not this one');
    assert.equal(sessions.landed(SESSION, 'line one\nline two', '2026-12-08T17:49:00.000Z'), '2026-12-08T17:51:00.000Z');
    assert.equal(sessions.landed(SESSION, 'The watcher: PR #12 merged.', '2026-12-08T17:51:30.000Z'), '2026-12-08T17:52:00.000Z', 'through the inbox');
    assert.equal(sessions.landed(SESSION, 'pass', '2026-12-08T17:52:30.000Z'), '2026-12-08T17:53:00.000Z', 'taken mid-turn on a line');
    assert.equal(sessions.landed(SESSION, 'The owner took a screenshot for step D:\nC:\\shot1.png', '2026-12-08T17:53:30.000Z'), '2026-12-08T17:54:00.000Z', 'joined with the next one mid-turn');
    assert.equal(sessions.landed(SESSION, 'The owner took a screenshot for step D:\nC:\\shot2.png', '2026-12-08T17:53:30.000Z'), '2026-12-08T17:54:00.000Z', 'joined with the one before');
    assert.equal(sessions.landed(SESSION, 'fail', '2026-12-08T17:54:30.000Z'), '2026-12-08T17:55:00.000Z', 'a line in the middle of a joined turn');
    assert.equal(sessions.landed(SESSION, 'step', '2026-12-08T17:54:30.000Z'), null, 'part of a line is not the message');
    assert.equal(sessions.landed('no-such-session', 'fire step c', '2026-12-08T17:00:00.000Z'), null);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});

test('a wake that errors is retried, spaced out, and comes to the owner after five in a row', async () => {
  queue.enqueue({ to: lead(), message: 'PR news', why: 'PR #12' });
  let now = Date.now();
  for (let i = 1; i <= 4; i++) {
    await watcher.drainQueue(new Date(now), async () => ({ error: 'resume timed out' }));
    const item = queue.pending()[0];
    assert.equal(item.errors, i);
    assert.equal(item.nextAt, now + queue.backoff(i));
    now = item.nextAt;
  }
  await watcher.drainQueue(new Date(now), async () => ({ error: 'resume timed out' }));
  assert.equal(queue.pending().length, 0);
  assert.equal(queue.done().at(-1).outcome.failed, true);
  const mail = entries().filter(e => e.kind === 'mail').at(-1);
  assert.match(mail.fields.question, /Couldn't reach Hazel/);
  assert.match(mail.body, /PR news/);
});

test('a lead waiting on the owner keeps its PR news however long he takes', async () => {
  queue.enqueue({ to: lead(), message: 'ready to merge', why: 'PR #12', patient: true });
  let now = Date.now();
  for (let i = 0; i < queue.BUSY_MS / 30000 + 10; i++) {
    await watcher.drainQueue(new Date(now), async () => ({ busy: 'Hazel', state: 'waiting on you' }));
    now += 30000;
  }
  assert.equal(queue.pending().length, 1);
  assert.equal(queue.pending()[0].tries, 0);
});

test('a lead working for an hour straight is given up on, and the owner gets the message', async () => {
  queue.enqueue({ to: lead(), message: 'stop at a clean point', why: 'job limit', patient: true });
  let now = Date.now();
  for (let i = 0; i <= queue.BUSY_MS / 30000; i++) {
    await watcher.drainQueue(new Date(now), async () => ({ busy: 'Hazel', state: 'working' }));
    now += 30000;
  }
  assert.equal(queue.pending().length, 0);
  assert.equal(queue.done().at(-1).outcome.gaveUp, true);
  assert.match(entries().filter(e => e.kind === 'mail').at(-1).body, /stop at a clean point/);
});

test('a PR wake is dropped at send time once the build is no longer running', async () => {
  build.saveJob(mod, { ...build.newJob('foods-1.3'), status: 'stuck' });
  queue.enqueue({ to: lead(), message: 'merged, make the zip', why: 'PR #12 merged', job: { mod, thread: 'foods-1.3', while: ['running'] } });
  let sent = 0;
  await watcher.drainQueue(new Date(), async () => { sent++; return { woke: 'Hazel' }; });
  assert.equal(sent, 0);
  assert.match(queue.done().at(-1).outcome.dropped, /stuck/);
});

test('a second wake for a busy lead waits behind the first, so they land in order', async () => {
  queue.enqueue({ to: lead(), message: 'first', why: 'a' }, new Date(Date.now() - 2));
  queue.enqueue({ to: lead(), message: 'second', why: 'b' }, new Date(Date.now() - 1));
  const tried = [];
  await watcher.drainQueue(new Date(), async (to, message) => { tried.push(message); return { busy: 'Hazel', state: 'working' }; });
  assert.deepEqual(tried, ['first']);
});

test('altiora wake drops a file in the queue and says so; the app is off, so it says that too', () => {
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), 'wake', 'Hazel', '--message', 'Bossbot 9000 here: line one\nline two'], { cwd: home, encoding: 'utf8', env: process.env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Queued for Hazel, but the app isn't running/);
  const item = queue.pending()[0];
  assert.equal(item.to.who, 'Hazel');
  assert.match(item.message, /line one\nline two/);
});

test('altiora wake takes a name with spaces, quoted or not, or with the spaces left out', () => {
  for (const name of [['Bossbot 9000'], ['Bossbot', '9000'], ['bossbot9000']]) {
    const r = spawnSync(process.execPath, [here('../bin/altiora.js'), 'wake', ...name, '--message', 'hello'], { cwd: home, encoding: 'utf8', env: process.env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Queued for Bossbot 9000/);
  }
});

test('the heartbeat says whether the clock is on', () => {
  assert.equal(clock.clockOn(new Date(), null), false);
  clock.beat(new Date().toISOString(), 'abc');
  assert.equal(clock.clockOn(), true);
  assert.equal(clock.clockOn(new Date(Date.now() + clock.FRESH_MS + 1000)), false);
});

test('after the app was off: a note on every running build, a wake only for one with no PR yet', () => {
  build.saveJob(mod, build.newJob('foods-1.3'));
  const before = entries().length;
  watcher.afterGap('2026-12-07T20:00:00.000Z');
  const note = entries().at(-1);
  assert.equal(entries().length, before + 1);
  assert.equal(note.fields.interrupted, 'yes');
  assert.equal(queue.pending().length, 1);

  rmSync(queue.queueDir(), { recursive: true, force: true });
  build.saveJob(mod, { ...build.newJob('foods-1.3'), pr: 'https://github.com/RyrinsRealm/LivingLarder/pull/12' });
  watcher.afterGap('2026-12-07T20:00:00.000Z');
  assert.equal(queue.pending().length, 0);
});

test('one broken file never takes the app down: that request fails, the next one works', async () => {
  const port = await freePort();
  const env = { ...process.env, ALTIORA_PORT: String(port), ALTIORA_POLL: '0', ALTIORA_CLAUDE: join(base, 'no-claude.js') };
  rmSync(clock.heartbeatPath(), { force: true });
  const server = spawn(process.execPath, [here('../app/server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((ok, no) => {
      server.stdout.on('data', d => String(d).includes('Altiora on') && ok(undefined));
      server.once('exit', code => no(new Error(`server exited ${code}`)));
    });
    writeFileSync(build.jobPath(mod), '{"status": "runn');
    const bad = await local(`http://127.0.0.1:${port}/api/state`);
    assert.equal(bad.status, 500);
    build.saveJob(mod, build.newJob('foods-1.3'));
    const good = await local(`http://127.0.0.1:${port}/api/state`);
    assert.equal(good.status, 200);
    assert.ok(clock.readHeartbeat().pid > 0);

    // A second copy refuses to start while the first one's heartbeat is fresh.
    const second = spawnSync(process.execPath, [here('../app/server.js')], { env: { ...env, ALTIORA_PORT: String(await freePort()) }, encoding: 'utf8', timeout: 10000 });
    assert.equal(second.status, 1);
    assert.match(second.stderr, /already running/);
  } finally {
    server.kill();
  }
});

test('altiora doctor names what blocks a run and exits 1 when something does', () => {
  rmSync(clock.heartbeatPath(), { force: true });
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), 'doctor'], { cwd: home, encoding: 'utf8', env: process.env });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL\s+App \(the clock\)\s+never ran here/);
  assert.match(r.stdout, /Hazel folder/);
  assert.match(r.stdout, /Wake queue/);
});

test('changed files are read whole, the first one included, and .altiora and .claude are left out', async () => {
  const { changed } = await import('../lib/git.js');
  const repo = join(base, 'repo');
  mkdirSync(join(repo, '.altiora'), { recursive: true });
  const id = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e' };
  const g = args => spawnSync('git', args, { cwd: repo, env: id, encoding: 'utf8' });
  g(['init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'Foods.cs'), 'a');
  writeFileSync(join(repo, '.altiora', 'board.md'), 'a');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'first']);
  writeFileSync(join(repo, 'Foods.cs'), 'b');
  writeFileSync(join(repo, '.altiora', 'board.md'), 'b');
  mkdirSync(join(repo, '.claude'));
  writeFileSync(join(repo, '.claude', 'settings.json'), '{}');
  assert.deepEqual(changed(repo), ['Foods.cs']);
});
