#!/usr/bin/env node
// altiora: the board and mailbox from a terminal. Leads write with it; the
// Manager reads with it.
//
//   altiora board new --name "Living Larder" --project living-larder --lead Hazel [--repo owner/name]
//   altiora board add <kind> [--key value ...] [--body "text"]
//   altiora board show
//   altiora waiting
//   altiora mail <project> <id>
//   altiora check
//   altiora project new --folder <path> --name "Name" --lead <Lead> [--repo owner/name]
//   altiora standing                     standing answers for this mod
//   altiora standing used <id> [--thread name] [--question "what it answered"]
//   altiora never                        the never-list
//   altiora notes                        where this session's notes are and whether they're behind
//   altiora wake <lead, mod or manager> --message "text"
//   altiora team                         who is working, idle, waiting or asleep
//   altiora setup                        gets the Manager's home and every existing mod ready for stage 2
//   altiora doctor                       checks the wiring: the app's clock, claude, gh, dotnet, each folder, the wake queue
//   altiora spec new --thread <name> --title "Living Larder 1.3.0 Foods"
//   altiora spec ask --thread <name> --question "..." --suggested "..." [--option "..."] [--why "..."] [--kiln-limit yes] [--standing S3] [--over-cap "<why>"] [--from-plan Q3]
//   altiora spec answer --thread <name> --answer "..." [--by the owner]
//   altiora spec picks --thread <name>   the owner said "use your picks for the rest"
//   altiora spec run --thread <name>     runs the offline tests once and keeps the result
//   altiora spec status --thread <name>  the five checks a build waits on
//   altiora spec ready --thread <name>   sends "Approve this spec?" once the first four checks pass
//   altiora build start --thread <name>  refused unless the spec is approved, locked and its tests failed;
//                                        commits the spec and tests to main, then cuts build/<name>
//   altiora build status                 the job: checks, tries, time against the limit
//   altiora build pr --url <pr url>      the watcher follows this PR from now on
//   altiora build check build|lint        runs dotnet build -warnaserror / dotnet format --verify-no-changes
//   altiora build check review pass|fail --detail "..."   after the Reviewer answers
//   altiora build test                   reruns the offline tests; all must pass
//   altiora build try --problem <id>     who takes the next try: Fixer (2), Builder on Fable (1), then the owner
//   altiora build merge                  squash-merges the PR once all four checks passed on its current commit
//   altiora build finish                 on main at the merge: reruns build, lint, tests, packs the zip itself;
//                                        "Ready for your in-game test", or "Finished, not verified" with no zip
//   altiora test start --build <label> [--thread <name>] [--sheet <file>] [--log-file <path>]   steps from the sheet or the spec, plus carried FAILs;
//                                        refused until kiln.log shows the mod (.csproj KilnModId) at that version loaded since the game started
//   altiora test now                     the step the owner is on
//   altiora test evidence <letter> --log "line" [--log-file <path>] | --file <path>
//                                        a log line is kept only if Altiora finds it in kiln.log, written since the step opened
//   altiora test seen <letter> --file <path> --verdict matches|differs|unclear --says "..."
//                                        the shot-checker's line on one of his pictures, kept beside it in RESULTS.md
//   altiora test verify [--build <label>]   re-checks RESULTS.md: file hashes and each kept log line
//   altiora test step <letter> pass|fail [--note "..."] [--critical yes]
//   altiora test resume                  after a critical fix is loaded
//   altiora test end [--fix-build yes]   results on the board and the results mail
//   altiora lesson --correction "..." --check analyzer|test|guard|refusal --where <file> --proof "label | file"
//   altiora lesson --correction "..." --written "the rule" --why-no-check "..."   only when no check fits
//   altiora outbox send <draft file> --why "..." [--thread <name>] [--urgency high|normal|low]
//                                        one "Send to <repo>?" mail for a GitHub issue or PR drafted in .altiora\outbox;
//                                        it goes out only when the owner presses Approve and send in the app
//   altiora outbox allowed               the repos the Publisher may post to
//   altiora produce list                 the Publisher's videos in <_video>\inbox and where each stands
//   altiora produce draft|final <video>  cuts one and waits for it; only from the Publisher's home,
//                                        only on the owner's word; the final only from a watched draft
//   altiora kiln <command> [--then "<command>"] [--wait <seconds>] [--log-lines <n>]
//                                        runs it in the game through Kiln's console folder (as the host,
//                                        console rights) and prints Kiln's answer and the new kiln.log lines
//   altiora kiln control <command>       the same through Kiln's loader folder (mods, load, unload, reload, test)
//   altiora kiln result <name> [--wait <seconds>]   picks up the answer to a command that timed out
//   altiora kiln pending                 commands still waiting for the game to run them
//   altiora need <tool> --why "..."      this stage lacks a tool and no helper has it: a mail to the owner,
//                                        and the piece of work stops until he answers
//   altiora chat "<text>"                shows your line in the owner's game chat, signed with your name
//                                        (needs the Altiora Link mod); he answers with /r <text>
//
// "board" commands work on the board of the folder you're in (or the nearest one
// above it). Kinds and their fields are in the board skill.

import { join, resolve, relative, basename, dirname } from 'node:path';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appendEntry, createBoard } from '../lib/write.js';
import { loadAll, mailBoards, loadBoard, boardFor, home, managerName, staffBoardPath, findProject, modFolder, roots, settings, localSettingsPath, staff, findStaff, publisher, researcher } from '../lib/projects.js';
import { nameProblems, ryrinsRepos } from '../lib/naming.js';
import { threads, scope, mail, waiting, waited } from '../lib/views.js';
import { KINDS, PROGRESS, ACCEPTANCE, URGENCY } from '../lib/board.js';
import { createNotes, notesState } from '../lib/notes.js';
import { loadRules, saveRules, rulesPath, standingFor } from '../lib/rules.js';
import { roleFor } from '../lib/roles.js';
import { libraryRoot, setupLibrary } from '../lib/library.js';
import { videos, readState, start as startCut } from '../lib/produce.js';
import { wake as wakeSession, listSessions, sessionState, markFresh, modelFor, savedSession } from '../lib/sessions.js';
import { stageProblems, stageFor, loadStages } from '../lib/stages.js';
import { newSpec, ask, answer, usePicks, gate, approvalOn, runPath, specDir, readSpec, pendingQuestion, readRun, questionsPath, planIds, QUESTION_CAP } from '../lib/spec.js';
import { readJob, saveJob, newJob, recordCheck, checksFor, nextTry, minutesRun, overLimit, stats, staging, CHECKS, FIXER_TRIES } from '../lib/build.js';
import { parsePr, readPr, mergePr, markSeen } from '../lib/prwatch.js';
import { git, isRepo, head, branch, hasOrigin, changed } from '../lib/git.js';
import { ACTION_FIELDS } from '../lib/answers.js';
import { readDraft, hashOf, allowList, ghLogin, repoName, outboxDir, mayPost, isNexus, isPaste } from '../lib/publish.js';
import { enqueue, pending, done as doneWakes } from '../lib/queue.js';
import { clockOn, readHeartbeat, checkout } from '../lib/clock.js';
import { weeklySetting, readWeekly } from '../lib/weekly.js';
import { usage, USAGE_FRESH_MS } from '../lib/build.js';
import { parseSteps, newSession, liveSession, lastSession, readSession, saveSession, record, current, step, counts, addEvidence, keepFile, seen, resume as resumeSession, end as endSession, evidenceText, sessionDir, withoutCommand, COMMAND_RULE } from '../lib/guided.js';
import { send as sendKiln, wait as waitKiln, describe as describeKiln, folderFor, pendingNames } from '../lib/kiln.js';
import { checkedLogLine, kilnLogPath, writeResults, verify, resultsPath, modId, installCheck, checkInstall } from '../lib/proof.js';

// Edit rules cover Write too; a Write(...) rule isn't matched by file checks.
const NOTES_RULE = 'Edit(.altiora/notes.md)';

const [command, ...rest] = process.argv.slice(2);
const { words, flags } = parseArgs(rest);

const commands = { board, waiting: showWaiting, mail: showMail, check, project, standing, never, notes, wake, team, setup, doctor, spec, build, test: guidedTest, lesson, outbox, produce, kiln, chat, need };
if (!commands[command]) fail('usage: altiora board|waiting|mail|check|project|standing|never|notes|wake|team|setup|doctor|spec|build|test|lesson|outbox|produce|kiln|chat|need (see the top of bin/altiora.js)');
commands[command]();

function board() {
  const [sub, kind] = words;
  if (sub === 'new') {
    for (const key of ['name', 'project', 'lead']) if (!flags[key]) fail(`board new needs --${key}`);
    const path = join(process.cwd(), '.altiora', 'board.md');
    createBoard(path, { name: one(flags.name), project: one(flags.project), lead: one(flags.lead), repo: one(flags.repo) });
    console.log(`Made ${path}`);
    return;
  }

  const path = boardFor(process.cwd());
  if (!path) fail('no .altiora\\board.md here or above; make one with "altiora board new"');
  const current = loadBoard(path);

  if (sub === 'show') return show(current);
  if (sub !== 'add') fail('board add|new|show');
  if (!KINDS.includes(kind)) fail(`kind must be one of: ${KINDS.join(', ')}`);

  const { body, ...fields } = flags;
  checkFields(kind, fields);
  // How a decision ended, written back under the mail it answers, so the mail
  // stays the record and the back-and-forth can live in Talk.
  if (kind === 'ended') {
    const re = one(flags.re);
    if (!re || !one(body)) fail('an ended entry needs --re <mail id> and --body "how it ended"');
    const answered = current.entries.find(e => e.kind === 'mail' && e.id === re);
    if (!answered) fail(`${current.name}'s board has no mail ${re}`);
    if (answered.fields.thread && !flags.thread) Object.assign(fields, { thread: answered.fields.thread });
  }
  const entry = appendEntry(path, { author: current.lead, kind, fields, body: one(body) ?? '' });
  console.log(`${entry.id} added to ${current.name}'s board`);
}

function checkFields(kind, fields) {
  const state = one(fields.state);
  if (['thread', 'progress', 'accept'].includes(kind) && !fields.thread) fail(`a ${kind} entry needs --thread`);
  if (kind === 'lead' && !fields.name) fail('a lead entry needs --name');
  if (kind === 'thread' && !fields.title) fail('a thread entry needs --title');
  if (kind === 'progress' && !PROGRESS.includes(state)) fail(`--state must be one of: ${PROGRESS.join(', ')}`);
  if (kind === 'accept' && !ACCEPTANCE.includes(state)) fail(`--state must be one of: ${ACCEPTANCE.join(', ')}`);
  // Only the owner answers mail, and only in the app: its buttons carry the action.
  // A lead's reply entry withdraws its own mail and never counts as his answer.
  if (kind === 'reply') {
    if (!fields.re || !fields.withdrawn) fail('a lead\'s reply only withdraws a mail: --re <mail id> --withdrawn "why". When the owner answers in conversation, log it as `message --from the owner --about "..."`; if the mail has buttons, tell him to press one in the app.');
    if (fields.answer || fields.action) fail('a withdrawal carries no --answer or --action; only the owner answers mail');
  }
  if (kind === 'comment') fail('comments on mail are the owner\'s, written by the app');
  if (kind === 'outcome') fail('outcome entries are written by the Publisher after the owner approves a send. To send a GitHub issue or PR, draft it in .altiora\\outbox and run `altiora outbox send`.');
  if (kind === 'mail') {
    const owned = ACTION_FIELDS.filter(f => fields[f] !== undefined);
    if (owned.length) fail(`--${owned.join(', --')} can only be set by the Altiora command that owns it (spec ready, build finish, test end, the watcher), not on a hand-written mail`);
  }
  if (kind === 'scope' && !fields.owner) fail('a scope entry needs --owner (and --covers, once per thing owned)');
  if (kind === 'message' && !fields.to && !fields.from) fail('a message entry needs --to or --from (who it went to or came from), and --about');
  if (kind === 'mail') {
    for (const key of ['question', 'proposed', 'why-now', 'why-you']) if (!fields[key]) fail(`a mail needs --${key}`);
    if (fields.urgency && !URGENCY.includes(one(fields.urgency))) fail(`--urgency must be one of: ${URGENCY.join(', ')}`);
  }
}

