// The Publisher's Nexus side, offline: a stand-in for the Nexus API runs in
// this process, and a stand-in for the clipboard and browser logs what it was
// handed. Nothing leaves the PC.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, appendEntry } from '../lib/write.js';
import { loadBoard } from '../lib/projects.js';

const here = file => fileURLToPath(new URL(file, import.meta.url));
let base, home, mod, lead, env, api, apiUrl, handoffLog;
const calls = [];
const ZIP = Buffer.from('PK-living-larder-1.2.0-zip-bytes');

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'altiora-nexus-'));
  const root = join(base, 'Enshrouded');
  home = join(base, '_manager');
  // Nexus is the Publisher's, so the drafts live in his home.
  mod = join(base, '_publisher');
  lead = join(root, 'LivingLarder');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  createBoard(join(mod, '.altiora', 'board.md'), { name: 'Sir Beeps-a-lot', project: 'publisher', lead: 'Sir Beeps-a-lot' });
  createBoard(join(lead, '.altiora', 'board.md'), { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  mkdirSync(join(mod, '.altiora', 'outbox'), { recursive: true });
  mkdirSync(join(mod, 'dist'), { recursive: true });
  writeFileSync(join(mod, 'dist', 'LivingLarder-1.2.0.zip'), ZIP);

  api = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      calls.push({ method: req.method, url: req.url, key: req.headers.apikey, body });
      const json = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (req.method === 'POST' && req.url === '/uploads/multipart') return json(201, { data: { id: 'u1', part_presigned_urls: [`${apiUrl}/part/1`, `${apiUrl}/part/2`, `${apiUrl}/part/3`], part_size_bytes: 12, complete_presigned_url: `${apiUrl}/complete` } });
      if (req.method === 'PUT' && req.url.startsWith('/part/')) {
        res.writeHead(200, { ETag: `"etag-${req.url.slice(6)}"` });
        return res.end();
      }
      if (req.method === 'POST' && req.url === '/complete') return json(200, {});
      if (req.method === 'POST' && req.url === '/uploads/u1/finalise') return json(200, { data: { id: 'u1', state: 'processing' } });
      if (req.method === 'GET' && req.url === '/uploads/u1') return json(200, { data: { state: calls.filter(c => c.url === '/uploads/u1').length > 1 ? 'available' : 'processing' } });
      if (req.method === 'POST' && req.url === '/mod-files/55/versions') return json(201, { data: { version: { id: 9 } } });
      if (req.method === 'POST' && req.url === '/mods/123/changelogs') return json(201, {});
      json(404, { error: `unexpected ${req.method} ${req.url}` });
    });
  });
  await new Promise(/** @param {(v?: unknown) => void} ok */ ok => api.listen(0, '127.0.0.1', () => ok()));
  apiUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (api.address()).port}`;

  handoffLog = join(base, 'handoff.log');
  const handoff = join(base, 'fake-handoff.mjs');
  writeFileSync(handoff, `import { readFileSync, appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(handoffLog)}, JSON.stringify({ url: process.argv[2], text: readFileSync(0, 'utf8') }) + '\\n');\n`);
  env = { ...process.env, ALTIORA_ROOTS: root, ALTIORA_HOME: home, ALTIORA_MANAGER: 'Bossbot 9000', ALTIORA_PUBLISHER_HOME: mod, ALTIORA_NEXUS: apiUrl, NEXUSMODS_API_KEY: 'test-key', ALTIORA_HANDOFF: handoff, ALTIORA_GH: join(base, 'no-gh.js') };
  Object.assign(process.env, env);
});

after(() => {
  api?.close();
  rmSync(base, { recursive: true, force: true });
});

const FILE_DRAFT = `kind: nexus-file
page: https://www.nexusmods.com/enshrouded/mods/123?tab=files
title: Living Larder
file: 55
zip: dist/LivingLarder-1.2.0.zip
version: 1.2.0
description: Icebox and the community food chest.

- Icebox keeps food fresh.
- Villagers eat from the community chest.
`;

const NEWS_DRAFT = `kind: nexus-news
page: nexusmods.com/enshrouded/mods/123
title: Living Larder 1.3 is next

