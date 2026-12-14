// Slash commands the owner types in Talk. The app runs them itself and shows the
// answer in the pane as a grey line: nothing reaches the agent, so a command
// costs no tokens. Some end in a message to the agent (/wake, /spec, /pass),
// and those say so. A line starting // is sent to the agent as plain text.
//
// [who] is the person whose pane he typed in, unless the first word names
// someone else: /restart Hazel fast-spec.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { setTimeout as sleepMs } from 'node:timers/promises';
import { findProject, modFolder } from '../lib/projects.js';
import { claude, contextCap, contextSize, listSessions, markFresh, modelFor, readPrefs, savePrefs, savedSession, sessionState, transcriptPath } from '../lib/sessions.js';
import { lineFor, interrupt } from '../lib/live.js';
import { createNotes, notesPath } from '../lib/notes.js';
import { writeAtomic } from '../lib/files.js';
import { usage, readJob, minutesRun, overLimit, CHECKS } from '../lib/build.js';
import { liveSession, lastSession, current, counts } from '../lib/guided.js';
import { specThreads, gate, approvalOn, pendingQuestion } from '../lib/spec.js';
import { listSops, readSop, newSop, sopPath, validSop } from '../lib/sops.js';
import { trials, openTrial, startTrial, endTrial } from '../lib/trials.js';
import { sharedLines } from '../lib/share.js';
import { send as sendKiln, wait as waitKiln, describe as describeKiln } from '../lib/kiln.js';
import { talk, target } from './watcher.js';

const MODELS = /^(sonnet|opus|haiku|fable|claude-[a-z0-9.-]+)$/;
const PHASES = ['spec', 'build', 'test', 'routine'];

export const COMMANDS = [
  { name: 'restart', args: '[who] [sop|none] [now]', what: 'Ends the session and starts a fresh one, on the SOP if you name one. "now" stops a turn in progress first.' },
  { name: 'sops', args: '', what: 'The SOPs you can try, and who is on which.' },
  { name: 'sop', args: '<name> | new <name> [from <base>]', what: 'Shows an SOP, or makes a new one (a copy of <base>, or a blank to fill in).' },
  { name: 'trial', args: 'start <label> | end pass|fail [note]', what: 'Times and costs one run of a lead, for comparing SOPs.' },
  { name: 'trials', args: '[who or mod]', what: 'Past trials side by side: SOP, model, minutes, usage, result.' },
  { name: 'model', args: '[who] <sonnet|opus|haiku|fable|default> [phase]', what: 'The model for that session\'s next fresh start.' },
  { name: 'cap', args: '[who] <tokens|default>', what: 'Context size that forces a fresh start (150k unless set).' },
  { name: 'context', args: '[who]', what: 'Tokens in the session\'s context now, against its cap.' },
  { name: 'usage', args: '', what: 'Your 5-hour window and when it resets.' },
  { name: 'team', args: '', what: 'Who is working, idle, waiting on you or asleep.' },
  { name: 'waiting', args: '', what: 'What is waiting on you, oldest first.' },
  { name: 'status', args: '[who or mod]', what: 'Where a mod stands: spec checks, build, test step.' },
  { name: 'stop', args: '[who]', what: 'Stops the turn in progress, like the Stop button.' },
  { name: 'sleep', args: '[who] [now]', what: 'Ends the session. The next message wakes it on the same conversation.' },
  { name: 'wake', args: '<who> [message]', what: 'Wakes someone, with a message if you give one.' },
  { name: 'spec', args: '<title>', what: 'Tells the lead to start a spec interview for <title>.' },
  { name: 'picks', args: '', what: '"Use your picks for the rest" in a spec interview.' },
  { name: 'pass', args: '[note]', what: 'Gives the lead PASS for the test step you are on.' },
  { name: 'fail', args: '[note]', what: 'Gives the lead FAIL for the test step you are on.' },
  { name: 'kiln', args: '<command>', what: 'Runs a Kiln console command in the game and shows the answer.' },
  { name: 'note', args: '[who] <text>', what: 'Adds a line to the session\'s notes, under Decided by the owner.' },
  { name: 'share', args: '<path>', what: 'Shares a file or folder on this PC, like the + menu.' },
  { name: 'help', args: '[command]', what: 'This list, or one command.' },
];

