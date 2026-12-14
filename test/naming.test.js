// Rule project-naming, through `altiora project new` and `altiora setup`. A fake
// gh lists the RyrinsRealm repos, so nothing here touches the network.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let base, enshrouded, wow, rulesFile, env;

before(() => {
  base = mkdtempSync(join(tmpdir(), 'altiora-naming-'));
  enshrouded = join(base, 'Enshrouded');
  wow = join(base, 'WoW');
  mkdirSync(join(enshrouded, 'livinglarder'), { recursive: true });
  mkdirSync(wow);
  mkdirSync(join(base, '_manager', '.altiora'), { recursive: true });
  rulesFile = join(base, '_manager', '.altiora', 'rules.json');
  writeRules({ enshrouded: { families: ['Living', 'Kindle'] } });
  const gh = join(base, 'fake-gh.js');
  writeFileSync(gh, "console.log('Whereabouts\\nLivingRepoTaken');\n");
  env = { ...process.env, ALTIORA_ROOTS: `${enshrouded};${wow}`, ALTIORA_HOME: join(base, '_manager'), ALTIORA_GH: gh, ALTIORA_LIBRARY: join(base, '_library') };
});

function writeRules(naming) {
  writeFileSync(rulesFile, JSON.stringify({ never: ['Publishing a mod'], standing: [], ...(naming && { naming }) }));
}

function cli(args, extraEnv = {}) {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/altiora.js', import.meta.url)), ...args], { cwd: base, encoding: 'utf8', env: { ...env, ...extraEnv } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const newProject = (root, word, extra = []) => cli(['project', 'new', '--folder', join(root, word), '--name', word, '--lead', 'Rowan', ...extra]);

function refused(r, pattern) {
  assert.notEqual(r.code, 0, 'should be refused');
  assert.match(r.err, /^Altiora refused this: /);
  assert.match(r.err, /Rule project-naming: /);
  assert.match(r.err, pattern);
}

test('a family name with the folder and repo the same word passes', () => {
  const r = cli(['project', 'new', '--folder', join(enshrouded, 'LivingTest'), '--name', 'Living Test', '--lead', 'Rowan', '--repo', 'RyrinsRealm/LivingTest']);
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(join(enshrouded, 'LivingTest', '.altiora', 'board.md')));
  assert.doesNotMatch(r.out, /Repo check/);
});

test('an Enshrouded name without a family word is refused', () => {
  refused(newProject(enshrouded, 'Whereabouts2'), /Enshrouded projects start with a family word: Living or Kindle/);
  refused(newProject(enshrouded, 'Living'), /family word/);
  assert.ok(!existsSync(join(enshrouded, 'Whereabouts2')), 'nothing is made when refused');
});

test('the shape is PascalCase letters and digits, 3 to 30 characters', () => {
  refused(newProject(enshrouded, 'livingTest'), /isn't PascalCase/);
  refused(newProject(enshrouded, 'Living-Test'), /isn't PascalCase/);
  refused(newProject(wow, 'Qb'), /isn't PascalCase/);
  refused(newProject(wow, 'A' + 'b'.repeat(30)), /isn't PascalCase/);
  refused(cli(['project', 'new', '--folder', join(enshrouded, 'Living Test'), '--name', 'Living Test', '--lead', 'Rowan']), /isn't PascalCase/);
});

test('the folder is the display name without spaces, and the repo the same word', () => {
  refused(cli(['project', 'new', '--folder', join(enshrouded, 'LivingFoods'), '--name', 'Living Food', '--lead', 'Rowan']), /display name "Living Food"/);
  refused(newProject(enshrouded, 'LivingFoods', ['--repo', 'RyrinsRealm/Living-Foods']), /should be RyrinsRealm\/LivingFoods/);
});

test('a name already used by a folder or a repo is refused, ignoring case', () => {
  refused(newProject(enshrouded, 'LivingLarder'), /livinglarder already exists/);
  refused(newProject(wow, 'LivingTEST'), /LivingTest already exists/);
  refused(newProject(enshrouded, 'LivingRepoTaken'), /RyrinsRealm\/LivingRepoTaken already exists/);
});

test('the refusal tells the Manager to ask the owner, not to pick a name', () => {
  refused(newProject(enshrouded, 'Whereabouts2'), /ask him for a name/);
});

test('a WoW addon needs no family word', () => {
  const r = newProject(wow, 'QuickBar');
  assert.equal(r.code, 0, r.err);
});

test('the folder has to sit directly in one of the roots', () => {
  refused(newProject(join(base, 'Elsewhere'), 'LivingAway'), /isn't directly inside/);
});

test('the families come from rules.json', () => {
  writeRules({ enshrouded: { families: ['Kindle'] } });
  refused(newProject(enshrouded, 'LivingNew'), /start with a family word: Kindle\./);
  assert.equal(newProject(enshrouded, 'KindleNew').code, 0);
  writeRules({ enshrouded: { families: ['Living', 'Kindle'] } });
});

test('when gh can\'t list the repos, the check is skipped and said so', () => {
  const r = cli(['project', 'new', '--folder', join(enshrouded, 'KindleOffline'), '--name', 'KindleOffline', '--lead', 'Rowan'], { ALTIORA_GH: join(base, 'no-such-gh.js') });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Repo check +skipped/);
});

test('setup adds the naming families when they are missing and leaves the owner\'s alone', () => {
  writeRules(null);
  assert.equal(cli(['setup']).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(rulesFile, 'utf8')).naming, { enshrouded: { families: ['Living', 'Kindle'] } });
  assert.deepEqual(JSON.parse(readFileSync(rulesFile, 'utf8')).never, ['Publishing a mod'], 'the rest is kept');
  writeRules({ enshrouded: { families: ['Kindle'] } });
  assert.equal(cli(['setup']).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(rulesFile, 'utf8')).naming, { enshrouded: { families: ['Kindle'] } });
});
