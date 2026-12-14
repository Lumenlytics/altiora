// the owner's game chat to the agents. The Altiora Link mod (C:\Dev\Enshrouded\AltioraLink) logs each line he sends
// with /<agent name>, /r or /to as
//
//   [I 17:30:02.114] [mod:altiora-link] chat {"to":"Hazel","text":"looks dark enough"}
//
// and the app reads kiln.log from where it last stopped. The agent answers in Talk, which he reads on his other
// screen. The mod can't see who the agents are, so when it logs "ready" (each time a world loads it) the app sends it
// the names with "altiora names", and it makes a command of each.

import { existsSync, statSync, openSync, readSync, closeSync } from 'node:fs';

const MARK = '[mod:altiora-link] chat ';
const READY = '[mod:altiora-link] ready';

// The chat lines kiln.log gained since `from` (bytes), and where to read from next time. A log smaller than `from`
// was started over by a new launch, so it's read from its start. A line still being written (no newline yet) waits
// for the next read.
export function readChat(log, from) {
  if (!existsSync(log)) return { lines: [], next: 0, ready: false };
  const size = statSync(log).size;
  const start = size < from ? 0 : from;
  if (size === start) return { lines: [], next: start, ready: false };
  const bytes = Buffer.alloc(size - start);
  const fd = openSync(log, 'r');
  try {
    readSync(fd, bytes, 0, bytes.length, start);
  } finally {
    closeSync(fd);
  }
  const end = bytes.lastIndexOf(0x0a) + 1;
  const lines = [];
  let ready = false;
  for (const line of bytes.subarray(0, end).toString('utf8').split(/\r?\n/)) {
    if (line.includes(READY)) ready = true;
    const at = line.indexOf(MARK);
    if (at < 0) continue;
    try {
      const { to, text } = JSON.parse(line.slice(at + MARK.length));
      if (typeof text === 'string' && text.trim()) lines.push({ to: String(to ?? ''), text: text.trim() });
    } catch {
      // Not a line the mod wrote whole; skip it rather than guess.
    }
  }
  return { lines, next: start + end, ready };
}

export function chatMessage(text, { asked, found }) {
  const misrouted = found ? '' : ` (He sent it to "${asked}", which is no one here, so it came to you.)`;
  return `The owner, in the game's chat: "${text}"${misrouted}\nHe's playing and reads Talk on his other screen, so answer here as usual and keep it short. In a guided test, take it as his answer to the step you're on: check it, give the result, then the next step.`;
}

// A command word for each agent: the name with its spaces taken out ("Sir Beeps-a-lot" is /SirBeeps-a-lot).
export function commandNames(names) {
  return [...new Set(names.map(n => String(n).replace(/\s+/g, '')).filter(n => /^[A-Za-z][\w-]*$/.test(n)))];
}
