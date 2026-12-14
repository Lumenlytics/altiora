// Stage 2 offline: who a session is, what it starts with, the notes gate, the
// rules guard and starting a project. Hooks get the same JSON Claude Code sends.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, appendEntry } from '../lib/write.js';
import { createNotes } from '../lib/notes.js';

const here = file => fileURLToPath(new URL(file, import.meta.url));
let root, home, mod, env;

before(() => {
  const base = mkdtempSync(join(tmpdir(), 'altiora-s2-'));
  root = join(base, 'Enshrouded');
  home = join(base, '_manager');
  mod = join(root, 'LivingLarder');
  mkdirSync(join(home, '.altiora'), { recursive: true });
  createBoard(join(mod, '.altiora', 'board.md'), { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  appendEntry(join(mod, '.altiora', 'board.md'), { author: 'Hazel', kind: 'thread', fields: { thread: 'release-1.2', title: 'Release 1.2.0' } });
  writeFileSync(join(home, '.altiora', 'rules.json'), JSON.stringify({
    never: ['Publishing a mod'],
    standing: [
      { id: 'S1', scope: 'all', question: 'New test zip?', answer: 'Bump -test.N, put it in staging.' },
      { id: 'S2', scope: 'living-lethargy', question: 'Save key?', answer: 'Per world.' },
    ],
  }));
  // A gh that isn't there: project new skips the repo check rather than go online.
  env = { ...process.env, ALTIORA_ROOTS: root, ALTIORA_HOME: home, ALTIORA_MANAGER: 'Ora', ALTIORA_GH: join(base, 'no-gh.js'), ALTIORA_LIBRARY: join(base, '_library') };
});

function hook(name, payload) {
  const r = spawnSync(process.execPath, [here(`../hooks/${name}.js`)], { input: JSON.stringify(payload), encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function cli(args, cwd) {
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), ...args], { cwd, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

// Puts the notes a minute in the past and the board after them, so the board looks newer.
function makeStale() {
  createNotes(mod, 'Hazel', 'Living Larder');
  const old = new Date(Date.now() - 60000);
  utimesSync(join(mod, '.altiora', 'notes.md'), old, old);
}

function makeFresh() {
  writeFileSync(join(mod, '.altiora', 'notes.md'), '# Hazel\'s notes\n\n## Open now\n- release-1.2 waiting on test.7\n');
}

test('a session in a mod folder starts as its lead, with notes, board tail and rules', () => {
  makeFresh();
  const r = hook('session-start', { hook_event_name: 'SessionStart', source: 'resume', cwd: join(mod, 'src') });
  assert.equal(r.code, 0);
  const text = JSON.parse(r.out).hookSpecificOutput.additionalContext;
  assert.match(text, /You are Hazel, the project lead for Living Larder/);
  assert.match(text, /release-1.2 waiting on test.7/);
  assert.match(text, /e0001 .* thread release-1.2: Release 1.2.0/);
  assert.match(text, /S1 \(all mods\): New test zip\?/);
  assert.doesNotMatch(text, /\bS2\b/, 'another mod\'s standing answer');
  assert.match(text, /Publishing a mod/);
  assert.match(text, /through Ora, the Manager/);
});

test('a session in the home folder starts as the Manager and sees every project', () => {
  const r = hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', cwd: home });
  const text = JSON.parse(r.out).hookSpecificOutput.additionalContext;
  assert.match(text, /You are Ora, Altiora's Manager/);
  assert.match(text, /Living Larder: lead Hazel/);
  assert.match(text, /Never answer a question about a mod from its board yourself/);
});

test('a session anywhere else gets nothing', () => {
  const r = hook('session-start', { hook_event_name: 'SessionStart', source: 'startup', cwd: tmpdir() });
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
});

test('PreCompact refuses while notes are behind the board, and logs it', () => {
  makeStale();
  const r = hook('notes-gate', { hook_event_name: 'PreCompact', trigger: 'manual', cwd: mod, session_id: 's1' });
  assert.equal(r.code, 2);
  assert.match(r.err, /notes-before-compaction/);
  assert.match(r.err, /board has entries newer than your notes/);
  const last = JSON.parse(readFileSync(join(mod, '.altiora', 'guard.log'), 'utf8').trim().split('\n').at(-1));
  assert.equal(last.rule, 'notes-before-compaction');
  assert.equal(last.what, 'compaction refused');
});

test('PreCompact lets compaction through once the notes are updated', () => {
  makeStale();
  assert.equal(hook('notes-gate', { hook_event_name: 'PreCompact', trigger: 'manual', cwd: mod, session_id: 's2' }).code, 2);
  makeFresh();
  const r = hook('notes-gate', { hook_event_name: 'PreCompact', trigger: 'manual', cwd: mod, session_id: 's2' });
  assert.equal(r.code, 0);
  assert.match(r.out, /durable state is in .*notes\.md/);
});

test('an automatic compaction refused once goes through the second time', () => {
  makeStale();
  const call = { hook_event_name: 'PreCompact', trigger: 'auto', cwd: mod, session_id: 's3' };
  assert.equal(hook('notes-gate', call).code, 2);
  assert.equal(hook('notes-gate', call).code, 0);
});

test('Stop sends a lead with stale notes back once, and not twice in a row', () => {
  makeStale();
  const r = hook('notes-gate', { hook_event_name: 'Stop', cwd: mod, session_id: 's4', stop_hook_active: false });
  assert.equal(r.code, 0);
  const out = JSON.parse(r.out);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /Update .*notes\.md/);
  assert.equal(hook('notes-gate', { hook_event_name: 'Stop', cwd: mod, session_id: 's4', stop_hook_active: true }).out, '');
  makeFresh();
  assert.equal(hook('notes-gate', { hook_event_name: 'Stop', cwd: mod, session_id: 's4', stop_hook_active: false }).out, '');
});

test('notes count as behind after five prompts from the owner', () => {
  makeFresh();
  const transcript = join(mod, 'transcript.jsonl');
  const later = new Date(Date.now() + 60000).toISOString();
  const rows = [
    ...Array.from({ length: 5 }, () => ({ type: 'user', timestamp: later, message: { role: 'user', content: 'next thing' } })),
    { type: 'assistant', timestamp: later, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } },
    { type: 'user', timestamp: later, message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } },
  ];
  writeFileSync(transcript, rows.map(r => JSON.stringify(r)).join('\n'));
  const r = hook('notes-gate', { hook_event_name: 'Stop', cwd: mod, transcript_path: transcript });
  assert.match(JSON.parse(r.out).reason, /The owner has sent 5 messages/);
  writeFileSync(transcript, rows.slice(1).map(r => JSON.stringify(r)).join('\n'));
  assert.equal(hook('notes-gate', { hook_event_name: 'Stop', cwd: mod, transcript_path: transcript }).out, '');
});

test('Stop lets a reply that only talked go, stale notes or not', () => {
  makeStale();
  const transcript = join(mod, 'transcript.jsonl');
  const at = new Date().toISOString();
  const rows = [
    { type: 'user', timestamp: at, message: { role: 'user', content: 'check A' } },
    { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } },
    { type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } },
    { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'A passed.' }] } },
    { type: 'user', timestamp: at, message: { role: 'user', content: 'thanks' } },
    { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'Anytime.' }] } },
  ];
  writeFileSync(transcript, rows.map(r => JSON.stringify(r)).join('\n'));
  assert.equal(hook('notes-gate', { hook_event_name: 'Stop', cwd: mod, transcript_path: transcript }).out, '');
  writeFileSync(transcript, rows.slice(0, 4).map(r => JSON.stringify(r)).join('\n'));
  assert.equal(JSON.parse(hook('notes-gate', { hook_event_name: 'Stop', cwd: mod, transcript_path: transcript }).out).decision, 'block');
});

