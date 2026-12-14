// The small app's server: reads every board, serves the Office look, writes
// the owner's replies to the board as reply entries, and runs the watcher that
// wakes whoever a reply or a Talk message is for. No dependencies.
//
//   node app/server.js      then open http://localhost:4417
//
// Listens on 127.0.0.1 only. Reaching it from the phone is a later step.

import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync, existsSync, createReadStream } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, extname, resolve, relative, isAbsolute, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAll, mailBoards, staffBoardPath, boardPaths, settings, home, roots, modFolder, staff } from '../lib/projects.js';
import { beat, readHeartbeat, clockOn, checkout, BEAT_MS, GAP_MS } from '../lib/clock.js';
import { threads, scope, mail, waiting, needsHim } from '../lib/views.js';
import { appendEntry } from '../lib/write.js';
import { loadRules, addStanding } from '../lib/rules.js';
import { notesState } from '../lib/notes.js';
import { listSessions, sessionState, conversation, savedSession, sessionFile, sessionChain, earlier } from '../lib/sessions.js';
import { knowNames, wrongWords, suggest, addWord, autoFix } from '../lib/spell.js';
import { lineFor, closeAll, interrupt } from '../lib/live.js';
import { mailAnswered, talk, target, startPolling, afterGap, logError } from './watcher.js';
import { readJob, updateJob, usage, CHECKS, minutesRun, overLimit } from '../lib/build.js';
import { actionKind, choose, isApproval, minutesFrom } from '../lib/answers.js';
import { liveSession, lastSession, saveSession, addEvidence, keepBytes, keepFile, override, current, counts, sessionDir, evidenceText, seen, SEEN } from '../lib/guided.js';
import { checkShots } from '../lib/shotcheck.js';
import { foregroundApp, isGame } from '../lib/foreground.js';
import { delivery } from '../lib/queue.js';
import { saveShared, sharedImage, places, list, sharedLines } from '../lib/share.js';
import { libraryList, libraryFile, addContext, checkLibrary, undoLibrary } from '../lib/library.js';
import { writeResults, kilnLogPath } from '../lib/proof.js';
import { readChat, chatMessage, commandNames } from '../lib/chatlink.js';
import { send as sendKiln, wait as waitKiln, folderFor } from '../lib/kiln.js';
import { run as runCommand, COMMANDS } from './commands.js';
import { readDraft, hashOf, seal, readSealed, publish, mayPost, isPaste } from '../lib/publish.js';
import { videos, start as startCut, readState, validName } from '../lib/produce.js';
import { specThreads, gate, approvalOn, writeLock, readInterview, pendingQuestion, readRun, runPath } from '../lib/spec.js';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const READABLE = new Set(['.md', '.txt', '.log', '.json', '.cs', '.csproj', '.trx', '.lock']);
const { port, host } = { port: 4417, host: '127.0.0.1', ...settings().app, ...envPort() };

function envPort() {
  return process.env.ALTIORA_PORT ? { port: Number(process.env.ALTIORA_PORT) } : {};
}

// claude agents --json takes a moment, so the team view reuses it for a few seconds.
let sessionsCache = { at: 0, list: [], error: '' };
function sessions() {
  if (Date.now() - sessionsCache.at < 5000) return sessionsCache;
  try {
    sessionsCache = { at: Date.now(), list: listSessions(), error: '' };
  } catch (err) {
    sessionsCache = { at: Date.now(), list: [], error: err.message };
  }
  return sessionsCache;
}

// the owner wrote to this session in the last ten minutes: the team panel says it's talking to him.
const lastTalk = new Map();

// A lead on a live line shows as stopped to `claude agents`; the line knows better.
function liveState(folder) {
  const line = lineFor(folder);
  return line ? { state: line.working ? 'working' : 'idle' } : sessionState(folder, sessions().list);
}

function member(who, role, folder, extra) {
  const live = liveState(folder);
  const notes = notesState(folder, null);
  const talking = Date.now() - (lastTalk.get(who) ?? 0) < 10 * 60000 && ['working', 'idle'].includes(live.state);
  return {
    who, role, folder,
    state: talking ? 'talking to you' : live.state,
    live: live.state,
    waitingFor: live.waitingFor ?? '',
    notesSaved: notes.saved ? new Date(notes.saved).toISOString() : null,
    notesBehind: notes.stale ? notes.why : '',
    ...extra,
  };
}

function team(boards, allMail) {
  // A staff member with a board of their own gets its mail count and an Open board link.
  const rows = staff().map(s => {
    const own = existsSync(staffBoardPath(s));
    return member(s.who, s.role, s.folder, { project: own ? s.role : null, name: s.what, ...(own ? { mailWaiting: allMail.filter(m => m.projectId === s.role && needsHim(m)).length } : {}) });
  });
  for (const b of boards) {
    const live = threads(b).filter(t => !['done', 'dropped'].includes(t.progress));
    const top = live.at(-1);
    rows.push(member(b.lead, 'lead', modFolder(b), {
      project: b.project,
      name: b.name,
      doing: top ? `${top.title}: ${top.progress}` : 'No open threads',
      mailWaiting: allMail.filter(m => m.projectId === b.project && needsHim(m)).length,
    }));
  }
  return { rows, error: sessions().error };
}

// How many times each standing answer has been used, from the board notes that log it.
function standingUse(boards) {
  const used = {};
  for (const b of boards) for (const e of b.entries) if (e.fields.standing) used[e.fields.standing] = (used[e.fields.standing] ?? 0) + 1;
  return used;
}

// Each mod's specs with the gate worked out, for the Specs view, the Talk card and spec mails.
function specs(b) {
  const mod = modFolder(b);
  return specThreads(mod).map(thread => {
    const g = gate(mod, thread, approvalOn(b, thread));
    const { questions, picks } = readInterview(mod, thread);
    return {
      thread,
      title: g.spec?.title ?? thread,
      spec: g.spec,
      checks: g.checks,
      ready: g.ready,
      open: g.open,
      tests: g.tests,
      ranAt: readRun(runPath(mod, thread))?.at ?? null,
      questions,
      picks,
      pending: pendingQuestion(mod, thread),
    };
  });
}

