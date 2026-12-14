// The library guard, run offline: feeds board-guard.js what Claude Code sends a
// PreToolUse hook from a lead's folder and from the Manager's, and checks what
// it lets through in context\ and made\.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard } from '../lib/write.js';

const HOOK = fileURLToPath(new URL('../hooks/board-guard.js', import.meta.url));
const CLI = fileURLToPath(new URL('../bin/altiora.js', import.meta.url));
let base, lib, larder, legends, home, env;

before(() => {
  base = mkdtempSync(join(tmpdir(), 'altiora-lib-'));
  const root = join(base, 'Enshrouded');
  larder = join(root, 'LivingLarder');
  legends = join(root, 'LivingLegends');
  home = join(base, '_manager');
  lib = join(base, '_library');
  createBoard(join(larder, '.altiora', 'board.md'), { name: 'Living Larder', project: 'living-larder', lead: 'Hazel' });
  createBoard(join(legends, '.altiora', 'board.md'), { name: 'Living Legends', project: 'living-legends', lead: 'Blunderbolt' });
  mkdirSync(home, { recursive: true });
  env = { ...process.env, ALTIORA_ROOTS: root, ALTIORA_HOME: home, ALTIORA_MANAGER: 'Ora', ALTIORA_PUBLISHER_HOME: join(base, '_publisher'), ALTIORA_LIBRARY: lib, ALTIORA_GH: join(base, 'no-gh.js') };
  const r = spawnSync(process.execPath, [CLI, 'setup'], { cwd: home, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  writeFileSync(join(lib, 'context', '_all', 'style.md'), 'house style');
  writeFileSync(join(lib, 'context', 'LivingLegends', 'secret.md'), 'legends only');
  writeFileSync(join(lib, 'made', 'LivingLarder', '2026-12-12-plan.md'), 'old plan');
});

function run(cwd, tool_name, tool_input, extra = {}) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name, tool_input, cwd, ...extra }), encoding: 'utf8', env });
  return { code: r.status, err: r.stderr };
}

test('setup makes the folders and puts the library in every session folder', () => {
  for (const dir of ['context/_all', 'context/LivingLarder', 'context/LivingLegends', 'made/Manager', 'made/Publisher', 'made/LivingLarder', 'made/LivingLegends']) {
    assert.ok(existsSync(join(lib, dir)), dir);
  }
  for (const folder of [home, larder, legends]) {
    const s = JSON.parse(readFileSync(join(folder, '.claude', 'settings.json'), 'utf8'));
    assert.deepEqual(s.permissions.additionalDirectories, [lib]);
  }
});

test('a lead reads _all and its own context, never another mod\'s', () => {
  assert.equal(run(larder, 'Read', { file_path: join(lib, 'context', '_all', 'style.md') }).code, 0);
  assert.equal(run(larder, 'Read', { file_path: join(lib, 'context', 'LivingLarder', 'x.md') }).code, 0);
  const r = run(larder, 'Read', { file_path: join(lib, 'context', 'LivingLegends', 'secret.md') });
  assert.equal(r.code, 2);
  assert.match(r.err, /Rule library/);
  assert.equal(run(larder, 'Read', { file_path: join(lib, 'made', 'LivingLegends', 'x.md') }).code, 0, 'made is open to read');
  assert.equal(run(larder, 'Read', { file_path: join(lib, 'context', 'LivingLegends', 'secret.md') }, { agent_type: 'log-reader' }).code, 2, 'its helpers too');
});

test('the Manager reads every mod\'s context', () => {
  assert.equal(run(home, 'Read', { file_path: join(lib, 'context', 'LivingLegends', 'secret.md') }).code, 0);
  assert.equal(run(home, 'Grep', { pattern: 'x', path: lib }).code, 0);
});

