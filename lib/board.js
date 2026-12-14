// A board is one add-only markdown file per mod, at <mod>\.altiora\board.md.
//
// It opens with a short header (title line, then "key: value" lines), and every
// entry after that looks like:
//
//   ### e0007 · 2026-12-05 21:10 -05:00 · Hazel · mail
//   urgency: high
//   question: Release Living Larder 1.2.0?
//   proof: Test sheet, 9 of 9 steps passed | TEST-1.2.0.md
//
//   Free text, as many paragraphs as needed.
//
// Field lines run from the header to the first blank line. A key may repeat
// (proof, option), which makes it a list. Everything after the blank line, up to
// the next entry, is the body.

const HEADER = /^### (e\d{4,}) · (\d{4}-\d{2}-\d{2} \d{2}:\d{2} [+-]\d{2}:\d{2}) · (.+?) · ([a-z-]+)\s*$/;
const FIELD = /^([a-z][a-z-]*):\s?(.*)$/;
const LIST_FIELDS = new Set(['proof', 'option', 'covers']);

export const KINDS = ['thread', 'progress', 'accept', 'note', 'scope', 'mail', 'reply', 'comment', 'lead', 'message', 'outcome', 'ended'];
export const PROGRESS = ['open', 'building', 'testing', 'blocked', 'done', 'dropped'];
export const ACCEPTANCE = ['not-asked', 'waiting', 'accepted', 'rejected'];
export const URGENCY = ['high', 'normal', 'low'];

export function parseBoard(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const meta = {};
  const entries = [];
  const problems = [];
  let entry = null;
  let inFields = false;

  for (const [n, line] of lines.entries()) {
    const head = line.match(HEADER);
    if (head) {
      if (entry) entries.push(finish(entry));
      const [, id, time, author, kind] = head;
      if (!KINDS.includes(kind)) problems.push(`line ${n + 1}: unknown kind "${kind}"`);
      entry = { id, time, author, kind, fields: {}, body: [], line: n + 1 };
      inFields = true;
      continue;
    }
    if (line.startsWith('### ')) problems.push(`line ${n + 1}: entry header doesn't parse`);

    if (!entry) {
      if (line.startsWith('# ')) meta.title = line.slice(2).trim();
      const kv = line.match(FIELD);
      if (kv && !meta.done) meta[kv[1]] = kv[2].trim();
      if (line.trim() === '---') meta.done = true;
      continue;
    }

    if (inFields) {
      const kv = line.match(FIELD);
      if (kv) {
        addField(entry.fields, kv[1], kv[2].trim());
        continue;
      }
      inFields = false;
      if (line.trim() === '') continue;
    }
    entry.body.push(line);
  }
  if (entry) entries.push(finish(entry));
  delete meta.done;

  const seen = new Set();
  for (const e of entries) {
    if (seen.has(e.id)) problems.push(`line ${e.line}: ${e.id} is used twice`);
    seen.add(e.id);
  }
  return { meta, entries, problems };
}

function addField(fields, key, text) {
  if (LIST_FIELDS.has(key)) (fields[key] ??= []).push(text);
  else fields[key] = text;
}

function finish(entry) {
  entry.body = entry.body.join('\n').trim();
  return entry;
}

// The header names the first lead; a "lead" entry (signed by the outgoing lead) hands over.
export function currentLead(board) {
  let lead = board.meta.lead;
  for (const e of board.entries) if (e.kind === 'lead' && e.fields.name) lead = e.fields.name;
  return lead;
}

export function nextId(entries) {
  const last = entries.reduce((max, e) => Math.max(max, Number(e.id.slice(1))), 0);
  return 'e' + String(last + 1).padStart(4, '0');
}

// Local time with its offset, minutes only: "2026-12-05 21:10 -05:00".
export function stamp(date = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  const off = -date.getTimezoneOffset();
  const sign = off < 0 ? '-' : '+';
  const abs = Math.abs(off);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())} ${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function toDate(time) {
  const [day, clock, off] = time.split(' ');
  return new Date(`${day}T${clock}:00${off}`);
}

export function formatEntry({ id, time, author, kind, fields = {}, body = '' }) {
  const out = [`### ${id} · ${time} · ${author} · ${kind}`];
  for (const [key, text] of Object.entries(fields)) {
    for (const one of [].concat(text)) out.push(`${key}: ${oneLine(one)}`);
  }
  if (body.trim()) out.push('', body.trim());
  return out.join('\n') + '\n';
}

function oneLine(text) {
  return String(text).replace(/\s*\n\s*/g, ' ').trim();
}

// What the text that follows a board must look like to count as an append:
// one or more whole entries, nothing before the first header.
export function checkAppend(oldText, addedText) {
  const before = parseBoard(oldText);
  const after = parseBoard(oldText + addedText);
  const added = after.entries.slice(before.entries.length);

  if (!addedText.trim()) return 'nothing was added';
  const firstLine = addedText.replace(/^\s*\n/, '').split('\n')[0];
  if (!HEADER.test(firstLine)) return 'added text must start with an entry header ("### eNNNN · time · author · kind")';
  if (after.problems.length > before.problems.length) return after.problems.slice(before.problems.length).join('; ');
  if (added.length === 0) return 'no new entry was found in the added text';

  let author = currentLead(before);
  const known = new Set(before.entries.map(e => e.id));
  let expect = nextId(before.entries);
  for (const e of added) {
    if (known.has(e.id)) return `${e.id} already exists; the next id is ${expect}`;
    if (e.id !== expect) return `${e.id} is out of order; the next id is ${expect}`;
    if (author && e.author !== author) return `${e.id} is signed "${e.author}" but this board's lead is "${author}"`;
    if (e.kind === 'lead' && e.fields.name) author = e.fields.name;
    known.add(e.id);
    expect = nextId([...before.entries, e]);
  }
  return null;
}