// Words, with "double quotes" holding a name or note that has spaces. rest is
// the line after the command word, as typed, for paths and notes.
export function parse(text) {
  const line = String(text ?? '').trim();
  if (!line.startsWith('/') || line.startsWith('//')) return null;
  const m = /^\/(\S+)\s*([\s\S]*)$/.exec(line);
  const words = [...m[2].matchAll(/"([^"]*)"|(\S+)/g)].map(w => w[1] ?? w[2]);
  return { name: m[1].toLowerCase(), words, rest: m[2].trim() };
}

class Refused extends Error {}
const refuse = text => { throw new Refused(text); };

// The first word if it names someone, else the pane's person.
function who(words, pane) {
  const named = words.length ? target(words[0]) : null;
  if (named) return { to: named, words: words.slice(1) };
  const to = target(pane);
  if (!to) refuse(`no one called ${pane}`);
  return { to, words };
}

function rest(text, skip) {
  let s = text;
  for (let i = 0; i < skip; i++) s = s.replace(/^\s*("[^"]*"|\S+)/, '');
  return s.trim();
}

function lead(to) {
  if (to.role !== 'lead') refuse(`${to.who} isn't a mod lead`);
  const board = findProject(to.project);
  return { board, mod: modFolder(board) };
}

// What the session is doing now: on the app's live line or in the background.
function doing(to) {
  const line = lineFor(to.folder);
  if (line) return { line, state: line.working ? 'working' : 'idle' };
  return sessionState(to.folder, listSessions());
}

const k = n => `${Math.round(n / 1000)}k`;

function readTokens(word) {
  const m = /^(\d+(?:\.\d+)?)(k?)$/i.exec(String(word ?? ''));
  return m ? Math.round(Number(m[1]) * (m[2] ? 1000 : 1)) : null;
}

function whenResets(at) {
  if (at == null) return 'unknown';
  const ms = typeof at === 'number' && at < 1e12 ? at * 1000 : Date.parse(at);
  return Number.isNaN(ms) ? String(at) : new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function restart(words, pane) {
  const { to, words: left } = who(words, pane);
  const now = left.includes('now');
  const sop = left.find(w => w !== 'now') ?? null;
  if (sop && sop !== 'none' && !readSop(sop)) refuse(validSop(sop) ? `no SOP called ${sop}. /sops lists them` : `"${sop}" isn't an SOP name or a person`);
  const state = doing(to);
  if (state.state === 'working' && !now) refuse(`${to.who} is mid-turn. /restart ${to.who}${sop ? ` ${sop}` : ''} now stops the turn first.`);
  if (sop) savePrefs(to.folder, { sop: sop === 'none' ? null : sop });
  const on = readPrefs(to.folder).sop;
  const saved = savedSession(to.folder);
  if (!saved) return `${to.who} has no session yet. ${on ? `The first message starts one on the SOP ${on}.` : 'The first message starts one.'}`;
  if (state.state === 'working' && state.line) interrupt(state.line);
  markFresh(to.folder, saved.phase ?? 'routine', `The owner restarted it from Talk${on ? ` on the SOP ${on}` : ''}`);
  talk(to.who, `The owner restarted you from Talk${on ? ` to try the SOP "${on}"` : ''}. Pick up where your notes and board leave off, and tell him in one line where that is.`);
  return `Restarting ${to.who} on a fresh session (${modelFor(saved.phase ?? 'routine', to.folder)}${on ? `, SOP ${on}` : ', no SOP'}).${state.state === 'working' ? ' Its turn was stopped first.' : ''}`;
}

function sops() {
  const all = listSops();
  if (!all.length) return `No SOPs yet. /sop new <name> makes one${sopPath('x') ? ` in ${sopPath('x').replace(/x\.md$/, '')}` : ''}.`;
  return all.map(s => `- **${s.name}**: ${s.summary || '(no description)'}`).join('\n');
}

function sop(words) {
  if (!words.length) refuse('/sop <name>, or /sop new <name> [from <base>]');
  if (words[0] === 'new') {
    if (!words[1]) refuse('/sop new <name> [from <base>]');
    const from = words[2] === 'from' ? words[3] : null;
    return `Made ${newSop(words[1], from)}. Open it from the Library tab, or any editor, to write it.`;
  }
  const text = readSop(words[0]);
  if (!text) refuse(`no SOP called ${words[0]}. /sops lists them`);
  return `**${words[0]}** (${sopPath(words[0])})\n\n${text}`;
}

function trial(words, pane, rawRest) {
  const { to, words: left } = who(words.slice(1), pane);
  if (words[0] === 'start') {
    const label = rest(rawRest, 1 + (left.length < words.length - 1 ? 1 : 0));
    if (!label) refuse('/trial start <label>');
    const saved = savedSession(to.folder);
    const t = startTrial({ who: to.who, label, project: to.project ?? null, sop: readPrefs(to.folder).sop ?? null, model: saved?.model ?? modelFor(saved?.phase ?? 'routine', to.folder), usage: usage() });
    return `Trial "${label}" started for ${to.who}: ${t.sop ? `SOP ${t.sop}` : 'no SOP'}, ${t.model}, window at ${t.usage ?? '?'}%.`;
  }
  if (words[0] === 'end') {
    const result = left[0];
    if (!['pass', 'fail'].includes(result)) refuse('/trial end pass|fail [note]');
    const note = rest(rawRest, 2 + (left.length < words.length - 1 ? 1 : 0));
    const open = openTrial(to.who);
    let tries = null, steps = null;
    if (open && to.role === 'lead') {
      const { mod } = lead(to);
      const job = readJob(mod);
      if (job && job.started >= open.at) tries = Object.keys(job.tries).length;
      const test = lastSession(mod);
      if (test && test.started >= open.at) steps = counts(test);
    }
    const t = endTrial({ who: to.who, result, note, tries, steps, usage: usage() });
    const e = t.end;
    return `Trial "${t.label}" ended: **${result.toUpperCase()}** in ${e.minutes} min, ${e.spent != null ? `${e.spent}% of the window` : e.windowReset ? 'usage unknown (the window reset)' : 'usage not read'}${tries != null ? `, ${tries} problems needed tries` : ''}${steps ? `, test ${steps.pass} pass / ${steps.fail} fail` : ''}.`;
  }
  refuse('/trial start <label>, or /trial end pass|fail [note]');
}

function trialsTable(words) {
  const want = words[0] ? target(words[0]) : null;
  if (words[0] && !want) refuse(`no one called ${words[0]}`);
  const rows = trials().filter(t => !want || t.who === want.who);
  if (!rows.length) return 'No trials yet. /trial start <label> begins one.';
  const cell = s => String(s ?? '').replace(/\|/g, '/');
  return [
    '| Started | Lead | Label | SOP | Model | Min | Usage % | Tries | Test | Result |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows.slice(0, 30).map(t => {
      const e = t.end;
      return `| ${new Date(t.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} | ${cell(t.who)} | ${cell(t.label)} | ${cell(t.sop ?? '-')} | ${cell(t.model)} | ${e ? e.minutes : 'running'} | ${e?.spent ?? '-'} | ${e?.tries ?? '-'} | ${e?.steps ? `${e.steps.pass}/${e.steps.fail}` : '-'} | ${e ? e.result.toUpperCase() : '-'} |`;
    }),
  ].join('\n');
}

