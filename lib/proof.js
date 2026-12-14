// Proof for the guided test, checked by Altiora rather than taken on the lead's
// word (The owner, 2026-12-08: "usually I have my agent verify log information,
// we need that built in", and the agent should hand over a document of
// verifiable data that it passed).
//
// A log line is evidence only once Altiora has found it in kiln.log itself,
// written after the step opened. The line kept is the line as the file has it,
// with its line number and time, and kiln.log is copied into the session's
// evidence folder so the line can still be found after the game rewrites the log
// on its next launch:
//
//   <mod>\.altiora\tests\<build>\evidence\kiln-1.log   one copy per game run
//   <mod>\.altiora\tests\<build>\RESULTS.md            the proof sheet
//
// RESULTS.md lists every step, its result and its evidence, and the SHA-256 of
// every file it rests on. "altiora test verify" checks it again later.

import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, basename } from 'node:path';
import { settings } from './projects.js';
import { sessionDir, counts, SEEN } from './guided.js';
import { writeAtomic } from './files.js';

const STOCK_KILN_LOG = 'C:/Games/Steam/steamapps/common/Enshrouded/kiln/logs/kiln.log';

// A step's line has to be written after the step opened. The first step gets
// more room, since the build is loaded just before the session starts.
const FIRST_STEP_GRACE_MS = 10 * 60 * 1000;
const GRACE_MS = 60 * 1000;

export function kilnLogPath(given) {
  if (given) return given;
  if (process.env.ALTIORA_KILN_LOG) return process.env.ALTIORA_KILN_LOG;
  try {
    return settings().kilnLog ?? STOCK_KILN_LOG;
  } catch {
    return STOCK_KILN_LOG;
  }
}

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

const splitLines = text => text.replace(/\r\n/g, '\n').split('\n');

