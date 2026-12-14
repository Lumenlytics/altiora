import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVerdicts, checkerArgs, checkerAsk } from '../lib/shotcheck.js';
import { isGame } from '../lib/foreground.js';

test('the shot-checker\'s lines are matched to each picture, and a missing line is CAN\'T TELL', () => {
  const files = ['C:\\m\\evidence\\C-1.png', 'C:\\m\\evidence\\C-2.png', 'C:\\m\\evidence\\C-3.png'];
  const out = [
    'C-1.png | A bubble over Ada reads "Fresh bread!" | **MATCHES**',
    'C-2.png | The inventory screen, no bubble | DOESN\'T MATCH',
  ].join('\n');
  assert.deepEqual(parseVerdicts(out, files), [
    { file: files[0], verdict: 'matches', says: 'A bubble over Ada reads "Fresh bread!"' },
    { file: files[1], verdict: 'differs', says: 'The inventory screen, no bubble' },
    { file: files[2], verdict: 'unclear', says: 'The shot-checker gave no line for this picture.' },
  ]);
  assert.equal(parseVerdicts('C-1.png: too dark to read, CAN\'T TELL', files.slice(0, 1))[0].verdict, 'unclear');
});

test('the checker runs on Haiku with Read only, and the ask names the step, its PASS and the paths', () => {
  const files = ['C:\\m\\evidence\\C-1.png'];
  const args = checkerArgs({ files });
  assert.deepEqual(args.slice(0, 7), ['-p', '--model', 'haiku', '--tools', 'Read', '--allowedTools', 'Read']);
  assert.ok(args.includes('--no-session-persistence'));
  assert.equal(checkerAsk({ letter: 'C', what: 'Open the chest.', pass: 'it opens', files }), 'Step C: Open the chest.\nPASS: it opens\n\nThe picture:\nC:\\m\\evidence\\C-1.png');
});

test('only shots of the game count; one where the screen\'s owner is unknown is kept', () => {
  assert.equal(isGame('enshrouded'), true);
  assert.equal(isGame('Enshrouded.exe'), true);
  assert.equal(isGame('msedge'), false);
  assert.equal(isGame('electron'), false);
  assert.equal(isGame(null), true);
  assert.equal(isGame('MyGame', ['mygame']), true);
});
