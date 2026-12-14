// The guided test: the owner plays, the lead walks him through the lettered steps
// one at a time and checks each result as it happens. One session per test build,
// kept with the project's test records:
//
//   <mod>\.altiora\tests\<build>\session.json   steps, results, evidence, overrides
//   <mod>\.altiora\tests\<build>\evidence\      screenshots, phone photos, files
//
//   <mod>\.altiora\tests\<build>\RESULTS.md     the proof sheet (lib/proof.js)
//
// the owner's rules (2026-12-06): a PASS needs evidence (a log line, a screenshot,
// a photo or a file). He can override the proof for a step with a logged click;
// the session moves on but the build can't be released until that step has real
// evidence. A critical FAIL stops for a fix right away. Any other FAIL is recorded,
// the session carries on, and the step goes on the next test sheet.

import { existsSync, writeFileSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import { readJson, writeJson } from './files.js';
import { join, basename, extname } from 'node:path';

export function testsDir(mod) {
  return join(mod, '.altiora', 'tests');
}

export function sessionDir(mod, build) {
  return join(testsDir(mod), build);
}

const sessionFile = (mod, build) => join(sessionDir(mod, build), 'session.json');

// "A. Cook each food. PASS: all four come out of the station." A step starts with
// a capital letter and a dot; indented lines under it belong to it. Other lines
// are ignored.
export function parseSteps(text) {
  const steps = [];
  let open = null;
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    const m = line.match(/^\s*(?:[-*]\s*)?([A-Z])[.)]\s+(.+)$/);
    if (m) {
      open = { letter: m[1], text: m[2].trim() };
      steps.push(open);
    } else if (open && /^\s+\S/.test(line)) {
      open.text += ` ${line.trim()}`;
    } else {
      open = null;
    }
  }
  return steps.map(({ letter, text }) => {
    const [what, pass = ''] = text.split(/\s+PASS:\s*/);
    return { letter, what: what.trim(), pass: pass.trim(), ...commandsOf(text) };
  });
}

// the owner (2026-12-08): every step says exactly what to type, or that the lead
// fires it, and a test command stands in for waiting on game time. A step names
// its commands in backticks (`larder lines random`), says "<lead> fires this" for
// a command the lead runs with `altiora kiln`, or says "No command:" and why.
export function commandsOf(text) {
  const type = [...String(text).matchAll(/`([^`]+)`/g)].map(m => m[1].trim()).filter(Boolean);
  const fires = /\bfires (this|it|these)\b/i.test(text);
  const none = String(text).match(/\bNo command:\s*([^.]+)/i)?.[1].trim() ?? '';
  return { type, fires, none };
}

export const withoutCommand = steps => steps.filter(s => !s.type.length && !s.fires && !s.none);

export const COMMAND_RULE = 'Every step says what the owner types, in backticks (`larder lines random`), or "<lead> fires this" for a command you run with `altiora kiln <command>`, or "No command: <why>". Anything that waits on game time (hunger, sleep, a day passing) needs a test command that skips it instead.';

export function readSession(mod, build) {
  return readJson(sessionFile(mod, build));
}

export function saveSession(mod, session) {
  mkdirSync(join(sessionDir(mod, session.build), 'evidence'), { recursive: true });
  writeJson(sessionFile(mod, session.build), session);
}

export function sessions(mod) {
  const dir = testsDir(mod);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && existsSync(sessionFile(mod, d.name)))
    .map(d => readSession(mod, d.name))
    .sort((a, b) => a.started.localeCompare(b.started));
}

export const liveSession = mod => sessions(mod).find(s => s.status !== 'ended') ?? null;
export const lastSession = mod => sessions(mod).at(-1) ?? null;

// Steps that failed in the last ended session and never passed later. They join
// the next sheet, after its own steps, lettered on from there.
export function carried(mod) {
  const last = sessions(mod).filter(s => s.status === 'ended').at(-1);
  if (!last) return [];
  return last.steps.filter(s => s.result === 'FAIL').map(s => ({ what: s.what, pass: s.pass, type: s.type ?? [], fires: Boolean(s.fires), none: s.none ?? '', from: `${last.build} ${s.letter}` }));
}

export function newSession(mod, { thread, build, steps, now = new Date() }) {
  if (liveSession(mod)) throw new Error(`${liveSession(mod).build} is still being tested; end it first`);
  if (readSession(mod, build)) throw new Error(`${build} already has a test session`);
  const own = steps.map(s => ({ ...s, from: '' }));
  const extra = carried(mod).map((s, i) => ({ ...s, letter: String.fromCharCode(65 + own.length + i) }));
  const session = {
    thread, build,
    started: now.toISOString(),
    status: 'running',
    steps: [...own, ...extra].map(s => ({ ...s, result: null, evidence: [], critical: false, override: null, note: '', at: null })),
  };
  saveSession(mod, session);
  return session;
}

export const step = (session, letter) => session.steps.find(s => s.letter === String(letter).toUpperCase());
// A step the lead is running again points the app there, so a picture he pastes
// is filed under it, until it has its new result.
export const current = session => (session.focus && step(session, session.focus)) || session.steps.find(s => !s.result) || null;

export function counts(session) {
  const out = { pass: 0, fail: 0, left: 0 };
  for (const s of session.steps) out[s.result === 'PASS' ? 'pass' : s.result === 'FAIL' ? 'fail' : 'left']++;
  return out;
}

// A file of the owner's (a screenshot, a phone photo) copied into the session's
// evidence folder under the step's letter, so it stays with the test records.
// Named for the step and the time, so a folder of them sorts in order. Five taken
// in one go can share a millisecond.
function freeName(dir, letter, ext) {
  let at = Date.now();
  while (existsSync(join(dir, `${letter}-${at}${ext}`))) at++;
  return `${letter}-${at}${ext}`;
}

export function keepFile(mod, session, letter, file) {
  const dir = join(sessionDir(mod, session.build), 'evidence');
  mkdirSync(dir, { recursive: true });
  const name = freeName(dir, letter, extname(file) || '.bin');
  copyFileSync(file, join(dir, name));
  return join('evidence', name);
}

export function keepBytes(mod, session, letter, bytes, ext) {
  const dir = join(sessionDir(mod, session.build), 'evidence');
  mkdirSync(dir, { recursive: true });
  const name = freeName(dir, letter, ext);
  writeFileSync(join(dir, name), bytes);
  return join('evidence', name);
}

export function addEvidence(session, letter, item) {
  const s = step(session, letter);
  if (!s) throw new Error(`no step ${letter}`);
  s.evidence.push({ ...item, at: new Date().toISOString() });
  return s;
}

// What the shot-checker saw in one of the owner's pictures, kept with the picture
// so RESULTS.md shows it was looked at. The lead never opens the picture itself.
export const SEEN = { matches: 'MATCHES', differs: "DOESN'T MATCH", unclear: "CAN'T TELL" };

export function seen(session, letter, file, { says, verdict }) {
  const s = step(session, letter);
  if (!s) throw new Error(`no step ${letter}`);
  if (!SEEN[verdict]) throw new Error(`--verdict is ${Object.keys(SEEN).join(', ')}`);
  if (!String(says ?? '').trim()) throw new Error('--says needs the shot-checker\'s line on what it shows');
  const want = String(file).replace(/\\/g, '/');
  const e = s.evidence.find(x => x.file && x.file.replace(/\\/g, '/') === want);
  if (!e) throw new Error(`${want} isn't evidence for ${s.letter}${s.evidence.some(x => x.file) ? `; it has ${s.evidence.filter(x => x.file).map(x => x.file.replace(/\\/g, '/')).join(', ')}` : ''}`);
  e.seen = { says: String(says).trim(), verdict, by: 'shot-checker', at: new Date().toISOString() };
  return e;
}

