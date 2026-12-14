// A spec is one folder per thread, <mod>\.altiora\specs\<thread>\, holding:
//
//   SPEC.md         what the owner agreed to, with its tests in three layers
//   questions.md    the question plan, written once by the Spec interviewer
//   interview.md    every question, its suggested answer and what he said
//   first-run.trx   the offline tests' first run, before anything is built
//   spec.lock       written when he approves: a fingerprint of SPEC.md and each test file
//
// SPEC.md is plain markdown with fixed headings so the gate can read it:
//
//   # Living Larder 1.3.0 Foods
//   ## What it is
//   ## Rules
//   ## Known Kiln limits
//   ## Out of scope
//   ## Tests
//   ### Offline
//   project: tests/LivingLarder.Tests
//   - NewFoodsAreInTheCatalog: the four foods are in the catalog
//   ### In game
//   - larder foods check lists 4 foods with their groups
//   ### Your steps
//   A. Cook each food. PASS: all four come out of the station.

import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { readJson, writeJson } from './files.js';
import { stamp } from './board.js';
import { commandsOf } from './guided.js';

export const SECTIONS = ['What it is', 'Rules', 'Known Kiln limits', 'Out of scope', 'Tests'];
export const LAYERS = ['Offline', 'In game', 'Your steps'];

export const specDir = (mod, thread) => join(mod, '.altiora', 'specs', thread);
export const specPath = (mod, thread) => join(specDir(mod, thread), 'SPEC.md');
const lockPath = (mod, thread) => join(specDir(mod, thread), 'spec.lock');
const interviewPath = (mod, thread) => join(specDir(mod, thread), 'interview.md');
export const questionsPath = (mod, thread) => join(specDir(mod, thread), 'questions.md');

// Questions that went to the owner himself. Standing answers and picks cost him
// nothing, so they don't count. An 18-question interview took about 1.5 hours
// (2026-12-11); past this many, the lead needs a reason on record.
export const QUESTION_CAP = 12;
export const askedOfOwner = questions => questions.filter(q => q.asked && !(q.by === 'picks' || String(q.by ?? '').startsWith('standing'))).length;

// A question is out to the owner and the spec isn't approved. Only while one is
// waiting, so an interview left half done doesn't switch the notes pass off for good.
export function interviewOpen(mod, thread) {
  return !readLock(mod, thread) && Boolean(pendingQuestion(mod, thread));
}
export const runPath = (mod, thread) => join(specDir(mod, thread), 'first-run.trx');

