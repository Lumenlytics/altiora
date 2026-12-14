// A session's notes file: what it must keep from one session to the next.
// Leads keep <mod>\.altiora\notes.md, the Manager keeps <home>\.altiora\notes.md.
// The next session reads it first (the SessionStart hook puts it in context), so
// "where were we?" is answered from here, not from a transcript.

import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

// Five prompts from the owner with no change to the notes is long enough to lose something.
const PROMPTS_BEFORE_STALE = 5;

export function notesPath(folder) {
  return join(folder, '.altiora', 'notes.md');
}

export function readNotes(folder) {
  const path = notesPath(folder);
  return existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n') : null;
}

export function createNotes(folder, who, what) {
  const path = notesPath(folder);
  if (existsSync(path)) return path;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, [
    `# ${who}'s notes (${what})`,
    '',
    '## Open now',
    '',
    '## Decided by the owner',
    '',
    '## Parked',
    '',
    '## Next session, first thing',
    '',
  ].join('\n'));
  return path;
}

// Stale means the notes are behind what has happened: the board moved on after
// them, or the owner has said several things since they last changed.
export function notesState(folder, transcriptPath) {
  const path = notesPath(folder);
  if (!existsSync(path)) return { path, stale: true, why: 'there is no notes file yet' };
  const saved = statSync(path).mtimeMs;

  const board = join(folder, '.altiora', 'board.md');
  // Two seconds of slack: the board entry and the notes are often written in the same breath.
  if (existsSync(board) && statSync(board).mtimeMs > saved + 2000) {
    return { path, saved, stale: true, why: 'the board has entries newer than your notes' };
  }
  const prompts = promptsSince(transcriptPath, saved);
  if (prompts >= PROMPTS_BEFORE_STALE) {
    return { path, saved, stale: true, why: `The owner has sent ${prompts} messages since your notes last changed` };
  }
  return { path, saved, stale: false, why: '' };
}

// Counts the owner's own prompts in a Claude Code transcript (one JSON object per
// line) after a time. Tool results also arrive as "user" lines, so only plain
// text from him counts.
export function promptsSince(transcriptPath, since) {
  if (!transcriptPath || !existsSync(transcriptPath)) return 0;
  let count = 0;
  for (const line of readFileSync(transcriptPath, 'utf8').split('\n')) {
    if (!line.includes('"user"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row.type !== 'user' || row.isMeta || !row.timestamp) continue;
    if (Date.parse(row.timestamp) <= since) continue;
    const content = row.message?.content;
    const typed = typeof content === 'string' || (Array.isArray(content) && content.some(c => c.type === 'text'));
    if (typed && !(Array.isArray(content) && content.some(c => c.type === 'tool_result'))) count++;
  }
  return count;
}

// Whether the turn now ending ran any tool. A turn that only talked can't have
// moved the board or learned anything the notes need, so sending the session
// back to write them only delays the next message.
export function turnUsedTools(transcriptPath) {
  if (!transcriptPath || !existsSync(transcriptPath)) return true;
  let used = false;
  for (const line of readFileSync(transcriptPath, 'utf8').split('\n')) {
    if (!line.includes('"tool_use"') && !line.includes('"user"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const content = row.message?.content;
    if (row.type === 'user' && !row.isMeta && (typeof content === 'string' || (Array.isArray(content) && !content.some(c => c.type === 'tool_result')))) used = false;
    if (row.type === 'assistant' && Array.isArray(content) && content.some(c => c.type === 'tool_use')) used = true;
  }
  return used;
}