Foods are coming. Here is the order.
`;

function cli(args, cwd = mod) {
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), ...args], { cwd, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const board = () => loadBoard(join(mod, '.altiora', 'board.md'));

// His press, as the app records it: the sealed text and his reply with its hash.
async function press(mailId, draftFile) {
  const { readDraft, seal } = await import('../lib/publish.js');
  const hash = seal(mod, mailId, readDraft(mod, draftFile));
  appendEntry(join(mod, '.altiora', 'board.md'), { author: 'Owner', kind: 'reply', fields: { re: mailId, answer: 'Approve and send', action: 'publish', sealed: hash } });
  return hash;
}

test('a nexus-file draft becomes one "Upload to Nexus?" mail, with no gh needed', () => {
  writeFileSync(join(mod, '.altiora', 'outbox', 'release.md'), FILE_DRAFT);
  const r = cli(['outbox', 'send', '.altiora/outbox/release.md', '--why', 'Living Larder 1.2.0 passed its test; this puts it on the page.']);
  assert.equal(r.code, 0, r.err);
  const m = board().entries.at(-1);
  assert.match(m.fields.question, /^Upload to Nexus\? Living Larder 1\.2\.0/);
  assert.equal(m.fields.repo, 'nexusmods.com/enshrouded/mods/123');
  assert.equal(m.fields['publish-kind'], 'nexus-file');
  assert.equal(m.fields.account, undefined);
});

test('nothing reaches Nexus before his press', async () => {
  const { publish, readDraft, hashOf } = await import('../lib/publish.js');
  const m = board().entries.at(-1);
  const { seal } = await import('../lib/publish.js');
  const hash = seal(mod, m.id, readDraft(mod, '.altiora/outbox/release.md'));
  assert.equal(hash, hashOf(readDraft(mod, '.altiora/outbox/release.md')));
  await assert.rejects(publish(mod, m.id, hash), /hasn't approved/);
  assert.equal(calls.length, 0);
});

test('on his press the zip goes up as a new version of the file, then the changelog', async () => {
  const { publish } = await import('../lib/publish.js');
  const m = board().entries.filter(e => e.kind === 'mail').at(-1);
  const hash = await press(m.id, '.altiora/outbox/release.md');
  const url = await publish(mod, m.id, hash);
  assert.equal(url, 'https://www.nexusmods.com/enshrouded/mods/123?tab=files');
  const apiCalls = calls.filter(c => !c.url.startsWith('/part/') && c.url !== '/complete');
  assert.ok(apiCalls.every(c => c.key === 'test-key'), 'the key goes on every API call');
  assert.deepEqual(JSON.parse(calls[0].body.toString()), { filename: 'LivingLarder-1.2.0.zip', size_bytes: String(ZIP.length) });
  assert.deepEqual(Buffer.concat(calls.filter(c => c.url.startsWith('/part/')).map(c => c.body)), ZIP, 'the parts add up to the zip');
  assert.match(calls.find(c => c.url === '/complete').body.toString(), /<PartNumber>3<\/PartNumber>\s*<ETag>etag-3<\/ETag>/);
  const version = JSON.parse(calls.find(c => c.url === '/mod-files/55/versions').body.toString());
  assert.deepEqual(version, { upload_id: 'u1', name: 'Living Larder', version: '1.2.0', file_category: 'main', archive_existing_file: true, description: 'Icebox and the community food chest.' });
  const changelog = JSON.parse(calls.find(c => c.url === '/mods/123/changelogs').body.toString());
  assert.equal(changelog.version, '1.2.0');
  assert.match(changelog.changelog, /Icebox keeps food fresh/);
});

test('a zip changed after his press is refused', async () => {
  const { publish } = await import('../lib/publish.js');
  writeFileSync(join(mod, '.altiora', 'outbox', 'again.md'), FILE_DRAFT);
  const m = appendEntry(join(mod, '.altiora', 'board.md'), { author: 'Hazel', kind: 'mail', fields: { publish: '.altiora/outbox/again.md', question: 'Upload?', proposed: 'Approve and send', 'why-now': 'a', 'why-you': 'b' } });
  const hash = await press(m.id, '.altiora/outbox/again.md');
  writeFileSync(join(mod, 'dist', 'LivingLarder-1.2.0.zip'), Buffer.from('something else'));
  const before = calls.length;
  await assert.rejects(publish(mod, m.id, hash), /changed after the owner approved it/);
  assert.equal(calls.length, before);
  writeFileSync(join(mod, 'dist', 'LivingLarder-1.2.0.zip'), ZIP);
});

test('news has no API: on his press it goes to his clipboard with the page open, and nothing else', async () => {
  const { publish } = await import('../lib/publish.js');
  writeFileSync(join(mod, '.altiora', 'outbox', 'news.md'), NEWS_DRAFT);
  const r = cli(['outbox', 'send', '.altiora/outbox/news.md', '--why', 'The roadmap post.']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /clipboard/);
  const m = board().entries.at(-1);
  assert.match(m.fields.question, /^Post news on https:\/\/www\.nexusmods\.com\/enshrouded\/mods\/123\?/);
  const before = calls.length;
  await assert.rejects(publish(mod, m.id, 'f'.repeat(64)), /hasn't approved/);
  assert.equal(existsSync(handoffLog), false);
  const hash = await press(m.id, '.altiora/outbox/news.md');
  assert.equal(await publish(mod, m.id, hash), 'https://www.nexusmods.com/enshrouded/mods/123');
  const [handed] = readFileSync(handoffLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(handed.url, 'https://www.nexusmods.com/enshrouded/mods/123');
  assert.equal(handed.text, 'Living Larder 1.3 is next\n\nFoods are coming. Here is the order.');
  assert.equal(calls.length, before, 'no API call for a paste');
});

test('a lead can\'t send a Nexus draft: Nexus goes through the Publisher', async () => {
  mkdirSync(join(lead, '.altiora', 'outbox'), { recursive: true });
  writeFileSync(join(lead, '.altiora', 'outbox', 'news.md'), NEWS_DRAFT);
  const r = cli(['outbox', 'send', '.altiora/outbox/news.md', '--why', 'x'], lead);
  assert.equal(r.code, 1);
  assert.match(r.err, /go through Sir Beeps-a-lot/);
  // Not even with a sealed, approved mail on the lead's own board.
  const { publish, readDraft, seal } = await import('../lib/publish.js');
  const m = appendEntry(join(lead, '.altiora', 'board.md'), { author: 'Hazel', kind: 'mail', fields: { publish: '.altiora/outbox/news.md', question: 'Post?', proposed: 'Approve and send', 'why-now': 'a', 'why-you': 'b' } });
  const hash = seal(lead, m.id, readDraft(lead, '.altiora/outbox/news.md'));
  appendEntry(join(lead, '.altiora', 'board.md'), { author: 'Owner', kind: 'reply', fields: { re: m.id, answer: 'Approve and send', action: 'publish', sealed: hash } });
  await assert.rejects(publish(lead, m.id, hash), /only through the Publisher/);
});

test('a bad Nexus draft is refused with what to fix', async () => {
  const { readDraft } = await import('../lib/publish.js');
  const bad = (name, text) => {
    writeFileSync(join(mod, '.altiora', 'outbox', name), text);
    return () => readDraft(mod, `.altiora/outbox/${name}`);
  };
  assert.throws(bad('a.md', FILE_DRAFT.replace('nexusmods.com/enshrouded/mods/123?tab=files', 'example.com/x')), /nexusmods\.com\/<game>\/mods\/<number>/);
  assert.throws(bad('b.md', FILE_DRAFT.replace('file: 55\n', '')), /needs "file:"/);
  assert.throws(bad('c.md', FILE_DRAFT.replace('dist/LivingLarder-1.2.0.zip', 'dist/missing.zip')), /no zip at/);
  assert.throws(bad('d.md', FILE_DRAFT.replace('Icebox and the community food chest.', 'x'.repeat(256))), /255 at most/);
});

test('the guard keeps sessions off the Nexus API and its key', () => {
  const guard = input => spawnSync(process.execPath, [here('../hooks/board-guard.js')], { input: JSON.stringify({ cwd: mod, session_id: 't', ...input }), encoding: 'utf8', env }).status;
  assert.equal(guard({ tool_name: 'Bash', tool_input: { command: 'curl -X POST https://api.nexusmods.com/v3/mods/123/changelogs' } }), 2);
  assert.equal(guard({ tool_name: 'PowerShell', tool_input: { command: 'Get-Content C:\\Dev\\_manager\\.altiora\\nexus.key' } }), 2);
  assert.equal(guard({ tool_name: 'Read', tool_input: { file_path: join(home, '.altiora', 'nexus.key') } }), 2);
  assert.equal(guard({ tool_name: 'Bash', tool_input: { command: 'echo $NEXUSMODS_API_KEY' } }), 2);
  assert.equal(guard({ tool_name: 'Bash', tool_input: { command: 'git status' } }), 0);
});
