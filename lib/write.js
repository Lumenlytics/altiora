import { readFileSync, appendFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { withLock } from './files.js';
import { dirname } from 'node:path';
import { parseBoard, formatEntry, nextId, stamp } from './board.js';

// Appends one entry and returns it. The only way anything in Altiora writes to a
// board. Under the board's lock, so two writers can't take the same id.
export function appendEntry(path, { author, kind, fields = {}, body = '' }) {
  return withLock(path, () => {
    const text = readFileSync(path, 'utf8');
    const board = parseBoard(text);
    const entry = { id: nextId(board.entries), time: stamp(), author, kind, fields, body };
    const gap = text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    appendFileSync(path, gap + formatEntry(entry));
    return entry;
  });
}

export function createBoard(path, { name, project, lead, repo = undefined }) {
  if (existsSync(path)) throw new Error(`${path} already exists`);
  mkdirSync(dirname(path), { recursive: true });
  const head = [
    `# ${name} board`,
    '',
    `project: ${project}`,
    `name: ${name}`,
    `lead: ${lead}`,
    repo ? `repo: ${repo}` : null,
    '',
    'Add-only. New entries go at the bottom and nothing above them ever changes. Write with `altiora board add`.',
    '',
    '---',
    '',
  ].filter(line => line !== null);
  writeFileSync(path, head.join('\n'));
}