// The running (or last) build job, for the build card.
function buildView(b) {
  const job = readJob(modFolder(b));
  if (!job) return null;
  return {
    thread: job.thread, status: job.status, branch: job.branch, pr: job.pr, merged: Boolean(job.merged),
    minutes: minutesRun(job), limit: job.limit.minutes + job.limit.extra, over: job.status === 'running' ? overLimit(job) : null,
    checks: CHECKS.map(c => ({ label: c.label, ok: job.checks[c.id]?.ok ?? null, detail: job.checks[c.id]?.detail ?? '' })),
    tries: Object.entries(job.tries).map(([problem, t]) => ({ problem, what: t.what, fixer: t.fixer, fable: t.fable })),
    refusals: job.refusals,
  };
}

// The live test session, or the last one, for the test panel and the phone view.
function testView(b) {
  const session = liveSession(modFolder(b)) ?? lastSession(modFolder(b));
  if (!session) return null;
  const now = current(session);
  return {
    build: session.build, thread: session.thread, status: session.status, started: session.started, counts: counts(session),
    now: now ? { letter: now.letter, what: now.what, pass: now.pass, override: Boolean(now.override), type: now.type ?? [], fires: Boolean(now.fires), none: now.none ?? '' } : null,
    steps: session.steps.map(s => ({ letter: s.letter, what: s.what, pass: s.pass, note: s.note, type: s.type ?? [], fires: Boolean(s.fires), none: s.none ?? '', result: s.result, critical: s.critical, from: s.from, override: Boolean(s.override), evidence: evidenceText(s), files: s.evidence.filter(e => e.file).map(e => e.file.replace(/\\/g, '/')) })),
    last: session.steps.filter(s => s.result).sort((x, y) => x.at.localeCompare(y.at)).map(s => ({ letter: s.letter, what: s.what, result: s.result, critical: s.critical, note: s.note, evidence: evidenceText(s) })).at(-1) ?? null,
  };
}

function state() {
  const mods = loadAll();
  // The Manager's board joins the mods' here, for its mail and its board view.
  // It has no specs, builds or tests, so those come back empty.
  const boards = mailBoards();
  const allMail = boards.flatMap(b => mail(b, b.name).map(m => ({ ...m, projectId: b.project, lead: b.lead, ...(m.publish ? { publish: outgoing(b, m) } : {}) })));
  const open = waiting(allMail);
  const answered = allMail.filter(m => m.reply).sort((a, b) => b.reply.time.localeCompare(a.reply.time));
  return {
    now: new Date().toISOString(),
    code: codeState(),
    mail: [...open, ...answered],
    waiting: open.filter(needsHim).length,
    team: team(mods, allMail),
    rules: { ...loadRules(), used: standingUse(boards) },
    boards: boards.map(b => ({
      project: b.project,
      name: b.name,
      lead: b.lead,
      repo: b.meta.repo ?? '',
      path: b.path,
      problems: b.problems,
      threads: threads(b).map(t => ({ ...t, last: { id: t.last.id, time: t.last.time, kind: t.last.kind } })),
      scope: scope(b),
      specs: specs(b),
      build: buildView(b),
      test: testView(b),
      entries: b.entries.slice().reverse(),
    })),
    producer: videos(),
    library: libraryList(),
  };
}

// What a send mail will post, or posted: the sealed copy once he pressed,
// otherwise the draft as it is on disk now, flagged when it no longer matches
// what the lead mailed.
function outgoing(board, m) {
  const mod = modFolder(board);
  const sealed = m.reply ? readSealed(mod, m.id) : null;
  if (sealed) return { ...m.publish, title: sealed.title, text: sealed.body, head: sealed.head, base: sealed.base, nexus: sealed.nexus, sealed: sealed.hash };
  try {
    const draft = readDraft(mod, m.publish.file);
    return { ...m.publish, title: draft.title, text: draft.body, head: draft.head, base: draft.base, nexus: draft.nexus, changed: hashOf(draft) !== m.publish.hash };
  } catch (err) {
    return { ...m.publish, title: '', text: '', missing: err.message };
  }
}

// Which Altiora code is running, for the banner: the commit the app started on
// against the checkout now. Sessions load hooks and skills fresh from the
// checkout, the app keeps what it started with.
let checkoutCache = { at: 0, value: null };
function codeState() {
  if (Date.now() - checkoutCache.at > 15000) checkoutCache = { at: Date.now(), value: checkout() };
  const now = checkoutCache.value;
  const warnings = [];
  if (now.branch && now.branch !== 'main') warnings.push(`Altiora's folder is on branch ${now.branch}, not main. Live sessions run whatever is checked out.`);
  if (now.changed.length) warnings.push(`Altiora's folder has ${now.changed.length} changed file${now.changed.length === 1 ? '' : 's'} (${now.changed.slice(0, 3).join(', ')}${now.changed.length > 3 ? ', ...' : ''}). Work on Altiora belongs in a worktree.`);
  if (STARTED_ON && now.commit && now.commit !== STARTED_ON) warnings.push(`The app is running ${STARTED_ON.slice(0, 7)} but the folder is at ${now.commit.slice(0, 7)}. Restart the app to pick up the new code.`);
  return { commit: now.commit, branch: now.branch, running: STARTED_ON, warnings };
}

// the owner clears a mail without answering it: the small x on the Talk card or
// Dismiss in Mail. It is filed as withdrawn, so it leaves "waiting on you" but stays
// on the board as a record. Nothing is approved, nothing runs, and the lead isn't
// woken (a wake resends its whole conversation); it sees the line on its board.
function dismiss(body) {
  const { project, id } = body;
  if (!project || !id) return [400, { error: 'project and id are needed' }];
  const board = mailBoards().find(b => b.project === project);
  if (!board) return [404, { error: `no board for ${project}` }];
  const m = mail(board, board.name).find(x => x.id === id);
  if (!m) return [404, { error: `${board.name} has no mail ${id}` }];
  if (m.reply) return [409, { error: `${id} was already answered at ${m.reply.time}` }];
  const fields = { re: id, withdrawn: 'Dismissed by the owner without an answer. Nothing was approved.', action: 'dismiss' };
  if (m.thread) fields.thread = m.thread;
  const entry = appendEntry(board.path, { author: 'Owner', kind: 'reply', fields, body: '' });
  return [200, { ok: true, reply: entry.id }];
}