// The lead's verdict on a step. PASS without evidence is refused unless the owner
// has overridden the proof for that step.
export function record(session, letter, { result, note = '', critical = false }) {
  if (session.status !== 'running') throw new Error(`the session is ${session.status}`);
  const s = step(session, letter);
  if (!s) throw new Error(`no step ${letter}; the sheet has ${session.steps.map(x => x.letter).join(', ')}`);
  if (!['PASS', 'FAIL'].includes(result)) throw new Error('a step is PASS or FAIL');
  if (result === 'PASS' && !s.evidence.length && !s.override) {
    throw new Error(`PASS needs evidence: a kiln.log line (test evidence ${s.letter} --log "the whole line"), a screenshot, a photo or a file. Ask the owner for one, or he can override the proof for ${s.letter} in the app`);
  }
  Object.assign(s, { result, note, critical: result === 'FAIL' && critical, at: new Date().toISOString() });
  if (session.focus === s.letter) delete session.focus;
  if (s.critical) session.status = 'paused for a fix';
  return s;
}

// the owner's click in the app, logged. The step can pass without proof now; the
// release gate still wants real evidence for it.
export function override(session, letter, why) {
  const s = step(session, letter);
  if (!s) throw new Error(`no step ${letter}`);
  s.override = { why: why || 'no reason given', at: new Date().toISOString() };
  return s;
}

// After a critical fix is loaded, the session picks up where it stopped. The
// failed step is asked again.
export function resume(session) {
  if (session.status !== 'paused for a fix') throw new Error(`the session is ${session.status}`);
  for (const s of session.steps) if (s.critical && s.result === 'FAIL') Object.assign(s, { result: null, critical: false, at: null });
  session.status = 'running';
  session.resumed = new Date().toISOString();
}

export function end(session) {
  session.status = 'ended';
  session.ended = new Date().toISOString();
}

// What stage 7's release gate asks: every step passed, with real evidence.
export function releaseProblems(session) {
  return session.steps.flatMap(s => {
    if (s.result !== 'PASS') return [`${s.letter} ${s.result ?? 'not run'}`];
    if (!s.evidence.length) return [`${s.letter} passed on an override, no evidence yet`];
    return [];
  });
}

export function evidenceText(s) {
  return s.evidence.map(e => e.log ? (e.line ? `kiln.log line ${e.line}: ${e.log}` : e.log) : e.file ? `${e.kind ?? 'file'} ${basename(e.file)}` : '').filter(Boolean).join(' + ') || (s.override ? `override: ${s.override.why}` : '');
}
