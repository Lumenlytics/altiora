// Views worked out from a parsed board. Nothing here writes; the board is the
// only record, so every view can be thrown away and rebuilt.

import { toDate, URGENCY } from './board.js';
import { actionKind } from './answers.js';

export function threads(board) {
  const byName = new Map();
  for (const e of board.entries) {
    const name = e.fields.thread;
    if (!name) continue;
    let t = byName.get(name);
    if (!t) {
      t = { name, title: name, branch: '', progress: 'open', acceptance: 'not-asked', opened: e.time, last: e, entries: [] };
      byName.set(name, t);
    }
    t.entries.push(e.id);
    t.last = e;
    if (e.kind === 'thread') {
      t.title = e.fields.title ?? t.title;
      t.branch = e.fields.branch ?? t.branch;
    }
    if (e.kind === 'progress' && e.fields.state) t.progress = e.fields.state;
    if (e.kind === 'accept' && e.fields.state) t.acceptance = e.fields.state;
  }
  return [...byName.values()];
}

// The latest scope entry per owner wins; an entry with no "covers" lines clears it.
export function scope(board) {
  const owners = new Map();
  for (const e of board.entries) {
    if (e.kind !== 'scope') continue;
    const owner = e.fields.owner ?? e.author;
    if (e.fields.covers?.length) owners.set(owner, { owner, covers: e.fields.covers, since: e.time, id: e.id });
    else owners.delete(owner);
  }
  return [...owners.values()];
}

export function mail(board, project) {
  const answered = new Map();
  const comments = new Map();
  const talked = new Map();
  const endings = new Map();
  const outcomes = new Map();
  const add = (map, e) => map.set(e.fields.re, [...(map.get(e.fields.re) ?? []), { id: e.id, time: e.time, author: e.author, text: e.body }]);
  for (const e of board.entries) {
    if (!e.fields.re) continue;
    if (e.kind === 'outcome') outcomes.set(e.fields.re, { state: e.fields.outcome, link: e.fields.link ?? '', why: e.body, time: e.time });
    if (e.kind === 'reply' && !answered.has(e.fields.re)) answered.set(e.fields.re, e);
    if (e.kind === 'comment') add(comments, e);
    if (e.kind === 'message' && e.fields.from === 'Owner') add(talked, e);
    if (e.kind === 'ended') add(endings, e);
  }
  return board.entries
    .filter(e => e.kind === 'mail')
    .map(e => ({
      project,
      id: e.id,
      from: e.author,
      sent: e.time,
      urgency: URGENCY.includes(e.fields.urgency) ? e.fields.urgency : 'normal',
      question: e.fields.question ?? '(no question)',
      proposed: e.fields.proposed ?? '',
      whyNow: e.fields['why-now'] ?? '',
      whyYou: e.fields['why-you'] ?? '',
      thread: e.fields.thread ?? '',
      proof: (e.fields.proof ?? []).map(splitProof),
      options: e.fields.option ?? [],
      spec: e.fields.spec ?? '',
      body: e.body,
      reply: answered.get(e.id) ?? null,
      comments: comments.get(e.id) ?? [],
      talked: talked.get(e.id) ?? [],
      endings: endings.get(e.id) ?? [],
      // Answering it starts live work, so the app carries him on to the lead's chat.
      live: e.fields.talk === 'yes',
      actions: Boolean(actionKind(e)),
      // A drafted issue or PR for the Publisher. The text itself is on disk;
      // the server adds it for the app.
      publish: e.fields.publish ? { file: e.fields.publish, hash: e.fields['publish-hash'], kind: e.fields['publish-kind'], repo: e.fields.repo, account: e.fields.account } : null,
      outcome: outcomes.get(e.id) ?? null,
      // A result he only needs to know about (test results, "Nothing needed" in
      // lib/answers.js) stays in the mailbox but isn't waiting on him.
      fyi: e.fields.proposed === 'Nothing needed',
    }));
}

export const needsHim = m => !m.reply && !m.fyi;

// "Test sheet, 9 of 9 passed | TEST-1.2.0.md" -> label and an optional link.
function splitProof(text) {
  const bar = text.lastIndexOf(' | ');
  if (bar === -1) return { label: text, link: '' };
  return { label: text.slice(0, bar), link: text.slice(bar + 3) };
}

// Most urgent first, then whoever has waited longest.
export function waiting(allMail) {
  const rank = { high: 0, normal: 1, low: 2 };
  return allMail
    .filter(m => !m.reply)
    .sort((a, b) => rank[a.urgency] - rank[b.urgency] || toDate(a.sent).getTime() - toDate(b.sent).getTime());
}

export function waited(time, now = new Date()) {
  const mins = Math.max(0, Math.round((now.getTime() - toDate(time).getTime()) / 60000));
  if (mins < 60) return `${mins} m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} h ${mins % 60} m`;
  return `${Math.floor(hours / 24)} d`;
}