function show(b) {
  console.log(`${b.name} (lead: ${b.lead}), ${b.entries.length} entries`);
  console.log('\nThreads');
  for (const t of threads(b)) {
    console.log(`  ${t.name.padEnd(22)} ${t.progress.padEnd(9)} ${t.acceptance.padEnd(10)} last ${t.last.id} ${t.last.time}  ${t.title}`);
  }
  const owners = scope(b);
  if (owners.length) {
    console.log('\nScope');
    for (const s of owners) console.log(`  ${s.owner}: ${s.covers.join(', ')}`);
  }
  const open = waiting(mail(b, b.name));
  if (open.length) console.log(`\n${open.length} mail waiting on the owner`);
}

function showWaiting() {
  const open = waiting(mailBoards().flatMap(b => mail(b, b.name)));
  if (open.length === 0) {
    console.log('Nothing is waiting on you.');
    return;
  }
  console.log(`${open.length} waiting on you, most urgent first:`);
  for (const m of open) {
    console.log(`\n${m.urgency === 'high' ? 'HIGH  ' : ''}${m.question}`);
    console.log(`  from ${m.from}, ${m.project}, waiting ${waited(m.sent)} (${m.id})`);
    if (m.proposed) console.log(`  proposed: ${m.proposed}`);
  }
}

function showMail() {
  const [project, id] = words;
  const b = mailBoards().find(x => x.project === project || x.name.toLowerCase() === String(project).toLowerCase());
  if (!b) fail(`no board for "${project}"`);
  const m = mail(b, b.name).find(x => x.id === id);
  if (!m) fail(`${b.name} has no mail ${id}`);
  const rows = [
    ['From', `${m.from}, ${m.project}`],
    ['Sent', `${m.sent} (waiting ${waited(m.sent)})`],
    ['Urgency', m.urgency],
    ['Question', m.question],
    ['Proposed', m.proposed],
    ['Why now', m.whyNow],
    ['Why you', m.whyYou],
    ...m.proof.map(p => ['Proof', p.link ? `${p.label} (${p.link})` : p.label]),
    ['Answered', m.reply ? `${m.reply.fields.answer ?? ''} (${m.reply.author}, ${m.reply.time})` : 'not yet'],
  ];
  for (const [label, text] of rows) if (text) console.log(`${label.padEnd(9)} ${text}`);
  if (m.body) console.log('\n' + m.body);
}

function check() {
  let bad = 0;
  for (const b of mailBoards()) {
    console.log(`${b.problems.length ? 'PROBLEMS' : 'ok'}  ${b.path} (${b.entries.length} entries)`);
    for (const p of b.problems) console.log(`  ${p}`);
    bad += b.problems.length;
  }
  process.exitCode = bad ? 1 : 0;
}

// The Manager starts a project: folder, board, notes and the settings a lead needs.
// Each piece is checked after it's written, and the list says what was made.
function project() {
  const [sub] = words;
  if (sub === 'adopt') return adoptProject();
  if (sub !== 'new') fail('project new|adopt --folder <path> --name "Name" --lead <Lead> [--repo owner/name]');
  for (const key of ['folder', 'name', 'lead']) if (!flags[key]) fail(`project new needs --${key}`);
  const folder = resolve(one(flags.folder));
  const name = one(flags.name);
  const lead = one(flags.lead);
  const repo = one(flags.repo);
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const board = join(folder, '.altiora', 'board.md');

  // Before the board check: on Windows "livingTest" finds LivingTest's board.
  // A failed repo lookup doesn't block the project; the list says it was skipped.
  const { repos, skipped } = ryrinsRepos();
  const problems = nameProblems({ folder, name, repo, roots: roots(), naming: loadRules().naming, repos });
  if (problems.length) refuseName(problems);
  if (existsSync(board)) fail(`${board} already exists; ${name} is already a project`);

  const made = [];
  if (skipped) made.push(['Repo check', `skipped, gh couldn't list RyrinsRealm: ${skipped}`]);
  if (!existsSync(folder)) {
    mkdirSync(folder, { recursive: true });
    made.push(['Folder', folder]);
  }
  if (!existsSync(join(folder, '.git'))) {
    const git = spawnSync('git', ['init', '-b', 'main'], { cwd: folder, encoding: 'utf8' });
    if (git.status !== 0) fail(`git init failed in ${folder}: ${git.stderr.trim()}`);
    made.push(['Git repo', `${folder} (local, branch main)`]);
  }

  giveLead({ folder, board, name, id, lead, repo, made });
  if (repo) console.log(`  Repo          ${repo} is named on the board; create it with gh if it doesn't exist yet.`);
  console.log(`\nBefore ${lead} can start, the owner trusts the folder once: cd "${folder}", run claude, accept, then /exit.`);
}

// A mod that already exists gets a lead: same board, notes and settings as
// project new, but the folder, its git repo and its name are left as they are.
// The naming rule is for new names; existing ones (Whereabouts) stay.
function adoptProject() {
  for (const key of ['folder', 'name', 'lead']) if (!flags[key]) fail(`project adopt needs --${key}`);
  const folder = resolve(one(flags.folder));
  const name = one(flags.name);
  const lead = one(flags.lead);
  const repo = one(flags.repo);
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const board = join(folder, '.altiora', 'board.md');
  if (!existsSync(folder)) fail(`${folder} doesn't exist. For a new mod use project new`);
  if (!roots().some(r => resolve(r).toLowerCase() === dirname(folder).toLowerCase())) fail(`${folder} isn't directly inside ${roots().join(' or ')}`);
  if (existsSync(board)) fail(`${board} already exists; ${name} already has a lead (${loadBoard(board).lead})`);
  if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) fail(`--repo should look like owner/name, not ${repo}`);
  const taken = [...loadAll().map(b => ({ who: b.lead, what: b.name })), ...staff()].find(t => t.who?.toLowerCase() === lead.toLowerCase());
  if (taken) fail(`${lead} is already ${taken.what}'s name; pick another for this lead`);

  const made = [];
  if (!existsSync(join(folder, '.git'))) made.push(['Git repo', `none in ${folder}; the build steps need one, so ask the owner before making it`]);
  giveLead({ folder, board, name, id, lead, repo, made, adopted: true });
  console.log(`\nNothing else in ${folder} was changed. Before ${lead} can start, the owner trusts the folder once: cd "${folder}", run claude, accept, then /exit.`);
}

function giveLead({ folder, board, name, id, lead, repo, made, adopted = false }) {
  createBoard(board, { name, project: id, lead, repo });
  appendEntry(board, { author: lead, kind: 'scope', fields: { owner: lead, covers: [folder] }, body: `${lead} is the project lead for ${name}.${adopted ? ' The mod was already built before Altiora; read its README and code before planning.' : ''}` });
  made.push(['Board', `${board}, first entry e0001 "${lead} is the project lead"`]);
  made.push(['Notes file', createNotes(folder, lead, name)]);
  made.push(['Lead settings', leadSettings(folder)]);
  const lib = setupLibrary();
  if (lib) made.push(['Library', `${join(lib, 'context', basename(folder))} for your files, ${join(lib, 'made', basename(folder))} for ${lead}'s`]);
  const check = loadBoard(board);
  if (check.problems.length || check.lead !== lead) fail(`the new board doesn't read back right: ${check.problems.join('; ')}`);
  console.log(`${name} is set up. Lead: ${lead}.`);
  for (const [what, where] of made) console.log(`  ${what.padEnd(13)} ${where}`);
}

// Worded like the board guard's refusals, so a session reads both the same way.
function refuseName(problems) {
  const ontology = JSON.parse(readFileSync(fileURLToPath(new URL('../ontology.json', import.meta.url)), 'utf8'));
  const rule = ontology.rules.find(r => r.id === 'project-naming');
  console.error(`Altiora refused this: ${problems.join('; ')}.`);
  console.error(`Rule ${rule.id}: ${rule.rule}`);
  console.error('Don\'t pick another name yourself. Tell the owner why this one doesn\'t fit and ask him for a name.');
  process.exit(1);
}