test('a lead\'s searches stay out of other mods\' context, even from above', () => {
  assert.equal(run(larder, 'Grep', { pattern: 'x', path: join(lib, 'context', '_all') }).code, 0);
  assert.equal(run(larder, 'Grep', { pattern: 'x' }).code, 0, 'its own folder');
  for (const path of [lib, join(lib, 'context'), base, join(lib, 'context', 'LivingLegends')]) {
    assert.equal(run(larder, 'Grep', { pattern: 'x', path }).code, 2, path);
    assert.equal(run(larder, 'Glob', { pattern: '**/*.md', path }).code, 2, path);
  }
});

test('nobody changes context; a bot adds new files only to its own made folder', () => {
  assert.equal(run(home, 'Write', { file_path: join(lib, 'context', '_all', 'new.md'), content: 'x' }).code, 2);
  assert.equal(run(home, 'Edit', { file_path: join(lib, 'context', '_all', 'style.md'), old_string: 'house', new_string: 'h' }).code, 2);
  assert.equal(run(larder, 'Write', { file_path: join(lib, 'made', 'LivingLarder', '2026-12-13-spec.md'), content: 'x' }).code, 0);
  assert.equal(run(home, 'Write', { file_path: join(lib, 'made', 'Manager', '2026-12-13-weekly.md'), content: 'x' }).code, 0);
  assert.equal(run(larder, 'Write', { file_path: join(lib, 'made', 'LivingLarder', '2026-12-12-plan.md'), content: 'x' }).code, 2, 'overwrite');
  assert.equal(run(larder, 'Edit', { file_path: join(lib, 'made', 'LivingLarder', '2026-12-12-plan.md'), old_string: 'old', new_string: 'new' }).code, 2);
  assert.equal(run(larder, 'Write', { file_path: join(lib, 'made', 'LivingLegends', 'a.md'), content: 'x' }).code, 2, 'another mod');
  assert.equal(run(larder, 'Write', { file_path: join(lib, 'made', 'LivingLarder', 'b.md'), content: 'x' }, { agent_type: 'builder' }).code, 2, 'helper');
});

test('shell: reads go through, writes, moves and deletes in the library are refused', () => {
  const style = join(lib, 'context', '_all', 'style.md');
  assert.equal(run(larder, 'Bash', { command: `cat "${style}"` }).code, 0);
  assert.equal(run(larder, 'PowerShell', { command: `Get-Content "${style}"` }).code, 0);
  for (const command of [
    `rm "${style}"`,
    `mv "${style}" "${join(lib, 'made', 'LivingLarder', 's.md')}"`,
    `echo hi > "${join(lib, 'context', '_all', 'x.md')}"`,
    `Remove-Item -Recurse "${join(lib, 'context')}"`,
    `Set-Content "${join(lib, 'made', 'LivingLarder', 'c.md')}" hi`,
  ]) {
    assert.equal(run(larder, 'Bash', { command }).code, 2, command);
    assert.equal(run(home, 'Bash', { command }).code, 2, `manager: ${command}`);
  }
  assert.equal(run(larder, 'Bash', { command: 'cp a.md ../../_library/context/_all/a.md' }).code, 2, 'relative path');
  assert.equal(run(home, 'Bash', { command: 'cp a.md ../_library/made/Manager/a.md' }).code, 2, 'relative path, Manager');
});

test('shell: a lead can\'t name another mod\'s context or search a tree that holds the library', () => {
  for (const command of [
    `cat "${join(lib, 'context', 'LivingLegends', 'secret.md')}"`,
    'cat ../../_library/context/LivingLegends/secret.md',
    `grep -r legends "${base}"`,
    'grep -rn legends ../..',
    `Get-ChildItem -Recurse "${lib}" | Select-String legends`,
    `rg legends "${join(lib, 'context')}"`,
  ]) {
    assert.equal(run(larder, 'Bash', { command }).code, 2, command);
  }
  assert.equal(run(larder, 'Bash', { command: 'grep -rn spoil .' }).code, 0, 'its own folder');
  assert.equal(run(larder, 'Bash', { command: `grep -rn x "${join(lib, 'context', '_all')}"` }).code, 0);
  assert.equal(run(home, 'Bash', { command: `grep -r legends "${base}"` }).code, 0, 'the Manager may');
});