test('Stop leaves a lead alone while a spec question waits on the owner; compaction is still refused', () => {
  makeStale();
  const dir = join(mod, '.altiora', 'specs', 'gate-spec');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SPEC.md'), '# Gate spec\n');
  writeFileSync(join(dir, 'interview.md'), '# Interview\n\n### Q1 · 2026-12-11 02:00 · asked\nquestion: Which foods?\nsuggested: Four\n');
  try {
    assert.equal(hook('notes-gate', { hook_event_name: 'Stop', cwd: mod, session_id: 's6' }).out, '');
    assert.equal(hook('notes-gate', { hook_event_name: 'PreCompact', trigger: 'manual', cwd: mod, session_id: 's6' }).code, 2);
    // Answered, nothing waiting: the notes pass is back.
    writeFileSync(join(dir, 'interview.md'), '# Interview\n\n### Q1 · 2026-12-11 02:00 · asked\nquestion: Which foods?\nsuggested: Four\n\n### Q1 · 2026-12-11 02:01 · answered\nanswer: Four\nby: the owner\n');
    assert.equal(JSON.parse(hook('notes-gate', { hook_event_name: 'Stop', cwd: mod, session_id: 's6' }).out).decision, 'block');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stop leaves a lead alone mid guided test; compaction is still refused', () => {
  makeStale();
  const test = join(mod, '.altiora', 'tests', '9.9.9-gate');
  mkdirSync(test, { recursive: true });
  writeFileSync(join(test, 'session.json'), JSON.stringify({ build: '9.9.9-gate', status: 'running', started: new Date().toISOString(), steps: [] }));
  try {
    assert.equal(hook('notes-gate', { hook_event_name: 'Stop', cwd: mod, session_id: 's5' }).out, '');
    assert.equal(hook('notes-gate', { hook_event_name: 'PreCompact', trigger: 'manual', cwd: mod, session_id: 's5' }).code, 2);
  } finally {
    rmSync(test, { recursive: true, force: true });
  }
});

test('agents can read rules.json but not change it', () => {
  const rules = join(home, '.altiora', 'rules.json');
  const guard = (tool_name, tool_input) => hook('board-guard', { tool_name, tool_input, cwd: mod }).code;
  assert.equal(guard('Write', { file_path: rules, content: '{}' }), 2);
  assert.equal(guard('Edit', { file_path: rules, old_string: 'Per world.', new_string: 'Per account.' }), 2);
  assert.equal(guard('PowerShell', { command: `Set-Content ${rules} '{}'` }), 2);
  assert.equal(guard('Bash', { command: `echo '{}' > ${rules}` }), 2);
  assert.equal(guard('PowerShell', { command: `Get-Content ${rules}` }), 0);
  assert.equal(guard('Bash', { command: `cat ${rules}` }), 0);
  const log = JSON.parse(readFileSync(join(home, '.altiora', 'guard.log'), 'utf8').trim().split('\n').at(-1));
  assert.equal(log.rule, 'rules-owner-only');
});

test('standing lists this mod\'s answers and "used" logs it on the board', () => {
  const list = cli(['standing'], mod);
  assert.match(list.out, /S1 +all mods/);
  assert.doesNotMatch(list.out, /S2/);
  const used = cli(['standing', 'used', 'S1', '--thread', 'release-1.2'], mod);
  assert.equal(used.code, 0, used.err);
  const board = readFileSync(join(mod, '.altiora', 'board.md'), 'utf8');
  assert.match(board, /standing: S1\n/);
  assert.match(board, /Answered from standing answer S1/);
  assert.notEqual(cli(['standing', 'used', 'S2'], mod).code, 0, 'another mod\'s answer');
});

test('project new makes the folder, board, notes and lead settings, and reads them back', () => {
  const folder = join(root, 'KindleClean');
  const r = cli(['project', 'new', '--folder', folder, '--name', 'KindleClean', '--lead', 'Juniper', '--repo', 'RyrinsRealm/KindleClean'], home);
  assert.equal(r.code, 0, r.err);
  const board = readFileSync(join(folder, '.altiora', 'board.md'), 'utf8');
  assert.match(board, /lead: Juniper/);
  assert.match(board, /### e0001 · .* · Juniper · scope/);
  assert.ok(existsSync(join(folder, '.altiora', 'notes.md')));
  assert.ok(existsSync(join(folder, '.git')));
  assert.deepEqual(JSON.parse(readFileSync(join(folder, '.claude', 'settings.json'), 'utf8')).worktree, { bgIsolation: 'none' });
  assert.deepEqual(JSON.parse(readFileSync(join(folder, '.claude', 'settings.json'), 'utf8')).permissions, { allow: ['Edit(.altiora/notes.md)'], defaultMode: 'auto', additionalDirectories: [env.ALTIORA_LIBRARY] });
  assert.match(readFileSync(join(folder, '.altiora', '.gitignore'), 'utf8'), /session\.json/);
  assert.match(r.out, /trusts the folder once/);
  assert.notEqual(cli(['project', 'new', '--folder', folder, '--name', 'KindleClean', '--lead', 'Juniper'], home).code, 0, 'twice');
});

test('a message entry needs who it went to or came from', () => {
  assert.notEqual(cli(['board', 'add', 'message', '--about', 'x'], mod).code, 0);
  assert.equal(cli(['board', 'add', 'message', '--to', 'Ora', '--about', 'spoilage clash?'], mod).code, 0);
});

// A fake claude that logs its arguments and answers like the real one. Plain
// node, so it runs the same on Windows.
function stubClaude(agentsJson) {
  const stub = mkdtempSync(join(tmpdir(), 'altiora-claude-'));
  const calls = join(stub, 'calls.log');
  const script = join(stub, 'claude.js');
  writeFileSync(script, `
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');
if (process.env.CLAUDECODE || process.env.CLAUDE_CODE_ENTRYPOINT) appendFileSync(${JSON.stringify(calls)}, 'INHERITED CLAUDE ENV\\n');
if (args[0] === 'agents') console.log(${JSON.stringify(agentsJson)});
else if (args[0] === 'stop') console.log('stopped ' + args[1]);
else console.log('backgrounded · 7c5dcf5d · altiora-hazel');
`.replace(/^\n/, ''));
  writeFileSync(join(stub, 'package.json'), '{"type":"commonjs"}');
  return { calls, env: { ...env, ALTIORA_CLAUDE: script, CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' } };
}

// A lead that has run before. Removed after each test so the first-time test
// below still starts from nothing.
function withSaved(fn) {
  const path = join(mod, '.altiora', 'session.json');
  writeFileSync(path, JSON.stringify({ who: 'Hazel', name: 'altiora-hazel', id: '7c5dcf5d', sessionId: '1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5' }));
  try {
    fn();
  } finally {
    rmSync(path, { force: true });
  }
}

const row = more => JSON.stringify([{ id: '7c5dcf5d', sessionId: '1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5', kind: 'background', ...more }]);

test('wake stops a live idle lead before resuming it, so it stays one conversation', () => withSaved(() => {
  const { calls, env: withStub } = stubClaude(row({ state: 'working', status: 'idle', pid: 3256 }));
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), 'wake', 'Hazel', '--message', 'still there?', '--now'], { cwd: home, encoding: 'utf8', env: withStub });
  assert.equal(r.status, 0, r.stderr);
  const log = readFileSync(calls, 'utf8').split('\n');
  const stopAt = log.findIndex(l => l === 'stop 7c5dcf5d');
  const resumeAt = log.findIndex(l => l.startsWith('--resume 1f0e2c9a'));
  assert.ok(stopAt >= 0 && resumeAt > stopAt, log.join('\n'));
}));

test('wake leaves a busy lead alone and logs nothing on the board', () => withSaved(() => {
  const { calls, env: withStub } = stubClaude(row({ state: 'working', status: 'busy', pid: 3256 }));
  const before = readFileSync(join(mod, '.altiora', 'board.md'), 'utf8');
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), 'wake', 'Hazel', '--message', 'now?', '--now'], { cwd: mod, encoding: 'utf8', env: withStub });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /working right now/);
  assert.doesNotMatch(readFileSync(calls, 'utf8'), /--resume|stop/);
  assert.equal(readFileSync(join(mod, '.altiora', 'board.md'), 'utf8'), before);
}));