// the owner answers a mail. body: { project, id, option } for one of the mail's
// buttons (its number), or { project, id, answer } for his own words. A button
// can carry { note } too: his words to go with the decision, kept on the record.
// See lib/answers.js for what each option does.
function reply(body) {
  const { project, id } = body;
  const typed = String(body.answer ?? '').trim();
  if (!project || !id || (body.option === undefined && !typed)) return [400, { error: 'project, id and an option or answer are needed' }];
  const board = mailBoards().find(b => b.project === project);
  if (!board) return [404, { error: `no board for ${project}` }];
  const m = mail(board, board.name).find(x => x.id === id);
  if (!m) return [404, { error: `${board.name} has no mail ${id}` }];
  if (m.reply) return [409, { error: `${id} was already answered at ${m.reply.time}` }];
  const raw = board.entries.find(e => e.id === id);
  const mod = modFolder(board);
  const kind = actionKind(raw);

  // His own words on a mail with actions: a comment. The lead hears it; the
  // mail and its buttons stay open.
  if (body.option === undefined && kind) {
    const entry = appendEntry(board.path, { author: 'Owner', kind: 'comment', fields: { re: id, ...(m.thread ? { thread: m.thread } : {}) }, body: typed });
    mailAnswered(board, m, `${typed}\n\n(This is a comment, not an answer: the mail is still open and its buttons are his to press. Nothing was approved or changed.)`);
    return [200, { ok: true, comment: entry.id }];
  }

  let chosen;
  try {
    chosen = body.option === undefined ? { text: typed, action: 'answer' } : choose(raw, body.option);
  } catch (err) {
    return [400, { error: err.message }];
  }
  const fields = { re: id, answer: chosen.text, action: chosen.action };
  if (m.thread) fields.thread = m.thread;
  if (kind === 'library') return answerLibrary(board, raw, fields);
  if (kind === 'publish') return answerSend(board, m, raw, chosen, fields, body);
  // Live work carries on in the lead's chat; the mail keeps the decision and,
  // later, how it ended.
  const live = m.live || chosen.action === 'start-test' || chosen.action === 'change';
  if (live) fields.talk = 'yes';

  // Approving a spec locks it, but only while the spec and its failing tests are
  // still what the mail described. The lock is written before the reply, so a
  // crash between the two leaves the mail open to answer again, never an
  // approval with nothing locked.
  const thread = raw.fields.spec;
  const approving = Boolean(thread) && isApproval(chosen.action);
  if (approving) {
    const g = gate(mod, thread);
    if (!g.ready) return [409, { error: `Not approved: the spec changed since this mail. ${g.checks.filter(c => !c.ok).map(c => `${c.name}: ${c.detail}`).join('; ')}. Ask ${board.lead} to fix it and send it again.` }];
    writeLock(mod, thread, { approvedBy: 'Owner', mail: id, answer: chosen.text });
  }
  // His notes go with the button he pressed, on the board and to the lead,
  // ahead of the answer so they're read before anything runs.
  const notes = String(body.note ?? '').trim();
  const entry = appendEntry(board.path, { author: 'Owner', kind: 'reply', fields, ...(notes ? { body: notes } : {}) });

  let note = '';
  if (approving) {
    note = chosen.action === 'approve-later'
      ? ` The spec and its tests are locked. Start the build only when he says "build it": altiora build start --thread ${thread}.`
      : ` The spec and its tests are locked. Start the build now: altiora build start --thread ${thread}.`;
  } else if (chosen.action === 'change') {
    note = ' Nothing is locked. Ask him what to change, one question at a time, and send the spec again when it is done.';
  } else if (raw.fields['job-limit']) {
    note = answerLimit(mod, chosen.action);
  } else if (chosen.action === 'start-test') {
    note = ' Load the build and start the guided test now (guided-test skill). He is at the PC.';
  } else if (chosen.action === 'stop-fix') {
    note = ' Stop the fix build at a clean point; keep what is done and wait for him.';
  }

  let standing = null;
  if (chosen.action === 'make-standing') {
    standing = addStanding({ scope: raw.fields['standing-scope'] ?? board.project, question: raw.fields['standing-question'] ?? m.question, answer: raw.fields['standing-answer'] });
  }
  const before = notes ? `his notes come first; read them before you act on the answer.

His notes: ${notes}

His answer: ` : '';
  const then = live ? ' He is in your chat in the app now: carry on with him there, not by mail.' : '';
  const record = ` When what he decided is done, write how it ended under the mail: altiora board add ended --re ${id} --body "..."`;
  mailAnswered(board, m, before + chosen.text + (standing ? ` (saved as standing answer ${standing.id})` : '') + note + then + record);
  return [200, { ok: true, entry: entry.id, standing: standing?.id ?? null, talk: live ? board.lead : null }];
}