test('shell: a cd into the library is followed, and only reads go through after it', () => {
  assert.equal(run(larder, 'Bash', { command: `cd "${lib}" && rm context/_all/style.md` }).code, 2);
  assert.equal(run(larder, 'Bash', { command: `cd "${lib}" && cat context/LivingLegends/secret.md` }).code, 2, 'another mod, relative');
  assert.equal(run(larder, 'Bash', { command: 'cd ../.. && cd _library && rm -rf context' }).code, 2, 'cd in steps');
  assert.equal(run(larder, 'Bash', { command: `cd "${lib}" && cat context/_all/style.md` }).code, 0);
  assert.equal(run(join(lib, 'context', '_all'), 'Bash', { command: 'rm style.md' }).code, 2, 'session already standing in it');
});

test('shell: only plain reads touch the library; other tools and tricks are refused', () => {
  for (const command of [
    `robocopy C:\\x "${join(lib, 'context', '_all')}"`,
    `[IO.File]::WriteAllText("${join(lib, 'context', '_all', 'style.md')}", "x")`,
    `p="${join(lib, 'context', '_all', 'style.md')}"; rm $p`,
    `$p = "${join(lib, 'context', '_all')}"; Remove-Item $p -Recurse`,
    `find "${lib}" -name '*.md' -delete`,
    `ls "${lib}" | xargs rm`,
    `cat "${join(lib, 'context', '_all', 'style.md')}" | tee "${join(lib, 'context', '_all', 'copy.md')}"`,
    `git -C "${lib}" checkout -- .`,
    `node -e "require('fs').rmSync('${lib}', { recursive: true })"`,
  ]) {
    assert.equal(run(larder, 'Bash', { command }).code, 2, command);
    assert.equal(run(home, 'Bash', { command }).code, 2, `manager: ${command}`);
  }
  for (const command of [
    `grep -n house "${join(lib, 'context', '_all', 'style.md')}" 2>/dev/null`,
    `Get-ChildItem "${join(lib, 'made')}" | Select-Object Name`,
    `git -C "${lib}" log --oneline`,
  ]) assert.equal(run(larder, 'Bash', { command }).code, 0, command);
});

test('shell: naming the library inside a note or message is words, not a path', () => {
  const notes = join(home, 'notes.md');
  for (const command of [
    `echo "Saved the plan; it goes in ${lib} | made" >> "${notes}"`,
    `Add-Content -Path "${notes}" -Value "The guard reads ${join(lib, 'context')} as a path"`,
    `altiora notes add "Bossbot: the library at ${lib} is the owner's"`,
    `git commit -m "Point the notes at ${lib}"`,
    `cat >> "${notes}" <<'EOF'\nThe library (${lib}) holds context\nrm -rf ${lib}\nEOF`,
    `Set-Content "${notes}" @'\nSee ${lib}\\context, don't 'touch' it\n'@`,
  ]) {
    assert.equal(run(home, 'Bash', { command }).code, 0, command);
    assert.equal(run(larder, 'Bash', { command }).code, 0, `lead: ${command}`);
  }
  for (const command of [
    `echo "notes about ${lib}" > "${join(lib, 'context', '_all', 'x.md')}"`,
    `echo "x" > "${join(lib, 'made', 'Ora', 'my note.md')}"`,
    `echo "$(rm -rf ${lib})" >> "${notes}"`,
    'echo "`rm -rf ' + lib + '`" >> "' + notes + '"',
    `echo "unclosed ; rm -rf ${lib}`,
    `python - <<'EOF'\nimport shutil; shutil.rmtree('${lib}')\nEOF`,
    `cat <<EOF > "${join(lib, 'context', '_all', 'y.md')}"\nhi\nEOF`,
    `Remove-Item "${lib}" -Recurse; echo "done"`,
  ]) assert.equal(run(home, 'Bash', { command }).code, 2, command);
});

