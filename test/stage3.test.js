// Stage 3 offline: the interview, the first run of the offline tests, the
// approval mail, the lock, and the gate that keeps a build from starting early.
// dotnet is stood in for by a script that hands back saved TRX files.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, appendEntry } from '../lib/write.js';
import { loadBoard } from '../lib/projects.js';
import { readInterview, gate, readLock } from '../lib/spec.js';
import { freePort, local } from './local-server.js';

const here = file => fileURLToPath(new URL(file, import.meta.url));
const fixture = name => here(`./fixtures/stage3/${name}`);
const THREAD = 'foods-1.3';
let base, root, home, mod, env, server, port;

const SPEC = `# Living Larder 1.3.0 Foods

## What it is
Four Living Larder foods, one per group, each with a buff for its group.

## Rules
1. Hearty Stew (Meat), Garden Salad (Veggies), Trail Bread (Carbs), Honey Cake (Sweets). (Q3)
2. Food buffs start off on an existing world. (standing answer S1)

## Known Kiln limits
The game's own foods can't be given a status. (Q4)

## Out of scope
Spoilage (1.4).

## Tests

### Offline
project: tests/LivingLarder.Tests
- NewFoodsAreInTheCatalog: the four foods are in the catalog
- FoodBuffsOffOnAnExistingWorld: the switch starts off on an old world

### In game
- larder foods check lists 4 foods with their groups

### Your steps
A. Cook each food: \`larder foods give\` puts the ingredients in your bag. PASS: all four come out of the station.
B. Eat Hearty Stew. No command: eating is the step. PASS: "Well fed: Meat" shows.
`;

const TESTS = `using Xunit;
namespace LivingLarder.Tests;
public class FoodsTests
{
    [Fact] public void NewFoodsAreInTheCatalog() => Assert.Fail("missing: Foods.Catalog");
    [Fact] public void FoodBuffsOffOnAnExistingWorld() => Assert.Fail("missing: WorldSettings.FoodBuffs");
}
`;