test('wake gives a lead waiting on the owner\'s answer the message: stop, then resume', () => withSaved(() => {
  const { calls, env: withStub } = stubClaude(row({ state: 'blocked', status: 'idle', pid: 3256 }));
  const r = spawnSync(process.execPath, [here('../bin/altiora.js'), 'wake', 'Hazel', '--message', 'LivingLiver, yes to the repo', '--now'], { cwd: home, encoding: 'utf8', env: withStub });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const log = readFileSync(calls, 'utf8').split('\n');
  const stopAt = log.findIndex(l => l === 'stop 7c5dcf5d');
  const resumeAt = log.findIndex(l => l.startsWith('--resume 1f0e2c9a') && l.includes('LivingLiver'));
  assert.ok(stopAt >= 0 && resumeAt > stopAt, log.join('\n'));
}));

test('wake leaves a lead held on anything else alone, a permission prompt included', () => withSaved(() => {
  for (const held of [{ state: 'blocked', status: 'waiting', pid: 3256 }, { state: 'blocked', status: 'idle', waitingFor: 'permission', pid: 3256 }]) {
    const { calls, env: withStub } = stubClaude(row(held));
    const r = spawnSync(process.execPath, [here('../bin/altiora.js'), 'wake', 'Hazel', '--message', 'now?', '--now'], { cwd: home, encoding: 'utf8', env: withStub });
    assert.equal(r.status, 3, JSON.stringify(held) + r.stdout + r.stderr);
    assert.doesNotMatch(readFileSync(calls, 'utf8'), /--resume|stop/, JSON.stringify(held));
  }
}));

