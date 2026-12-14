// The proof behind a guided test: log lines Altiora finds itself, the kiln.log
// copies, RESULTS.md and "test verify" catching a changed file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newSession, addEvidence, sessionDir, record } from '../lib/guided.js';
import { findLine, checkedLogLine, writeResults, verify, stepOpened, installCheck } from '../lib/proof.js';

const at = (h, m, s = 0) => `[I ${[h, m, s].map(n => String(n).padStart(2, '0')).join(':')}.000]`;

test('a line stamped before midnight in a log written after it belongs to the day before', () => {
  const modified = new Date(2026, 11, 9, 0, 20);
  const found = findLine(`${at(23, 58)} [mod:x] late\n${at(0, 10)} [mod:x] early\n`, '[mod:x] late', { since: new Date(2026, 11, 8, 23, 50), modified });
  assert.equal(found.line, 1);
  assert.equal(found.written.getDate(), 8);
});

test('a line with no stamp of its own takes the time of the stamped line above it', () => {
  const modified = new Date(2026, 11, 8, 14, 0);
  const found = findLine(`${at(13, 30)} [kiln] reply:\n  loaded living-larder\n`, 'loaded living-larder', { since: new Date(2026, 11, 8, 13, 0), modified });
  assert.equal(found.line, 2);
  assert.equal(found.written.getHours(), 13);
});

test('the step opens at the last result before it, the first step a little earlier', () => {
  const session = { started: '2026-12-08T17:00:00.000Z', steps: [{ letter: 'A', at: '2026-12-08T17:05:00.000Z' }, { letter: 'B', at: null }] };
  assert.equal(stepOpened(session, 'A').toISOString(), '2026-12-08T16:50:00.000Z');
  assert.equal(stepOpened(session, 'B').toISOString(), '2026-12-08T17:04:00.000Z');
});

test('a relaunched game gets its own copy, and verify catches a changed copy or sheet', () => {
  const base = mkdtempSync(join(tmpdir(), 'altiora-proof-'));
  try {
    const mod = join(base, 'Mod');
    const log = join(base, 'kiln.log');
    const now = new Date();
    const stamp = `[I ${[now.getHours(), now.getMinutes(), now.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')}.000]`;
    const session = newSession(mod, { thread: 't', build: '0.1.0-test.1', steps: [{ letter: 'A', what: 'Load', pass: '' }, { letter: 'B', what: 'Eat', pass: '' }] });

    writeFileSync(log, `${stamp} [kiln] starting\n${stamp} [mod:x] loaded\n`);
    addEvidence(session, 'A', checkedLogLine(mod, session, 'A', '[mod:x] loaded', log));
    record(session, 'A', { result: 'PASS' });

    // The game restarts: kiln.log starts over.
    writeFileSync(log, `${stamp} [kiln] starting again\n${stamp} [mod:x] ate a pie\n`);
    const b = checkedLogLine(mod, session, 'B', '[mod:x] ate a pie', log);
    assert.equal(b.copy, 'evidence/kiln-2.log');
    addEvidence(session, 'B', b);
    record(session, 'B', { result: 'PASS' });

    // More lines on the same run only bring kiln-2.log up to date.
    appendFileSync(log, `${stamp} [mod:x] ate another\n`);
    assert.equal(checkedLogLine(mod, session, 'B', '[mod:x] ate another', log).copy, 'evidence/kiln-2.log');

    writeResults(mod, session, { name: 'Mod', lead: 'Pip' });
    assert.equal(verify(mod, session).ok, true);
    assert.match(readFileSync(join(sessionDir(mod, session.build), 'RESULTS.md'), 'utf8'), /Log line 2 of evidence\/kiln-1\.log/);

    const copy = join(sessionDir(mod, session.build), 'evidence', 'kiln-1.log');
    writeFileSync(copy, readFileSync(copy, 'utf8').replace('loaded', 'LOADED'));
    const r = verify(mod, session);
    assert.equal(r.ok, false);
    assert.ok(r.problems.some(p => /kiln-1\.log has changed/.test(p)));
    assert.ok(r.problems.some(p => /A: line 2 of evidence\/kiln-1\.log is not/.test(p)));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('the install check reads only this start of the game, and knows loaded, skipped and failed', () => {
  const start = '[I 13:35:45.693] [kiln] Kiln 0.2.0-dev.32.16+20261204.1b89acb starting (pid 9920)';
  const earlier = `${start}\n[I 13:35:54.777] [host] mod living-larder 1.2.0-test.7 loaded in 37.6 ms\n`;
  const r = installCheck(`${earlier}${start}\n[I 14:00:00.000] [host] mod kindlecount 0.1.0 loaded in 9.7 ms\n`, 'living-larder', '1.2.0-test.7');
  assert.equal(r.ok, false, 'a load line from before the game restarted does not count');
  assert.match(r.problem, /no load line for living-larder 1\.2\.0-test\.7 since the game last started/);

  const skipped = installCheck(`${start}\n[I 13:35:54.728] [host] mod living-lethargy 0.1.0-test.7 skipped: side 'server': loads while this client hosts a world\n`, 'living-lethargy', '0.1.0-test.7');
  assert.equal(skipped.ok, true);
  assert.equal(skipped.state, 'skipped');
  assert.equal(skipped.line, 2);

  const failed = installCheck(`${start}\n[E 13:35:54.800] [host] mod living-larder 1.2.0-test.7 failed: OnLoad threw\n`, 'living-larder', '1.2.0-test.7');
  assert.equal(failed.ok, false);
  assert.match(failed.problem, /failed to load: line 2/);
});