// "[I 13:36:18.152] [mod:living-larder] ..." -> the time, and the line without it.
const STAMP = /^\[[A-Z] (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?\]\s*/;

function stampOf(line) {
  const m = line.match(STAMP);
  if (!m) return null;
  return { h: +m[1], m: +m[2], s: +m[3], ms: +(m[4] ?? '0').padEnd(3, '0') };
}

const bare = line => line.replace(STAMP, '').trim();

// kiln.log stamps the time of day only. The day is the log's own: the date it was
// last written, or the day before for a line stamped later than that (a session
// that ran past midnight).
function lineDate(stamp, modified) {
  const d = new Date(modified);
  d.setHours(stamp.h, stamp.m, stamp.s, stamp.ms);
  if (d.getTime() > modified.getTime() + GRACE_MS) d.setDate(d.getDate() - 1);
  return d;
}

// When a step opened: the latest of the session's start, a resume after a fix,
// and the results of the steps before it.
export function stepOpened(session, letter) {
  const at = session.steps.findIndex(s => s.letter === letter);
  const times = [session.started, session.resumed, ...session.steps.slice(0, at).map(s => s.at)].filter(Boolean).map(t => Date.parse(t));
  const latest = Math.max(...times);
  const first = latest === Date.parse(session.started);
  return new Date(latest - (first ? FIRST_STEP_GRACE_MS : GRACE_MS));
}

// Looks for the lead's line in the log. It matches a whole line, with or without
// the "[I 13:36:18.152]" stamp; a piece of a line doesn't count. Returns the
// first match written since the step opened, or why there is none.
export function findLine(text, quoted, { since, modified }) {
  const want = bare(String(quoted));
  if (!want) return { error: 'the log line is empty' };
  let lastStamp = null;
  let tooOld = null;
  const lines = splitLines(text);
  for (let i = 0; i < lines.length; i++) {
    const stamp = stampOf(lines[i]);
    if (stamp) lastStamp = stamp;
    if (bare(lines[i]) !== want) continue;
    const written = lastStamp ? lineDate(lastStamp, modified) : null;
    if (written && written < since) {
      tooOld = { line: i + 1, written };
      continue;
    }
    return { line: i + 1, text: lines[i].trimEnd(), written };
  }
  if (tooOld) return { error: `that line is in the log at line ${tooOld.line}, but it was written at ${clock(tooOld.written)}, before this step opened at ${clock(since)}. An old line proves nothing about this step` };
  return { error: 'that line is not in the log. Quote a whole line exactly as the log has it' };
}

// Copies the log into the session. While the game keeps running the log only
// grows, so the same copy is brought up to date and its line numbers still hold.
// A log that starts over (the game was relaunched) gets a copy of its own.
export function keepLog(mod, session, source, bytes) {
  const dir = join(sessionDir(mod, session.build), 'evidence');
  mkdirSync(dir, { recursive: true });
  session.logs ??= [];
  const last = session.logs.findLast(l => l.source === source);
  if (last) {
    const kept = readFileSync(join(sessionDir(mod, session.build), last.file));
    if (bytes.length >= kept.length && bytes.subarray(0, kept.length).equals(kept)) {
      writeFileSync(join(sessionDir(mod, session.build), last.file), bytes);
      last.copied = new Date().toISOString();
      return last.file;
    }
  }
  const file = join('evidence', `kiln-${session.logs.length + 1}.log`).replace(/\\/g, '/');
  writeFileSync(join(sessionDir(mod, session.build), file), bytes);
  session.logs.push({ file, source, copied: new Date().toISOString() });
  return file;
}

// The whole check behind "test evidence F --log ...": read the log, find the
// line, keep a copy. Throws with the reason when the line can't be evidence.
export function checkedLogLine(mod, session, letter, quoted, source = kilnLogPath()) {
  if (!existsSync(source)) throw new Error(`can't read the log at ${source}. Set "kilnLog" in settings.local.json, or pass --log-file <path>`);
  const bytes = readFileSync(source);
  const modified = statSync(source).mtime;
  const since = stepOpened(session, letter);
  const found = findLine(bytes.toString('utf8'), quoted, { since, modified });
  if (found.error) throw new Error(`${found.error}. Nothing was kept for ${letter}.`);
  const copy = keepLog(mod, session, source, bytes);
  return { kind: 'log', log: found.text, line: found.line, written: found.written?.toISOString() ?? null, copy, source };
}

const pad = n => String(n).padStart(2, '0');
export const clock = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const stamp = iso => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock(d)}`;
};

// Every file the sheet rests on, relative to the session folder.
function proofFiles(session) {
  const files = new Set((session.logs ?? []).map(l => l.file));
  for (const s of session.steps) for (const e of s.evidence) if (e.file) files.add(e.file.replace(/\\/g, '/'));
  return [...files];
}

function hashFiles(mod, session) {
  const dir = sessionDir(mod, session.build);
  return Object.fromEntries(proofFiles(session).map(f => {
    const full = join(dir, f);
    if (!existsSync(full)) return [f, { missing: true }];
    const bytes = readFileSync(full);
    return [f, { sha256: sha256(bytes), bytes: bytes.length }];
  }));
}

function evidenceLines(e, hashes) {
  if (e.kind === 'log' && e.line) {
    return [`Log line ${e.line} of ${e.copy}${e.written ? `, written ${stamp(e.written)}` : ''}:`, '', `    ${e.log}`, ''];
  }
  if (e.kind === 'log') return [`Log line (kept before Altiora checked log lines, not checked): ${e.log}`];
  if (e.file) {
    const f = e.file.replace(/\\/g, '/');
    const h = hashes[f];
    const line = `${e.kind === 'screenshot' ? 'Screenshot' : 'File'}${e.by ? ` from ${e.by}` : ''}: [${f}](${f}) ${h?.sha256 ? `SHA-256 \`${h.sha256}\`` : '(missing)'}`;
    if (!e.seen) return [line];
    return [line, '', `    Checked by the ${e.seen.by} ${stamp(e.seen.at)}: ${SEEN[e.seen.verdict] ?? e.seen.verdict}. ${e.seen.says}`, ''];
  }
  return [];
}

// Writes RESULTS.md and records the hashes in session.json, so "test verify" has
// both to check against. Called after every change, so a session that stops
// halfway still has its sheet.
export function writeResults(mod, session, { name = '', lead = '' } = {}) {
  const hashes = hashFiles(mod, session);
  session.proof = { written: new Date().toISOString(), files: hashes };
  const c = counts(session);
  const out = [
    `# Test results: ${name ? `${name} ` : ''}${session.build}`,
    '',
    `Thread: ${session.thread || 'none'}${lead ? ` · Lead: ${lead}` : ''}`,
    `Started: ${stamp(session.started)}${session.ended ? ` · Ended: ${stamp(session.ended)}` : ''} · Status: ${session.status}`,
    `Result: ${c.pass} pass, ${c.fail} fail, ${c.left} not run`,
    '',
    'Every log line below was found in kiln.log by Altiora, not typed in by the lead, and was written after its step opened. The copies of kiln.log it was found in are listed at the bottom with their SHA-256.',
    '',
  ];
  const i = session.install;
  if (i?.line) out.push('## Installed', '', `${i.id} ${session.build}, ${i.state}, checked by Altiora before step A. Line ${i.line} of ${i.copy}${i.written ? `, written ${stamp(i.written)}` : ''}:`, '', `    ${i.log}`, '');
  else if (i?.skipped) out.push('## Installed', '', `Not checked: ${i.skipped}.`, '');
  out.push('## Steps');
  for (const s of session.steps) {
    out.push('', `### ${s.letter}. ${s.what} **${s.result ?? 'NOT RUN'}**${s.critical ? ' (critical)' : ''}`, '');
    if (s.pass) out.push(`PASS looks like: ${s.pass}`, '');
    if (s.from) out.push(`Carried from ${s.from}.`, '');
    if (s.at) out.push(`Result given ${stamp(s.at)}.`, '');
    for (const e of s.evidence) out.push(...evidenceLines(e, hashes));
    if (!s.evidence.length) out.push('No evidence.');
    if (s.override) out.push('', `Proof overridden by the owner ${stamp(s.override.at)}: ${s.override.why}. This step blocks a release until it has real evidence.`);
    if (s.note) out.push('', `Note: ${s.note}`);
  }
  const files = Object.entries(hashes);
  out.push('', '## Files', '');
  if (files.length) {
    out.push('| File | SHA-256 | Bytes | What it is |', '| --- | --- | --- | --- |');
    for (const [f, h] of files) {
      const log = (session.logs ?? []).find(l => l.file === f);
      const what = log ? `copy of ${log.source}, taken ${stamp(log.copied)}` : 'evidence';
      out.push(`| ${f} | ${h.sha256 ? `\`${h.sha256}\`` : 'MISSING'} | ${h.bytes ?? ''} | ${what} |`);
    }
  } else {
    out.push('None.');
  }
  out.push('', '## Checking this sheet', '',
    `In the mod folder: \`altiora test verify --build ${session.build}\`. It hashes every file above again and checks each quoted line is still at its line number in its kiln.log copy.`,
    'By hand in PowerShell: `Get-FileHash -Algorithm SHA256 <file>` gives the same hash for each file.', '');
  writeAtomic(join(sessionDir(mod, session.build), 'RESULTS.md'), out.join('\n'));
  return hashes;
}

