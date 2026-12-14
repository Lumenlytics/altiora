// The stage 1 gate, run offline: feeds board-guard.js the same JSON Claude Code
// sends a PreToolUse hook and checks what it lets through.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard, appendEntry } from '../lib/write.js';
import { formatEntry, stamp } from '../lib/board.js';

const HOOK = fileURLToPath(new URL('../hooks/board-guard.js', import.meta.url));
let mod, board, text;

before(() => {
  mod = mkdtempSync(join(tmpdir(), 'altiora-guard-'));
  board = join(mod, '.altiora', 'board.md');
  createBoard(board, { name: 'Test', project: 'test', lead: 'Hazel' });
  appendEntry(board, { author: 'Hazel', kind: 'thread', fields: { thread: 'release-1.2', title: 'Release 1.2.0' }, body: 'First entry.' });
  appendEntry(board, { author: 'Hazel', kind: 'note', body: 'Second entry.' });
  text = readFileSync(board, 'utf8');
});

function run(tool_name, tool_input, extra = {}) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name, tool_input, cwd: mod, ...extra }), encoding: 'utf8' });
  return { code: r.status, err: r.stderr };
}

const next = () => '\n' + formatEntry({ id: 'e0003', time: stamp(), author: 'Hazel', kind: 'note', body: 'Third entry.' });

test('refuses an Edit that changes an old entry', () => {
  const r = run('Edit', { file_path: board, old_string: 'First entry.', new_string: 'First entry, reworded.' });
  assert.equal(r.code, 2);
  assert.match(r.err, /board-add-only/);
});

test('refuses a Write that drops an entry', () => {
  assert.equal(run('Write', { file_path: board, content: text.replace(/### e0002[\s\S]*$/, '') }).code, 2);
});

test('refuses even a clean append by Edit or Write: boards go through altiora board add', () => {
  const write = run('Write', { file_path: board, content: text + next() });
  assert.equal(write.code, 2);
  assert.match(write.err, /altiora board add/);
  assert.equal(run('Edit', { file_path: board, old_string: 'Second entry.\n', new_string: 'Second entry.\n' + next() }).code, 2);
});

test('shell: refuses overwrite, append, sed, delete and git restore; allows reads, commits and the CLI', () => {
  const refused = [
    'echo hi > .altiora/board.md',
    "sed -i 's/First/Last/' .altiora/board.md",
    "sed --in-place 's/First/Last/' .altiora/board.md",
    "sed -n '1,5p' .altiora/board.md > .altiora/board.md",
    'Remove-Item .altiora\\board.md',
    'rm -rf .altiora',
    'git checkout -- .altiora/board.md',
    'Get-Content .altiora\\board.md | Set-Content .altiora\\board.md',
    'echo "### e0003" >> .altiora/board.md',
    'Add-Content .altiora\\board.md "### e0003"',
  ];
  for (const command of refused) assert.equal(run('Bash', { command }).code, 2, command);

  const allowed = [
    'cat .altiora/board.md',
    "sed -n '1,40p' .altiora/board.md",
    'Get-Content .altiora\\board.md -Tail 20',
    'git add .altiora/board.md && git commit -m "board"',
    'node C:/Dev/Tools/altiora/bin/altiora.js board add note --body "ok"',
    'dotnet build -c Release',
  ];
  for (const command of allowed) assert.equal(run('PowerShell', { command }).code, 0, command);
});

test('other files in .altiora are not guarded', () => {
  assert.equal(run('Write', { file_path: join(mod, '.altiora', 'notes.md'), content: 'anything' }).code, 0);
});

test('a refusal is logged next to the board with the rule and who tried it', () => {
  run('Edit', { file_path: board, old_string: 'First entry.', new_string: 'Changed.' }, { session_id: 'abc123', agent_type: 'builder' });
  const log = join(mod, '.altiora', 'guard.log');
  assert.ok(existsSync(log));
  const last = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1));
  assert.equal(last.rule, 'board-add-only');
  assert.equal(last.who, 'builder');
  assert.equal(last.session, 'abc123');
});

// Blunderbolt's test, 2026-12-11: each picture the lead opened stayed in its context
// (about 4k tokens) to the end of the session. While a test runs they go to the shot-checker.
test('a lead may not open a picture while a guided test runs; the shot-checker may', () => {
  const shot = join(mod, 'shot.png');
  assert.equal(run('Read', { file_path: shot }).code, 0, 'no test running: allowed');
  const dir = join(mod, '.altiora', 'tests', '0.1.0-test.1');
  mkdirSync(join(dir, 'evidence'), { recursive: true });
  writeFileSync(join(dir, 'session.json'), JSON.stringify({ build: '0.1.0-test.1', status: 'running', started: new Date().toISOString(), steps: [] }));
  try {
    const r = run('Read', { file_path: join(dir, 'evidence', 'A-1.png') });
    assert.equal(r.code, 2);
    assert.match(r.err, /shots-by-helper/);
    assert.match(r.err, /shot-checker/);
    assert.equal(run('Read', { file_path: join(dir, 'evidence', 'A-1.JPG') }).code, 2);
    assert.equal(run('Read', { file_path: join(dir, 'evidence', 'A-1.png') }, { agent_type: 'altiora:shot-checker' }).code, 0);
    assert.equal(run('Read', { file_path: join(dir, 'session.json') }).code, 0, 'other files still open');
    const log = readFileSync(join(mod, '.altiora', 'guard.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(log.at(-1).rule, 'shots-by-helper');
  } finally {
    writeFileSync(join(dir, 'session.json'), JSON.stringify({ build: '0.1.0-test.1', status: 'ended', started: new Date().toISOString(), steps: [] }));
  }
});