function model(words, pane) {
  const { to, words: left } = who(words, pane);
  const [name, phase] = left;
  if (!name) return `${to.who}: ${PHASES.map(p => `${p} ${modelFor(p, to.folder)}`).join(', ')}.`;
  if (phase && !PHASES.includes(phase)) refuse(`phase is one of ${PHASES.join(', ')}`);
  const own = readPrefs(to.folder);
  if (name === 'default') {
    if (phase) {
      const models = { ...own.models };
      delete models[phase];
      savePrefs(to.folder, { models: Object.keys(models).length ? models : null });
    } else savePrefs(to.folder, { model: null, models: null });
    return `${to.who} is back on the settings.json model${phase ? ` for ${phase}` : 's'} from the next fresh start.`;
  }
  if (!MODELS.test(name)) refuse(`"${name}" isn't a model. Try sonnet, opus, haiku or fable`);
  if (phase) savePrefs(to.folder, { models: { ...own.models, [phase]: name } });
  else savePrefs(to.folder, { model: name, models: null });
  return `${to.who}'s next fresh session runs on ${name}${phase ? ` for ${phase} work` : ''}. /restart ${to.who} to start one now.`;
}

function cap(words, pane) {
  const { to, words: left } = who(words, pane);
  if (!left[0]) return `${to.who} restarts past ${k(contextCap(to.folder))} tokens of context.`;
  if (left[0] === 'default') {
    savePrefs(to.folder, { cap: null });
    return `${to.who} is back on the usual cap, ${k(contextCap(to.folder))}.`;
  }
  const n = readTokens(left[0]);
  if (!n || n < 30000 || n > 900000) refuse('the cap is tokens between 30k and 900k, like 120k');
  savePrefs(to.folder, { cap: n });
  return `${to.who} now restarts past ${k(n)} tokens of context.`;
}