// Approve and send seals the text he was looking at, his edits included, then
// hands it to the Publisher. The reply is written before gh runs, so a second
// press is refused as already answered and nothing posts twice. gh runs in the
// background; its outcome entry turns the mail to Sent (or says why not).
function answerSend(board, m, raw, chosen, fields, body) {
  const mod = modFolder(board);
  const lead = board.lead;
  const note = String(body.note ?? '').trim();
  if (chosen.action !== 'publish') {
    const entry = appendEntry(board.path, { author: 'Owner', kind: 'reply', fields, body: note });
    mailAnswered(board, m, chosen.action === 'drop'
      ? `Don't send. ${raw.fields.publish} stays in the outbox unsent; don't mail it again unless he asks.${note ? ` His note: ${note}` : ''}`
      : `Send back${note ? `: ${note}` : '.'} Nothing was posted. Redraft ${raw.fields.publish} and run altiora outbox send again when it is ready.`);
    return [200, { ok: true, entry: entry.id }];
  }

  let draft;
  try {
    draft = readDraft(mod, raw.fields.publish);
  } catch (err) {
    return [409, { error: `Not sent: ${err.message}. Ask ${lead} to draft it again.` }];
  }
  if (hashOf(draft) !== raw.fields['publish-hash']) return [409, { error: `Not sent: ${lead} changed the draft after mailing it, so it isn't what this mail showed. Ask ${lead} to send it again.` }];
  if (!mayPost(draft.repo)) return [409, { error: `Not sent: ${draft.repo} isn't on the Publisher's allow-list.` }];
  const title = body.title === undefined ? draft.title : String(body.title).trim();
  const text = body.text === undefined ? draft.body : String(body.text).replace(/\r\n/g, '\n').trim();
  if (!title || !text) return [400, { error: 'The title and the text both need something in them.' }];

  const edited = title !== draft.title || text !== draft.body;
  const hash = seal(mod, m.id, { ...draft, title, body: text });
  const entry = appendEntry(board.path, { author: 'Owner', kind: 'reply', fields: { ...fields, sealed: hash, ...(edited ? { edited: 'yes' } : {}) } });
  const outcome = (state, extra, why) => appendEntry(board.path, { author: 'Publisher', kind: 'outcome', fields: { re: m.id, outcome: state, ...(m.thread ? { thread: m.thread } : {}), ...extra }, body: why });
  publish(mod, m.id, hash, raw.fields.account).then(url => {
    const sealedNote = edited ? ' (he edited the text first; the sealed copy is in .altiora/outbox/sealed)' : '';
    // Nexus has no API for page text or news: it's on his clipboard with the page open.
    if (isPaste(draft.kind)) {
      outcome('handed', { link: url }, 'The approved text is on his clipboard and the page is open, for him to paste and save.');
      mailAnswered(board, m, `Approve and send${sealedNote}. Nexus has no way to post this for him, so the Publisher put the approved text on his clipboard and opened ${url}. He pastes and saves it himself. Ask him once it's up, then write how it ended under the mail.`);
      return;
    }
    outcome('sent', { link: url }, '');
    mailAnswered(board, m, `Approve and send${sealedNote}. The Publisher posted it: ${url}. Watch it for a reply and tell him when one comes.`);
  }, err => {
    outcome('failed', {}, err.message);
    logError(`publish ${board.project} ${m.id}`, err);
    mailAnswered(board, m, `Approve and send, but the Publisher couldn't post it: ${err.message}. Nothing went out. Find out why, then mail it again.`);
  });
  return [200, { ok: true, entry: entry.id, sealed: hash }];
}

// "Give it 45 more minutes" buys a fresh allowance on both sides of the limit:
// more minutes, and the usage counted again from now. Without the second half a
// build stopped by usage was still over it on the next tick and mailed him again.
function answerLimit(mod, action) {
  const more = minutesFrom(action);
  const reading = usage();
  const job = updateJob(mod, j => more
    ? { ...j, status: 'running', limit: { ...j.limit, extra: j.limit.extra + more, mailed: false, startUsage: reading?.percent ?? j.limit.startUsage, startResets: reading?.resetsAt ?? j.limit.startResets } }
    : { ...j, status: 'left' });
  if (!job) return '';
  if (more) return ` The job limit now allows ${job.limit.minutes + job.limit.extra} minutes in all, and ${job.limit.percent}% more of the 5-hour window from now. Carry on where the crew stopped.`;
  return ' The build stays stopped. Leave the branch and PR as they are, and note where it got to.';
}

const IMAGE = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];

// Pictures go to the shot-checker (Haiku), never into the lead's own context: each
// one there cost about 4k tokens for the rest of the session. The app runs the
// checker itself and wakes the lead once with its lines (lib/shotcheck.js). This is
// the fallback for when that run fails.
const CHECK_SHOT = (letter, many) => `Don't open ${many ? 'them' : 'it'} yourself: send the shot-checker helper the step, what PASS looks like and ${many ? 'the paths' : 'the path'}. Keep its line on each with altiora test seen ${letter} --file <path> --verdict matches|differs|unclear --says "<its line>", tell the owner in one line what ${many ? 'each shows' : 'it shows'}, so he knows it was checked, then give ${letter} its result if ${many ? 'they prove' : 'it proves'} it.`;

// Runs the shot-checker on pictures just filed for a step, keeps its line beside
// each in RESULTS.md, then wakes the lead once with the lines. `intro` is the
// message's first lines ("The owner took 2 screenshots for step C:" and the paths),
// which Talk reads to show the pictures.
function checkAndTell({ board, mod, build, letter, files, intro }) {
  const many = files.length > 1;
  const sheet = liveSession(mod);
  const step = sheet?.build === build ? sheet.steps.find(x => x.letter === letter) : null;
  const abs = files.map(f => join(sessionDir(mod, build), f));
  const after = `If one shows another step, file it there with altiora test evidence <letter> --file <its path>, which takes it off ${letter}.`;
  return checkShots({ letter, what: step?.what ?? '', pass: step?.pass ?? '', files: abs })
    .then(lines => {
      const now = liveSession(mod);
      if (now?.build === build) {
        try {
          for (const { file, verdict, says } of lines) {
            const rel = relative(sessionDir(mod, build), file);
            // He may have moved it to another step while the checker looked.
            const holder = now.steps.find(x => x.evidence.some(e => e.file && e.file.replace(/\\/g, '/') === rel.replace(/\\/g, '/')));
            if (holder) seen(now, holder.letter, rel, { says, verdict });
          }
          writeResults(mod, now, { name: board.name, lead: board.lead });
          saveSession(mod, now);
        } catch (err) {
          logError('shot-checker lines', err);
        }
      }
      const said = lines.map(l => `- ${basename(l.file)}: ${SEEN[l.verdict]}. ${l.says}`).join('\n');
      talk(board.project, `${intro}
The shot-checker looked at ${many ? 'them' : 'it'} for you (kept beside ${many ? 'each' : 'it'} in RESULTS.md):
${said}
Don't open ${many ? 'them' : 'it'} yourself. Tell the owner in one line what ${many ? 'each shows' : 'it shows'}, so he knows it was checked, then give ${letter} its result if ${many ? 'they prove' : 'it proves'} it. CAN'T TELL is not a PASS: ask him for another shot. ${after}`, { once: true });
    })
    .catch(err => {
      logError('shot-checker', err);
      talk(board.project, `${intro}
The app couldn't run the shot-checker on ${many ? 'them' : 'it'}. ${CHECK_SHOT(letter, many)} ${after}`, { once: true });
    });
}

