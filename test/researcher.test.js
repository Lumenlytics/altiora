// Johnny 5, the Researcher: reads any mod for a second opinion, changes none.
// Feeds board-guard.js what Claude Code sends a PreToolUse hook from his folder.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard } from '../lib/write.js';

const HOOK = fileURLToPath(new URL('../hooks/board-guard.js', import.meta.url));
const CLI = fileURLToPath(new URL('../bin/altiora.js', import.meta.url));
let base, lib, larder, home, johnny, env;

before(() => {
  base = mkdtempSync(join(tmpdir(), 'altiora-johnny-'));
  const root = join(base, 'Enshrouded');
  larder = join(root, 'LivingLarder');
  home = join(base, '_manager');
  johnny = join(base, '_researcher');
  lib = join(base, '_library');
  createBoard(join(larder, '.altiora', 'board.md'), { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  mkdirSync(home, { recursive: true });
  env = { ...process.env, ALTIORA_ROOTS: root, ALTIORA_HOME: home, ALTIORA_MANAGER: 'Bossbot 9000', ALTIORA_PUBLISHER_HOME: join(base, '_publisher'), ALTIORA_RESEARCHER_HOME: johnny, ALTIORA_LIBRARY: lib, ALTIORA_GH: join(base, 'no-gh.js'), ALTIORA_CLAUDE: join(base, 'no-claude.js') };
  const r = spawnSync(process.execPath, [CLI, 'setup'], { cwd: home, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
});

function run(tool_name, tool_input) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name, tool_input, cwd: johnny }), encoding: 'utf8', env });
  return { code: r.status, err: r.stderr };
}

test('setup gives him a board, notes and a made folder', () => {
  assert.match(readFileSync(join(johnny, '.altiora', 'board.md'), 'utf8'), /Johnny 5|Researcher/);
  assert.ok(existsSync(join(johnny, '.altiora', 'notes.md')));
  assert.ok(existsSync(join(lib, 'made', 'Researcher')));
});

test('he reads any mod\'s board, spec and code', () => {
  assert.equal(run('Read', { file_path: join(larder, '.altiora', 'board.md') }).code, 0);
  assert.equal(run('Read', { file_path: join(larder, 'src', 'Larder.cs') }).code, 0);
  assert.equal(run('Grep', { pattern: 'Food', path: larder }).code, 0);
  assert.equal(run('Bash', { command: `git -C "${larder}" log --oneline -20` }).code, 0);
  assert.equal(run('Bash', { command: `cat "${join(larder, '.altiora', 'notes.md')}"` }).code, 0);
});

test('he writes only in his own folder and his made folder', () => {
  assert.equal(run('Write', { file_path: join(johnny, 'findings.md'), content: 'x' }).code, 0);
  assert.equal(run('Write', { file_path: join(lib, 'made', 'Researcher', 'kiln-2026-12-12.md'), content: 'x' }).code, 0);
  const r = run('Write', { file_path: join(larder, 'src', 'Larder.cs'), content: 'x' });
  assert.equal(r.code, 2);
  assert.match(r.err, /Rule look-only/);
  assert.equal(run('Write', { file_path: join(lib, 'made', 'LivingLarder', 'x.md'), content: 'x' }).code, 2);
});

test('his shell only reads, and he runs only his share of the CLI', () => {
  for (const command of [
    `echo hi > "${join(larder, 'x.txt')}"`,
    `git -C "${larder}" commit -am x`,
    `cd "${larder}" && git push`,
    `Remove-Item "${join(larder, 'x.txt')}"`,
    'node "C:/Dev/Tools/altiora/bin/altiora.js" build start --thread foods',
    'node "C:/Dev/Tools/altiora/bin/altiora.js" kiln time 12',
    `cd "${larder}" && node altiora.js board add note --body hi`,
    'gh issue create --title x',
  ]) assert.equal(run('Bash', { command }).code, 2, command);
  for (const command of [
    'node "C:/Dev/Tools/altiora/bin/altiora.js" wake Hazel --message "why the chest?"',
    'node "C:/Dev/Tools/altiora/bin/altiora.js" board add note --body "looked at the Larder build"',
    'git log --oneline 2>&1',
    'gh pr view 12',
  ]) assert.equal(run('Bash', { command }).code, 0, command);
});