// What every session folder needs: its session id kept out of git, and a
// background session that edits the folder in place, since the board lives there.
function leadSettings(folder) {
  const ignore = join(folder, '.altiora', '.gitignore');
  mkdirSync(join(folder, '.altiora'), { recursive: true });
  // Local state that never goes in the mod's repo: the session id, the running build, the PR watcher's memory.
  const kept = existsSync(ignore) ? readFileSync(ignore, 'utf8') : '';
  const missing = ['session.json', 'session-env.json', 'stage.json', 'build.json', 'watch.json', '*.writing', '.*.tmp'].filter(f => !kept.split(/\r?\n/).includes(f));
  if (missing.length) writeFileSync(ignore, kept + (kept && !kept.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n');
  const settingsPath = join(folder, '.claude', 'settings.json');
  const local = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {};
  local.worktree = { ...local.worktree, bgIsolation: 'none' };
  // The notes gate sends a session back to update its notes; with nobody there
  // to approve the edit it would be refused. Only the notes file, nothing else.
  const allow = local.permissions?.allow ?? [];
  if (!allow.includes(NOTES_RULE)) local.permissions = { ...local.permissions, allow: [...allow, NOTES_RULE] };
  // the owner's pick (2026-12-06): sessions run in auto mode, so his own autoMode
  // rules decide what goes ahead and what asks. A mode he set here himself stays.
  local.permissions.defaultMode ??= 'auto';
  // The status line passes the 5-hour usage reading on to the job limit. One he
  // set up himself stays.
  local.statusLine ??= { type: 'command', command: `node "${fileURLToPath(new URL('../hooks/usage-line.js', import.meta.url))}"` };
  // The library is a working folder for every session, fresh or resumed. The
  // guard decides what each one may do there.
  const lib = libraryRoot();
  const dirs = local.permissions.additionalDirectories ?? [];
  if (lib && !dirs.some(d => resolve(d).toLowerCase() === lib.toLowerCase())) local.permissions.additionalDirectories = [...dirs, lib];
  mkdirSync(join(folder, '.claude'), { recursive: true });
  writeFileSync(settingsPath, JSON.stringify(local, null, 2) + '\n');
  return `${settingsPath} (edits the folder in place, not a worktree; may edit its own notes without asking)`;
}

// A staff member's own board, so their mail to the owner gets buttons like a lead's.
function staffBoardFor(role) {
  const s = staff().find(x => x.role === role);
  const path = staffBoardPath(s);
  if (!existsSync(path)) createBoard(path, { name: s.who, project: role, lead: s.who });
  return path;
}

function setup() {
  const folder = resolve(home());
  mkdirSync(join(folder, '.altiora'), { recursive: true });
  console.log(`${managerName()} (Manager), ${folder}`);
  console.log(`  Notes file    ${createNotes(folder, managerName(), 'Manager')}`);
  console.log(`  Board         ${staffBoardFor('manager')}`);
  console.log(`  Settings      ${leadSettings(folder)}`);
  const rulesFile = rulesPath();
  // Fills in what's missing, naming families included; anything the owner set stays.
  const saved = existsSync(rulesFile) ? JSON.parse(readFileSync(rulesFile, 'utf8')) : null;
  if (!saved?.naming) saveRules(loadRules());
  console.log(`  Rules         ${rulesFile}`);
  console.log(`  claude        ${localClaude()}`);
  const p = publisher();
  if (p) {
    mkdirSync(join(p.folder, '.altiora'), { recursive: true });
    console.log(`${p.name} (Publisher and Producer), ${resolve(p.folder)}`);
    console.log(`  Notes file    ${createNotes(p.folder, p.name, 'Publisher and Producer')}`);
    console.log(`  Board         ${staffBoardFor('publisher')}`);
    console.log(`  Settings      ${leadSettings(p.folder)}`);
  }
  const r = researcher();
  if (r) {
    mkdirSync(join(r.folder, '.altiora'), { recursive: true });
    console.log(`${r.name} (Researcher), ${resolve(r.folder)}`);
    console.log(`  Notes file    ${createNotes(r.folder, r.name, 'Researcher')}`);
    console.log(`  Board         ${staffBoardFor('researcher')}`);
    console.log(`  Settings      ${leadSettings(r.folder)}`);
  }
  for (const b of loadAll()) {
    const mod = modFolder(b);
    console.log(`${b.lead} (${b.name}), ${mod}`);
    console.log(`  Notes file    ${createNotes(mod, b.lead, b.name)}`);
    console.log(`  Settings      ${leadSettings(mod)}`);
  }
  const lib = setupLibrary();
  if (lib) console.log(`Library, ${lib}\n  context\\_all, one context and one made folder per mod, made\\Manager and made\\Publisher`);
  console.log('\nEach folder above needs the owner\'s trust once before its session can start: cd into it, run claude, accept, then /exit.');
}

// Wakes go through claude.exe itself, not the npm .cmd shim: cmd.exe flattens a
// multi-line message to one line. The path is this PC's own, so it goes in
// settings.local.json (git ignores it), never in the tracked settings.json.
function localClaude() {
  const current = settings().claude;
  if (current) return `${current} (already set${existsSync(current) ? '' : ', but that file is missing'})`;
  const exe = process.env.APPDATA && join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  if (!exe || !existsSync(exe)) return 'claude.exe not found; wakes use the claude shim and multi-line messages arrive on one line';
  const path = localSettingsPath();
  const local = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  writeFileSync(path, JSON.stringify({ ...local, claude: exe }, null, 2) + '\n');
  return `${exe} (saved in ${path})`;
}

// Everything the first real run leans on, checked from here. A background
// session's own PATH can't be seen from outside, so what each session saw at
// its last start comes from its session-env.json (written by the SessionStart hook).
function doctor() {
  let bad = 0;
  const line = (level, what, detail) => {
    if (level === 'FAIL') bad++;
    console.log(`${level.padEnd(4)}  ${what.padEnd(22)} ${detail}`);
  };
  const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000, windowsHide: true, shell: process.platform === 'win32' && !/\.exe$/i.test(cmd) });
  const ago = iso => `${Math.round((Date.now() - new Date(iso).getTime()) / 60000)} min ago`;

  const major = Number(process.versions.node.split('.')[0]);
  line(major >= 22 ? 'ok' : 'FAIL', 'Node', `${process.version}${major >= 22 ? '' : ' (22 or newer needed)'}`);

  const code = checkout();
  line(code.branch === 'main' && !code.changed.length ? 'ok' : 'WARN', 'Altiora checkout', `${code.branch} at ${String(code.commit).slice(0, 7)}${code.changed.length ? `, ${code.changed.length} changed: ${code.changed.slice(0, 4).join(', ')}` : ', nothing changed'}`);

  const hb = readHeartbeat();
  if (!hb) line('FAIL', 'App (the clock)', 'never ran here: no heartbeat. Start it: node app\\server.js, or register the logon task');
  else if (!clockOn()) line('FAIL', 'App (the clock)', `off since ${hb.at} (${ago(hb.at)}). Builds won't start until it runs`);
  else line(hb.commit === code.commit ? 'ok' : 'WARN', 'App (the clock)', `running, process ${hb.pid}, beat ${ago(hb.at)}${hb.commit === code.commit ? '' : `; running ${String(hb.commit).slice(0, 7)}, checkout is ${String(code.commit).slice(0, 7)}: restart it`}`);
  if (process.platform === 'win32') {
    const task = run('schtasks.exe', ['/query', '/tn', 'Altiora app']);
    line(task.status === 0 ? 'ok' : 'WARN', 'Logon task', task.status === 0 ? '"Altiora app" is registered' : 'not registered: scripts\\logon-task.ps1 starts the app at every logon');
  }

  const exe = settings().claude;
  if (exe) line(existsSync(exe) ? 'ok' : 'FAIL', 'claude', existsSync(exe) ? exe : `${exe} is set but missing (did an update move it?)`);
  else line('WARN', 'claude', 'no claude.exe path set: wakes go through the shim and multi-line messages arrive on one line. altiora setup finds it');
  const gh = run('gh', ['auth', 'status']);
  line(gh.status === 0 ? 'ok' : 'FAIL', 'gh', gh.status === 0 ? 'signed in' : `not signed in or not found: ${(gh.stderr || gh.stdout || '').trim().split('\n')[0]}`);
  const dn = run('dotnet', ['--version']);
  line(dn.status === 0 ? 'ok' : 'FAIL', 'dotnet', dn.status === 0 ? dn.stdout.trim() : 'not found');

  const u = usage();
  if (!u) line('WARN', 'Usage reading', 'no usage.json yet: the 10% side of the job limit is off until a session draws its status line');
  else line(Date.now() - new Date(u.at).getTime() < USAGE_FRESH_MS ? 'ok' : 'WARN', 'Usage reading', `${u.percent}% of the 5-hour window, read ${ago(u.at)}`);

  const week = weeklySetting();
  const kept = readWeekly();
  const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  if (!week) line(settings().weekly ? 'WARN' : 'ok', 'Weekly review', settings().weekly ? 'settings.json "weekly" doesn\'t read: it needs "day" (Monday...) and "time" ("09:00")' : `off: nothing wakes ${managerName()} on a schedule until settings.json has "weekly"`);
  else line('ok', 'Weekly review', `${DAY[week.day]} ${String(week.hour).padStart(2, '0')}:${String(week.minute).padStart(2, '0')}, the app wakes ${managerName()}${kept?.fired ? `; last fired ${ago(kept.fired)}` : '; not fired yet'}`);
  for (const s of staff()) {
    const path = staffBoardPath(s);
    line(existsSync(path) ? 'ok' : 'WARN', `${s.who}'s board`, existsSync(path) ? `${path}: mail from ${s.who} has Approve buttons` : `none yet, so ${s.who} can't mail you: run altiora setup`);
  }

  const shaky = stageProblems(['spec', 'build', 'test', 'routine']);
  if (shaky.length) for (const p of shaky) line('FAIL', 'Stages', p);
  else line('ok', 'Stages', `${Object.keys(loadStages()).length} stages in stages.json, every skill and helper in one`);

  const folders = [...staff().map(s => ({ who: s.who, folder: s.folder, board: null })), ...loadAll().map(b => ({ who: b.lead, folder: modFolder(b), board: b }))];
  for (const f of folders) {
    const label = `${f.who} folder`;
    const cs = join(f.folder, '.claude', 'settings.json');
    const local = existsSync(cs) ? JSON.parse(readFileSync(cs, 'utf8')) : null;
    if (!local?.statusLine || !local?.permissions?.defaultMode) line('FAIL', label, `${cs} is missing the status line or the session mode: run altiora setup`);
    const lib = libraryRoot();
    if (lib && !(local?.permissions?.additionalDirectories ?? []).some(d => resolve(d).toLowerCase() === lib.toLowerCase())) line('WARN', label, `can't reach the library ${lib} without asking: run altiora setup`);
    const env = existsSync(join(f.folder, '.altiora', 'session-env.json')) ? JSON.parse(readFileSync(join(f.folder, '.altiora', 'session-env.json'), 'utf8')) : null;
    if (!env) line('WARN', label, 'no session has started here since the SessionStart record was added');
    else {
      const sees = `last start ${ago(env.at)} saw dotnet ${env.dotnet ?? 'MISSING'}, gh ${env.gh ? 'yes' : 'MISSING'}, Altiora ${String(env.loadedFrom?.commit).slice(0, 7)}`;
      line(env.dotnet && env.gh && env.loadedFrom?.commit === code.commit ? 'ok' : 'WARN', label, sees);
    }
    if (f.board) {
      if (!isRepo(f.folder)) line('WARN', label, 'not a git repo: a build can\'t start here');
      else {
        const dirty = changed(f.folder);
        line(dirty.length || branch(f.folder) !== 'main' ? 'WARN' : 'ok', label, `on ${branch(f.folder)}${dirty.length ? `, ${dirty.length} uncommitted outside .altiora (${dirty.slice(0, 4).join(', ')}): a build start refuses until they're committed or set aside` : ', clean'}${hasOrigin(f.folder) ? '' : ', no origin'}`);
      }
    }
  }

  const waitingWakes = pending();
  // Failed or given up: the message never went. Unconfirmed: it went, but no
  // turn in the transcript was seen taking it, which can be a missed match.
  const ended = doneWakes();
  const failed = ended.filter(d => d.outcome?.failed || d.outcome?.gaveUp);
  const unseen = ended.filter(d => d.outcome?.unconfirmed);
  const last = list => list.length ? ` (last: to ${list.at(-1).to.who}, ${list.at(-1).why}, ${ago(list.at(-1).created)})` : '';
  line(failed.length || unseen.length ? 'WARN' : 'ok', 'Wake queue', `${waitingWakes.length} waiting${waitingWakes.length ? ` (oldest ${ago(waitingWakes[0].created)})` : ''}, ${failed.length} never sent${last(failed)}, ${unseen.length} sent but not seen taken${last(unseen)}`);
  console.log(bad ? `\n${bad} thing${bad === 1 ? '' : 's'} to fix before a real run.` : '\nNothing blocks a run.');
  process.exitCode = bad ? 1 : 0;
}

function standing() {
  const [sub, sid] = words;
  const path = boardFor(process.cwd());
  const current = path ? loadBoard(path) : null;

  if (sub === 'used') {
    if (!current) fail('standing used works from a mod folder with a board');
    const answer = standingFor(current.project).find(s => s.id.toLowerCase() === String(sid).toLowerCase());
    if (!answer) fail(`no standing answer ${sid} for ${current.name}; run "altiora standing" to see them`);
    const fields = { standing: answer.id };
    if (flags.thread) fields.thread = one(flags.thread);
    if (flags.question) fields.question = one(flags.question);
    const entry = appendEntry(path, { author: current.lead, kind: 'note', fields, body: `Answered from standing answer ${answer.id}: ${answer.answer}` });
    console.log(`${entry.id} added: answered from standing answer ${answer.id}`);
    return;
  }

  const list = current ? standingFor(current.project) : loadRules().standing;
  if (!list.length) {
    console.log('No standing answers yet.');
    return;
  }
  for (const s of list) console.log(`${s.id.padEnd(4)} ${(s.scope === 'all' ? 'all mods' : s.scope).padEnd(14)} ${s.question} -> ${s.answer}`);
}

function never() {
  for (const n of loadRules().never) console.log(`- ${n}`);
}

function notes() {
  const who = roleFor(process.cwd());
  if (!who) fail('this folder is neither a mod with a board nor a home of Altiora\'s staff');
  const state = notesState(who.folder, null);
  console.log(`${who.name}'s notes: ${state.path}`);
  console.log(state.stale ? `Behind: ${state.why}.` : `Up to date (saved ${new Date(state.saved).toLocaleString()}).`);
}

// For a session that isn't live: SendMessage only reaches running sessions, so
// this resumes the sleeping one with the message as its next prompt. A lead's
// message is logged on its own board.
//
// It goes through the app's wake queue, like every other wake, so it waits
// for a busy session and is retried if the wake fails. --now skips the queue
// and tries once, here and now.
function wake() {
  // A name may have spaces (Bossbot 9000, Sir Beeps-a-lot), quoted or not.
  const who = words.join(' ');
  const text = one(flags.message);
  if (!who || !text) fail('wake <lead, mod or manager> --message "text" [--now]');
  const to = resolveWho(who);
  if (!to) fail(`no lead, mod or staff member called "${who}"`);
  const from = roleFor(process.cwd());
  const title = { manager: 'Manager', publisher: 'Publisher', researcher: 'Researcher' };
  const signed = from ? `Message from ${from.name} (${from.board ? `${from.board.name} lead` : title[from.role]}): ${text}` : text;
  if (!flags.now) {
    const b = findStaff(to.who) ? null : findProject(to.who) ?? null;
    enqueue({ to: { ...to, role: b ? 'lead' : findStaff(to.who).role, ...(b ? { project: b.project } : {}) }, message: signed, why: 'altiora wake', from: from?.name ?? 'terminal' });
    if (from?.board) appendEntry(from.board.path, { author: from.name, kind: 'message', fields: { to: to.who, about: text.slice(0, 200) }, body: text.length > 200 ? text : '' });
    console.log(clockOn()
      ? `Queued for ${to.who}. The app sends it as soon as ${to.who} is free.`
      : `Queued for ${to.who}, but the app isn't running, so nothing will send it until it starts. Tell the owner.`);
    return;
  }
  const outcome = wakeSession(to.folder, to.who, signed, { inbox: Boolean(from) });
  if (outcome.busy) {
    console.log(`${to.who} is ${outcome.state} right now, so the message wasn't sent. Try again when it's idle.`);
    process.exitCode = 3;
    return;
  }
  if (from?.board) appendEntry(from.board.path, { author: from.name, kind: 'message', fields: { to: to.who, about: text.slice(0, 200) }, body: text.length > 200 ? text : '' });
  console.log(outcome.started ? `${to.who} wasn't running yet; started with your message.` : `${to.who} woken with your message.${outcome.copy ? ' (Claude Code continued it as a copy.)' : ''}`);
}

// A tool the stage doesn't have goes to the owner, never around him. Adding it
// to a stage or a helper is a change to stages.json, so it's a Build job.
function need() {
  const tool = words.join(' ');
  const why = one(flags.why);
  if (!tool || !why) fail('need <tool> --why "what it\'s for"');
  const from = roleFor(process.cwd());
  if (!from) fail('run this from your own folder: Altiora only knows a lead, Bossbot or the Publisher by where they run');
  const path = from.board ? from.board.path : staffBoardPath(findStaff(from.role));
  const saved = savedSession(from.folder);
  const stage = saved?.stage ?? stageFor(from.role, saved?.phase);
  const mail = appendEntry(path, { author: from.name, kind: 'mail', fields: {
    question: `Give ${stage} the ${tool} tool?`,
    proposed: `A Build thread adds a helper that has ${tool} (or adds it to ${stage}) in stages.json. Until then this piece of work waits.`,
    'why-now': why,
    'why-you': 'Only you choose what joins a stage\'s tools.',
    urgency: 'normal',
  } });
  console.log(`Mail ${mail.id} sent to the owner: "Give ${stage} the ${tool} tool?". Stop this piece of work and tell him so. Don't do it another way.`);
}

function resolveWho(who) {
  const own = findStaff(who);
  if (own) return { who: own.who, folder: own.folder };
  const b = findProject(who);
  return b ? { who: b.lead, folder: modFolder(b) } : null;
}

function team() {
  const all = listSessions();
  const rows = [...staff(), ...loadAll().map(b => ({ who: b.lead, what: b.name, folder: modFolder(b) }))];
  for (const r of rows) {
    const live = sessionState(r.folder, all);
    console.log(`${r.who.padEnd(16)} ${r.what.padEnd(29)} ${live.state}${live.waitingFor ? ` (${live.waitingFor})` : ''}`);
  }
}

// The lead's side of the interview. Every command runs from the mod folder.
function spec() {
  const [sub] = words;
  const { path, current, mod } = here();
  const thread = one(flags.thread);
  if (!thread) fail('spec commands need --thread <name>');
  const log = (fields, body) => appendEntry(path, { author: current.lead, kind: 'note', fields: { thread, ...fields }, body });

  if (sub === 'new') {
    if (!flags.title) fail('spec new needs --title');
    const dir = newSpec(mod, thread, one(flags.title));
    log({}, `Spec interview started. Spec and interview in ${dir}.`);
    console.log(`Made ${dir} (SPEC.md, interview.md). ${freshStart(current, mod, 'spec', `Run the spec interview for ${thread} (${one(flags.title)}) with the spec skill. The spec and interview are in ${dir}. Start the Spec interviewer once to write the question plan (${questionsPath(mod, thread)}), then ask the owner the first question from it.`)}`);
    return;
  }
  if (!readSpec(mod, thread)) fail(`no spec for ${thread}; start one with "altiora spec new --thread ${thread} --title ..."`);

  if (sub === 'ask') {
    for (const key of ['question', 'suggested']) if (!flags[key]) fail(`spec ask needs --${key}`);
    const standingId = one(flags.standing);
    const fit = standingId && standingFor(current.project).find(s => s.id.toLowerCase() === standingId.toLowerCase());
    if (standingId && !fit) fail(`no standing answer ${standingId} for ${current.name}`);
    const fromPlan = one(flags['from-plan']);
    if (fromPlan) {
      const ids = planIds(mod, thread);
      if (!ids) fail(`no question plan for ${thread} yet: the Spec interviewer writes ${questionsPath(mod, thread)} first`);
      if (!ids.includes(fromPlan.toUpperCase())) fail(`the plan has no ${fromPlan}; it has ${ids.join(', ') || 'no questions'}`);
    }
    let asked;
    try {
      asked = ask(mod, thread, { question: one(flags.question), suggested: one(flags.suggested), options: [].concat(flags.option ?? []), why: one(flags.why), kilnLimit: Boolean(flags['kiln-limit']), standing: Boolean(fit), overCap: one(flags['over-cap']) ?? '', fromPlan: fromPlan?.toUpperCase() ?? '' });
    } catch (err) {
      fail(err.message);
    }
    if (asked.overCap) log({ question: asked.id }, `Asked past the ${QUESTION_CAP}-question cap: ${one(flags['over-cap'])}`);
    if (fit && !asked.picked) {
      answer(mod, thread, { answer: fit.answer, by: `standing ${fit.id}` });
      const entry = appendEntry(path, { author: current.lead, kind: 'note', fields: { thread, standing: fit.id, question: one(flags.question) }, body: `Answered from standing answer ${fit.id}: ${fit.answer}` });
      console.log(`${asked.id} answered from standing answer ${fit.id} (${entry.id}); ask the next one.`);
      return;
    }
    console.log(asked.picked ? `${asked.id} answered with your pick (The owner said to use your picks); ask the next one.` : `${asked.id} is waiting on the owner. Ask it in the conversation, with your suggested answer, and wait.`);
    return;
  }
  if (sub === 'answer') {
    if (!flags.answer) fail('spec answer needs --answer');
    try {
      console.log(`${answer(mod, thread, { answer: one(flags.answer), by: one(flags.by) ?? 'Owner' })} answered.`);
    } catch (err) {
      fail(err.message);
    }
    return;
  }
  if (sub === 'picks') {
    usePicks(mod, thread);
    log({}, 'The owner said to use the lead\'s picks for the rest of the interview. Each one is marked "picks" in interview.md.');
    console.log('From here on your suggested answer stands for each question, and is logged as your pick.');
    return;
  }
  if (sub === 'run') return runOffline(mod, thread, log);
  if (sub === 'status') return printGate(gate(mod, thread, approvalOn(current, thread)));
  if (sub === 'ready') return specReady(mod, thread, path, current);
  fail('spec new|ask|answer|picks|run|status|ready');
}

// A lead never posts outside this PC. It drafts the issue or PR as a file and
// mails it; the Publisher posts it when the owner presses Approve and send.
// The Publisher's side of the Producer. The owner's own side is the Video tab;
// this runs only from the Publisher's home, and only when the owner says so.
function kiln() {
  const [sub, ...rest] = words;
  if (!sub) fail('altiora kiln <command> | kiln control <command> | kiln result <name> | kiln pending');
  const seconds = Number(one(flags.wait) ?? 60);
  if (!(seconds >= 0)) fail('--wait takes seconds');
  const logLines = Number(one(flags['log-lines']) ?? 30);

  if (sub === 'pending') {
    const names = ['console', 'control'].flatMap(where => pendingNames(folderFor(where)).map(n => `${n} (${where})`));
    console.log(names.length ? names.join('\n') : 'Nothing waiting.');
    return;
  }

  let where = 'console';
  let name;
  if (sub === 'result') {
    name = rest[0];
    if (!name) fail('altiora kiln result <name>');
    where = existsSync(join(folderFor('control'), `${name}.cmd`)) || existsSync(join(folderFor('control'), `${name}.result.json`)) ? 'control' : 'console';
  } else {
    if (sub === 'control') where = 'control';
    const first = (sub === 'control' ? rest : words).join(' ');
    const lines = [first, ...[].concat(flags.then ?? [])];
    try {
      ({ name } = sendKiln(lines, { where }));
    } catch (err) {
      fail(err.message);
    }
  }

  let got;
  try {
    got = waitKiln(name, folderFor(where), { seconds });
  } catch (err) {
    fail(err.message);
  }
  if (!got) {
    console.error(`No answer from Kiln in ${seconds} s: the game isn't running, or a menu has the world paused. The command is still queued as ${name} and runs when the world ticks again. Check later with: altiora kiln result ${name}`);
    process.exit(3);
  }
  const { ok, text } = describeKiln(got, { logLines });
  console.log(text);
  if (!ok) process.exit(1);
}

// One line in his game chat, through the Altiora Link mod's console-only "altiora say".
function chat() {
  const text = words.join(' ').replace(/\s+/g, ' ').trim();
  if (!text) fail('altiora chat "<text>"');
  const name = roleFor(process.cwd())?.name ?? 'Altiora';
  let got;
  try {
    const { name: cmd } = sendKiln([`altiora say ${name.includes(' ') ? `"${name}"` : name} ${text}`]);
    got = waitKiln(cmd, folderFor('console'), { seconds: Number(one(flags.wait) ?? 15) });
    if (!got) {
      console.log(`Queued: the game isn't running or a menu has the world paused. It shows in his chat when the world ticks again (altiora kiln result ${cmd}).`);
      return;
    }
  } catch (err) {
    fail(err.message);
  }
  const r = got.answer.results?.[0];
  if (r?.found === false) fail('The game has no "altiora say": the Altiora Link mod isn\'t loaded. Tell the owner in Talk instead.');
  if (!r?.ok) fail(`Kiln refused it: ${describeKiln(got, { logLines: 0 }).text}`);
  console.log(`Shown in his chat as ${name}: ${text}`);
}

function produce() {
  const who = roleFor(process.cwd());
  if (who?.role !== 'publisher') fail(`only ${publisher()?.name ?? 'the Publisher'} runs produce, from his own folder. The owner cuts from the Video tab in the app.`);
  const [sub, ...rest] = words;
  const name = rest.join(' ');
  if (!sub || sub === 'list') {
    const { folder, list } = videos();
    if (!list.length) return console.log(`No videos in ${join(folder, 'inbox')}.`);
    for (const v of list) {
      console.log(`${v.name}: ${v.status}${v.missing.length ? ` (missing ${v.missing.join(', ')})` : ''}${v.error ? ` (error: ${v.error})` : ''}`);
      if (v.draft) console.log(`  draft ${v.draft}${v.draftCurrent ? '' : ' (files changed since; make a new draft)'}`);
      if (v.final) console.log(`  final ${v.final}`);
    }
    return;
  }
  if (!['draft', 'final'].includes(sub) || !name) fail('produce list | produce draft <video> | produce final <video>');
  const why = startCut(name, sub);
  if (why) fail(why);
  console.log(`Cutting the ${sub} of ${name}. This waits until it's done.`);
  const timer = setInterval(() => {
    const state = readState(name);
    if (['drafting', 'finishing'].includes(state.status)) return;
    clearInterval(timer);
    if (state.status === 'failed') fail(`The ${sub} failed: ${state.error}`);
    console.log(`${sub === 'draft' ? 'Draft' : 'Final'} ready: ${state[sub]}. The owner can watch it in the Video tab.`);
  }, 2000);
}

function outbox() {
  const [sub, file] = words;
  const allowed = allowList();
  if (sub === 'allowed') {
    console.log(allowed.length ? allowed.join('\n') : 'No repos: the Publisher may post to no GitHub repo.');
    console.log('Any of the owner\'s Nexus Mods pages (nexusmods.com/<game>/mods/<number>), on his press.');
    return;
  }
  if (sub !== 'send' || !file) fail('altiora outbox send <draft file> --why "..." | altiora outbox allowed');
  if (!flags.why) fail('--why is needed: what this is for, in a sentence or two. It is the first thing the owner reads.');
  const { path, current, mod } = here();
  // Nexus is the Publisher's: one voice on the owner's public pages.
  const pub = staff().find(x => x.role === 'publisher');
  const fromPublisher = Boolean(pub) && resolve(mod).toLowerCase() === resolve(pub.folder).toLowerCase();
  let draft;
  try {
    draft = readDraft(mod, resolve(process.cwd(), file));
  } catch (err) {
    fail(`${err.message}. Drafts live in ${outboxDir(mod)}; see the board skill for the format.`);
  }
  if (isNexus(draft.kind) && !fromPublisher) fail(`Nexus posts go through ${pub?.who ?? 'the Publisher'}. Ask ${pub?.who ?? 'the Publisher'} for it (wake publisher --message "..."), with the text you want.`);
  if (!mayPost(draft.repo)) fail(`${draft.repo} isn't on the Publisher's allow-list (${allowed.join(', ') || 'empty'}). Adding a repo is the owner's call: mail him and ask.`);
  const urgency = one(flags.urgency) ?? 'normal';
  if (!URGENCY.includes(urgency)) fail(`--urgency must be one of: ${URGENCY.join(', ')}`);
  const already = current.entries.find(e => e.kind === 'mail' && e.fields.publish === draft.file && !current.entries.some(r => r.kind === 'reply' && r.fields.re === e.id));
  if (already) fail(`${already.id} already asks the owner to send ${draft.file}. Withdraw it first (board add reply --re ${already.id} --withdrawn "why") if the draft changed.`);
  const nexus = isNexus(draft.kind);
  let account;
  if (!nexus) {
    try {
      account = ghLogin();
    } catch (err) {
      fail(err.message);
    }
  }
  const what = draft.kind === 'pr' ? 'pull request' : 'issue';
  const thread = one(flags.thread);
  const page = nexus ? `https://www.${draft.repo}` : '';
  const ask = {
    'nexus-file': [`Upload to Nexus? ${draft.title} ${draft.nexus?.version}`, `Nothing goes to ${page} until you press Approve and send. The Publisher uploads that zip as a new version of file ${draft.nexus?.file}, with this changelog.`, 'It goes up on your public mod page at once.'],
    'nexus-page': [`New text for ${page}? ${draft.title}`, 'Nexus has no API for page text: when you press Approve and send, the approved text goes on your clipboard and the page opens, for you to paste.', 'Your public mod page speaks for you.'],
    'nexus-news': [`Post news on ${page}? ${draft.title}`, 'Nexus has no API for news: when you press Approve and send, the approved post goes on your clipboard and the page opens, for you to paste.', 'A public post speaks for you.'],
  }[draft.kind] ?? [`Send to ${repoName(draft.repo)}? ${draft.title}`, `Nothing goes to GitHub until you press Approve and send. It posts as ${account}.`, `A post on someone else's ${what} tracker speaks for you and can't be unsent.`];
  const entry = appendEntry(path, {
    author: current.lead,
    kind: 'mail',
    fields: {
      ...(thread ? { thread } : {}),
      publish: draft.file,
      'publish-hash': hashOf(draft),
      'publish-kind': draft.kind,
      repo: draft.repo,
      ...(account ? { account } : {}),
      urgency,
      question: ask[0],
      proposed: 'Approve and send',
      option: ['Approve and send', 'Send back', "Don't send"],
      'why-now': ask[1],
      'why-you': ask[2],
    },
    body: one(flags.why),
  });
  console.log(`${entry.id}: "${ask[0]}" is in the owner's mailbox. ${isPaste(draft.kind) ? 'When he approves, the text goes on his clipboard with the page open; he pastes it.' : 'The Publisher posts it only when he approves.'}`);
}

function here() {
  const path = boardFor(process.cwd());
  if (!path) fail('run this from a mod folder with a board');
  const current = loadBoard(path);
  return { path, current, mod: modFolder(current) };
}

// dotnet test with a TRX logger, so each test's outcome and failure message can
// be read back. ALTIORA_DOTNET swaps in a stand-in for the offline tests.
function runOffline(mod, thread, log) {
  const s = readSpec(mod, thread);
  if (!s.offline.project) fail('SPEC.md names no test project under ### Offline (project: tests/<Mod>.Tests)');
  const project = join(mod, s.offline.project);
  if (!existsSync(project)) fail(`${project} doesn't exist yet; the Spec interviewer makes it before the first run`);
  const dotnet = process.env.ALTIORA_DOTNET ? [process.execPath, process.env.ALTIORA_DOTNET] : ['dotnet'];
  const run = spawnSync(dotnet[0], [...dotnet.slice(1), 'test', project, '--logger', 'trx;LogFileName=first-run.trx', '--results-directory', specDir(mod, thread)], { cwd: mod, encoding: 'utf8' });
  if (run.error) fail(`couldn't run dotnet: ${run.error.message}`);
  const g = gate(mod, thread);
  if (!existsSync(runPath(mod, thread))) {
    const tail = (run.stdout + run.stderr).trim().split('\n').slice(-20).join('\n');
    log({}, `Offline tests didn't run: the test project didn't build. That's a broken test, not a missing feature.\n\n${tail}`);
    fail(`no results: the test project didn't build.\n${tail}`);
  }
  const counts = {};
  for (const t of g.tests) counts[t.status] = (counts[t.status] ?? 0) + 1;
  const summary = Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ');
  log({ proof: `First offline run | ${relative(mod, runPath(mod, thread))}` }, `Offline tests run before any build: ${summary}. ${g.checks[2].detail}.`);
  for (const t of g.tests) console.log(`  ${t.status.padEnd(8)} ${t.name}${t.status === 'broken' ? `: ${t.message.split('\n')[0]}` : ''}`);
  console.log(g.checks[2].ok ? `All ${g.tests.length} fail for the right reason.` : `Not ready: ${g.checks[2].detail}.`);
}

function printGate(g) {
  for (const c of g.checks) console.log(`${c.ok ? 'yes' : 'NO '}  ${c.name}: ${c.detail}`);
  console.log(g.open ? 'A build may start.' : g.ready ? 'Ready for the owner\'s approval.' : 'Not ready to send for approval.');
}

function specReady(mod, thread, path, current) {
  const g = gate(mod, thread, approvalOn(current, thread));
  const open = pendingQuestion(mod, thread);
  if (open) fail(`${open.id} is still waiting on the owner's answer`);
  if (!g.ready) {
    printGate(g);
    process.exit(1);
  }
  const already = current.entries.find(e => e.kind === 'mail' && e.fields.spec === thread && !current.entries.some(r => r.kind === 'reply' && r.fields.re === e.id));
  if (already) fail(`${already.id} already asks the owner to approve this spec`);
  const dir = relative(mod, specDir(mod, thread)).replace(/\\/g, '/');
  const s = g.spec;
  const entry = appendEntry(path, {
    author: current.lead,
    kind: 'mail',
    fields: {
      thread, spec: thread, urgency: 'high',
      question: `Approve this spec? ${s.title}`,
      proposed: 'Approve and build',
      option: ['Approve and build', 'Approve, build later', 'Change something'],
      'why-now': 'Nothing can be built until you approve it.',
      'why-you': 'Every spec needs your yes. That is the gate before any build.',
      proof: [`The spec | ${dir}/SPEC.md`, `Offline run, ${g.tests.length} of ${g.tests.length} fail | ${dir}/first-run.trx`, `Your answers | ${dir}/interview.md`],
    },
    body: `${s.sections['What it is']}\n\n${g.checks.slice(0, 4).map(c => `${c.name}: ${c.detail}.`).join('\n')}\nThe offline tests were written by the Spec interviewer, not the Builder. Approving locks SPEC.md and the tests.`,
  });
  console.log(`${entry.id}: "Approve this spec?" is in the owner's mailbox.`);
}

// The build job. start is the spec gate; the rest is the lead keeping score while
// the crew works, so the watcher, the zip and the mail all go by the same record.
function build() {
  const [sub, ...more] = words;
  const { path, current, mod } = here();
  if (sub === 'start') return buildStart(path, current, mod);
  const job = readJob(mod);
  if (!job) fail('no build job here; start one with "altiora build start --thread <name>"');
  const save = () => saveJob(mod, job);
  const log = (fields, body) => appendEntry(path, { author: current.lead, kind: 'note', fields: { thread: job.thread, ...fields }, body });

  if (sub === 'status') {
    console.log(`${job.thread}: ${job.status}, ${minutesRun(job)} of ${job.limit.minutes + job.limit.extra} minutes, branch ${job.branch}${job.pr ? `, PR ${job.pr}` : ''}`);
    for (const c of CHECKS) console.log(`  ${(job.checks[c.id] ? (job.checks[c.id].ok ? 'pass' : 'FAIL') : '--').padEnd(5)}${c.label}${job.checks[c.id]?.detail ? `: ${job.checks[c.id].detail}` : ''}`);
    for (const [problem, t] of Object.entries(job.tries)) console.log(`  ${problem}: Fixer ${t.fixer} of ${FIXER_TRIES}${t.fable ? ', Fable tried' : ''}`);
    const over = job.status === 'running' && overLimit(job);
    if (over) console.log(`Over the job limit: ${over}.`);
    return;
  }
  if (sub === 'pr') {
    const pr = parsePr(one(flags.url) ?? (flags.number && current.meta.repo ? `${current.meta.repo}#${one(flags.number)}` : ''));
    if (!pr) fail('build pr --url https://github.com/<owner>/<repo>/pull/<n> (or --number <n> when the board names its repo)');
    job.pr = `https://github.com/${pr.repo}/pull/${pr.number}`;
    save();
    appendEntry(path, { author: current.lead, kind: 'progress', fields: { thread: job.thread, state: 'building', pr: job.pr }, body: `Pull request opened from ${job.branch}. The watcher checks it every 30 seconds.` });
    console.log(`The watcher will follow ${job.pr}.`);
    return;
  }
  if (sub === 'check') {
    const [id, verdict] = more;
    if (id === 'tests') fail('offline tests are recorded by running them: altiora build test');
    if (id === 'build' || id === 'lint') {
      if (verdict) fail(`the ${id} check is recorded by running it, not by saying so: altiora build check ${id}`);
      return buildRun(mod, job, id, save);
    }
    if (!['pass', 'fail'].includes(verdict)) fail('build check build | build check lint | build check review pass|fail --detail "..."');
    try {
      recordCheck(job, id, verdict === 'pass', one(flags.detail) ?? '', where(mod));
    } catch (err) {
      fail(err.message);
    }
    save();
    console.log(`${CHECKS.find(c => c.id === id).label}: ${verdict}`);
    return;
  }
  if (sub === 'test') return buildTest(mod, job, save, log);
  if (sub === 'try') {
    if (job.status !== 'running') fail(`the build is ${job.status}; no new tries until the owner says so`);
    const problem = one(flags.problem);
    if (!problem) fail('build try --problem <id> [--what "..."]');
    const next = nextTry(job, problem, one(flags.what) ?? '');
    if (next.who === 'mailbox') job.status = 'stuck';
    save();
    if (next.who === 'fixer') return console.log(`Fixer try ${next.n} of ${FIXER_TRIES} on ${problem}. Hand the Fixer the problem text and the failing test, nothing else.`);
    if (next.who === 'fable') {
      log({ problem }, `Two Fixer tries didn't clear ${problem}. The Builder retries the failing step once on Fable.`);
      return console.log(`Fixer tries used up. Give only the failing step to the Builder, once, on Fable (spawn the builder helper with model "fable").`);
    }
    const t = next.tries;
    appendEntry(path, {
      author: current.lead, kind: 'mail',
      fields: {
        thread: job.thread, urgency: 'high', problem,
        question: `Stuck after 3 tries on ${job.thread}. How should it go?`,
        proposed: 'Let me look at it',
        option: ['Let me look at it', 'Drop this part', 'Try again tomorrow'],
        'why-now': 'The crew has stopped on this problem.',
        'why-you': 'Two Fixer tries and one Builder try on Fable didn\'t clear it. That is the limit before it comes to you.',
        ...(job.pr ? { proof: [`The pull request | ${job.pr}`] } : {}),
      },
      body: `${t.what || problem}\n\n${stats(job)}`,
    });
    console.log('Three tries are spent. A "Stuck after 3 tries" mail is in the owner\'s mailbox; stop the crew and wait.');
    return;
  }
  if (sub === 'merge') return buildMerge(path, current, mod, job, save);
  if (sub === 'finish') return buildFinish(path, current, mod, job, save);
  fail('build start|status|pr|check|test|try|merge|finish');
}

function buildStart(path, current, mod) {
  const thread = one(flags.thread);
  if (!thread) fail('build start needs --thread');
  const g = gate(mod, thread, approvalOn(current, thread));
  if (!g.open) {
    const why = g.checks.filter(c => !c.ok).map(c => `${c.name}: ${c.detail}`).join('; ');
    appendEntry(path, { author: current.lead, kind: 'note', fields: { thread, refused: 'build start' }, body: `Build refused by the spec gate. ${why}.` });
    console.error(`Altiora refused this: no build until the spec is approved and its offline tests exist and fail. ${why}.`);
    console.error('Tell the owner the spec is waiting on him. Don\'t start the build another way.');
    process.exit(1);
  }
  // The app is the clock: it follows the PR and stops the job at its limit.
  if (!clockOn()) fail('the Altiora app isn\'t running, so nothing would follow the PR or the job limit. Ask the owner to start it (or check its logon task); don\'t start the build without it.');
  const running = readJob(mod);
  if (running && ['running', 'limit'].includes(running.status)) fail(`${running.thread} is already building; one build at a time`);

  // The approved spec and its tests go to main before the branch is cut, so the
  // build's PR never carries test files (which the watcher and the Reviewer
  // would rightly flag) and the tests reach the repo.
  if (!isRepo(mod)) fail(`${mod} isn't a git repo; a build works on a branch`);
  if (branch(mod) !== 'main') fail(`the mod folder is on ${branch(mod)}, not main. A build starts from main: commit or set aside what's on this branch, then git switch main.`);
  const s = readSpec(mod, thread);
  const specRel = relative(mod, specDir(mod, thread)).replace(/\\/g, '/');
  const testRel = s.offline.project.replace(/\\/g, '/');
  const other = changed(mod, { except: [testRel] });
  if (other.length) fail(`main has changes that aren't part of the approved spec: ${other.slice(0, 8).join(', ')}${other.length > 8 ? ', ...' : ''}. Commit or set them aside with the owner first; a build starts from a clean main.`);
  const origin = hasOrigin(mod);
  if (origin) {
    const pull = git(mod, ['pull', '--ff-only', 'origin', 'main']);
    if (pull.code !== 0) fail(`couldn't bring main up to date with origin: ${pull.err || pull.out}`);
  }
  const add = git(mod, ['add', '--', specRel, testRel]);
  if (add.code !== 0) fail(`git add failed: ${add.err}`);
  const staged = git(mod, ['diff', '--cached', '--name-only']).out;
  if (staged) {
    const approval = approvalOn(current, thread);
    const commit = git(mod, ['commit', '-m', `Spec ${thread}: approved by the owner (mail ${approval.mail})`, '-m', `${s.title}. The spec and its offline tests, locked at approval. A build may not change them.`]);
    if (commit.code !== 0) fail(`git commit failed: ${commit.err || commit.out}`);
  }
  if (origin) {
    const push = git(mod, ['push', 'origin', 'main']);
    if (push.code !== 0) fail(`couldn't push the approved spec to origin main: ${push.err || push.out}. The build's PR would carry the tests otherwise. Tell the owner.`);
  }
  const base = head(mod);
  const job = newJob(thread);
  // A second try at the same thread (after "Try again") gets its own branch; the
  // old one stays as it was.
  for (let n = 2; git(mod, ['rev-parse', '--verify', '--quiet', `refs/heads/${job.branch}`]).code === 0; n++) job.branch = `build/${thread}-${n}`;
  const cut = git(mod, ['switch', '-c', job.branch]);
  if (cut.code !== 0) fail(`couldn't create ${job.branch}: ${cut.err}. If an old build left it, ask the owner before removing it.`);
  saveJob(mod, { ...job, base });
  appendEntry(path, { author: current.lead, kind: 'progress', fields: { thread, state: 'building', branch: job.branch }, body: `Spec approved and locked, offline tests failing. ${staged ? `Spec and tests committed to main (${base.slice(0, 7)})${origin ? ' and pushed' : ''}. ` : ''}Build started on ${job.branch}. Job limit ${job.limit.minutes} minutes or ${job.limit.percent}% of the 5-hour window.` });
  console.log(`Build of ${thread} may start: every check passed. You are on branch ${job.branch}, cut from main at ${base.slice(0, 7)}; the job limit is ${job.limit.minutes} minutes or ${job.limit.percent}% of the 5-hour window. ${freshStart(current, mod, 'build', `Run the build of ${thread} with the build skill. \`build start\` already ran: you are on ${job.branch}, cut from main at ${base.slice(0, 7)}. Start the Builder.`)}`);
}

// The next piece of work goes to a new session on the model for it. This
// session ends its turn; the app sends the wake once it has.
function freshStart(current, mod, phase, message) {
  if (!markFresh(mod, phase, `a ${phase} started`)) return '';
  enqueue({ to: { who: current.lead, folder: mod, role: 'lead', project: current.project }, message, why: `fresh ${phase} session`, from: 'Altiora' });
  const app = clockOn() ? '' : " The Altiora app isn't running, so nothing will start it: tell the owner.";
  return `Update your notes, then end your turn now without starting the work: a fresh session on ${modelFor(phase, mod)} picks it up from your notes and board.${app}`;
}

// The commit a check ran on, and whether the folder had changes on top of it.
function where(mod) {
  if (!isRepo(mod)) return {};
  return { commit: head(mod), dirty: changed(mod).length > 0 };
}

// When the owner corrects the crew, the lesson goes to him for a yes, and it is
// a check first: an analyzer rule or banned call, an offline test, a guard
// pattern or an altiora refusal, with proof that it catches the old mistake.
// A written lesson is the fallback, and the mail has to say why no check fits.
function lesson() {
  const LESSON_CHECKS = ['analyzer', 'test', 'guard', 'refusal'];
  const { path, current, mod } = here();
  const correction = one(flags.correction);
  const kind = one(flags.check);
  const written = one(flags.written);
  if (!correction) fail('lesson needs --correction "what the owner corrected"');
  if (kind && written) fail('a lesson is a check or a written rule, not both');
  if (!kind && !written) fail(`lesson needs --check ${LESSON_CHECKS.join('|')} (or, only when no check fits, --written and --why-no-check)`);
  const thread = one(flags.thread);
  const common = {
    ...(thread ? { thread } : {}),
    urgency: 'low',
    correction,
    proposed: 'Keep it',
    option: ['Keep it', 'Change something', 'Drop it'],
    'why-you': 'Lessons from your corrections only stick once you say so.',
  };

  if (written) {
    const why = one(flags['why-no-check']);
    if (!why) fail('a written lesson needs --why-no-check: try an analyzer rule, a test, a guard pattern or an altiora refusal first, and say why none fits');
    const entry = appendEntry(path, {
      author: current.lead, kind: 'mail',
      fields: { ...common, lesson: 'written', question: `Keep this as a written lesson? ${written}`, 'why-now': `No check fits: ${why}` },
      body: `You corrected: ${correction}\n\nThe lesson, as it would go in the lead's rules: ${written}\n\nWhy it isn't a check: ${why}`,
    });
    console.log(`${entry.id}: written lesson sent to the owner. Nothing changes until he says "Keep it".`);
    return;
  }

  if (!LESSON_CHECKS.includes(kind)) fail(`--check must be one of: ${LESSON_CHECKS.join(', ')}`);
  const where = one(flags.where);
  if (!where) fail('a check lesson needs --where: the file that holds the check');
  const at = resolve(mod, where);
  const plugin = resolve(fileURLToPath(new URL('..', import.meta.url)));
  if (!existsSync(at) && !existsSync(resolve(plugin, where))) fail(`--where ${where} doesn't exist yet; write the check first`);
  const proofs = [flags.proof ?? []].flat();
  if (proofs.length === 0) fail('a check lesson needs --proof "label | file": output showing the check catches the old mistake');
  for (const p of proofs) {
    const file = p.split(' | ')[1]?.trim();
    if (file && !existsSync(resolve(mod, file))) fail(`proof file ${file} doesn't exist`);
  }
  const entry = appendEntry(path, {
    author: current.lead, kind: 'mail',
    fields: { ...common, lesson: kind, where, proof: proofs, question: `New ${kind} check from your correction: keep it?`, 'why-now': 'It stops this mistake from coming back on every build, not just when someone remembers.' },
    body: `You corrected: ${correction}\n\nThe check: ${kind} in ${where}.`,
  });
  console.log(`${entry.id}: ${kind} check sent to the owner with its proof.`);
}