// A screenshot pasted in Talk, a phone photo, or any file, for the step he's on.
// Kept with the test records, noted on the board, and passed to the lead to judge.
function testEvidence({ project, letter, name, data }) {
  const board = loadAll().find(b => b.project === project);
  if (!board) return [404, { error: `no board for ${project}` }];
  const mod = modFolder(board);
  const session = liveSession(mod);
  if (!session) return [409, { error: 'no test session is running' }];
  const m = String(data ?? '').match(/^data:([\w/+.-]+)?;base64,(.+)$/);
  if (!m) return [400, { error: 'expected a data: URL' }];
  const step = String(letter ?? current(session)?.letter ?? '').toUpperCase();
  const ext = IMAGE[m[1]] ?? (extname(String(name ?? '')) || '.bin');
  let file;
  try {
    file = keepBytes(mod, session, step, Buffer.from(m[2], 'base64'), ext);
    addEvidence(session, step, { kind: IMAGE[m[1]] ? 'screenshot' : 'file', file, by: 'Owner' });
  } catch (err) {
    return [400, { error: err.message }];
  }
  writeResults(mod, session, { name: board.name, lead: board.lead });
  saveSession(mod, session);
  const rel = relative(mod, join(sessionDir(mod, session.build), file)).replace(/\\/g, '/');
  appendEntry(board.path, { author: 'Owner', kind: 'note', fields: { thread: session.thread, test: session.build, step, proof: `Step ${step} | ${rel}` }, body: `Evidence for step ${step}.` });
  if (IMAGE[m[1]]) checkAndTell({ board, mod, build: session.build, letter: step, files: [file], intro: `The owner attached a screenshot for step ${step}: ${join(mod, rel)}.` });
  else talk(board.project, `The owner attached a file for step ${step}: ${join(mod, rel)}. Look at it, tell the owner in one line what it holds, so he knows you looked, then give ${step} its result. If it shows another step, file it there with altiora test evidence <letter> --file <its path>, which takes it off ${step}.`, { once: true });
  return [200, { ok: true, file: rel }];
}

// Win+PrtScn saves to Pictures\Screenshots. While one guided test runs, every
// picture that lands there goes to the step he's on, so he never has to paste.
// His lines from the game's chat (/r, /to, through the Altiora Link mod), read from kiln.log. Lines from before the
// app started were for an app that wasn't there to take them, so reading starts at the log's end.
const KILN_LOG = kilnLogPath();
let chatFrom = existsSync(KILN_LOG) ? statSync(KILN_LOG).size : 0;

// Console files the app sent ("altiora names"), cleared once Kiln answers. A world that never loads leaves one queued
// for the next.
const namesSent = new Set();

function gameChat() {
  const { lines, next, ready } = readChat(KILN_LOG, chatFrom);
  chatFrom = next;
  if (ready) sendNames();
  const folder = folderFor('console');
  for (const name of namesSent) {
    // Kiln can drop a queued file without an answer when the game closes.
    const gone = !existsSync(join(folder, `${name}.cmd`)) && !existsSync(join(folder, `${name}.result.json`));
    if (gone || waitKiln(name, folder, { seconds: 0, log: KILN_LOG })) namesSent.delete(name);
  }
  const real = agentNames();
  for (const { to, text } of lines) {
    const who = real.get(to.toLowerCase()) ?? to;
    const found = Boolean(target(who));
    const sent = talk(found ? who : null, chatMessage(text, { asked: to, found }));
    lastTalk.set(sent.who, Date.now());
  }
}

// By command word (lower case): the agent's own name.
function agentNames() {
  const byWord = new Map();
  for (const name of [...staff().map(s => s.who), ...loadAll().map(b => b.lead)]) {
    const [word] = commandNames([name]);
    if (word) byWord.set(word.toLowerCase(), name);
  }
  return byWord;
}

function sendNames() {
  const words = commandNames([...agentNames().values()]);
  if (!words.length || !existsSync(folderFor('console'))) return;
  try {
    namesSent.add(sendKiln([`altiora names ${words.join(' ')}`], { log: KILN_LOG }).name);
  } catch (err) {
    logError('game chat names', err);
  }
}

const SHOTS = process.env.ALTIORA_SHOTS ?? join(homedir(), 'Pictures', 'Screenshots');

// What had the screen when each new picture was first seen, by path: { app, done }.
const shotApps = new Map();

function takeShots(now = Date.now()) {
  if (!existsSync(SHOTS)) return;
  const live = loadAll().map(board => ({ board, mod: modFolder(board) }))
    .map(x => ({ ...x, session: liveSession(x.mod) }))
    .filter(x => x.session?.status === 'running');
  // With two tests running there's no telling whose picture it is.
  if (live.length !== 1) return;
  const [{ board, mod, session }] = live;
  // Only what he takes from now on: older ones may be from any step or game.
  if (!session.shotsSince) {
    saveSession(mod, { ...session, shotsSince: new Date(now).toISOString() });
    return;
  }
  const since = Date.parse(session.shotsSince);
  const fresh = readdirSync(SHOTS).filter(f => IMAGE_EXTS.includes(extname(f).toLowerCase()))
    // Whole milliseconds: shotsSince is kept to the millisecond, and a file's
    // fractional mtime always beat it, so the last shot went out every 2 s for good.
    .map(f => ({ path: join(SHOTS, f), at: Math.floor(statSync(join(SHOTS, f)).mtimeMs) }))
    .filter(f => f.at > since)
    .sort((a, b) => a.at - b.at);
  // Ask Windows what had the screen as soon as a picture shows up (lib/foreground.js).
  const unasked = fresh.filter(f => !shotApps.has(f.path));
  if (unasked.length) {
    const asked = { app: null, done: false };
    for (const f of unasked) shotApps.set(f.path, asked);
    foregroundApp().then(app => Object.assign(asked, { app, done: true }));
  }
  // He takes them in bursts: wait until the last one is 3 s old, then send them together.
  if (!fresh.length || now - fresh.at(-1).at < 3000) return;
  if (fresh.some(f => !shotApps.get(f.path)?.done)) return;
  const step = current(session);
  if (!step) return;
  const games = settings().gameApps ?? ['enshrouded'];
  const game = fresh.filter(f => isGame(shotApps.get(f.path).app, games));
  const left = fresh.filter(f => !game.includes(f));
  if (left.length) console.log(`Left ${left.length} screenshot${left.length === 1 ? '' : 's'} out of the test, not of the game: ${[...new Set(left.map(f => shotApps.get(f.path).app))].join(', ')}.`);
  for (const f of fresh) shotApps.delete(f.path);
  session.shotsSince = new Date(fresh.at(-1).at).toISOString();
  if (!game.length) {
    saveSession(mod, session);
    return;
  }
  const kept = game.map(f => keepFile(mod, session, step.letter, f.path));
  for (const file of kept) addEvidence(session, step.letter, { kind: 'screenshot', file, by: 'Owner' });
  writeResults(mod, session, { name: board.name, lead: board.lead });
  saveSession(mod, session);
  const rels = kept.map(file => relative(mod, join(sessionDir(mod, session.build), file)).replace(/\\/g, '/'));
  const one = rels.length === 1;
  appendEntry(board.path, { author: 'Owner', kind: 'note', fields: { thread: session.thread, test: session.build, step: step.letter, proof: rels.map(r => `Step ${step.letter} | ${r}`) }, body: `Evidence for step ${step.letter}: ${one ? 'a screenshot' : `${rels.length} screenshots`} from his screenshots folder.` });
  checkAndTell({ board, mod, build: session.build, letter: step.letter, files: kept, intro: `The owner took ${one ? 'a screenshot' : `${rels.length} screenshots`} for step ${step.letter}:
${rels.map(r => join(mod, r)).join('\n')}` });
}