export function specThreads(mod) {
  const dir = join(mod, '.altiora', 'specs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
}

export function newSpec(mod, thread, title) {
  const dir = specDir(mod, thread);
  if (existsSync(specPath(mod, thread))) throw new Error(`${specPath(mod, thread)} already exists`);
  mkdirSync(dir, { recursive: true });
  const body = [
    `# ${title}`,
    '',
    ...SECTIONS.filter(s => s !== 'Tests').flatMap(s => [`## ${s}`, '', '']),
    '## Tests',
    '',
    '### Offline',
    '',
    'project: ',
    '',
    '### In game',
    '',
    '### Your steps',
    '',
  ];
  writeFileSync(specPath(mod, thread), body.join('\n'));
  writeFileSync(interviewPath(mod, thread), `# Interview: ${title}\n\nOne question at a time. Written with \`altiora spec ask\` and \`altiora spec answer\`.\n`);
  return dir;
}

export function parseSpec(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const spec = { title: '', sections: {}, offline: { project: '', tests: [] }, inGame: [], steps: [] };
  let section = null;
  let layer = null;
  for (const line of lines) {
    if (line.startsWith('# ')) { spec.title = line.slice(2).trim(); continue; }
    if (line.startsWith('## ')) {
      section = line.slice(3).trim();
      spec.sections[section] = '';
      layer = null;
      continue;
    }
    if (line.startsWith('### ') && section === 'Tests') { layer = line.slice(4).trim(); continue; }
    if (!section) continue;
    if (section !== 'Tests') {
      spec.sections[section] += line + '\n';
      continue;
    }
    const item = line.match(/^\s*-\s+(.+)$/);
    if (layer === 'Offline') {
      const project = line.match(/^project:\s*(.*)$/);
      if (project) spec.offline.project = project[1].trim();
      else if (item) {
        const [name, ...what] = item[1].split(':');
        spec.offline.tests.push({ name: name.trim().replace(/`/g, ''), what: what.join(':').trim() });
      }
    }
    if (layer === 'In game' && item) spec.inGame.push(item[1].trim());
    if (layer === 'Your steps') {
      const step = line.match(/^([A-Z])[.)]\s+(.+)$/);
      if (step) spec.steps.push({ letter: step[1], text: step[2].trim() });
      else if (spec.steps.length && /^\s+\S/.test(line)) spec.steps.at(-1).text += ` ${line.trim()}`;
    }
  }
  for (const k of Object.keys(spec.sections)) spec.sections[k] = spec.sections[k].trim();
  return spec;
}

export function readSpec(mod, thread) {
  const path = specPath(mod, thread);
  return existsSync(path) ? parseSpec(readFileSync(path, 'utf8')) : null;
}

// interview.md blocks: "### Q3 · <time> · asked" with field lines, and later
// "### Q3 · <time> · answered" with the answer and who gave it.
const Q_HEAD = /^### (Q\d+) · (.+?) · (asked|answered)\s*$/;
const FIELD = /^([a-z][a-z-]*):\s?(.*)$/;

export function readInterview(mod, thread) {
  const path = interviewPath(mod, thread);
  if (!existsSync(path)) return { questions: [], picks: false };
  const questions = new Map();
  let picks = false;
  let block = null;
  for (const line of readFileSync(path, 'utf8').replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('### picks ·')) {
      picks = true;
      block = null;
      continue;
    }
    const head = line.match(Q_HEAD);
    if (head) {
      const [, id, time, state] = head;
      const q = questions.get(id) ?? { id, options: [] };
      questions.set(id, q);
      block = { q, state, time };
      if (state === 'asked') q.asked = time;
      if (state === 'answered') q.answeredAt = time;
      continue;
    }
    const kv = line.match(FIELD);
    if (!block || !kv) continue;
    const [, key, text] = kv;
    if (block.state === 'asked') {
      if (key === 'option') block.q.options.push(text.trim());
      else block.q[key === 'kiln-limit' ? 'kilnLimit' : key] = text.trim();
    } else if (block.state === 'answered') {
      block.q[key === 'by' ? 'by' : key] = text.trim();
    }
  }
  return { questions: [...questions.values()], picks };
}

export function pendingQuestion(mod, thread) {
  return readInterview(mod, thread).questions.find(q => q.asked && !q.answer) ?? null;
}

export function ask(mod, thread, { question, suggested, options = [], why = '', kilnLimit = false, standing = false, overCap = '', fromPlan = '' }) {
  const { questions, picks } = readInterview(mod, thread);
  const open = questions.find(q => q.asked && !q.answer);
  if (open) throw new Error(`${open.id} is still waiting on the owner: "${open.question}". One question at a time.`);
  if (!picks && !standing && !overCap && askedOfOwner(questions) >= QUESTION_CAP) {
    throw new Error(`The owner has already had ${QUESTION_CAP} questions. Settle the rest with your picks, or ask him in one line whether to go on; if he says yes, ask again with --over-cap "<why>".`);
  }
  const id = `Q${questions.length + 1}`;
  const lines = [`\n### ${id} · ${stamp()} · asked`, `question: ${flat(question)}`, `suggested: ${flat(suggested)}`];
  for (const o of options) lines.push(`option: ${flat(o)}`);
  if (why) lines.push(`why: ${flat(why)}`);
  if (kilnLimit) lines.push('kiln-limit: yes');
  if (fromPlan) lines.push(`plan: ${flat(fromPlan)}`);
  if (overCap && !picks && !standing) lines.push(`over-cap: ${flat(overCap)}`);
  appendFileSync(interviewPath(mod, thread), lines.join('\n') + '\n');
  // He said "use your picks for the rest": the suggested answer stands, and says so.
  if (picks) answer(mod, thread, { answer: suggested, by: 'picks' });
  return { id, picked: picks, overCap: Boolean(overCap && !picks && !standing) };
}

// The plan's question ids, from its "## Q3" headings.
export function planIds(mod, thread) {
  const path = questionsPath(mod, thread);
  if (!existsSync(path)) return null;
  return [...readFileSync(path, 'utf8').matchAll(/^#{2,3}\s+(Q\d+)\b/gm)].map(m => m[1]);
}

export function answer(mod, thread, { answer: text, by = 'Owner' }) {
  const open = pendingQuestion(mod, thread);
  if (!open) throw new Error('no question is waiting for an answer');
  appendFileSync(interviewPath(mod, thread), `\n### ${open.id} · ${stamp()} · answered\nanswer: ${flat(text)}\nby: ${flat(by)}\n`);
  return open.id;
}

export function usePicks(mod, thread) {
  const open = pendingQuestion(mod, thread);
  appendFileSync(interviewPath(mod, thread), `\n### picks · ${stamp()}\nThe owner said to use the lead's picks for the rest.\n`);
  if (open) answer(mod, thread, { answer: open.suggested, by: 'picks' });
}

function flat(text) {
  return String(text ?? '').replace(/\s*\n\s*/g, ' ').trim();
}

// The offline run, read from the TRX file dotnet test writes. A test fails for
// the right reason when an xUnit assertion fails (Xunit.Sdk): the feature it
// checks isn't there yet. Anything else (a null reference in the test, a type
// that won't load, a build that didn't compile) means the test itself is broken.
export function readRun(path) {
  if (!existsSync(path)) return null;
  const xml = readFileSync(path, 'utf8');
  const results = [];
  for (const m of xml.matchAll(/<UnitTestResult\b([^>]*?)(\/>|>([\s\S]*?)<\/UnitTestResult>)/g)) {
    const attrs = m[1];
    const inner = m[3] ?? '';
    const full = attr(attrs, 'testName');
    const message = unxml(inner.match(/<Message>([\s\S]*?)<\/Message>/)?.[1] ?? '');
    const stack = unxml(inner.match(/<StackTrace>([\s\S]*?)<\/StackTrace>/)?.[1] ?? '');
    results.push({ full, name: full.split('.').pop().replace(/\(.*$/, ''), outcome: attr(attrs, 'outcome'), message, stack });
  }
  return { results, at: statSync(path).mtime };
}

function attr(attrs, name) {
  return attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? '';
}

function unxml(text) {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
}

export function failsForTheRightReason(r) {
  if (r.outcome !== 'Failed') return false;
  return /Xunit\.Sdk\.\w+Exception/.test(r.message + '\n' + r.stack) || /^Assert\.\w+\(\) Failure/m.test(r.message);
}

// Each listed test, matched by its last name segment to a .cs file and a run result.
export function testFiles(mod, spec) {
  const dir = join(mod, spec.offline.project || '__none__');
  if (!spec.offline.project || !existsSync(dir)) return [];
  const out = [];
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (['bin', 'obj', 'TestResults'].includes(e.name)) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(cs|csproj|json)$/i.test(e.name)) out.push(p);
    }
  };
  walk(dir);
  return out;
}

export function offlineTests(mod, thread, spec = readSpec(mod, thread)) {
  const files = testFiles(mod, spec).filter(f => f.endsWith('.cs')).map(f => ({ f, text: readFileSync(f, 'utf8') }));
  const run = readRun(runPath(mod, thread));
  return spec.offline.tests.map(t => {
    const file = files.find(x => new RegExp(`\\b(void|Task)\\s+${t.name}\\s*\\(`).test(x.text));
    const r = run?.results.find(x => x.name === t.name);
    const status = !file ? 'missing' : !r ? 'not run' : r.outcome === 'Passed' ? 'passed' : failsForTheRightReason(r) ? 'fails' : 'broken';
    return { ...t, file: file ? relative(mod, file.f) : '', status, message: r?.message ?? '' };
  });
}

// Every file the lock covers: SPEC.md and the whole offline test project.
function lockedSet(mod, thread, spec) {
  return [specPath(mod, thread), ...testFiles(mod, spec)];
}

const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');

export function readLock(mod, thread) {
  return readJson(lockPath(mod, thread));
}

export function writeLock(mod, thread, { approvedBy, mail, answer }) {
  const spec = readSpec(mod, thread);
  const files = Object.fromEntries(lockedSet(mod, thread, spec).map(p => [relative(mod, p).replace(/\\/g, '/'), hash(p)]));
  const lock = { thread, approved: new Date().toISOString(), approvedBy, mail, answer, files };
  writeJson(lockPath(mod, thread), lock);
  return lock;
}

// Files whose fingerprint no longer matches the lock, and locked files that are gone.
export function lockDrift(mod, thread) {
  const lock = readLock(mod, thread);
  if (!lock) return [];
  return Object.entries(lock.files)
    .filter(([rel, sum]) => !existsSync(join(mod, rel)) || hash(join(mod, rel)) !== sum)
    .map(([rel]) => rel);
}

// Every locked path in a mod, for the guard.
export function lockedPaths(mod) {
  const out = [];
  for (const thread of specThreads(mod)) {
    const lock = readLock(mod, thread);
    if (!lock) continue;
    for (const rel of Object.keys(lock.files)) out.push({ thread, path: join(mod, rel) });
    out.push({ thread, path: lockPath(mod, thread) });
  }
  return out;
}

// The stage 3 gate. All five must be true before a build can start.
export function gate(mod, thread, approval = null) {
  const spec = readSpec(mod, thread);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  const missing = spec ? SECTIONS.filter(s => !(s in spec.sections)) : SECTIONS;
  const empty = spec ? ['What it is', 'Rules'].filter(s => s in spec.sections && !spec.sections[s]) : [];
  add('Spec written', spec && !missing.length && !empty.length,
    !spec ? `no SPEC.md in ${specDir(mod, thread)}` : missing.length ? `missing sections: ${missing.join(', ')}` : empty.length ? `empty: ${empty.join(', ')}` : `${countRules(spec)} rules, ${spec.sections['Known Kiln limits'] ? 'Kiln limits noted' : 'no Kiln limits'}`);

  const tests = spec ? offlineTests(mod, thread, spec) : [];
  const absent = tests.filter(t => t.status === 'missing');
  add('Offline tests exist', tests.length > 0 && !absent.length,
    !spec?.offline.project ? 'no test project named under ### Offline' : !tests.length ? 'no offline tests listed' : absent.length ? `not found in ${spec.offline.project}: ${absent.map(t => t.name).join(', ')}` : `${tests.length} in ${spec.offline.project}`);

  const notRun = tests.filter(t => t.status === 'not run');
  const passed = tests.filter(t => t.status === 'passed');
  const broken = tests.filter(t => t.status === 'broken');
  add('All of them fail, for the right reason', tests.length > 0 && !absent.length && !notRun.length && !passed.length && !broken.length,
    !existsSync(runPath(mod, thread)) ? 'not run yet (altiora spec run)'
      : passed.length ? `already pass, so they prove nothing: ${passed.map(t => t.name).join(', ')}`
        : broken.length ? `broken, not missing a feature: ${broken.map(t => t.name).join(', ')}`
          : notRun.length ? `no result for: ${notRun.map(t => t.name).join(', ')}`
            : `${tests.length} of ${tests.length} fail on missing features`);

  // Each step says what to type (or that the lead fires it), so the owner never
  // guesses a command or waits on game time.
  const bare = spec ? spec.steps.filter(s => { const c = commandsOf(s.text); return !c.type.length && !c.fires && !c.none; }) : [];
  add('In-game checks and your steps written', spec && spec.inGame.length > 0 && spec.steps.length > 0 && !bare.length,
    !spec ? 'no spec' : bare.length ? `steps with no command: ${bare.map(s => s.letter).join(', ')} (put what he types in backticks, say "<lead> fires this", or "No command: <why>")` : `${spec.inGame.length} automatic checks, ${spec.steps.length ? `steps ${spec.steps[0].letter} to ${spec.steps.at(-1).letter}` : 'no lettered steps'}`);

  const lock = readLock(mod, thread);
  const drift = lockDrift(mod, thread);
  add('Your approval', Boolean(lock && approval && !drift.length),
    !lock ? 'waiting on you' : drift.length ? `changed since you approved: ${drift.join(', ')}` : !approval ? 'locked, but no approving reply on the board' : `approved ${approval.time} ("${approval.answer}")`);

  return { thread, checks, ready: checks.slice(0, 4).every(c => c.ok), open: checks.every(c => c.ok), tests, spec };
}

function countRules(spec) {
  return spec.sections.Rules.split('\n').filter(l => /^\s*(\d+[.)]|-)\s/.test(l)).length;
}

// the owner's approving reply to this thread's "Approve this spec?" mail, if there is one.
export function approvalOn(board, thread) {
  const mails = board.entries.filter(e => e.kind === 'mail' && e.fields.spec === thread);
  for (const m of mails.reverse()) {
    // Goes by the action the app recorded for the button he pressed, never by the
    // words: typed text on this mail is a comment and approves nothing.
    const r = board.entries.find(e => e.kind === 'reply' && e.fields.re === m.id && e.author === 'Owner');
    if (r && ['approve-build', 'approve-later'].includes(r.fields.action)) return { mail: m.id, reply: r.id, time: r.time, answer: r.fields.answer, later: r.fields.action === 'approve-later' };
  }
  return null;
}

export const isTestPath = (mod, spec, path) => {
  if (!spec?.offline.project) return false;
  const rel = relative(join(mod, spec.offline.project), path);
  return !rel.startsWith('..') && !rel.startsWith('/') && !/^[a-z]:/i.test(rel);
};

export const modOf = specFile => dirname(dirname(dirname(dirname(specFile))));
