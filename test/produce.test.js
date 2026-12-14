// The Producer offline: script parsing, word timing, captions, and a real cut
// with ffmpeg. Whisper and HyperFrames are stand-ins; ffmpeg is the real one,
// and the cut tests are skipped on a machine without it.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = file => fileURLToPath(new URL(file, import.meta.url));
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
let base, video, produce;

const SCRIPT = `# Living Larder 1.2

Living Larder keeps your food fresh. [show the chest here]
It works with every chest.
`;

const ff = (...args) => assert.equal(spawnSync('ffmpeg', ['-y', '-v', 'error', ...args]).status, 0, `ffmpeg ${args.join(' ')}`);

before(async () => {
  base = mkdtempSync(join(tmpdir(), 'altiora-produce-'));
  video = join(base, '_video');
  const whisper = join(base, 'fake-whisper.mjs');
  const hyperframes = join(base, 'fake-hyperframes.mjs');
  copyFileSync(here('./fixtures/produce/fake-whisper.mjs.txt'), whisper);
  copyFileSync(here('./fixtures/produce/fake-hyperframes.mjs.txt'), hyperframes);
  const model = join(base, 'model.bin');
  writeFileSync(model, '');
  process.env.ALTIORA_PRODUCER = JSON.stringify({
    folder: video,
    whisper: `node ${whisper}`,
    whisperModel: model,
    hyperframes: `node ${hyperframes}`,
  });
  produce = await import('../lib/produce.js');
});

after(() => rmSync(base, { recursive: true, force: true }));

test('the script gives the title and only the spoken words', () => {
  const { title, spoken } = produce.parseScript(SCRIPT);
  assert.equal(title, 'Living Larder 1.2');
  assert.equal(spoken, 'Living Larder keeps your food fresh. It works with every chest.');
});

test('caption lines break after a sentence and at seven words', () => {
  const { lines } = produce.captionLines('one two three four five six seven eight. Nine ten.');
  assert.deepEqual(lines.map(l => l.map(w => w.text).join(' ')), ['one two three four five six seven', 'eight.', 'Nine ten.']);
});

test('a misheard word takes its time from its neighbours, and the script spelling wins', () => {
  const script = ['Kindle', 'Count', 'shows', 'the', 'fire.'];
  const heard = [
    { text: 'Kindle', start: 0, end: 0.4 },
    { text: 'Cant', start: 0.5, end: 0.9 },
    { text: 'shows', start: 1.0, end: 1.3 },
    { text: 'the', start: 1.4, end: 1.5 },
    { text: 'fire', start: 1.6, end: 2.0 },
  ];
  const times = produce.align(script, heard);
  assert.deepEqual(times[0], { start: 0, end: 0.4 });
  assert.ok(times[1].start >= 0.4 && times[1].end <= 1.0, 'Count sits between Kindle and shows');
  assert.deepEqual(times[4], { start: 1.6, end: 2.0 });
  const { lines } = produce.captionLines(script.join(' '));
  const srt = produce.toSrt(lines, times);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:02,000\nKindle Count shows the fire\.\n$/);
});

test('whisper json becomes timed words, blanks dropped', () => {
  const words = produce.heardWords({ transcription: [
    { text: ' Hello', offsets: { from: 0, to: 300 } },
    { text: ' ', offsets: { from: 300, to: 310 } },
    { text: ' world.', offsets: { from: 320, to: 700 } },
  ] });
  assert.deepEqual(words, [{ text: 'Hello', start: 0, end: 0.3 }, { text: 'world.', start: 0.32, end: 0.7 }]);
});

test('a folder with something missing says what', () => {
  assert.deepEqual(produce.problems({ clips: [], voices: ['a.wav', 'b.wav'], scripts: [] }),
    ['no clips (.mp4, .mkv or .mov)', '2 voice files; keep one', 'no script (.md or .txt)']);
});

test('names with a path in them are refused', () => {
  mkdirSync(join(video, 'inbox', 'ok one'), { recursive: true });
  assert.ok(produce.validName('ok one'));
  for (const bad of ['../ok one', '..', '.producer', 'a/b', 'a\\b', '']) assert.ok(!produce.validName(bad), bad);
});

async function waitFor(name, statuses) {
  for (let i = 0; i < 600; i++) {
    const state = produce.readState(name);
    if (statuses.includes(state.status)) return state;
    await new Promise(ok => setTimeout(ok, 100));
  }
  throw new Error(`${name} never reached ${statuses.join(' or ')}`);
}

const probe = file => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file], { encoding: 'utf8' }).stdout);