// His explicit "override proof" click. Logged on the board; the release gate still
// wants real evidence for the step.
function testOverride({ project, letter, why }) {
  const board = loadAll().find(b => b.project === project);
  if (!board) return [404, { error: `no board for ${project}` }];
  const mod = modFolder(board);
  const session = liveSession(mod);
  if (!session) return [409, { error: 'no test session is running' }];
  let s;
  try {
    s = override(session, letter, String(why ?? '').trim());
  } catch (err) {
    return [400, { error: err.message }];
  }
  writeResults(mod, session, { name: board.name, lead: board.lead });
  saveSession(mod, session);
  appendEntry(board.path, { author: 'Owner', kind: 'note', fields: { thread: session.thread, test: session.build, step: s.letter, override: 'proof' }, body: `The owner overrode the proof for step ${s.letter}${s.override.why !== 'no reason given' ? `: ${s.override.why}` : ''}. It can pass without evidence now, but it blocks a release until it has real evidence.` });
  talk(board.project, `The owner overrode the proof for step ${s.letter}. You may give it its result without evidence; it still blocks a release until it has some.`, { once: true });
  return [200, { ok: true }];
}

// { re: { project, id } } when he asks about a mail from its "Ask in Talk"
// button: the question is logged under the mail, so the mail shows it was
// talked about and links back to the chat.
function sendTalk({ who, text, re = null, shared = [] }) {
  const typed = String(text ?? '').trim();
  const items = Array.isArray(shared) ? shared.filter(i => typeof i?.path === 'string' && isAbsolute(i.path)) : [];
  const gone = items.find(i => !existsSync(i.path));
  if (gone) return [404, { error: `${gone.path} isn't there any more` }];
  if (!typed && !items.length) return [400, { error: 'nothing to send' }];
  const board = re && mailBoards().find(b => b.project === re.project);
  const about = board && mail(board, board.name).find(x => x.id === re.id);
  if (re && !about) return [404, { error: `no mail ${re.id} on ${re.project}` }];
  const body = [typed, sharedLines(items.map(i => ({ path: i.path, kind: statSync(i.path).isDirectory() ? 'folder' : 'file' })))].filter(Boolean).join('\n\n');
  const to = talk(who, body);
  if (about) appendEntry(board.path, { author: 'Owner', kind: 'message', fields: { from: 'Owner', to: to.who, re: about.id, about: about.question, ...(about.thread ? { thread: about.thread } : {}) }, body });
  lastTalk.set(to.who, Date.now());
  sessionsCache.at = 0;
  return [200, { ok: true, to: to.who }];
}

// A slash command typed in Talk. Answered in the pane; the agent gets nothing
// unless the command itself sends it something.
function talkCommand({ who, text }) {
  if (!target(who)) return [404, { error: 'no one by that name' }];
  return runCommand(text, who, { state, logError }).then(r => {
    sessionsCache.at = 0;
    return [200, r];
  });
}

// One file of something he dropped or uploaded in Talk, copied into that
// session's folder. A dropped folder comes as one call per file, all with the
// same stamp.
function shareFile({ who, stamp, name, data }) {
  const to = target(who);
  if (!to) return [404, { error: 'no one by that name' }];
  const m = String(data ?? '').match(/^data:[^;,]*(?:;[^;,]*)*;base64,(.*)$/s);
  if (!m) return [400, { error: 'expected a data: URL' }];
  try {
    return [200, { ok: true, path: saveShared(to.folder, stamp, name, Buffer.from(m[1], 'base64')) }];
  } catch (err) {
    return [400, { error: err.message }];
  }
}

// His Stop button, for a turn that runs long while he waits.
function stopTurn({ who }) {
  const to = target(who);
  const line = to && lineFor(to.folder);
  if (!line?.working) return [409, { error: `${to?.who ?? who} isn't on a turn the app can stop` }];
  interrupt(line);
  return [200, { ok: true }];
}

function newStanding({ scope, question, answer }) {
  if (![scope, question, answer].every(x => String(x ?? '').trim())) return [400, { error: 'scope, question and answer are needed' }];
  return [200, { ok: true, standing: addStanding({ scope: scope.trim(), question: question.trim(), answer: answer.trim() }) }];
}

// A proof link points at a file inside the mod's folder. Only text, only inside it.
function proofFile(project, path) {
  const board = mailBoards().find(b => b.project === project);
  if (!board || !path) return null;
  const mod = dirname(dirname(board.path));
  const full = resolve(mod, path);
  const rel = relative(mod, full);
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  if (!READABLE.has(extname(full).toLowerCase()) || !existsSync(full)) return null;
  if (statSync(full).size > 512 * 1024) return null;
  return readFileSync(full, 'utf8');
}

// Live updates: the page holds one event stream; a board's mtime changing tells it to refetch.
const listeners = new Set();
let lastSeen = '';
setInterval(() => {
  try {
    pushChanges();
  } catch (err) {
    logError('live updates', err);
  }
}, 1500);