// "altiora test verify": the files still hash to what the sheet recorded, and
// each kept log line is still at its line number in its copy.
export function verify(mod, session) {
  const problems = [];
  const checked = [];
  const dir = sessionDir(mod, session.build);
  const recorded = session.proof?.files ?? {};
  if (!existsSync(join(dir, 'RESULTS.md'))) problems.push('RESULTS.md is missing');
  for (const [f, h] of Object.entries(recorded)) {
    const full = join(dir, f);
    if (!existsSync(full)) {
      problems.push(`${f} is missing`);
      continue;
    }
    const now = sha256(readFileSync(full));
    if (now !== h.sha256) problems.push(`${f} has changed: SHA-256 ${now}, the sheet says ${h.sha256}`);
    else checked.push(`${f} SHA-256 matches`);
  }
  const checks = session.install?.line ? [{ letter: 'Install', evidence: [{ kind: 'log', ...session.install }] }] : [];
  for (const s of [...checks, ...session.steps]) {
    for (const e of s.evidence) {
      if (e.kind !== 'log') continue;
      if (!e.line) {
        problems.push(`${s.letter}: log line kept without a line number (before checks existed): ${e.log}`);
        continue;
      }
      const full = join(dir, e.copy);
      const lines = existsSync(full) ? splitLines(readFileSync(full, 'utf8')) : [];
      if (lines[e.line - 1]?.trimEnd() === e.log) checked.push(`${s.letter}: line ${e.line} of ${basename(e.copy)} matches`);
      else problems.push(`${s.letter}: line ${e.line} of ${e.copy} is not "${e.log}"`);
    }
  }
  return { ok: !problems.length, problems, checked };
}