// The mod's own project: the one .csproj in the mod folder (the test project
// lives under tests\ and isn't picked up).
function modProject(mod) {
  const found = readdirSync(mod).filter(f => f.toLowerCase().endsWith('.csproj'));
  if (found.length !== 1) fail(`expected one .csproj in ${mod}, found ${found.length ? found.join(', ') : 'none'}`);
  return join(mod, found[0]);
}

// Build and lint are run here, not reported by the crew: a lead that says
// "pass" could be wrong, and the zip waits on these. Warnings are errors, so
// whatever analyzers and banned calls the mod turns on stop the build.
function runCheck(mod, id) {
  const project = modProject(mod);
  const dotnet = process.env.ALTIORA_DOTNET ? [process.execPath, process.env.ALTIORA_DOTNET] : ['dotnet'];
  const args = id === 'build'
    ? ['build', project, '-warnaserror', '-nologo']
    : ['format', project, '--verify-no-changes'];
  const run = spawnSync(dotnet[0], [...dotnet.slice(1), ...args], { cwd: mod, encoding: 'utf8' });
  if (run.error) fail(`couldn't run dotnet: ${run.error.message}`);
  const output = (run.stdout + run.stderr).trim();
  const ok = run.status === 0;
  const problems = output.split('\n').filter(l => /\b(error|warning)\b/i.test(l) && !/^\s*\d+ (Warning|Error)\(s\)/.test(l));
  const counted = output.match(/(\d+) Warning\(s\)\s+(\d+) Error\(s\)/);
  const detail = id === 'build'
    ? `dotnet build -warnaserror: ${counted ? `${counted[1]} warnings, ${counted[2]} errors` : ok ? 'passed' : 'failed'}`
    : `dotnet format --verify-no-changes: ${ok ? 'no changes needed' : `${problems.length || 'some'} files need formatting`}`;
  return { ok, detail: ok ? detail : `${detail}. First: ${(problems[0] ?? output.split('\n').at(-1) ?? '').trim()}`, short: detail, problems };
}

