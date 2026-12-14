// Talk's slash commands, offline: SOP files, trials, per-folder model and cap,
// notes, and /restart marking a session fresh, against a fake claude.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SESSION = '5b1c3f0e-2a4d-4e6f-8a9b-0c1d2e3f4a5b';
let base, home, mod, lib, cmd, sessions, roles;

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'altiora-cmd-'));
  home = join(base, '_manager');
  mod = join(base, 'Enshrouded', 'LivingLarder');
  lib = join(base, '_library');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  mkdirSync(join(mod, '.altiora'), { recursive: true });
  const fake = join(base, 'fake-claude.js');
  writeFileSync(fake, `
const args = process.argv.slice(2);
if (args[0] === 'agents') {
  console.log(JSON.stringify([{ id: '9a8b7c6d', sessionId: '${SESSION}', kind: 'background', state: process.env.FAKE_STATE ?? 'idle', status: process.env.FAKE_STATUS ?? 'idle', pid: 4242 }]));
}
`);
  Object.assign(process.env, { ALTIORA_HOME: home, ALTIORA_ROOTS: join(base, 'Enshrouded'), ALTIORA_CLAUDE: fake, ALTIORA_LIBRARY: lib, ALTIORA_MANAGER: 'Ora' });
  const { createBoard } = await import('../lib/write.js');
  createBoard(join(mod, '.altiora', 'board.md'), { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  writeFileSync(join(mod, '.altiora', 'session.json'), JSON.stringify({ who: 'Hazel', name: 'altiora-hazel', id: '9a8b7c6d', sessionId: SESSION, phase: 'spec', model: 'sonnet' }));
  cmd = await import('../app/commands.js');
  sessions = await import('../lib/sessions.js');
  roles = await import('../lib/roles.js');
});

const app = { state: () => ({ team: { rows: [] }, mail: [] }) };
const say = (text, pane = 'Hazel') => cmd.run(text, pane, app);

test('parse takes quoted names, leaves // lines alone', () => {
  assert.deepEqual(cmd.parse('/restart "Bossbot 9000" fast'), { name: 'restart', words: ['Bossbot 9000', 'fast'], rest: '"Bossbot 9000" fast' });
  assert.equal(cmd.parse('//restart is a word'), null);
  assert.equal(cmd.parse('hello'), null);
});

test('an unknown command is refused, not sent', async () => {
  const r = await say('/restrat');
  assert.equal(r.ok, false);
  assert.match(r.text, /isn't a command/);
});

test('/sop new makes a file in the library, /sops lists it, a taken name is refused', async () => {
  let r = await say('/sops');
  assert.match(r.text, /No SOPs yet/);
  r = await say('/sop new fast-spec');
  assert.equal(r.ok, true, r.text);
  const path = join(lib, 'context', '_all', 'sops', 'fast-spec.md');
  assert.ok(existsSync(path));
  writeFileSync(path, '# fast-spec\n\nAsk five questions at most.\n');
  r = await say('/sop new lean from fast-spec');
  assert.equal(readFileSync(join(lib, 'context', '_all', 'sops', 'lean.md'), 'utf8'), readFileSync(path, 'utf8'));
  r = await say('/sops');
  assert.match(r.text, /\*\*fast-spec\*\*: Ask five questions at most\./);
  r = await say('/sop new fast-spec');
  assert.equal(r.ok, false);
  assert.match(r.text, /already/);
  r = await say('/sop new Bad_Name');
  assert.equal(r.ok, false);
});

test('/model and /cap are per folder and win over settings', async () => {
  let r = await say('/model opus build');
  assert.equal(r.ok, true, r.text);
  assert.equal(sessions.modelFor('build', mod), 'opus');
  assert.equal(sessions.modelFor('spec', mod), sessions.modelFor('spec'));
  r = await say('/model Hazel haiku');
  assert.equal(sessions.modelFor('build', mod), 'haiku');
  r = await say('/model gpt5');
  assert.equal(r.ok, false);
  r = await say('/model default');
  assert.equal(sessions.modelFor('build', mod), sessions.modelFor('build'));
  r = await say('/cap 90k');
  assert.equal(sessions.contextCap(mod), 90000);
  r = await say('/cap 10');
  assert.equal(r.ok, false);
  await say('/cap default');
  assert.equal(sessions.contextCap(mod), sessions.contextCap());
});

test('/restart with an SOP marks the session fresh and the SOP goes into its start', async () => {
  let r = await say('/restart Hazel nope');
  assert.equal(r.ok, false);
  r = await say('/restart Hazel fast-spec');
  assert.equal(r.ok, true, r.text);
  const saved = JSON.parse(readFileSync(join(mod, '.altiora', 'session.json'), 'utf8'));
  assert.equal(saved.fresh.phase, 'spec');
  assert.match(saved.fresh.why, /fast-spec/);
  assert.equal(sessions.readPrefs(mod).sop, 'fast-spec');
  const who = roles.roleFor(mod);
  assert.match(roles.startContext(who), /SOP "fast-spec"[\s\S]*Ask five questions at most/);
  await say('/restart none');
  assert.equal(sessions.readPrefs(mod).sop, undefined);
  assert.doesNotMatch(roles.startContext(who), /SOP "/);
});

test('/restart refuses a session mid-turn unless told now', async () => {
  const saved = JSON.parse(readFileSync(join(mod, '.altiora', 'session.json'), 'utf8'));
  delete saved.fresh;
  writeFileSync(join(mod, '.altiora', 'session.json'), JSON.stringify(saved));
  process.env.FAKE_STATUS = 'busy';
  process.env.FAKE_STATE = 'working';
  try {
    const r = await say('/restart');
    assert.equal(r.ok, false);
    assert.match(r.text, /mid-turn/);
  } finally {
    delete process.env.FAKE_STATUS;
    delete process.env.FAKE_STATE;
  }
});

test('/trial start and end make one row with minutes and usage spent in the same window', async () => {
  writeFileSync(join(home, '.altiora', 'usage.json'), JSON.stringify({ percent: 20, resetsAt: 1000, at: new Date().toISOString() }));
  let r = await say('/trial start foods with lean');
  assert.equal(r.ok, true, r.text);
  r = await say('/trial start again');
  assert.equal(r.ok, false);
  writeFileSync(join(home, '.altiora', 'usage.json'), JSON.stringify({ percent: 31, resetsAt: 1000, at: new Date().toISOString() }));
  r = await say('/trial end pass quick one');
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /PASS.*11% of the window/);
  const { trials } = await import('../lib/trials.js');
  const [t] = trials();
  assert.equal(t.label, 'foods with lean');
  assert.equal(t.end.note, 'quick one');
  assert.equal(t.end.spent, 11);
  r = await say('/trials');
  assert.match(r.text, /\| foods with lean \|/);
});

test('/note puts a line under Decided by the owner', async () => {
  writeFileSync(join(mod, '.altiora', 'notes.md'), '# Hazel\n\n## Open now\n\n## Decided by the owner\n\n- old\n\n## Parked\n');
  const r = await say('/note keep jars stackable');
  assert.equal(r.ok, true, r.text);
  const text = readFileSync(join(mod, '.altiora', 'notes.md'), 'utf8');
  assert.match(text, /- old\n- \d{4}-\d\d-\d\d: keep jars stackable \(The owner, from Talk\)\n\n## Parked/);
});

test('/help lists every command', async () => {
  const r = await say('/help');
  for (const c of cmd.COMMANDS) assert.ok(r.text.includes(`/${c.name}`), c.name);
});
