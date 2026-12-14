import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBoard, formatEntry, checkAppend, nextId } from '../lib/board.js';
import { threads, mail, waiting, scope } from '../lib/views.js';

const HEAD = `# Test board

project: test
name: Test
lead: Hazel

---

`;

const entry = (id, kind, fields, body = '', author = 'Hazel', time = '2026-12-05 21:00 -05:00') =>
  formatEntry({ id, time, author, kind, fields, body });

const sample = HEAD + [
  entry('e0001', 'thread', { thread: 'release-1.2', title: 'Release 1.2.0', branch: 'main' }, 'Last test build, then release.'),
  entry('e0002', 'progress', { thread: 'release-1.2', state: 'testing' }),
  entry('e0003', 'mail', {
    thread: 'release-1.2', urgency: 'high', question: 'Release 1.2.0?', proposed: 'Yes.',
    'why-now': '1.3 waits on it.', 'why-you': 'Publishing is on the never-list.',
    proof: ['Test sheet, 9 of 9 | TEST-1.2.0.md', 'kiln.log clean'],
  }),
  entry('e0004', 'mail', { question: 'Which foods in 1.3?', proposed: 'The four on the list.', 'why-now': 'x', 'why-you': 'y' }, '', 'Hazel', '2026-12-05 20:00 -05:00'),
  entry('e0005', 'scope', { owner: 'release-1.2', covers: ['CHANGELOG.md', 'RELEASE.md'] }),
].join('\n');

test('parses header, fields, lists and body', () => {
  const b = parseBoard(sample);
  assert.deepEqual(b.problems, []);
  assert.equal(b.meta.lead, 'Hazel');
  assert.equal(b.entries.length, 5);
  assert.equal(b.entries[0].body, 'Last test build, then release.');
  assert.deepEqual(b.entries[2].fields.proof, ['Test sheet, 9 of 9 | TEST-1.2.0.md', 'kiln.log clean']);
  assert.equal(nextId(b.entries), 'e0006');
});

test('views: threads, scope, mail most urgent first', () => {
  const b = parseBoard(sample);
  const [t] = threads(b);
  assert.equal(t.progress, 'testing');
  assert.equal(t.title, 'Release 1.2.0');
  assert.deepEqual(scope(b)[0].covers, ['CHANGELOG.md', 'RELEASE.md']);
  const open = waiting(mail(b, 'Test'));
  assert.deepEqual(open.map(m => m.id), ['e0003', 'e0004']);
  assert.deepEqual(open[0].proof[0], { label: 'Test sheet, 9 of 9', link: 'TEST-1.2.0.md' });
});

test('a reply closes its mail', () => {
  const b = parseBoard(sample + '\n' + entry('e0006', 'reply', { re: 'e0003', answer: 'Yes, release it.' }, '', 'Owner'));
  assert.deepEqual(waiting(mail(b, 'Test')).map(m => m.id), ['e0004']);
});

test('checkAppend accepts the next entry and refuses everything else', () => {
  const next = '\n' + entry('e0006', 'note', {}, 'All good.');
  assert.equal(checkAppend(sample, next), null);
  assert.match(checkAppend(sample, '\n' + entry('e0003', 'note', {}, 'again')), /used twice|already exists/);
  assert.match(checkAppend(sample, '\n' + entry('e0009', 'note', {}, 'skip')), /out of order/);
  assert.match(checkAppend(sample, '\nloose text\n'), /entry header/);
  assert.match(checkAppend(sample, next.replace('Hazel', 'Owner')), /signed/);
});

test('a lead entry hands the board to a new name', () => {
  const handover = '\n' + entry('e0006', 'lead', { name: 'Juniper' }, 'The owner named the lead.');
  assert.equal(checkAppend(sample, handover + '\n' + entry('e0007', 'note', {}, 'Hi.', 'Juniper')), null);
  assert.match(checkAppend(sample, handover + '\n' + entry('e0007', 'note', {}, 'Hi.')), /signed/);
});