export const resultsPath = (mod, build) => join(sessionDir(mod, build), 'RESULTS.md');

// Before step A the lead doesn't ask whether the build is in: Altiora checks.
// The mod's id comes from its .csproj (KilnModId); kiln.log, since the game's
// last start, must say "[host] mod <id> <build> loaded" (or "skipped: side
// 'server'", which loads once he hosts a world). Lines from the Kiln log the owner
// played on 2026-12-04:
//   [I 13:35:45.693] [kiln] Kiln 0.2.0-dev.32.16+20261204.1b89acb starting (pid 9920)
//   [I 13:35:54.777] [host] mod living-larder 1.2.0-test.6 loaded in 37.6 ms (...)
//   [I 13:35:54.728] [host] mod living-lethargy 0.1.0-test.7 skipped: side 'server': loads while this client hosts a world
export function modId(mod) {
  if (!existsSync(mod)) return null;
  for (const name of readdirSync(mod).filter(f => f.endsWith('.csproj'))) {
    const id = readFileSync(join(mod, name), 'utf8').match(/<KilnModId>\s*([^<\s]+)\s*<\/KilnModId>/);
    if (id) return id[1];
  }
  return null;
}

const START = /^\[[A-Z] [\d:.]+\] \[kiln\] Kiln \S+ starting\b/;

export function installCheck(text, id, build) {
  const lines = splitLines(text);
  let from = 0;
  lines.forEach((l, i) => { if (START.test(l)) from = i; });
  const mine = new RegExp(`\\[host\\] mod ${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} (\\S+) (loaded|skipped|failed)\\b`);
  let found = null;
  let other = null;
  for (let i = from; i < lines.length; i++) {
    const m = lines[i].match(mine);
    if (!m) continue;
    if (m[1] === build) found = { line: i + 1, text: lines[i].trimEnd(), state: m[2] };
    else other = { version: m[1], state: m[2] };
  }
  if (found?.state === 'failed') return { ok: false, problem: `${id} ${build} failed to load: line ${found.line}: ${found.text}` };
  if (found) return { ok: true, ...found };
  if (other) return { ok: false, problem: `the game has ${id} ${other.version} (${other.state}), not ${build}. The new zip didn't go in` };
  return { ok: false, problem: `kiln.log has no load line for ${id} ${build} since the game last started. The zip isn't in, or the game hasn't loaded mods yet` };
}

// The check, with its line kept in the session as proof, like a step's.
export function checkInstall(mod, session, source = kilnLogPath()) {
  const id = modId(mod);
  if (!id) return { skipped: 'no .csproj with a KilnModId in the mod folder' };
  if (!existsSync(source)) throw new Error(`can't read the log at ${source}. Set "kilnLog" in settings.local.json, or pass --log-file <path>`);
  const bytes = readFileSync(source);
  const r = installCheck(bytes.toString('utf8'), id, session.build);
  if (!r.ok) throw new Error(r.problem);
  const written = (() => {
    const stamp = stampOf(r.text);
    return stamp ? lineDate(stamp, statSync(source).mtime).toISOString() : null;
  })();
  return { id, state: r.state, log: r.text, line: r.line, written, copy: keepLog(mod, session, source, bytes), source };
}
