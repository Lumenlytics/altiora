// Sharing files and folders from Talk: where copies land, what the picker lists
// and the lines the session reads.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveShared, sharedImage, sharedDir, list, sharedLines } from '../lib/share.js';

const folder = () => mkdtempSync(join(tmpdir(), 'altiora-share-'));
const STAMP = '20261210-094500-ab12';

test('a dropped folder keeps its layout under one stamp, out of git', () => {
  const home = folder();
  const path = saveShared(home, STAMP, 'Notes/sub/a.txt', Buffer.from('hi'));
  assert.equal(path, join(sharedDir(home), STAMP, 'Notes', 'sub', 'a.txt'));
  assert.equal(readFileSync(path, 'utf8'), 'hi');
  assert.equal(readFileSync(join(sharedDir(home), '.gitignore'), 'utf8'), '*\n');
});

test('names that climb out, or a bad stamp, are refused', () => {
  const home = folder();
  assert.throws(() => saveShared(home, STAMP, '../../evil.txt', Buffer.from('x')), /bad file name/);
  assert.throws(() => saveShared(home, STAMP, 'C:/x.txt', Buffer.from('x')), /bad file name/);
  assert.throws(() => saveShared(home, '../up', 'a.txt', Buffer.from('x')), /bad batch stamp/);
  assert.equal(existsSync(join(home, 'evil.txt')), false);
});

test('previews come only from the shared folder, only pictures', () => {
  const home = folder();
  const png = saveShared(home, STAMP, 'shot.png', Buffer.from([1, 2, 3]));
  const txt = saveShared(home, STAMP, 'note.txt', Buffer.from('x'));
  writeFileSync(join(home, 'outside.png'), 'x');
  assert.equal(sharedImage(home, png).type, 'image/png');
  assert.equal(sharedImage(home, txt), null);
  assert.equal(sharedImage(home, join(home, 'outside.png')), null);
});

test('the picker lists folders first, with full paths', () => {
  const root = folder();
  mkdirSync(join(root, 'b-folder'));
  mkdirSync(join(root, 'A-folder'));
  writeFileSync(join(root, 'c.txt'), 'abc');
  const found = list(root);
  assert.deepEqual(found.folders.map(f => f.name), ['A-folder', 'b-folder']);
  assert.deepEqual(found.files, [{ name: 'c.txt', path: join(root, 'c.txt'), size: 3 }]);
  assert.equal(found.folders[0].path, join(root, 'A-folder'));
  assert.equal(list(join(root, 'c.txt')), null);
});

test('the session gets each path in backticks, folders marked', () => {
  assert.equal(sharedLines([]), '');
  assert.equal(
    sharedLines([{ path: 'C:\\Users\\Some User\\Projects', kind: 'folder' }, { path: 'C:\\a.txt', kind: 'file' }]),
    'Shared with you:\n- `C:\\Users\\Some User\\Projects` (folder)\n- `C:\\a.txt`',
  );
});