function context(words, pane) {
  const { to } = who(words, pane);
  const saved = savedSession(to.folder);
  if (!saved?.sessionId) return `${to.who} has no session yet.`;
  const size = contextSize(transcriptPath(saved.sessionId));
  const limit = contextCap(to.folder);
  return `${to.who}: ${k(size)} of ${k(limit)} tokens (${Math.round(size / limit * 100)}%)${saved.fresh ? ', marked for a fresh start' : ''}.`;
}

function usageLine() {
  const u = usage();
  if (u?.percent == null) return 'No usage reading yet. It shows once a session has drawn its status line.';
  const age = Math.round((Date.now() - Date.parse(u.at)) / 60000);
  return `5-hour window: **${Math.round(u.percent)}%**, resets at ${whenResets(u.resetsAt)}. Read ${age < 1 ? 'just now' : `${age} min ago`}.`;
}

function teamLines(app) {
  return app.state().team.rows.map(r => `- **${r.who}** (${r.role === 'lead' ? r.name : r.name ?? r.role}): ${r.state}${r.doing ? `. ${r.doing}` : ''}${r.mailWaiting ? `. ${r.mailWaiting} mail waiting` : ''}`).join('\n');
}

function waitingLines(app) {
  const open = app.state().mail.filter(m => !m.reply && !m.fyi);
  if (!open.length) return 'Nothing is waiting on you.';
  return open.map(m => `- ${m.lead ?? m.projectId}: ${m.question} (${m.id}, sent ${new Date(m.sent).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })})`).join('\n');
}