function buildRun(mod, job, id, save) {
  const r = runCheck(mod, id);
  recordCheck(job, id, r.ok, r.detail, where(mod));
  save();
  const label = CHECKS.find(c => c.id === id).label;
  console.log(`${label}: ${r.ok ? 'pass' : 'FAIL'}, ${r.short}`);
  if (!r.ok) {
    for (const line of [...new Set(r.problems)].slice(0, 20)) console.log(`  ${line.trim()}`);
    process.exit(1);
  }
}

// The offline tests that failed before the build, run again. All of them must pass.
function runTests(mod, thread, name) {
  const s = readSpec(mod, thread);
  const project = join(mod, s.offline.project);
  const out = join(specDir(mod, thread), name);
  const dotnet = process.env.ALTIORA_DOTNET ? [process.execPath, process.env.ALTIORA_DOTNET] : ['dotnet'];
  const run = spawnSync(dotnet[0], [...dotnet.slice(1), 'test', project, '--logger', `trx;LogFileName=${name}`, '--results-directory', specDir(mod, thread)], { cwd: mod, encoding: 'utf8' });
  if (run.error) fail(`couldn't run dotnet: ${run.error.message}`);
  if (!existsSync(out)) return { ok: false, detail: 'the test project didn\'t build', results: [], out, tail: (run.stdout + run.stderr).trim().split('\n').slice(-20).join('\n') };
  const { results } = readRun(out);
  const before = existsSync(runPath(mod, thread)) ? readRun(runPath(mod, thread)).results.filter(r => r.outcome === 'Passed').length : 0;
  const passed = results.filter(r => r.outcome === 'Passed').length;
  const ok = results.length > 0 && passed === results.length;
  return { ok, detail: `${passed} of ${results.length} pass (${before} before)`, results, out };
}

