// The Publisher offline: a lead's draft in the outbox, the "Send to ...?" mail,
// the owner's press sealing the text, the one gh call, and the outcome entry.
// gh is a stand-in that logs what it would have posted; nothing leaves the PC.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, appendEntry } from '../lib/write.js';
import { loadBoard } from '../lib/projects.js';
import { hashOf as hashOfDraft } from '../lib/publish.js';
import { freePort, local } from './local-server.js';

const here = file => fileURLToPath(new URL(file, import.meta.url));
let base, home, mod, env, server, port, ghLog;

const ISSUE = `kind: issue
repo: github.com/frostdev-ops/kiln
title: Feature request: event when a container's contents change

Hi Alex,

Living Larder polls Bases.Chests(id) every few seconds. Would a
World.ContainerChanged event be possible?

The owner
`;

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'altiora-publish-'));
  const root = join(base, 'Enshrouded');
  home = join(base, '_manager');
  mod = join(root, 'LivingLarder');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  createBoard(join(mod, '.altiora', 'board.md'), { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  mkdirSync(join(mod, '.altiora', 'outbox'), { recursive: true });
  const gh = join(base, 'fake-gh.mjs');
  copyFileSync(here('./fixtures/publish/fake-gh.mjs.txt'), gh);
  ghLog = join(base, 'gh.log');
  env = { ...process.env, ALTIORA_ROOTS: root, ALTIORA_HOME: home, ALTIORA_MANAGER: 'Ora', ALTIORA_GH: gh, FAKE_GH_LOG: ghLog, ALTIORA_CLAUDE: join(base, 'no-claude.js'), ALTIORA_POLL: '0' };
  Object.assign(process.env, env);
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

function cli(args) {
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), ...args], { cwd: mod, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function hook(command) {
  const r = spawnSync(process.execPath, [here('../hooks/board-guard.js')], { input: JSON.stringify({ cwd: mod, session_id: 't', tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8', env });
  return { code: r.status, err: r.stderr };
}

async function post(body) {
  const res = await local(`http://127.0.0.1:${port}/api/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'living-larder', ...body }) });
  return { status: res.status, body: await res.json() };
}

async function stateMail(id) {
  const res = await local(`http://127.0.0.1:${port}/api/state`);
  return (await res.json()).mail.find(m => m.id === id);
}

const entries = () => loadBoard(join(mod, '.altiora', 'board.md')).entries;
const draft = (name, text) => writeFileSync(join(mod, '.altiora', 'outbox', name), text);
const posted = () => existsSync(ghLog) ? readFileSync(ghLog, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];

async function outcomeFor(id) {
  for (let i = 0; i < 50; i++) {
    const found = entries().find(e => e.kind === 'outcome' && e.fields.re === id);
    if (found) return found;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`no outcome for ${id}`);
}

function send(name, ...more) {
  const r = cli(['outbox', 'send', join('.altiora', 'outbox', name), '--why', 'Living Larder 1.3 needs to know when a chest changes.', ...more]);
  assert.equal(r.code, 0, r.err);
  return entries().filter(e => e.kind === 'mail').at(-1);
}

test('outbox send mails the draft with its repo, account and fingerprint, and nothing is posted', () => {
  draft('kiln-event.md', ISSUE);
  const m = send('kiln-event.md');
  assert.equal(m.fields.publish, '.altiora/outbox/kiln-event.md');
  assert.equal(m.fields.repo, 'github.com/frostdev-ops/kiln');
  assert.equal(m.fields.account, 'Lumenlytics');
  assert.match(m.fields['publish-hash'], /^[0-9a-f]{64}$/);
  assert.deepEqual(m.fields.option, ['Approve and send', 'Send back', "Don't send"]);
  assert.match(m.fields.question, /^Send to frostdev-ops\/kiln\? Feature request/);
  assert.deepEqual(posted(), []);
});

test('the same draft is not mailed twice while one mail is open', () => {
  const r = cli(['outbox', 'send', '.altiora/outbox/kiln-event.md', '--why', 'again']);
  assert.equal(r.code, 1);
  assert.match(r.err, /already asks the owner/);
});

test('a repo off the allow-list, a draft outside the outbox, or a broken draft is refused', () => {
  draft('other.md', ISSUE.replace('frostdev-ops/kiln', 'someone/else'));
  assert.match(cli(['outbox', 'send', '.altiora/outbox/other.md', '--why', 'x']).err, /isn't on the Publisher's allow-list/);
  writeFileSync(join(mod, 'loose.md'), ISSUE);
  assert.match(cli(['outbox', 'send', 'loose.md', '--why', 'x']).err, /isn't in/);
  draft('no-head.md', ISSUE.replace('kind: issue', 'kind: pr'));
  assert.match(cli(['outbox', 'send', '.altiora/outbox/no-head.md', '--why', 'x']).err, /needs "head: owner:branch"/);
});

test('a lead can\'t hand-write a send mail or an outcome', () => {
  assert.match(cli(['board', 'add', 'mail', '--publish', 'x.md', '--question', 'q', '--proposed', 'p', '--why-now', 'n', '--why-you', 'y']).err, /--publish can only be set/);
  assert.match(cli(['board', 'add', 'outcome', '--re', 'e0001', '--outcome', 'sent']).err, /written by the Publisher/);
});

test('the app shows exactly the draft text that will be posted', async () => {
  const m = entries().find(e => e.fields.publish === '.altiora/outbox/kiln-event.md');
  const shown = await stateMail(m.id);
  assert.equal(shown.publish.title, "Feature request: event when a container's contents change");
  assert.match(shown.publish.text, /^Hi Alex,\n\nLiving Larder polls/);
  assert.equal(shown.publish.changed, false);
});

test('a draft changed after mailing is refused, and nothing is posted', async () => {
  draft('changed.md', ISSUE.replace('Feature request', 'Request'));
  const m = send('changed.md');
  draft('changed.md', ISSUE.replace('Feature request', 'Request') + '\nP.S. also this\n');
  assert.equal((await stateMail(m.id)).publish.changed, true);
  const r = await post({ id: m.id, option: 0 });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /changed the draft after mailing it/);
  assert.equal(entries().some(e => e.kind === 'reply' && e.fields.re === m.id), false);
  assert.deepEqual(posted(), []);
});

test('Approve and send seals his edited text, posts it once with gh issue create, and records the link', async () => {
  const m = entries().find(e => e.fields.publish === '.altiora/outbox/kiln-event.md');
  const text = 'Hi Alex,\n\nEdited by the owner before sending.\n\nThe owner';
  const r = await post({ id: m.id, option: 0, title: 'Event when a container changes', text });
  assert.equal(r.status, 200, r.body.error);
  const reply = entries().find(e => e.kind === 'reply' && e.fields.re === m.id);
  assert.equal(reply.fields.action, 'publish');
  assert.equal(reply.fields.edited, 'yes');
  assert.equal(reply.fields.sealed, r.body.sealed);

  const outcome = await outcomeFor(m.id);
  assert.equal(outcome.author, 'Publisher');
  assert.equal(outcome.fields.outcome, 'sent');
  assert.equal(outcome.fields.link, 'https://github.com/frostdev-ops/kiln/issues/7');
  const calls = posted();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(0, 6), ['issue', 'create', '--repo', 'frostdev-ops/kiln', '--title', 'Event when a container changes']);
  assert.equal(calls[0].body, text);

  const shown = await stateMail(m.id);
  assert.equal(shown.outcome.state, 'sent');
  assert.equal(shown.publish.text, text);

  const again = await post({ id: m.id, option: 0 });
  assert.equal(again.status, 409);
  assert.equal(posted().length, 1);
});

test('a pull request goes out with gh pr create, its head and base', async () => {
  draft('docs.md', 'kind: pr\nrepo: https://github.com/frostdev-ops/kiln.git\ntitle: docs: reload command name\nhead: Lumenlytics:docs-reload-name\nbase: main\n\nOne-line docs fix.\n');
  const m = send('docs.md');
  assert.equal((await post({ id: m.id, option: 0 })).status, 200);
  assert.equal((await outcomeFor(m.id)).fields.link, 'https://github.com/frostdev-ops/kiln/pull/7');
  assert.deepEqual(posted().at(-1).args.slice(0, 8), ['pr', 'create', '--repo', 'frostdev-ops/kiln', '--head', 'Lumenlytics:docs-reload-name', '--base', 'main']);
});

test('Send back and Don\'t send post nothing; send back carries his note', async () => {
  draft('back.md', ISSUE);
  const back = send('back.md');
  assert.equal((await post({ id: back.id, option: 1, note: 'Shorter, please' })).status, 200);
  const reply = entries().find(e => e.kind === 'reply' && e.fields.re === back.id);
  assert.equal(reply.fields.action, 'send-back');
  assert.equal(reply.body, 'Shorter, please');

  draft('bin.md', ISSUE);
  const bin = send('bin.md');
  assert.equal((await post({ id: bin.id, option: 2 })).status, 200);
  assert.equal(entries().find(e => e.kind === 'reply' && e.fields.re === bin.id).fields.action, 'drop');
  assert.equal(posted().length, 2);
  assert.equal(entries().some(e => e.kind === 'outcome' && [back.id, bin.id].includes(e.fields.re)), false);
});

// A send mail and, if `approve`, the reply the app writes when he presses
// Approve and send, straight onto the board.
function sendMail(hash, approve = true) {
  const path = join(mod, '.altiora', 'board.md');
  const m = appendEntry(path, { author: 'Hazel', kind: 'mail', fields: { publish: '.altiora/outbox/x.md', 'publish-hash': hash, question: 'Send?', proposed: 'Approve and send', 'why-now': 'a', 'why-you': 'b' } });
  if (approve) appendEntry(path, { author: 'Owner', kind: 'reply', fields: { re: m.id, answer: 'Approve and send', action: 'publish', sealed: hash } });
  return m.id;
}

test('a sealed file changed after the press is refused by the Publisher', async () => {
  const { seal, publish } = await import('../lib/publish.js');
  const sealedDraft = { file: '.altiora/outbox/x.md', kind: 'issue', repo: 'github.com/frostdev-ops/kiln', title: 'T', head: '', base: '', body: 'B' };
  const id = sendMail(hashOfDraft(sealedDraft));
  const hash = seal(mod, id, sealedDraft);
  const path = join(mod, '.altiora', 'outbox', 'sealed', `${id}.json`);
  writeFileSync(path, readFileSync(path, 'utf8').replace('"B"', '"Something else"'));
  await assert.rejects(publish(mod, id, hash, 'Lumenlytics'), /sealed text changed/);
  assert.equal(posted().length, 2);
});

test('the Publisher refuses a post the owner didn\'t approve, even with a sealed file', async () => {
  const { seal, publish, hashOf } = await import('../lib/publish.js');
  const sealedDraft = { file: '.altiora/outbox/x.md', kind: 'issue', repo: 'github.com/frostdev-ops/kiln', title: 'T', head: '', base: '', body: 'B' };
  const hash = hashOf(sealedDraft);
  const unanswered = sendMail(hash, false);
  seal(mod, unanswered, sealedDraft);
  await assert.rejects(publish(mod, unanswered, hash, 'Lumenlytics'), /hasn't approved/);
  // A sealed file for a mail that was never sent.
  seal(mod, 'e9999', sealedDraft);
  await assert.rejects(publish(mod, 'e9999', hash, 'Lumenlytics'), /hasn't approved/);
  // His reply was for another text.
  const other = sendMail('0'.repeat(64));
  seal(mod, other, sealedDraft);
  await assert.rejects(publish(mod, other, hash, 'Lumenlytics'), /hasn't approved/);
  assert.equal(posted().length, 2, 'nothing posted');
});

test('the Publisher refuses when gh is signed in as someone else than the mail said', async () => {
  const { seal, publish } = await import('../lib/publish.js');
  const sealedDraft = { file: 'x', kind: 'issue', repo: 'github.com/frostdev-ops/kiln', title: 'T', head: '', base: '', body: 'B' };
  const id = sendMail(hashOfDraft(sealedDraft));
  const hash = seal(mod, id, sealedDraft);
  await assert.rejects(publish(mod, id, hash, 'SomeoneElse'), /signed in as Lumenlytics/);
});

test('a failed gh run leaves a "failed" outcome with the reason', async () => {
  draft('fails.md', ISSUE);
  const m = send('fails.md');
  server.kill();
  await new Promise(r => server.once('exit', r));
  rmSync(join(home, '.altiora', 'heartbeat.json'), { force: true });
  server = spawn(process.execPath, [here('../app/server.js')], { env: { ...env, ALTIORA_PORT: String(port), FAKE_GH_FAIL: 'Could not resolve to a Repository' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise(/** @param {(v?: unknown) => void} ok */ ok => server.stdout.on('data', d => { if (String(d).includes('Altiora on')) ok(); }));
  assert.equal((await post({ id: m.id, option: 0 })).status, 200);
  const outcome = await outcomeFor(m.id);
  assert.equal(outcome.fields.outcome, 'failed');
  assert.match(outcome.body, /Could not resolve to a Repository/);
  assert.equal((await stateMail(m.id)).outcome.state, 'failed');
});

test('the guard refuses a session\'s own gh writes to an allow-listed repo, and lets reads through', () => {
  for (const command of [
    'gh issue create --repo frostdev-ops/kiln --title x --body y',
    'gh issue comment 4 --repo frostdev-ops/kiln --body hi',
    'gh pr close 9 -R frostdev-ops/kiln',
    'gh api repos/frostdev-ops/kiln/issues -f title=x',
    'gh api -X PATCH repos/frostdev-ops/kiln/issues/4',
  ]) {
    const r = hook(command);
    assert.equal(r.code, 2, command);
    assert.match(r.err, /publish-press/);
  }
  assert.equal(hook('gh issue view 4 --repo frostdev-ops/kiln --comments').code, 0);
  assert.equal(hook('gh api repos/frostdev-ops/kiln/issues/4/comments').code, 0);
  assert.equal(hook('gh pr create --repo RyrinsRealm/LivingLarder --title x --body y').code, 0);
});