test('Glob: a pattern that points into another mod\'s context is refused', () => {
  assert.equal(run(larder, 'Glob', { pattern: '*.md', path: join(lib, 'context', '_all') }).code, 0);
  assert.equal(run(larder, 'Glob', { pattern: '../LivingLegends/*', path: join(lib, 'context', '_all') }).code, 2);
  assert.equal(run(larder, 'Glob', { pattern: 'context/LivingLegends/**', path: join(lib, 'made') + '/..' }).code, 2);
  assert.equal(run(larder, 'Glob', { pattern: `${lib}/context/LivingLegends/*.md` }).code, 2);
});

test('nobody calls the app\'s own address from a shell', () => {
  for (const command of [
    'curl -X POST -H "Origin: http://localhost:4417" http://localhost:4417/api/library',
    'Invoke-WebRequest -Method Post http://127.0.0.1:4417/api/reply',
    'node -e "fetch(\'http://localhost:4417/api/standing\', { method: \'POST\' })"',
  ]) {
    const r = run(larder, 'Bash', { command });
    assert.equal(r.code, 2, command);
    assert.match(r.err, /app-press/);
  }
  assert.equal(run(home, 'Bash', { command: 'curl -s http://localhost:4417/api/state' }).code, 2, 'the Manager is a bot too');
});

test('The owner\'s own sessions outside the bots\' folders may read the app', () => {
  const dev = join(base, 'altiora');
  mkdirSync(dev, { recursive: true });
  const r = run(dev, 'Bash', { command: 'Invoke-RestMethod http://localhost:4417/api/state' });
  assert.equal(r.code, 0, r.err);
});

test('/c/ paths read as C:\\ on Windows', async () => {
  const { toWin } = await import('../lib/library.js');
  assert.equal(toWin('/c/Dev/_library/context', 'win32'), 'C:/Dev/_library/context');
  assert.equal(toWin('/mnt/d/x', 'win32'), 'D:/x');
  assert.equal(toWin('/cygdrive/c', 'win32'), 'C:/');
  assert.equal(toWin('/c/Dev', 'linux'), '/c/Dev');
  assert.equal(toWin('/config/x', 'win32'), '/config/x', 'only a one-letter first folder is a drive');
});

test('the library keeps git snapshots, flags outside changes and undoes them', async () => {
  process.env.ALTIORA_LIBRARY = lib;
  process.env.ALTIORA_ROOTS = env.ALTIORA_ROOTS;
  process.env.ALTIORA_HOME = home;
  const { watchLibrary, undoLibrary, addContext } = await import('../lib/library.js');
  assert.ok(existsSync(join(lib, '.git')), 'setup made the repo');
  watchLibrary();
  addContext('_all', 'rules.md', Buffer.from('keep me'));
  assert.equal(watchLibrary(), null, 'his add was saved at once');
  writeFileSync(join(lib, 'made', 'LivingLarder', '2026-12-14-new.md'), 'a bot document');
  const quiet = watchLibrary();
  assert.deepEqual(quiet.flagged, [], 'a new file in made is normal');
  writeFileSync(join(lib, 'context', '_all', 'rules.md'), 'changed by someone');
  writeFileSync(join(lib, 'made', 'LivingLarder', '2026-12-14-new.md'), 'rewritten');
  const found = watchLibrary();
  assert.deepEqual(found.flagged.map(f => f.path).sort(), ['context/_all/rules.md', 'made/LivingLarder/2026-12-14-new.md']);
  undoLibrary(found.sha);
  assert.equal(readFileSync(join(lib, 'context', '_all', 'rules.md'), 'utf8'), 'keep me');
  assert.equal(readFileSync(join(lib, 'made', 'LivingLarder', '2026-12-14-new.md'), 'utf8'), 'a bot document');
});

test('a shell standing inside the library only reads _all and writes nothing', () => {
  const inside = join(lib, 'context', '_all');
  assert.equal(run(inside, 'Bash', { command: 'cat style.md' }).code, 0);
  assert.equal(run(inside, 'Bash', { command: 'cat ../LivingLegends/secret.md' }).code, 2);
  assert.equal(run(inside, 'Write', { file_path: join(lib, 'made', 'LivingLarder', 'x.md'), content: 'x' }).code, 2);
});