function buildTest(mod, job, save, log) {
  const r = runTests(mod, job.thread, 'build-run.trx');
  recordCheck(job, 'tests', r.ok, r.detail, where(mod));
  save();
  if (!r.results.length) fail(`no results: the test project didn't build.\n${r.tail ?? ''}`);
  if (r.ok) log({ proof: `Offline tests after the build | ${relative(mod, r.out)}` }, `Offline tests: ${r.detail}.`);
  for (const t of r.results.filter(t => t.outcome !== 'Passed')) console.log(`  failed  ${t.name}: ${t.message.split('\n')[0]}`);
  console.log(`Offline tests: ${r.detail}.`);
  if (!r.ok) process.exit(1);
}

// Merging is gated here, not left to the lead's reading of a wake: all four
// checks must have passed on the PR's current head with nothing uncommitted.
// The guard refuses a merge from a session's own shell.
function buildMerge(path, current, mod, job, save) {
  if (!job.pr) fail('no PR recorded for this build (altiora build pr --url ...)');
  if (job.status !== 'running') fail(`the build is ${job.status}; no merge until the owner says so`);
  let pr;
  try {
    pr = readPr(parsePr(job.pr));
  } catch (err) {
    fail(`couldn't read the PR: ${err.message}`);
  }
  if (pr.merged) {
    Object.assign(job, { merged: true, prDone: true, mergeCommit: pr.mergeCommit, mergedHead: pr.head });
    save();
    return console.log(`PR #${pr.number} is already merged. Run altiora build finish.`);
  }
  if (pr.state !== 'open') fail(`PR #${pr.number} is ${pr.state}`);
  const missing = checksFor(job, pr.head);
  if (missing.length) {
    appendEntry(path, { author: current.lead, kind: 'note', fields: { thread: job.thread, refused: 'build merge', pr: job.pr }, body: `Merge refused on ${pr.head.slice(0, 7)}: ${missing.map(c => `${c.label} ${c.why}`).join('; ')}.` });
    console.error(`Altiora refused this: not every check passed on the PR's current commit ${pr.head.slice(0, 7)}.`);
    for (const c of missing) console.error(`  ${c.label}: ${c.why}`);
    console.error('Run the missing checks on this commit (build check build, build check lint, build test, and the Reviewer), then merge again.');
    process.exit(1);
  }
  if (pr.mergeable === false) fail(`PR #${pr.number} has a merge conflict; that's a problem for the Fixer (altiora build try --problem conflict)`);
  let merged;
  try {
    merged = mergePr(parsePr(job.pr), pr.head);
  } catch (err) {
    fail(`GitHub refused the merge: ${err.message}`);
  }
  Object.assign(job, { merged: true, prDone: true, mergeCommit: merged.sha ?? null, mergedHead: pr.head });
  save();
  // The watcher would see the merge on its next poll and wake the lead to finish;
  // the lead already knows, so that news is marked seen here.
  markSeen(mod, [`merged:${pr.number}`]);
  appendEntry(path, { author: current.lead, kind: 'note', fields: { thread: job.thread, pr: job.pr }, body: `PR #${pr.number} squash-merged at ${String(merged.sha ?? '').slice(0, 7)}: build, lint, offline tests and review all passed on ${pr.head.slice(0, 7)}.` });
  console.log(`Merged PR #${pr.number}. Now run altiora build finish: it checks out main and makes the zip.`);
}