// A pipe standing in for a live session's inbox. The CLI runs as its own
// process (spawn, not spawnSync) so this one can take the connection.
async function withInbox(fn) {
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\altiora-test-${process.pid}-${Date.now()}` : join(tmpdir(), `altiora-inbox-${process.pid}-${Date.now()}.sock`);
  const got = [];
  const server = createServer(c => {
    let text = '';
    c.on('data', d => { text += d; });
    c.on('end', () => got.push(...text.trim().split('\n').map(l => JSON.parse(l))));
  });
  await new Promise(ok => server.listen(pipe, () => ok(undefined)));
  const file = join(home, '.altiora', 'inbox', '1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ socket: pipe, token: 'ab'.repeat(16) }));
  try {
    await fn(got);
  } finally {
    server.close();
    rmSync(file, { force: true });
  }
}

function run(args, cwd, withEnv) {
  return new Promise(ok => {
    const child = spawn(process.execPath, [here('../bin/altiora.js'), ...args], { cwd, env: withEnv });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => ok({ code, out }));
  });
}

test('a running lead gets the message through its inbox, even mid-turn, with no stop or resume', async () => {
  for (const live of [{ state: 'working', status: 'idle', pid: 3256 }, { state: 'working', status: 'busy', pid: 3256 }, { state: 'blocked', status: 'idle', pid: 3256 }]) {
    const path = join(mod, '.altiora', 'session.json');
    writeFileSync(path, JSON.stringify({ who: 'Hazel', name: 'altiora-hazel', id: '7c5dcf5d', sessionId: '1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5' }));
    try {
      await withInbox(async got => {
        const { calls, env: withStub } = stubClaude(row(live));
        const r = await run(['wake', 'Hazel', '--message', 'Done (step A)', '--now'], home, withStub);
        assert.equal(r.code, 0, JSON.stringify(live) + r.out);
        assert.deepEqual(got.map(l => l.type), ['auth', 'user'], JSON.stringify(live));
        assert.match(got[1].message.content, /Done \(step A\)$/);
        assert.doesNotMatch(readFileSync(calls, 'utf8'), /--resume|stop/, JSON.stringify(live));
      });
    } finally {
      rmSync(path, { force: true });
    }
  }
});

test('The owner\'s own words never go through the inbox, so they reach the lead as his', async () => {
  const path = join(mod, '.altiora', 'session.json');
  writeFileSync(path, JSON.stringify({ who: 'Hazel', name: 'altiora-hazel', id: '7c5dcf5d', sessionId: '1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5' }));
  try {
    await withInbox(async got => {
      const { calls, env: withStub } = stubClaude(row({ state: 'working', status: 'idle', pid: 3256 }));
      const r = await run(['wake', 'Hazel', '--message', 'fire step c', '--now'], tmpdir(), withStub);
      assert.equal(r.code, 0, r.out);
      assert.deepEqual(got, []);
      assert.match(readFileSync(calls, 'utf8'), /stop 7c5dcf5d[\s\S]*--resume 1f0e2c9a.*fire step c/);
    });
  } finally {
    rmSync(path, { force: true });
  }
});

test('an inbox whose pipe is gone falls back to stop and resume', () => withSaved(() => {
  const file = join(home, '.altiora', 'inbox', '1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ socket: process.platform === 'win32' ? '\\\\.\\pipe\\altiora-nobody-home' : join(tmpdir(), 'altiora-nobody-home.sock'), token: 'x' }));
  try {
    const { calls, env: withStub } = stubClaude(row({ state: 'working', status: 'idle', pid: 3256 }));
    const r = spawnSync(process.execPath, [here('../bin/altiora.js'), 'wake', 'Hazel', '--message', 'still there?', '--now'], { cwd: home, encoding: 'utf8', env: withStub });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(calls, 'utf8'), /stop 7c5dcf5d[\s\S]*--resume 1f0e2c9a/);
  } finally {
    rmSync(file, { force: true });
  }
}));

test('the session start hook records the inbox outside the mod folder', () => {
  const sessionId = '0b5e4c2a-1111-4c11-9f39-2a77c1d4e8b5';
  const r = spawnSync(process.execPath, [here('../hooks/session-start.js')], {
    input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'resume', cwd: mod, session_id: sessionId }),
    encoding: 'utf8',
    env: { ...env, CLAUDE_CODE_MESSAGING_SOCKET: 'pipe-path', CLAUDE_CODE_MESSAGING_TOKEN: 'cd'.repeat(16) },
  });
  assert.equal(r.status, 0, r.stderr);
  const file = join(home, '.altiora', 'inbox', `${sessionId}.json`);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).socket, 'pipe-path');
  rmSync(file, { force: true });
});

// Rowan on the owner's PC: working on his first message, session.json not there
// yet, and the team list said "not started".
test('a lead running without session.json is found by its folder, and wake records it', () => {
  const sessionJson = join(mod, '.altiora', 'session.json');
  rmSync(sessionJson, { force: true });
  const { calls, env: withStub } = stubClaude(row({ cwd: (process.platform === 'win32' ? mod.toUpperCase() : mod).replace(/\\/g, '/') + '/', state: 'working', status: 'busy', pid: 3648 }));
  const run = args => spawnSync(process.execPath, [here('../bin/altiora.js'), ...args], { cwd: home, encoding: 'utf8', env: withStub });
  try {
    const listed = run(['team']);
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /Hazel\s+.*working/);

    const woke = run(['wake', 'Hazel', '--message', 'still on it?', '--now']);
    assert.equal(woke.status, 3, woke.stdout + woke.stderr);
    assert.doesNotMatch(readFileSync(calls, 'utf8'), /--name/);
    assert.equal(JSON.parse(readFileSync(sessionJson, 'utf8')).sessionId, '1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5');
  } finally {
    rmSync(sessionJson, { force: true });
  }
});

test('wake starts a lead the first time, then resumes the same conversation', () => {
  const { calls, env: withStub } = stubClaude(row({ cwd: 'x', state: 'done' }));
  const run = args => spawnSync(process.execPath, [here('../bin/altiora.js'), ...args], { cwd: home, encoding: 'utf8', env: withStub });

  const first = run(['wake', 'Hazel', '--message', 'where were we?', '--now']);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /started with your message/);
  const saved = JSON.parse(readFileSync(join(mod, '.altiora', 'session.json'), 'utf8'));
  assert.equal(saved.sessionId, '1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5');

  const second = run(['wake', 'living larder', '--message', 'and now?', '--now']);
  assert.equal(second.status, 0, second.stderr);
  const log = readFileSync(calls, 'utf8');
  assert.match(log, /--bg --name altiora-hazel --disallowedTools .* --model sonnet Message from Ora \(Manager\): where were we\?/);
  // A flag on the resume would make Claude Code start a copy under another name.
  assert.match(log, /--resume 1f0e2c9a-6d0b-4c11-9f39-2a77c1d4e8b5 --bg Message from Ora \(Manager\): and now\?/);
  assert.doesNotMatch(log, /INHERITED CLAUDE ENV/, 'a woken lead must not inherit the caller\'s Claude Code session');
});

test('a lead marked fresh is stopped and started again on the model for the work, not resumed', () => {
  const { calls, env: withStub } = stubClaude(row({ cwd: mod, state: 'idle', pid: 4242 }));
  const run = args => spawnSync(process.execPath, [here('../bin/altiora.js'), ...args], { cwd: home, encoding: 'utf8', env: withStub });
  withSaved(() => {
    const path = join(mod, '.altiora', 'session.json');
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...saved, model: 'sonnet', fresh: { phase: 'build', why: 'a build started' } }));

    const woke = run(['wake', 'Hazel', '--message', 'run the build', '--now']);
    assert.equal(woke.status, 0, woke.stdout + woke.stderr);
    const log = readFileSync(calls, 'utf8');
    assert.match(log, /^stop 7c5dcf5d$/m);
    assert.match(log, /--bg --name altiora-hazel --disallowedTools .*Agent\(shot-checker\).* --model sonnet \(A fresh session for the build work/);
    assert.doesNotMatch(log, /--resume/);
    const after = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(after.fresh, undefined);
    assert.equal(after.phase, 'build');
    // The old session is kept for Talk's scroll-back.
    assert.equal(after.past.length, 1);
    assert.equal(after.past[0].sessionId, saved.sessionId);
    assert.equal(after.past[0].why, 'a build started');
  });
});

// 2026-12-12: Blunderbolt came back past the cap on lead.routine in the middle of a
// guided test, with no Agent tool, and couldn't reach the shot-checker or log-reader.
test('a lead started fresh for routine work while a guided test runs gets the test stage', async () => {
  const { newSession, testsDir } = await import('../lib/guided.js');
  const { calls, env: withStub } = stubClaude(row({ cwd: mod, state: 'idle', pid: 4242 }));
  const run = args => spawnSync(process.execPath, [here('../bin/altiora.js'), ...args], { cwd: home, encoding: 'utf8', env: withStub });
  newSession(mod, { thread: 'x', build: '9.9.9-test.1', steps: [{ letter: 'A', what: 'Look.', pass: 'seen', type: [], fires: false, none: '' }] });
  try {
    withSaved(() => {
      const path = join(mod, '.altiora', 'session.json');
      const saved = JSON.parse(readFileSync(path, 'utf8'));
      writeFileSync(path, JSON.stringify({ ...saved, model: 'sonnet', fresh: { phase: 'routine', why: 'its context passed the cap' } }));
      const woke = run(['wake', 'Hazel', '--message', 'carry on', '--now']);
      assert.equal(woke.status, 0, woke.stdout + woke.stderr);
      const after = JSON.parse(readFileSync(path, 'utf8'));
      assert.equal(after.phase, 'test');
      assert.equal(after.stage, 'lead.test');
      const start = readFileSync(calls, 'utf8').split('\n').find(l => l.includes('--bg --name altiora-hazel'));
      assert.doesNotMatch(start, /--disallowedTools(?: \S+)* Agent(?: |$)/, 'the Agent tool stays');
      assert.match(start, /Agent\(builder\)/);
      assert.doesNotMatch(start, /Agent\(shot-checker\)/);
    });
  } finally {
    rmSync(testsDir(mod), { recursive: true, force: true });
  }
});

test('context size is read from the last assistant reply in the transcript', async () => {
  const { contextSize } = await import('../lib/sessions.js');
  const dir = mkdtempSync(join(tmpdir(), 'altiora-ctx-'));
  const file = join(dir, 't.jsonl');
  const reply = usage => JSON.stringify({ type: 'assistant', message: { usage } });
  writeFileSync(file, [reply({ input_tokens: 5, cache_read_input_tokens: 1000 }), '{"type":"user"}', reply({ input_tokens: 10, cache_read_input_tokens: 160000, cache_creation_input_tokens: 2000 })].join('\n') + '\n');
  assert.equal(contextSize(file), 162010);
  assert.equal(contextSize(join(dir, 'missing.jsonl')), 0);
});

test('project adopt gives an existing mod a lead and leaves the mod alone', () => {
  const folder = join(root, 'Whereabouts');
  mkdirSync(join(folder, 'src'), { recursive: true });
  writeFileSync(join(folder, 'src', 'Mod.cs'), '// already built\n');
  const r = cli(['project', 'adopt', '--folder', folder, '--name', 'Whereabouts', '--lead', 'Blunderbolt', '--repo', 'RyrinsRealm/Whereabouts'], home);
  assert.equal(r.code, 0, r.err);
  const board = readFileSync(join(folder, '.altiora', 'board.md'), 'utf8');
  assert.match(board, /lead: Blunderbolt/);
  assert.match(board, /already built before Altiora/);
  assert.ok(existsSync(join(folder, '.altiora', 'notes.md')));
  assert.equal(readFileSync(join(folder, 'src', 'Mod.cs'), 'utf8'), '// already built\n');
  assert.ok(!existsSync(join(folder, '.git')), 'no git init on an adopted mod');
  assert.match(r.out, /ask the owner before making it/);
  assert.notEqual(cli(['project', 'adopt', '--folder', folder, '--name', 'Whereabouts', '--lead', 'Blunderbolt'], home).code, 0, 'twice');
  assert.match(cli(['project', 'adopt', '--folder', join(root, 'NoSuchMod'), '--name', 'NoSuchMod', '--lead', 'Arf'], home).err, /doesn't exist/);
  const taken = join(root, 'KindleCount');
  mkdirSync(taken, { recursive: true });
  assert.match(cli(['project', 'adopt', '--folder', taken, '--name', 'KindleCount', '--lead', 'Hazel'], home).err, /already Living Larder's name/);
});