function pushChanges() {
  const notes = [join(home(), '.altiora', 'notes.md'), ...boardPaths().map(p => join(dirname(p), 'notes.md'))].filter(existsSync);
  // session.json lands a few seconds after a first start's row shows up in the listing.
  const saved = [...staff().map(s => s.folder), ...boardPaths().map(p => dirname(dirname(p)))].map(sessionFile).filter(existsSync);
  const seen = [...boardPaths(), ...staff().map(staffBoardPath), ...notes, ...saved].filter(existsSync).map(p => `${p}:${statSync(p).mtimeMs}`).join('|') +
    sessions().list.map(x => `${x.id}:${x.state}:${x.status}:${x.pid ?? ''}`).join('|') +
    videos().list.map(v => `${v.name}:${v.status}:${v.at}:${v.missing.length}`).join('|');
  if (seen === lastSeen) return;
  lastSeen = seen;
  for (const res of listeners) res.write('data: changed\n\n');
}

// One bad request, or one file read halfway through someone else's write, must
// never take the app down: the app is also the clock, the PR watcher and the
// wake queue.
const server = createServer((req, res) => {
  try {
    route(req, res);
  } catch (err) {
    logError(`${req.method} ${req.url}`, err);
    if (!res.headersSent) send(res, 500, { error: err.message });
  }
});

function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'GET' && url.pathname === '/api/state') return send(res, 200, state());
  if (req.method === 'GET' && url.pathname === '/api/video') return sendVideo(req, res, url.searchParams.get('name'), url.searchParams.get('kind'));
  if (req.method === 'GET' && url.pathname === '/api/file') {
    const text = proofFile(url.searchParams.get('project'), url.searchParams.get('path'));
    return text === null ? send(res, 404, { error: 'not a readable file in that mod' }) : send(res, 200, { text });
  }
  if (req.method === 'GET' && url.pathname === '/api/library/file') {
    const text = libraryFile(url.searchParams.get('path'));
    return text === null ? send(res, 404, { error: 'not a text file in the library' }) : send(res, 200, { text });
  }
  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('data: hello\n\n');
    listeners.add(res);
    req.on('close', () => listeners.delete(res));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/commands') return send(res, 200, COMMANDS);
  if (req.method === 'GET' && url.pathname === '/api/talk') {
    const to = target(url.searchParams.get('who'));
    if (!to) return send(res, 404, { error: 'no one by that name' });
    const saved = savedSession(to.folder);
    const line = lineFor(to.folder);
    const from = url.searchParams.has('from') ? Number(url.searchParams.get('from')) || 0 : null;
    return send(res, 200, { ...to, ...conversation(saved?.sessionId, 40, from), sessions: sessionChain(saved).length, streaming: line?.partial ?? '', turn: line?.working ? new Date(line.since).toISOString() : null, delivery: delivery(to.who) });
  }
  // Scroll-back: older turns of this session, then of the sessions before it.
  // Only for reading: none of it goes back to the session.
  if (req.method === 'GET' && url.pathname === '/api/talk/earlier') {
    const to = target(url.searchParams.get('who'));
    if (!to) return send(res, 404, { error: 'no one by that name' });
    const page = earlier(savedSession(to.folder), url.searchParams.get('session'), url.searchParams.get('end'));
    return page ? send(res, 200, page) : send(res, 404, { error: 'no such session' });
  }
  if (req.method === 'GET' && url.pathname === '/api/browse') {
    const path = url.searchParams.get('path');
    if (!path) return send(res, 200, { places: places([...roots(), home()]) });
    const found = list(path);
    return found ? send(res, 200, found) : send(res, 404, { error: `no folder at ${path}` });
  }
  if (req.method === 'GET' && url.pathname === '/api/shared') {
    const to = target(url.searchParams.get('who'));
    const found = to && sharedImage(to.folder, url.searchParams.get('path'));
    if (!found) return send(res, 404, { error: 'no such picture' });
    res.writeHead(200, { 'Content-Type': found.type });
    return res.end(found.bytes);
  }
  if (req.method === 'GET' && url.pathname === '/api/evidence') {
    const found = evidenceFile(url.searchParams.get('project'), url.searchParams.get('build'), url.searchParams.get('file'));
    if (!found) return send(res, 404, { error: 'no such evidence' });
    res.writeHead(200, { 'Content-Type': found.type });
    return res.end(readFileSync(found.path));
  }
  const posts = { '/api/reply': reply, '/api/mail/dismiss': dismiss, '/api/talk': sendTalk, '/api/talk/stop': stopTurn, '/api/talk/command': talkCommand, '/api/share': shareFile, '/api/standing': newStanding, '/api/test/evidence': testEvidence, '/api/test/override': testOverride, '/api/produce': produce, '/api/library': addToLibrary, '/api/spell': spellCheck, '/api/spell/suggest': spellSuggest, '/api/spell/add': spellAdd };
  if (req.method === 'POST' && posts[url.pathname]) {
    // Same-origin JSON only, so another page in the browser can't act for the owner.
    if (req.headers['content-type'] !== 'application/json' || (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)) {
      return send(res, 403, { error: 'refused' });
    }
    // A cut is the owner's to start: the page always sends Origin, a lead's curl doesn't.
    if (url.pathname === '/api/produce' && !req.headers.origin) return send(res, 403, { error: 'only the owner starts a cut, from the app' });
    // context is his: the page always sends Origin, a session's curl doesn't.
    if (url.pathname === '/api/library' && !req.headers.origin) return send(res, 403, { error: 'only the owner adds to the library, from the app' });
    // Restarts, models and caps are his: a session's curl sends no Origin.
    if (url.pathname === '/api/mail/dismiss' && !req.headers.origin) return send(res, 403, { error: 'only the owner dismisses mail, from the app' });
    if (url.pathname === '/api/talk/command' && !req.headers.origin) return send(res, 403, { error: 'only the owner runs Talk commands, from the app' });
    let raw = '';
    // A phone photo is a few MB; anything past 25 MB is refused.
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 25e6) req.destroy();
    });
    req.on('end', () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return send(res, 400, { error: 'body is not JSON' });
      }
      // The spell checker's handlers are async (its dictionary loads once).
      Promise.resolve().then(() => posts[url.pathname](body)).then(r => send(res, ...r), err => {
        logError(`POST ${url.pathname}`, err);
        send(res, 500, { error: err.message });
      });
    });
    return;
  }

  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const full = join(PUBLIC, file);
  if (relative(PUBLIC, full).startsWith('..') || !existsSync(full) || !TYPES[extname(full)]) return send(res, 404, { error: 'not found' });
  res.writeHead(200, { 'Content-Type': `${TYPES[extname(full)]}; charset=utf-8` });
  res.end(readFileSync(full));
}