// The two clean endings. A zip only when all four checks passed, the PR is
// merged, and build, lint and the offline tests pass again on main at the
// merge. build finish makes the zip itself with the mod's pack step, so it is
// known to come from that commit. Otherwise "finished, not verified", no zip.
function buildFinish(path, current, mod, job, save) {
  if (flags.zip) fail('build finish makes the zip itself, from main at the merge; don\'t pass one');
  const s = readSpec(mod, job.thread);
  const pr = job.pr && !job.merged ? readPrSafe(job.pr) : null;
  if (pr?.merged) Object.assign(job, { merged: true, prDone: true, mergeCommit: pr.mergeCommit, mergedHead: pr.head });
  const missing = CHECKS.filter(c => !job.checks[c.id]?.ok).map(c => `${c.label}: ${job.checks[c.id]?.detail || 'not run'}`);
  if (!job.merged) missing.push(job.pr ? 'PR not merged' : 'no PR');

  let zip = null;
  let onMain = [];
  let onMainText = '';
  if (!missing.length) {
    const main = toMain(mod, job);
    if (main.error) missing.push(main.error);
    else {
      // A squash merge makes a new commit, but if main holds exactly the files
      // the checks passed on, running them again only costs minutes.
      // Only when every check passed on that very head, clean.
      const same = Boolean(job.mergedHead) && !checksFor(job, job.mergedHead).length && sameTree(mod, 'HEAD', job.mergedHead);
      if (same) onMainText = `same files as the checked PR head ${job.mergedHead.slice(0, 7)}, so build, lint and tests weren't run again`;
      else {
        onMain = [runCheck(mod, 'build'), runCheck(mod, 'lint'), runTests(mod, job.thread, 'main-run.trx')];
        const labels = ['Build on main', 'Lint on main', 'Offline tests on main'];
        onMain.forEach((r, i) => { if (!r.ok) missing.push(`${labels[i]}: ${r.detail}`); });
        onMainText = `build, lint and ${onMain[2].detail}`;
      }
      if (!missing.length) {
        const packed = pack(mod, job);
        if (packed.error) missing.push(`Pack: ${packed.error}`);
        else zip = packed.zip;
      }
    }
  }

  if (zip) {
    job.status = 'ready';
    job.ended = new Date().toISOString();
    job.zip = zip;
    job.mainCommit = head(mod);
    save();
    const proof = CHECKS.map(c => `${c.label}: ${job.checks[c.id].detail || 'passed'}`).concat(`On main at ${job.mainCommit.slice(0, 7)}: ${onMainText}`, `PR merged | ${job.pr}`, `Zip | ${zip}`);
    appendEntry(path, { author: current.lead, kind: 'progress', fields: { thread: job.thread, state: 'testing' }, body: `Build done and verified on main at ${job.mainCommit.slice(0, 7)}. Zip in ${zip}.` });
    const entry = appendEntry(path, {
      author: current.lead, kind: 'mail',
      fields: {
        thread: job.thread, urgency: 'normal', build: job.thread,
        question: `Ready for your in-game test: ${s?.title ?? job.thread}`,
        proposed: 'Start the guided test',
        option: ['Start the guided test', 'Later'],
        'why-now': 'The build passed every check and is waiting for the game.',
        'why-you': 'Only you can play it.',
        proof,
      },
      body: `${CHECKS.map(c => `${c.label}: ${job.checks[c.id].detail || 'passed'}`).join('\n')}\nOn main at ${job.mainCommit.slice(0, 7)}: ${onMainText}.\nPR merged: ${job.pr}\nZip: ${zip}\n\n${stats(job)}`,
    });
    // His "I'm in" is the guided test's first message: it starts a new session for it.
    markFresh(mod, 'test', 'the build finished and the guided test is next');
    console.log(`${entry.id}: "Ready for your in-game test" is in the owner's mailbox. Zip: ${zip}. Update your notes, then end your turn: the guided test runs in a fresh session.`);
    return;
  }

  job.status = 'unverified';
  job.ended = new Date().toISOString();
  save();
  appendEntry(path, { author: current.lead, kind: 'progress', fields: { thread: job.thread, state: 'blocked' }, body: `Build finished but not verified: ${missing.join('; ')}. No zip.` });
  const entry = appendEntry(path, {
    author: current.lead, kind: 'mail',
    fields: {
      thread: job.thread, urgency: 'normal',
      question: `Finished, not verified: ${s?.title ?? job.thread}. What next?`,
      proposed: 'Let me look at it',
      option: ['Let me look at it', 'Try again', 'Drop it'],
      'why-now': 'The crew is done but the build didn\'t earn a zip.',
      'why-you': 'A build that isn\'t verified never reaches the game without you.',
      ...(job.pr ? { proof: [`The pull request | ${job.pr}`] } : {}),
    },
    body: `Not verified:\n${missing.map(m => `- ${m}`).join('\n')}\n\nNo zip was made.\n\n${stats(job)}`,
  });
  console.log(`${entry.id}: "Finished, not verified" is in the owner's mailbox. No zip.`);
}

// Whether two commits hold the same files. False when either is unknown here.
function sameTree(mod, a, b) {
  if (!a || !b) return false;
  const tree = c => git(mod, ['rev-parse', '--verify', '--quiet', `${c}^{tree}`]);
  const x = tree(a);
  const y = tree(b);
  return x.code === 0 && y.code === 0 && x.out.trim() !== '' && x.out.trim() === y.out.trim();
}

// main, up to date, clean, with the merge in it.
function toMain(mod, job) {
  if (!isRepo(mod)) return { error: `${mod} isn't a git repo` };
  const dirty = changed(mod);
  if (dirty.length) return { error: `the mod folder has uncommitted changes: ${dirty.slice(0, 5).join(', ')}` };
  const sw = git(mod, ['switch', 'main']);
  if (sw.code !== 0) return { error: `couldn't switch to main: ${sw.err}` };
  if (hasOrigin(mod)) {
    const pull = git(mod, ['pull', '--ff-only', 'origin', 'main']);
    if (pull.code !== 0) return { error: `couldn't update main from origin: ${pull.err || pull.out}` };
  }
  if (job.mergeCommit && git(mod, ['merge-base', '--is-ancestor', job.mergeCommit, 'HEAD']).code !== 0) {
    return { error: `main doesn't contain the merge commit ${job.mergeCommit.slice(0, 7)}` };
  }
  return {};
}

// The mod's pack step (Kiln SDK: dotnet build -t:KilnPack), then the zip it made
// is copied into the staging folder.
function pack(mod, job) {
  const project = modProject(mod);
  const dotnet = process.env.ALTIORA_DOTNET ? [process.execPath, process.env.ALTIORA_DOTNET] : ['dotnet'];
  const started = Date.now() - 2000;
  const run = spawnSync(dotnet[0], [...dotnet.slice(1), 'build', project, '-t:KilnPack', '-nologo'], { cwd: mod, encoding: 'utf8' });
  if (run.error) return { error: `couldn't run dotnet: ${run.error.message}` };
  if (run.status !== 0) return { error: `dotnet build -t:KilnPack failed: ${(run.stdout + run.stderr).trim().split('\n').at(-1)}` };
  const made = findZips(mod).filter(f => statSync(f).mtimeMs >= started).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!made) return { error: 'the pack step ran but no new zip turned up in the mod folder' };
  mkdirSync(staging(), { recursive: true });
  const zip = join(staging(), basename(made));
  copyFileSync(made, zip);
  job.packed = made;
  return { zip };
}

function findZips(dir, depth = 0) {
  if (depth > 4) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (['.git', '.altiora', 'node_modules', 'obj'].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...findZips(p, depth + 1));
    else if (e.name.toLowerCase().endsWith('.zip')) out.push(p);
  }
  return out;
}

function readPrSafe(url) {
  try {
    return readPr(parsePr(url));
  } catch {
    // Offline or gh missing: finish falls back to what the watcher last saw.
    return null;
  }
}