const GIT_ID = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'altiora-s3-'));
  root = join(base, 'Enshrouded');
  home = join(base, '_manager');
  mod = join(root, 'LivingLarder');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  const board = join(mod, '.altiora', 'board.md');
  createBoard(board, { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  appendEntry(board, { author: 'Hazel', kind: 'thread', fields: { thread: THREAD, title: 'Living Larder 1.3 Foods' } });
  writeFileSync(join(home, '.altiora', 'rules.json'), JSON.stringify({
    never: ['Publishing a mod'],
    standing: [{ id: 'S1', scope: 'all', question: 'Does a new system start on for old worlds?', answer: 'No, it starts off on an existing world.' }],
  }));
  const dotnet = join(base, 'fake-dotnet.mjs');
  copyFileSync(fixture('fake-dotnet.mjs.txt'), dotnet);
  // A claude that isn't there: the watcher's wake fails quietly instead of starting a session.
  // The mod is a git repo on main, as every real one is; no origin, like a local-only mod.
  for (const args of [['init', '-q', '-b', 'main'], ['add', 'README.md'], ['commit', '-q', '-m', 'first']]) {
    if (args[0] === 'add') writeFileSync(join(mod, 'README.md'), 'Living Larder\n');
    const g = spawnSync('git', args, { cwd: mod, encoding: 'utf8', env: { ...process.env, ...GIT_ID } });
    if (g.status !== 0) throw new Error(g.stderr);
  }
  env = { ...process.env, ...GIT_ID, ALTIORA_ROOTS: root, ALTIORA_HOME: home, ALTIORA_MANAGER: 'Ora', ALTIORA_DOTNET: dotnet, ALTIORA_GH: join(base, 'no-gh.js'), ALTIORA_CLAUDE: join(base, 'no-claude.js') };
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

function cli(args, extra = {}) {
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), ...args], { cwd: mod, encoding: 'utf8', env: { ...env, ...extra } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function hook(payload) {
  const r = spawnSync(process.execPath, [here('../hooks/board-guard.js')], { input: JSON.stringify({ cwd: mod, session_id: 't', ...payload }), encoding: 'utf8', env });
  return { code: r.status, err: r.stderr };
}

async function post(path, body) {
  const res = await local(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

const board = () => loadBoard(join(mod, '.altiora', 'board.md'));
const specFile = () => join(mod, '.altiora', 'specs', THREAD, 'SPEC.md');
const testFile = () => join(mod, 'tests', 'LivingLarder.Tests', 'FoodsTests.cs');

test('spec new makes the spec folder and logs the start on the board', () => {
  const r = cli(['spec', 'new', '--thread', THREAD, '--title', 'Living Larder 1.3.0 Foods']);
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(specFile()));
  assert.ok(existsSync(join(mod, '.altiora', 'specs', THREAD, 'interview.md')));
  assert.match(board().entries.at(-1).body, /Spec interview started/);
});

test('questions go one at a time, each with a suggested answer', () => {
  let r = cli(['spec', 'ask', '--thread', THREAD, '--question', 'Which groups get a buff?', '--suggested', 'Meat, Veggies, Carbs, Sweets', '--option', 'All five', '--why', 'Funny foods have no clear buff.']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Q1 is waiting on the owner/);
  r = cli(['spec', 'ask', '--thread', THREAD, '--question', 'Second?', '--suggested', 'x']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /Q1 is still waiting on the owner/);
  r = cli(['spec', 'answer', '--thread', THREAD, '--answer', 'Meat, Veggies, Carbs, Sweets']);
  assert.equal(r.code, 0, r.err);
  const q = readInterview(mod, THREAD).questions[0];
  assert.equal(q.suggested, 'Meat, Veggies, Carbs, Sweets');
  assert.deepEqual(q.options, ['All five']);
  assert.equal(q.by, 'Owner');
});

test('a standing answer is used instead of asking, and logged on the board', () => {
  const r = cli(['spec', 'ask', '--thread', THREAD, '--question', 'Do food buffs start on for old worlds?', '--suggested', 'Off', '--standing', 'S1']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /answered from standing answer S1/);
  const note = board().entries.at(-1);
  assert.equal(note.fields.standing, 'S1');
  assert.match(note.body, /Answered from standing answer S1/);
  assert.equal(readInterview(mod, THREAD).questions[1].by, 'standing S1');
});

test('a Kiln limit is asked as a question, flagged, not worked around', () => {
  const r = cli(['spec', 'ask', '--thread', THREAD, '--question', 'Kiln can\'t change the game\'s own foods. Only ours get buffs?', '--suggested', 'Only our foods', '--option', 'Hold for a proof build', '--kiln-limit', 'yes']);
  assert.equal(r.code, 0, r.err);
  const q = readInterview(mod, THREAD).questions[2];
  assert.equal(q.kilnLimit, 'yes');
  assert.equal(q.answer, undefined);
});

test('"use your picks for the rest" answers this and every later question with the suggestion', () => {
  assert.equal(cli(['spec', 'picks', '--thread', THREAD]).code, 0);
  const r = cli(['spec', 'ask', '--thread', THREAD, '--question', 'Buff length?', '--suggested', '10 minutes']);
  assert.match(r.out, /answered with your pick/);
  const qs = readInterview(mod, THREAD).questions;
  assert.equal(qs[2].by, 'picks');
  assert.equal(qs[3].answer, '10 minutes');
  assert.equal(qs[3].by, 'picks');
});

test('the lead asks from the question plan; a plan id that isn\'t there is refused', () => {
  const t = 'plan-check';
  assert.equal(cli(['spec', 'new', '--thread', t, '--title', 'Plan check']).code, 0);
  let r = cli(['spec', 'ask', '--thread', t, '--from-plan', 'Q1', '--question', 'A?', '--suggested', 'a']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /no question plan/);
  writeFileSync(join(mod, '.altiora', 'specs', t, 'questions.md'), '# Plan\n\n## Q1\nquestion: A?\nsuggested: a\n\n## Q2\nquestion: B?\nsuggested: b\n');
  r = cli(['spec', 'ask', '--thread', t, '--from-plan', 'Q7', '--question', 'A?', '--suggested', 'a']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /the plan has no Q7; it has Q1, Q2/);
  r = cli(['spec', 'ask', '--thread', t, '--from-plan', 'q1', '--question', 'A?', '--suggested', 'a']);
  assert.equal(r.code, 0, r.err);
  assert.equal(readInterview(mod, t).questions[0].plan, 'Q1');
  rmSync(join(mod, '.altiora', 'specs', t), { recursive: true, force: true });
});

test('a 13th question to the owner is refused unless the lead gives a reason, which is logged', () => {
  const t = 'cap-check';
  assert.equal(cli(['spec', 'new', '--thread', t, '--title', 'Cap check']).code, 0);
  // A standing answer costs him nothing and doesn't count.
  assert.equal(cli(['spec', 'ask', '--thread', t, '--question', 'Old worlds?', '--suggested', 'Off', '--standing', 'S1']).code, 0);
  for (let n = 1; n <= 12; n++) {
    assert.equal(cli(['spec', 'ask', '--thread', t, '--question', `Q ${n}?`, '--suggested', 'yes']).code, 0);
    assert.equal(cli(['spec', 'answer', '--thread', t, '--answer', 'yes']).code, 0);
  }
  let r = cli(['spec', 'ask', '--thread', t, '--question', 'One more?', '--suggested', 'yes']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /already had 12 questions/);
  r = cli(['spec', 'ask', '--thread', t, '--question', 'One more?', '--suggested', 'yes', '--over-cap', 'He said go on: the chest needs a size']);
  assert.equal(r.code, 0, r.err);
  const q = readInterview(mod, t).questions.at(-1);
  assert.equal(q['over-cap'], 'He said go on: the chest needs a size');
  assert.match(board().entries.at(-1).body, /past the 12-question cap: He said go on/);
  // Picks cost him nothing either: once he says "use your picks", the cap doesn't apply.
  assert.equal(cli(['spec', 'answer', '--thread', t, '--answer', 'yes']).code, 0);
  assert.equal(cli(['spec', 'picks', '--thread', t]).code, 0);
  assert.equal(cli(['spec', 'ask', '--thread', t, '--question', 'Colour?', '--suggested', 'Oak']).code, 0);
  rmSync(join(mod, '.altiora', 'specs', t), { recursive: true, force: true });
});

test('spec ready refuses while the tests are missing or not run', () => {
  writeFileSync(specFile(), SPEC);
  const r = cli(['spec', 'ready', '--thread', THREAD]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /NO\s+Offline tests exist/);
  assert.match(r.out, /yes\s+Spec written/);
});

test('a test project that does not build counts as broken, with the compiler line on the board', () => {
  mkdirSync(join(mod, 'tests', 'LivingLarder.Tests'), { recursive: true });
  writeFileSync(testFile(), TESTS);
  const r = cli(['spec', 'run', '--thread', THREAD], { FAKE_TRX: 'none' });
  assert.notEqual(r.code, 0);
  assert.match(r.err, /didn't build/);
  assert.match(board().entries.at(-1).body, /error CS0246/);
});

test('a test that already passes, or fails on a null reference, keeps the gate shut', () => {
  cli(['spec', 'run', '--thread', THREAD], { FAKE_TRX: fixture('passes.trx') });
  assert.match(gate(mod, THREAD).checks[2].detail, /already pass, so they prove nothing: NewFoodsAreInTheCatalog/);
  cli(['spec', 'run', '--thread', THREAD], { FAKE_TRX: fixture('broken.trx') });
  assert.match(gate(mod, THREAD).checks[2].detail, /broken, not missing a feature: NewFoodsAreInTheCatalog/);
});

test('a step that says nothing to type keeps the gate shut', () => {
  const good = readFileSync(specFile(), 'utf8');
  writeFileSync(specFile(), good.replace('B. Eat Hearty Stew. No command: eating is the step.', 'B. Wait until the villagers are hungry, then eat Hearty Stew.'));
  const check = gate(mod, THREAD).checks[3];
  assert.equal(check.ok, false);
  assert.match(check.detail, /steps with no command: B/);
  writeFileSync(specFile(), good);
  assert.equal(gate(mod, THREAD).checks[3].ok, true);
});

test('every test failing on an assertion passes the first four checks, and the board keeps the run as proof', () => {
  const r = cli(['spec', 'run', '--thread', THREAD], { FAKE_TRX: fixture('right.trx') });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /All 2 fail for the right reason/);
  const g = gate(mod, THREAD);
  assert.deepEqual(g.checks.map(c => c.ok), [true, true, true, true, false]);
  assert.equal(g.checks[4].detail, 'waiting on you');
  assert.match(board().entries.at(-1).fields.proof[0], /first-run\.trx/);
});

test('"build it" before approval is refused, says why on the board, and starts nothing', () => {
  const r = cli(['build', 'start', '--thread', THREAD]);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /no build until the spec is approved/);
  assert.match(board().entries.at(-1).body, /Build refused by the spec gate.*Your approval: waiting on you/);
  assert.equal(existsSync(join(mod, '.altiora', 'build.json')), false);
});

test('the Builder and Fixer cannot be started while no build is running', () => {
  const r = hook({ tool_name: 'Task', tool_input: { subagent_type: 'altiora:builder', prompt: 'build it' } });
  assert.equal(r.code, 2);
  assert.match(r.err, /Rule spec-gate/);
  assert.equal(hook({ tool_name: 'Task', tool_input: { subagent_type: 'spec-interviewer', prompt: 'next question' } }).code, 0);
});

test('the Builder may not touch a test even before the lock; the lead may', () => {
  const builder = hook({ tool_name: 'Edit', agent_type: 'altiora:builder', tool_input: { file_path: testFile(), old_string: 'Assert.Fail', new_string: 'Assert.True(true); //' } });
  assert.equal(builder.code, 2);
  assert.match(builder.err, /Rule tests-not-builders/);
  const shell = hook({ tool_name: 'Bash', agent_type: 'fixer', tool_input: { command: 'echo "" > tests/LivingLarder.Tests/FoodsTests.cs' } });
  assert.equal(shell.code, 2);
  assert.equal(hook({ tool_name: 'Edit', tool_input: { file_path: testFile(), old_string: 'x', new_string: 'y' } }).code, 0);
  assert.ok(readFileSync(join(mod, '.altiora', 'guard.log'), 'utf8').includes('tests-not-builders'));
});

test('spec ready sends one "Approve this spec?" mail with the three answers', () => {
  const r = cli(['spec', 'ready', '--thread', THREAD]);
  assert.equal(r.code, 0, r.err);
  const m = board().entries.at(-1);
  assert.equal(m.kind, 'mail');
  assert.equal(m.fields.spec, THREAD);
  assert.deepEqual(m.fields.option, ['Approve and build', 'Approve, build later', 'Change something']);
  assert.match(m.fields.question, /^Approve this spec\? Living Larder 1\.3\.0 Foods/);
  assert.match(m.body, /written by the Spec interviewer, not the Builder/);
  assert.notEqual(cli(['spec', 'ready', '--thread', THREAD]).code, 0);
});

test('words typed on the approval mail are a comment: nothing is approved and the mail stays open', async () => {
  const id = board().entries.at(-1).id;
  const r = await post('/api/reply', { project: 'living-larder', id, answer: 'approve it, looks good' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.comment);
  assert.equal(board().entries.at(-1).kind, 'comment');
  assert.equal(readLock(mod, THREAD), null);
  const res = await local(`http://127.0.0.1:${port}/api/state`);
  const m = (await res.json()).mail.find(x => x.id === id);
  assert.equal(m.reply, null);
  assert.equal(m.comments.length, 1);
  assert.equal(m.actions, true);
  // A button number that isn't one of the mail's options is refused.
  assert.equal((await post('/api/reply', { project: 'living-larder', id, option: 7 })).status, 400);
});

test('a lead cannot answer for the owner: replies only withdraw, and action fields are Altiora\'s own', () => {
  const id = board().entries.filter(e => e.kind === 'mail').at(-1).id;
  let r = cli(['board', 'add', 'reply', '--re', id, '--answer', 'Approve and build']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /message --from the owner/);
  r = cli(['board', 'add', 'mail', '--spec', THREAD, '--question', 'Approve?', '--proposed', 'Approve and build', '--why-now', 'x', '--why-you', 'y']);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /--spec can only be set by the Altiora command/);
  assert.notEqual(cli(['board', 'add', 'comment', '--re', id, '--body', 'hi']).code, 0);
});

test('approving after a test went missing is refused and records nothing', async () => {
  const id = board().entries.filter(e => e.kind === 'mail').at(-1).id;
  const lastBefore = board().entries.at(-1).id;
  const hidden = testFile() + '.away';
  renameSync(testFile(), hidden);
  const r = await post('/api/reply', { project: 'living-larder', id, option: 0 });
  renameSync(hidden, testFile());
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Offline tests exist: not found/);
  assert.equal(board().entries.at(-1).id, lastBefore);
  assert.equal(readLock(mod, THREAD), null);
});

test('"Approve, build later" locks the spec and tests but starts no build; his notes go on the reply', async () => {
  const id = board().entries.filter(e => e.kind === 'mail').at(-1).id;
  const r = await post('/api/reply', { project: 'living-larder', id, option: 1, note: 'Keep the spoilage timer short.' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const reply = board().entries.find(e => e.kind === 'reply' && e.fields.re === id);
  assert.equal(reply.fields.answer, 'Approve, build later');
  assert.equal(reply.body, 'Keep the spoilage timer short.');
  const lock = readLock(mod, THREAD);
  assert.deepEqual(Object.keys(lock.files).sort(), [`.altiora/specs/${THREAD}/SPEC.md`, 'tests/LivingLarder.Tests/FoodsTests.cs']);
  assert.equal(existsSync(join(mod, '.altiora', 'build.json')), false);
  assert.equal(gate(mod, THREAD, { time: 'now', answer: 'x' }).open, true);
});

test('after the lock nobody edits the spec or a test, by tool or by shell', () => {
  const edit = hook({ tool_name: 'Edit', tool_input: { file_path: specFile(), old_string: 'Spoilage', new_string: 'Nothing' } });
  assert.equal(edit.code, 2);
  assert.match(edit.err, /Rule spec-locked/);
  assert.equal(hook({ tool_name: 'Write', tool_input: { file_path: testFile(), content: '' } }).code, 2);
  assert.equal(hook({ tool_name: 'Write', tool_input: { file_path: join(mod, '.altiora', 'specs', THREAD, 'spec.lock'), content: '{}' } }).code, 2);
  assert.equal(hook({ tool_name: 'Bash', tool_input: { command: 'sed -i s/Fail/True/ tests/LivingLarder.Tests/FoodsTests.cs' } }).code, 2);
  assert.equal(hook({ tool_name: 'Bash', tool_input: { command: 'cat tests/LivingLarder.Tests/FoodsTests.cs' } }).code, 0);
  assert.equal(hook({ tool_name: 'Edit', tool_input: { file_path: join(mod, 'FoodCatalog.cs'), old_string: 'a', new_string: 'b' } }).code, 0);
});

test('build start opens once approved, and only one build runs at a time', () => {
  let r = cli(['build', 'start', '--thread', THREAD]);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(readFileSync(join(mod, '.altiora', 'build.json'), 'utf8')).status, 'running');
  assert.equal(board().entries.at(-1).fields.state, 'building');
  // The approved spec and tests are on main, and the build is on its own branch.
  const g = args => spawnSync('git', args, { cwd: mod, encoding: 'utf8' }).stdout.trim();
  assert.equal(g(['rev-parse', '--abbrev-ref', 'HEAD']), `build/${THREAD}`);
  assert.match(g(['log', '-1', '--format=%s', 'main']), new RegExp(`^Spec ${THREAD}: approved by the owner`));
  assert.match(g(['show', '--name-only', '--format=', 'main']), /tests\/LivingLarder\.Tests\/FoodsTests\.cs/);
  assert.match(g(['show', '--name-only', '--format=', 'main']), /SPEC\.md/);
  assert.equal(hook({ tool_name: 'Task', tool_input: { subagent_type: 'altiora:builder', prompt: 'go' } }).code, 0);
  r = cli(['build', 'start', '--thread', THREAD]);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /one build at a time/);
});

test('a locked test changed behind the guard shuts the gate again', () => {
  rmSync(join(mod, '.altiora', 'build.json'));
  writeFileSync(testFile(), TESTS.replace('Assert.Fail("missing: Foods.Catalog")', 'Assert.True(true)'));
  const r = cli(['build', 'start', '--thread', THREAD]);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /changed since you approved: tests\/LivingLarder.Tests\/FoodsTests.cs/);
  writeFileSync(testFile(), TESTS);
});

test('the app shows each spec with its checks, tests and the waiting question', async () => {
  const res = await local(`http://127.0.0.1:${port}/api/state`);
  const s = (await res.json()).boards[0].specs[0];
  assert.equal(s.thread, THREAD);
  assert.equal(s.checks.length, 5);
  assert.deepEqual(s.tests.map(t => t.status), ['fails', 'fails']);
  assert.equal(s.questions.length, 4);
});