function status(words, pane) {
  const to = words[0] ? target(words[0]) : target(pane);
  if (!to) refuse(`no one called ${words[0]}`);
  const { board, mod } = lead(to);
  const out = [`**${board.name}** (${to.who})`];
  const thread = specThreads(mod).at(-1);
  if (thread) {
    const g = gate(mod, thread, approvalOn(board, thread));
    const passed = g.checks.filter(c => c.ok).length;
    const next = g.checks.find(c => !c.ok);
    out.push(`- Spec ${thread}: ${passed} of ${g.checks.length} checks${next ? `, next: ${next.name} (${next.detail})` : ', approved'}${pendingQuestion(mod, thread) ? '. A question is waiting on you' : ''}`);
  }
  const job = readJob(mod);
  if (job) {
    const ok = CHECKS.filter(c => job.checks[c.id]?.ok).length;
    out.push(`- Build ${job.thread}: ${job.status}, ${ok} of ${CHECKS.length} checks, ${minutesRun(job)} min${job.status === 'running' && overLimit(job) ? ', over its limit' : ''}${job.pr ? `, ${job.pr}` : ''}`);
  }
  const test = liveSession(mod) ?? lastSession(mod);
  if (test) {
    const c = counts(test);
    const now = current(test);
    out.push(`- Test ${test.build}: ${test.status}, ${c.pass} pass, ${c.fail} fail, ${c.left} left${now && test.status !== 'ended' ? `. On ${now.letter}: ${now.what}` : ''}`);
  }
  if (out.length === 1) out.push('- No spec, build or test yet.');
  return out.join('\n');
}

function stop(words, pane) {
  const { to } = who(words, pane);
  const line = lineFor(to.folder);
  if (!line?.working) refuse(`${to.who} isn't on a turn the app can stop`);
  interrupt(line);
  return `Stopped ${to.who}'s turn.`;
}

function sleep(words, pane) {
  const { to, words: left } = who(words, pane);
  const now = left.includes('now');
  const state = doing(to);
  if (state.state === 'working' && !now) refuse(`${to.who} is mid-turn. /sleep ${to.who} now stops the turn first.`);
  if (state.line) {
    if (state.line.working) interrupt(state.line);
    state.line.child.stdin.end();
    return `${to.who} is going to sleep. The next message wakes them on the same conversation.`;
  }
  if (!state.row?.pid) return `${to.who} is already asleep.`;
  const r = claude(['stop', state.row.id], to.folder);
  if (r.code !== 0) refuse(`couldn't stop ${to.who}: ${(r.err || r.out).trim()}`);
  return `${to.who} is asleep. The next message wakes them on the same conversation.`;
}

function wake(words, rawRest) {
  const to = words[0] ? target(words[0]) : null;
  if (!to) refuse(words[0] ? `no one called ${words[0]}` : '/wake <who> [message]');
  const text = rest(rawRest, 1);
  talk(to.who, text || 'The owner woke you from Talk. Pick up where your notes and board leave off.');
  return `Woke ${to.who}${text ? ' with your message' : ''}.`;
}

function spec(pane, rawRest) {
  const to = target(pane);
  lead(to);
  if (!rawRest) refuse('/spec <title>, like /spec Living Larder 1.4 Drinks');
  talk(to.who, `The owner typed /spec in Talk: start a spec for "${rawRest}". Pick the thread name and run the interview the spec skill's way.`);
  return `Asked ${to.who} to start a spec for "${rawRest}".`;
}

function picks(pane) {
  const to = target(pane);
  const { mod } = lead(to);
  if (!specThreads(mod).some(t => pendingQuestion(mod, t))) refuse(`${to.who} has no spec question waiting on you`);
  talk(to.who, 'Use your picks for the rest');
  return `Told ${to.who} to use their picks for the rest.`;
}

function step(result, pane, rawRest) {
  const to = target(pane);
  const { mod } = lead(to);
  const test = liveSession(mod);
  const now = test && current(test);
  if (!now) refuse(`${to.who} has no test step open`);
  talk(to.who, `Step ${now.letter} (${now.what}): ${result}, the owner says from Talk.${rawRest ? ` ${rawRest}` : ''}`);
  return `Gave ${to.who} ${result} for step ${now.letter}.`;
}

async function kiln(rawRest) {
  if (!rawRest) refuse('/kiln <command>, like /kiln creative time dusk');
  let sent;
  try {
    sent = sendKiln([rawRest]);
  } catch (err) {
    refuse(err.message);
  }
  // Polled with the event loop free: the app is also the clock and the wake queue.
  for (let i = 0; i < 40; i++) {
    const answer = waitKiln(sent.name, sent.folder, { seconds: 0 });
    if (answer) return '```\n' + describeKiln(answer, { logLines: 15 }).text + '\n```';
    await sleepMs(500);
  }
  return `Sent. Kiln hasn't answered in 20 s; the game may be loading. \`altiora kiln result ${sent.name}\` picks it up later.`;
}

