// Sends commands to the running game through Kiln's own folders and waits for
// Kiln's answer, so Bossbot 9000, a lead or a helper can set the time of day or reload a
// mod while the owner plays, without asking him to type it.
//
//   <game>\kiln\control\console\<name>.cmd   runs as the host's character, with the console's rights
//   <game>\kiln\control\<name>.cmd           Kiln's loader: mods, load, unload, reload, test
//
// Kiln looks about four times a second and writes <name>.result.json beside the
// file. It only runs while the world ticks: with a pausing menu open in a solo
// world the file waits, sometimes for minutes. So a timeout leaves the .cmd where
// it is (deleting it would drop a command that may still run) and
// "altiora kiln result <name>" picks the answer up later. Both files go once the
// answer is read.
//
// Kiln deletes the .cmd once it has run it, so the file's name carries kiln.log's
// size when it was sent (altiora-<time>-<bytes>): a late "result" can still show
// the log lines written since.

import { existsSync, readFileSync, statSync, unlinkSync, readdirSync, openSync, readSync, closeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { kilnLogPath } from './proof.js';
import { writeAtomic, pause } from './files.js';

const POLL_MS = 100;

export function kilnDir(log = kilnLogPath()) {
  return process.env.ALTIORA_KILN_DIR ?? dirname(dirname(log));
}

export function folderFor(where, dir = kilnDir()) {
  return where === 'control' ? join(dir, 'control') : join(dir, 'control', 'console');
}

// One command per line, no leading slash: Kiln's console takes "creative time
// dusk", and the game chat's "/creative time dusk" is what people paste.
export function cleanLines(lines) {
  return lines.map(l => l.trim().replace(/^\//, '')).filter(Boolean);
}

export function send(lines, { where = 'console', dir = kilnDir(), log = kilnLogPath() } = {}) {
  const folder = folderFor(where, dir);
  if (!existsSync(folder)) throw new Error(`no ${folder}. Kiln makes it when the game starts with Kiln; check "kilnLog" in settings.local.json if the game lives elsewhere`);
  const commands = cleanLines(lines);
  if (!commands.length) throw new Error('no command to send');
  const name = `altiora-${Date.now()}-${logSize(log)}`;
  // Written whole and renamed in, so Kiln never reads half a file.
  writeAtomic(join(folder, `${name}.cmd`), commands.join('\n') + '\n');
  return { name, folder };
}

// Waits up to `seconds` for Kiln's answer. Returns null on a timeout, with the
// .cmd left for Kiln.
export function wait(name, folder, { seconds = 60, log = kilnLogPath() } = {}) {
  const cmd = join(folder, `${name}.cmd`);
  const answer = join(folder, `${name}.result.json`);
  if (!existsSync(cmd) && !existsSync(answer)) throw new Error(`nothing called ${name} in ${folder}`);
  const until = Date.now() + seconds * 1000;
  while (true) {
    const parsed = readAnswer(answer);
    if (parsed) {
      const from = name.match(/^altiora-\d+-(\d+)$/)?.[1];
      for (const f of [cmd, answer]) if (existsSync(f)) unlinkSync(f);
      return { answer: parsed, log: from === undefined ? null : logSince(log, Number(from)) };
    }
    if (Date.now() >= until) return null;
    pause(POLL_MS);
  }
}

// Kiln may be partway through writing the file: unreadable now means look again.
function readAnswer(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function pendingNames(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter(f => /^altiora-.*\.cmd$/.test(f)).map(f => f.slice(0, -4));
}

function logSize(log) {
  return existsSync(log) ? statSync(log).size : 0;
}

// The lines kiln.log gained since `from`. A log smaller than that was started
// over by a new game launch, so all of it is new.
export function logSince(log, from) {
  if (!existsSync(log)) return [];
  const size = statSync(log).size;
  const start = size < from ? 0 : from;
  const bytes = Buffer.alloc(size - start);
  const fd = openSync(log, 'r');
  try {
    readSync(fd, bytes, 0, bytes.length, start);
  } finally {
    closeSync(fd);
  }
  return bytes.toString('utf8').split(/\r?\n/).filter(Boolean);
}

export function statusOf(r) {
  if (r.ok) return 'ok';
  if (r.found === false) return 'no such command';
  if (r.denied) return 'denied';
  if (r.canceled) return 'canceled';
  if (r.parseError) return `bad arguments: ${r.parseError}`;
  if (r.error) return `error: ${r.error}`;
  return 'failed';
}

// The answer as a lead reads it: each line, how it went, and what Kiln said.
// The control folder's answer has no documented shape, so anything without a
// results list is shown as Kiln wrote it.
export function describe({ answer, log }, { logLines = 30 } = {}) {
  const out = [];
  let ok = answer.ok !== false;
  if (Array.isArray(answer.results)) {
    for (const r of answer.results) {
      if (!r.ok) ok = false;
      out.push(`${r.line}: ${statusOf(r)}${r.source ? ` (${r.source})` : ''}`);
      for (const o of [].concat(r.output ?? [])) out.push(`  ${o}`);
    }
  } else {
    out.push(JSON.stringify(answer, null, 2));
  }
  if (log && logLines > 0) {
    out.push(log.length ? `kiln.log since it was sent${log.length > logLines ? ` (last ${logLines} of ${log.length} lines)` : ''}:` : 'kiln.log: nothing new');
    for (const l of log.slice(-logLines)) out.push(`  ${l}`);
  }
  return { ok, text: out.join('\n') };
}