// Undo or Keep on the hourly library mail. Nobody is woken: the app does it.
function answerLibrary(board, raw, fields) {
  let body = '';
  if (fields.action === 'library-undo') {
    try {
      const done = undoLibrary(raw.fields.library);
      body = done ? `Put back: ${done.files.map(f => f.path).join(', ')} (snapshot ${done.sha.slice(0, 7)}).` : 'Nothing to put back: the files already match.';
    } catch (err) {
      return [500, { error: `Couldn't undo it: ${err.message}` }];
    }
  }
  const entry = appendEntry(board.path, { author: 'Owner', kind: 'reply', fields, ...(body ? { body } : {}) });
  return [200, { ok: true, entry: entry.id }];
}

// Every hour (and once at start): lib/library.js checkLibrary.
const LIBRARY_EVERY_MS = 60 * 60 * 1000;
// The spell checker for the typing boxes (lib/spell.js). The team's and the
// mods' names count as words.
async function spellCheck({ words }) {
  if (!Array.isArray(words)) return [400, { error: 'expected words' }];
  try {
    knowNames([...staff().map(s => s.who), ...loadAll().flatMap(b => [b.lead, b.name, b.project])]);
  } catch {
    // A board that won't read leaves its names unknown, nothing more.
  }
  const wrong = await wrongWords(words.slice(0, 2000));
  // The sure fixes, for the page to make as he types (lib/spell.js autoFix).
  const fixes = {};
  for (const w of wrong.slice(0, 200)) {
    const fix = await autoFix(w);
    if (fix) fixes[w] = fix;
  }
  return [200, { wrong, fixes }];
}

async function spellSuggest({ word }) {
  return [200, { suggestions: await suggest(word) }];
}

async function spellAdd({ word }) {
  try {
    return [200, { added: await addWord(word) }];
  } catch (err) {
    return [400, { error: err.message }];
  }
}

// His drop on a context folder in the Library tab.
function addToLibrary({ folder, name, data }) {
  const m = String(data ?? '').match(/^data:[^;,]*(?:;[^;,]*)*;base64,(.*)$/s);
  if (!m) return [400, { error: 'expected a data: URL' }];
  try {
    return [200, { ok: true, path: addContext(folder, name, Buffer.from(m[1], 'base64')) }];
  } catch (err) {
    return [400, { error: err.message }];
  }
}

function produce(body) {
  const why = startCut(body.name, body.quality);
  return why ? [409, { error: why }] : [200, { ok: true }];
}

// A draft or final, with Range so the page's player can seek.
function sendVideo(req, res, name, kind) {
  const file = validName(name) && ['draft', 'final'].includes(kind) ? readState(name)[kind] : '';
  if (!file || !existsSync(file)) return send(res, 404, { error: 'no such video' });
  const size = statSync(file).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (!range) {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    return createReadStream(file).pipe(res);
  }
  const from = range[1] ? Number(range[1]) : size - Number(range[2]);
  const to = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (from > to || from < 0) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}` });
    return res.end();
  }
  res.writeHead(206, { 'Content-Type': 'video/mp4', 'Content-Length': to - from + 1, 'Content-Range': `bytes ${from}-${to}/${size}`, 'Accept-Ranges': 'bytes' });
  createReadStream(file, { start: from, end: to }).pipe(res);
}

// Only images, only inside that session's evidence folder.
function evidenceFile(project, build, file) {
  const board = loadAll().find(b => b.project === project);
  if (!board || !build || !file) return null;
  const dir = join(sessionDir(modFolder(board), build), 'evidence');
  const path = resolve(dir, String(file).replace(/^evidence[\\/]/, ''));
  const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }[extname(path).toLowerCase()];
  if (!type || relative(dir, path).startsWith('..') || !existsSync(path)) return null;
  return { path, type };
}

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

// A last resort: log it and keep the clock running.
process.on('uncaughtException', err => logError('uncaught', err));
process.on('unhandledRejection', err => logError('unhandled', err));
// Ending a live line's input tells its lead to stop once this turn is done.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  closeAll();
  process.exit(0);
});

// One app at a time. Two would poll the same PR and send every wake twice.
const STARTED = new Date().toISOString();
const STARTED_ON = checkout().commit;
const last = readHeartbeat();
if (last && last.pid !== process.pid && clockOn(new Date(), last)) {
  console.error(`Altiora is already running (process ${last.pid}, last heartbeat ${last.at}). Not starting a second one.`);
  process.exit(1);
}

server.on('error', err => {
  console.error(/** @type {NodeJS.ErrnoException} */ (err).code === 'EADDRINUSE' ? `Port ${port} is taken: another program, or another copy of Altiora, is using it.` : err.message);
  process.exit(1);
});
server.listen(port, host, () => {
  console.log(`Altiora on http://localhost:${port}`);
  beat(STARTED, STARTED_ON);
  if (last && Date.now() - new Date(last.at).getTime() > GAP_MS) afterGap(last.at);
  // ALTIORA_POLL=0 turns the PR watcher off (the offline tests drive it by hand);
  // the heartbeat and the wake queue still run.
  const every = Number(process.env.ALTIORA_POLL ?? 30000);
  const onTick = () => beat(STARTED, STARTED_ON);
  setInterval(() => {
    try {
      takeShots();
    } catch (err) {
      logError('screenshots', err);
    }
  }, 2000).unref();
  // Game chat only in the live app: a preview or a test copy runs with the PR watcher off, and must neither take his
  // lines nor drop files into the real game's console folder.
  if (every > 0) {
    // A world may already be running with the mod in it.
    if (readChat(KILN_LOG, 0).ready) sendNames();
    setInterval(() => {
      try {
        gameChat();
      } catch (err) {
        logError('game chat', err);
      }
    }, 1000).unref();
  }
  if (every > 0) {
    // Once at start too, for what changed while the app was off.
    try {
      checkLibrary();
    } catch (err) {
      logError('library', err);
    }
    setInterval(() => {
      try {
        checkLibrary();
      } catch (err) {
        logError('library', err);
      }
    }, LIBRARY_EVERY_MS).unref();
  }
  if (every > 0) startPolling(every, onTick);
  else startPolling(BEAT_MS, onTick, { prs: false });
});
