import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.ALTIORA_WORDS = join(mkdtempSync(join(tmpdir(), 'altiora-spell-')), 'words.local.txt');
const { wrongWords, suggest, addWord, knowNames, autoFix } = await import('../lib/spell.js');

test('the spell checker knows English, Altiora words and the team, and suggests fixes', async () => {
  assert.deepEqual(await wrongWords(['the', 'recieve', 'Kiln', 'Hazel', "lead's", 'Gorbly']), ['recieve', 'Gorbly']);
  knowNames(['Gorbly Wexford']);
  assert.deepEqual(await wrongWords(['Gorbly', 'Wexford']), []);
  assert.equal((await suggest('recieve'))[0], 'receive');
  assert.equal((await suggest('redy'))[0], 'ready');
});

test('a word he adds is known at once and kept in his own list', async () => {
  assert.deepEqual(await wrongWords(['Zorptastic']), ['Zorptastic']);
  await addWord('Zorptastic');
  assert.deepEqual(await wrongWords(['Zorptastic']), []);
  assert.match(readFileSync(process.env.ALTIORA_WORDS, 'utf8'), /^Zorptastic$/m);
  await assert.rejects(addWord('two words'));
});

test('a word is fixed without asking only when one fix is clearly the likeliest', async () => {
  for (const [typed, fix] of [['perminently', 'permanently'], ['langauge', 'language'], ['recieve', 'receive'], ['occured', 'occurred'], ['buidl', 'build']]) assert.equal(await autoFix(typed), fix, typed);
  // Close calls, short words and names stay underlined for him to pick.
  for (const typed of ['spelt', 'redy', 'Hazle', 'ppl']) assert.equal(await autoFix(typed), null, typed);
  assert.deepEqual(await wrongWords(['ok', 'lol', 'perma']), []);
});