function note(words, pane, rawRest) {
  const named = words.length > 1 ? target(words[0]) : null;
  const to = named ?? target(pane);
  const text = named ? rest(rawRest, 1) : rawRest;
  if (!text) refuse('/note [who] <text>');
  const path = existsSync(notesPath(to.folder)) ? notesPath(to.folder) : createNotes(to.folder, to.who, to.role);
  const lines = readFileSync(path, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const entry = `- ${new Date().toISOString().slice(0, 10)}: ${text} (The owner, from Talk)`;
  const at = lines.findIndex(l => /^##\s+Decided by the owner/i.test(l));
  if (at < 0) lines.push('', '## Decided by the owner', entry);
  else {
    let end = at + 1;
    while (end < lines.length && !/^##\s/.test(lines[end])) end++;
    while (end > at + 1 && !lines[end - 1].trim()) end--;
    lines.splice(end, 0, entry);
  }
  writeAtomic(path, lines.join('\n'));
  return `Added to ${to.who}'s notes. They read it at their next start.`;
}

function share(pane, rawRest) {
  const to = target(pane);
  const path = rawRest.replace(/^"(.*)"$/, '$1');
  if (!path || !isAbsolute(path)) refuse('/share <full path>, like /share C:\\Dev\\_library\\context\\_all\\foods.md');
  if (!existsSync(path)) refuse(`${path} isn't there`);
  talk(to.who, sharedLines([{ path, kind: statSync(path).isDirectory() ? 'folder' : 'file' }]));
  return `Shared ${path} with ${to.who}.`;
}

function help(words) {
  if (words[0]) {
    const c = COMMANDS.find(x => x.name === words[0].replace(/^\//, '').toLowerCase());
    if (!c) refuse(`no /${words[0]}`);
    return `\`/${c.name}${c.args ? ' ' + c.args : ''}\`\n${c.what}`;
  }
  return COMMANDS.map(c => `- \`/${c.name}${c.args ? ' ' + c.args : ''}\`: ${c.what}`).join('\n') + '\n\nStart a line with // to send it to the agent as it is.';
}

// app: { state, logError } from server.js. A refusal, or anything a command's
// own checks throw (a taken SOP name, a trial already running), shows in the
// pane; anything else is logged too.
export async function run(text, pane, app) {
  const cmd = parse(text);
  if (!cmd) return { ok: false, text: 'not a command' };
  const { name, words, rest: raw } = cmd;
  const table = {
    restart: () => restart(words, pane),
    sops: () => sops(),
    sop: () => sop(words),
    trial: () => trial(words, pane, raw),
    trials: () => trialsTable(words),
    model: () => model(words, pane),
    cap: () => cap(words, pane),
    context: () => context(words, pane),
    usage: () => usageLine(),
    team: () => teamLines(app),
    waiting: () => waitingLines(app),
    status: () => status(words, pane),
    stop: () => stop(words, pane),
    sleep: () => sleep(words, pane),
    wake: () => wake(words, raw),
    spec: () => spec(pane, raw),
    picks: () => picks(pane),
    pass: () => step('PASS', pane, raw),
    fail: () => step('FAIL', pane, raw),
    kiln: () => kiln(raw),
    note: () => note(words, pane, raw),
    share: () => share(pane, raw),
    help: () => help(words),
  };
  if (!table[name]) return { ok: false, text: `/${name} isn't a command. /help lists them; start with // to send the line to ${pane} as it is.` };
  try {
    return { ok: true, text: await table[name]() };
  } catch (err) {
    if (!(err instanceof Refused)) app.logError?.(`/${name}`, err);
    return { ok: false, text: err.message };
  }
}