// The lead's side of the guided test. Each result goes on the board the moment
// it is known, so the record is complete even if the session ends early.
function guidedTest() {
  const [sub, letter, verdict] = words;
  const { path, current: b, mod } = here();
  const note = (fields, body) => appendEntry(path, { author: b.lead, kind: 'note', fields, body });

  if (sub === 'start') {
    const build = one(flags.build);
    if (!build) fail('test start --build <label, e.g. 1.2.0-test.7> [--thread <name>] [--sheet <file>]');
    const thread = one(flags.thread) ?? readJob(mod)?.thread ?? '';
    let steps;
    if (flags.sheet) {
      const sheet = resolve(mod, one(flags.sheet));
      if (!existsSync(sheet)) fail(`${sheet} doesn't exist`);
      steps = parseSteps(readFileSync(sheet, 'utf8'));
    } else {
      const s = thread && readSpec(mod, thread);
      if (!s) fail('no --sheet and no spec to take the steps from (give --thread or --sheet)');
      steps = parseSteps(s.steps.map(x => `${x.letter}. ${x.text}`).join('\n'));
    }
    if (!steps.length) fail('no lettered steps found ("A. what to do. PASS: what he should see")');
    const bare = withoutCommand(steps);
    if (bare.length) fail(`steps with no command: ${bare.map(x => x.letter).join(', ')}. ${COMMAND_RULE}`);
    // The build has to be in the game before step A. Altiora looks, rather than
    // asking him.
    const running = liveSession(mod);
    if (running) fail(`${running.build} is still being tested; end it first`);
    const logFile = kilnLogPath(one(flags['log-file']));
    const id = modId(mod);
    if (id) {
      if (!existsSync(logFile)) fail(`can't read the log at ${logFile} to check ${id} ${build} is installed. Set "kilnLog" in settings.local.json, or pass --log-file <path>`);
      const installed = installCheck(readFileSync(logFile, 'utf8'), id, build);
      if (!installed.ok) fail(`not started: ${installed.problem}. Load it (guided-test skill, "Load the build"), then start again.`);
    }
    let session;
    try {
      session = newSession(mod, { thread, build, steps });
      session.install = id ? checkInstall(mod, session, logFile) : { skipped: 'no .csproj with a KilnModId in the mod folder' };
      writeResults(mod, session, { name: b.name, lead: b.lead });
      saveSession(mod, session);
    } catch (err) {
      fail(err.message);
    }
    const carried = session.steps.filter(x => x.from);
    if (thread) appendEntry(path, { author: b.lead, kind: 'progress', fields: { thread, state: 'testing', test: build }, body: `${session.install.line ? `Installed and ${session.install.state}, checked in kiln.log: ${session.install.log}\n` : ''}Guided test of ${build} started: steps ${session.steps.map(x => x.letter).join(', ')}.${carried.length ? ` Carried from the last test: ${carried.map(x => `${x.letter} (was ${x.from})`).join(', ')}.` : ''}` });
    if (session.install.line) console.log(`Installed: ${session.install.id} ${build} ${session.install.state} (kiln.log line ${session.install.line}).`);
    console.log(`Test session for ${build}: ${session.steps.length} steps${carried.length ? `, ${carried.length} carried from the last test` : ''}. Start with ${session.steps[0].letter}: ${session.steps[0].what}${howTo(session.steps[0], b.lead)}`);
    return;
  }

  if (sub === 'verify') return verifyTest(mod);

  const session = liveSession(mod);
  if (!session) fail('no test session is running here; start one with "altiora test start --build <label>"');
  const save = () => {
    writeResults(mod, session, { name: b.name, lead: b.lead });
    saveSession(mod, session);
  };

  if (sub === 'now') {
    if (letter) {
      if (!step(session, letter)) fail(`no step ${letter.toUpperCase()}`);
      session.focus = letter.toUpperCase();
      save();
    }
    const now = current(session);
    const c = counts(session);
    console.log(`${session.build}: ${session.status}. ${c.pass} pass, ${c.fail} fail, ${c.left} to go.`);
    if (now) console.log(`Now ${now.letter}: ${now.what}${now.pass ? ` PASS: ${now.pass}` : ''}${now.override ? ' (The owner overrode the proof for this step)' : ''}${howTo(now, b.lead)}`);
    return;
  }
  if (sub === 'evidence') {
    if (!letter || (!flags.log && !flags.file)) fail('test evidence <letter> --log "the whole line" [--log-file <path>] | --file <path>');
    let kept = '';
    try {
      if (flags.log) {
        const L = letter.toUpperCase();
        if (!session.steps.some(x => x.letter === L)) throw new Error(`no step ${L}`);
        const e = checkedLogLine(mod, session, L, one(flags.log), kilnLogPath(one(flags['log-file'])));
        addEvidence(session, L, e);
        kept = ` Line ${e.line} of kiln.log, copied to ${e.copy}.`;
      }
      if (flags.file) {
        const file = resolve(mod, one(flags.file));
        if (!existsSync(file)) fail(`${file} doesn't exist`);
        // One of the session's own pictures, filed by the app under the step it
        // pointed at, moves to the step it shows.
        const kept = relative(sessionDir(mod, session.build), file);
        for (const s of session.steps) {
          if (s.letter !== letter.toUpperCase() && !s.result) s.evidence = s.evidence.filter(e => e.file !== kept);
        }
        addEvidence(session, letter, { kind: 'file', file: keepFile(mod, session, letter.toUpperCase(), file) });
      }
    } catch (err) {
      fail(err.message);
    }
    save();
    console.log(`Evidence kept for ${letter.toUpperCase()}.${kept}`);
    return;
  }
  if (sub === 'seen') {
    if (!letter || !flags.file || !flags.verdict || !flags.says) fail('test seen <letter> --file <path> --verdict matches|differs|unclear --says "what the shot-checker saw"');
    const file = relative(sessionDir(mod, session.build), resolve(mod, one(flags.file)));
    try {
      seen(session, letter.toUpperCase(), file, { says: one(flags.says), verdict: one(flags.verdict) });
    } catch (err) {
      fail(err.message);
    }
    save();
    console.log(`Kept with ${letter.toUpperCase()}: what the shot-checker saw in ${file.replace(/\\/g, '/')}.`);
    return;
  }
  if (sub === 'step') {
    if (!letter || !['pass', 'fail'].includes(verdict)) fail('test step <letter> pass|fail [--note "..."] [--critical yes]');
    let s;
    try {
      s = record(session, letter, { result: verdict.toUpperCase(), note: one(flags.note) ?? '', critical: one(flags.critical) === 'yes' });
    } catch (err) {
      fail(err.message);
    }
    save();
    const proof = s.evidence.filter(e => e.file).map(e => `Step ${s.letter} | ${relative(mod, join(sessionDir(mod, session.build), e.file)).replace(/\\/g, '/')}`);
    note({ thread: session.thread, test: session.build, step: s.letter, result: s.result, ...(proof.length ? { proof } : {}) },
      `${s.letter}: ${s.result}. ${s.what}${evidenceText(s) ? `\nEvidence: ${evidenceText(s)}` : ''}${s.note ? `\n${s.note}` : ''}${s.critical ? '\nCritical: the test stops here for a fix.' : s.result === 'FAIL' ? '\nNot critical: recorded, and it goes on the next test sheet.' : ''}`);
    const next = current(session);
    if (s.critical) return console.log(`${s.letter} FAIL is critical. The session is paused: build the fix now, load it, then "altiora test resume".`);
    console.log(next ? `${s.letter}: ${s.result}. Next ${next.letter}: ${next.what}${howTo(next, b.lead)}` : `${s.letter}: ${s.result}. That was the last step: "altiora test end".`);
    return;
  }
  if (sub === 'resume') {
    try {
      resumeSession(session);
    } catch (err) {
      fail(err.message);
    }
    save();
    const now = current(session);
    note({ thread: session.thread, test: session.build }, `Fix loaded; the test picks up at ${now?.letter ?? 'the end'}.`);
    console.log(now ? `Back to ${now.letter}: ${now.what}${howTo(now, b.lead)}` : 'Every step has a result: "altiora test end".');
    return;
  }
  if (sub === 'end') return endTest(path, b, mod, session, save);
  fail('test start|now|evidence|seen|step|resume|end|verify');
}

function endTest(path, b, mod, session, save) {
  endSession(session);
  save();
  const c = counts(session);
  const failed = session.steps.filter(s => s.result === 'FAIL');
  const fix = failed.length > 0 && one(flags['fix-build']) !== 'no';
  const table = session.steps.map(s => `${s.letter}. ${s.what}: ${s.result ?? 'not run'}${evidenceText(s) ? ` (${evidenceText(s)})` : ''}`).join('\n');
  const overrides = session.steps.filter(s => s.override);
  markFresh(mod, 'routine', 'the guided test ended');
  const headline = `Test results: ${session.build}, ${c.pass} pass, ${c.fail} fail${c.left ? `, ${c.left} not run` : ''}.${fix ? ' Fix build started' : ''}`;
  const entry = appendEntry(path, {
    author: b.lead, kind: 'mail',
    fields: {
      thread: session.thread, urgency: c.fail || c.left ? 'normal' : 'low', test: session.build,
      question: headline,
      proposed: 'Nothing needed',
      option: fix ? ['Nothing needed', 'Stop the fix build'] : ['Nothing needed'],
      'why-now': 'The test session has ended.',
      'why-you': failed.length ? `So you know ${failed.map(s => s.letter).join(', ')} failed. Nothing needs you now.` : 'For your information.',
      proof: [
        `Results, ${c.pass + c.fail} of ${session.steps.length} steps with checked proof | ${relative(mod, resultsPath(mod, session.build)).replace(/\\/g, '/')}`,
        `Test session | ${relative(mod, join(sessionDir(mod, session.build), 'session.json')).replace(/\\/g, '/')}`,
      ],
    },
    body: `${fix ? `The fix build for ${failed.map(s => s.letter).join(', ')} starts now. Those steps go on the next test sheet.\n\n` : ''}${table}${overrides.length ? `\n\nProof overridden by you: ${overrides.map(s => s.letter).join(', ')}. These block a release until they have real evidence.` : ''}${logHashes(session)}`,
  });
  if (session.thread) appendEntry(path, { author: b.lead, kind: 'progress', fields: { thread: session.thread, state: fix ? 'building' : 'testing' }, body: fix ? `Test of ${session.build} ended with ${c.fail} fail. Fix build next.` : `Test of ${session.build} ended: ${c.pass} pass.` });
  console.log(`${entry.id}: "${headline}" is in the owner's mailbox.${fix ? ' Start the fix build (build skill): the failed steps join the next test automatically.' : ''}`);
}

// What the owner types for a step, or that the lead fires it: said with every step.
function howTo(s, lead) {
  const parts = [];
  if (s.type?.length) parts.push(`He types: ${s.type.map(c => `\`${c}\``).join(', then ')}`);
  if (s.fires) parts.push(`${lead} fires this`);
  if (s.none) parts.push(`No command: ${s.none}`);
  return parts.length ? `\n${parts.join('. ')}.` : '';
}

// The kiln.log copies' hashes, in the mail itself, so a later change to the
// copies or to RESULTS.md shows up against the board.
function logHashes(session) {
  const logs = (session.logs ?? []).map(l => `${l.file.split('/').pop()} SHA-256 ${session.proof?.files?.[l.file]?.sha256 ?? 'missing'}`);
  return `\n\nProof sheet: RESULTS.md, with every log line Altiora found in kiln.log.${logs.length ? ` kiln.log copies: ${logs.join('; ')}.` : ' No log lines were kept.'}`;
}

// Checks a session's RESULTS.md again: the last session, or the one named.
function verifyTest(mod) {
  const build = one(flags.build);
  const session = build ? readSession(mod, build) : lastSession(mod);
  if (!session) fail(build ? `no test session for ${build}` : 'no test sessions here');
  const r = verify(mod, session);
  for (const line of r.checked) console.log(`ok   ${line}`);
  for (const line of r.problems) console.log(`BAD  ${line}`);
  if (!r.ok) fail(`${session.build}: ${r.problems.length} problem(s) with the proof.`);
  console.log(`${session.build}: the proof checks out (${r.checked.length} checks).`);
}

function parseArgs(args) {
  const words = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) {
      words.push(args[i]);
      continue;
    }
    const key = args[i].slice(2);
    // Switches that take no value.
    if (['now'].includes(key)) {
      flags[key] = true;
      continue;
    }
    const text = args[++i];
    if (text === undefined) fail(`--${key} needs a value`);
    flags[key] = key in flags ? [].concat(flags[key], text) : text;
  }
  return { words, flags };
}

function one(text) {
  return Array.isArray(text) ? text.at(-1) : text;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