test('a draft, then the final from that draft', { skip: !hasFfmpeg && 'no ffmpeg here' }, async () => {
  const dir = join(video, 'inbox', 'larder-1.2');
  mkdirSync(dir, { recursive: true });
  ff('-f', 'lavfi', '-i', 'testsrc=s=1280x720:d=1.5:r=30', '-f', 'lavfi', '-i', 'sine=f=220:d=1.5', '-shortest', '-pix_fmt', 'yuv420p', join(dir, '01 chest.mp4'));
  // No sound on this one, and a different size: both must still join.
  ff('-f', 'lavfi', '-i', 'testsrc2=s=640x480:d=1:r=24', '-pix_fmt', 'yuv420p', join(dir, '02 food.mkv'));
  ff('-f', 'lavfi', '-i', 'sine=f=440:d=3', join(dir, 'voice.wav'));
  writeFileSync(join(dir, 'script.md'), SCRIPT);

  assert.match(produce.start('larder-1.2', 'final'), /make a draft/);
  assert.equal(produce.start('larder-1.2', 'draft'), '');
  assert.match(produce.start('larder-1.2', 'draft'), /one at a time/);
  const draft = await waitFor('larder-1.2', ['draft', 'failed']);
  assert.equal(draft.status, 'draft', draft.error);

  const info = probe(draft.draft);
  const v = info.streams.find(s => s.codec_type === 'video');
  assert.deepEqual([v.width, v.height], [960, 540]);
  assert.ok(info.streams.some(s => s.codec_type === 'audio'));
  // Four seconds of title, then the three-second voice and one second after it.
  assert.ok(Math.abs(Number(info.format.duration) - 8) < 0.3, `draft is ${info.format.duration}s`);

  const work = join(dir, '.producer');
  const srt = readFileSync(join(work, 'captions.srt'), 'utf8');
  assert.match(srt, /Living Larder keeps your food fresh\./);
  assert.doesNotMatch(srt, /show the chest/);
  assert.match(readFileSync(join(work, 'title.mp4.page.html'), 'utf8'), /<h1[^>]*>Living Larder 1\.2<\/h1>/);

  const listed = produce.videos().list.find(x => x.name === 'larder-1.2');
  assert.ok(listed.draftCurrent);

  assert.equal(produce.start('larder-1.2', 'final'), '');
  const final = await waitFor('larder-1.2', ['final', 'failed']);
  assert.equal(final.status, 'final', final.error);
  const fv = probe(final.final).streams.find(s => s.codec_type === 'video');
  assert.deepEqual([fv.width, fv.height], [1920, 1080]);
  assert.ok(existsSync(join(video, 'final', 'larder-1.2.mp4')));

  // A re-saved script means the draft he watched is no longer what would be cut.
  const later = new Date(Date.now() + 5000);
  utimesSync(join(dir, 'script.md'), later, later);
  assert.ok(!produce.videos().list.find(x => x.name === 'larder-1.2').draftCurrent);
  assert.match(produce.start('larder-1.2', 'final'), /make a draft/);
});

test('a missing tool is named, not a crash', { skip: !hasFfmpeg && 'no ffmpeg here' }, async () => {
  const dir = join(video, 'inbox', 'no-whisper');
  mkdirSync(dir, { recursive: true });
  ff('-f', 'lavfi', '-i', 'testsrc=s=320x240:d=1:r=24', '-pix_fmt', 'yuv420p', join(dir, 'a.mp4'));
  ff('-f', 'lavfi', '-i', 'sine=d=1', join(dir, 'voice.wav'));
  writeFileSync(join(dir, 'script.txt'), 'Hello there.');
  const saved = process.env.ALTIORA_PRODUCER;
  process.env.ALTIORA_PRODUCER = JSON.stringify({ ...JSON.parse(saved), whisper: join(base, 'nowhere', 'whisper-cli.exe') });
  try {
    assert.equal(produce.start('no-whisper', 'draft'), '');
    const state = await waitFor('no-whisper', ['draft', 'failed']);
    assert.equal(state.status, 'failed');
    assert.match(state.error, /isn't installed/);
  } finally {
    process.env.ALTIORA_PRODUCER = saved;
  }
});

test('Sir Beeps-a-lot has his own home and role, and only he runs produce from the CLI', () => {
  const beeps = join(base, '_publisher');
  mkdirSync(beeps, { recursive: true });
  const env = { ...process.env, ALTIORA_PUBLISHER_HOME: beeps, ALTIORA_HOME: join(base, '_manager'), ALTIORA_ROOTS: join(base, 'none') };
  const cli = (cwd, ...args) => spawnSync(process.execPath, [here('../bin/altiora.js'), 'produce', ...args], { cwd, env, encoding: 'utf8' });

  const refused = cli(base, 'list');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /only Sir Beeps-a-lot runs produce/);

  const listed = cli(beeps, 'list');
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /^ok one: new \(missing no clips/m);

  const role = spawnSync(process.execPath, ['--input-type=module', '-e', `
    const { roleFor, startContext } = await import(${JSON.stringify(new URL('../lib/roles.js', import.meta.url).href)});
    const { findStaff } = await import(${JSON.stringify(new URL('../lib/projects.js', import.meta.url).href)});
    const who = roleFor(process.cwd());
    console.log(JSON.stringify({ who, producer: findStaff('producer')?.who, context: startContext(who).slice(0, 200) }));
  `], { cwd: beeps, env, encoding: 'utf8' });
  assert.equal(role.status, 0, role.stderr);
  const out = JSON.parse(role.stdout);
  assert.equal(out.who.role, 'publisher');
  assert.equal(out.who.name, 'Sir Beeps-a-lot');
  assert.equal(out.producer, 'Sir Beeps-a-lot');
  assert.match(out.context, /^You are Sir Beeps-a-lot, Altiora's Publisher and Producer/);
});
