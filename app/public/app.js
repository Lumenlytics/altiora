// Draws the mailbox, the Talk pane, the rules, the open item and the live team
// from /api/state, and refetches whenever the server says something changed.

const $ = id => document.getElementById(id);
let data = null;
// { type: 'mail', project, id } | { type: 'board', project } | { type: 'file', project, path, back }
// | { type: 'talk', who, panes } | { type: 'rules' }
// Talk shows one person, or two side by side: panes lists them left to right,
// and who is the one he last typed in or clicked.
let open = null;
let mode = 'mail';
let replying = false;
const talks = {};     // each open conversation, as /api/talk returned it, per person
const sendingTo = new Set();

// Two people side by side only where there's room for both.
const wide = matchMedia('(min-width: 1100px)');
const shownPanes = () => open?.type !== 'talk' ? [] : wide.matches ? open.panes : [open.who];
const splitOn = () => shownPanes().length > 1;
const talking = who => shownPanes().includes(who);
const paneOf = who => [...document.querySelectorAll('#view .talk-pane')].find(p => p.dataset.who === who);
const part = (who, name) => paneOf(who)?.querySelector(`[data-part="${name}"]`);
// The person a button or box belongs to: its pane, or the one in front.
const whoOf = el => el?.closest?.('.talk-pane')?.dataset.who ?? open?.who;

const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function toDate(time) {
  const [day, clock, off] = time.split(' ');
  return new Date(`${day}T${clock}:00${off}`);
}

function waited(time) {
  const mins = Math.max(0, Math.round((Date.now() - toDate(time)) / 60000));
  if (mins < 60) return `${mins} m`;
  const hours = Math.floor(mins / 60);
  return hours < 48 ? `${hours} h ${mins % 60} m` : `${Math.floor(hours / 24)} d`;
}

function clock(date) {
  return date.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' +
    date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

const shortTime = time => toDate(time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const cap = text => text.charAt(0).toUpperCase() + text.slice(1);

// The page started before a restart keeps running the old code, so a fix he
// was told is in wouldn't show. Reload once the server runs a new commit,
// unless he's typing (drafts are kept, but focus and the caret aren't).
let loadedCommit = null;

async function refresh() {
  data = await (await fetch('/api/state')).json();
  loadedCommit ??= data.code.running;
  if (data.code.running !== loadedCommit && !document.activeElement?.matches('textarea, input')) {
    location.reload();
    return;
  }
  // A link straight to a view opens it on the phone too, not the list behind it.
  if (!open) {
    open = fromHash();
    if (open) {
      phoneOpened = true;
      if (mode === 'talk') document.body.dataset.tab = 'talk';
    }
  }
  if (open?.type === 'talk') prunePanes();
  if (!open || !stillThere(open)) open = defaultOpen();
  render();
}

// Someone gone from the team leaves their pane, not the whole Talk view.
function prunePanes() {
  open.panes = open.panes.filter(w => data.team.rows.some(r => r.who === w));
  if (!open.panes.includes(open.who)) open.who = open.panes[0];
}

// A link straight to a view: #talk/Hazel, #talk/Bossbot 9000+Hazel (side by side),
// #specs, #spec/living-larder/foods-1.3.
function fromHash() {
  const [view, a, b] = decodeURIComponent(location.hash.slice(1)).split('/');
  if (view === 'talk' && a) {
    mode = 'talk';
    const panes = a.split('+').filter(Boolean).slice(0, 2);
    return { type: 'talk', who: panes[0], panes };
  }
  if (view === 'specs') { mode = 'specs'; return { type: 'specs' }; }
  if (view === 'video') { mode = 'video'; return { type: 'video' }; }
  if (view === 'library') { mode = 'library'; return { type: 'library' }; }
  if (view === 'spec' && b) { mode = 'specs'; return { type: 'spec', project: a, thread: b }; }
  if (view === 'board' && a) return { type: 'board', project: a };
  return null;
}

function defaultOpen() {
  if (mode === 'talk') return rememberedTalk();
  if (mode === 'rules') return { type: 'rules' };
  if (mode === 'specs') return { type: 'specs' };
  if (mode === 'video') return { type: 'video' };
  if (mode === 'library') return { type: 'library' };
  const first = data.mail.find(m => !m.reply);
  if (first) return { type: 'mail', project: first.projectId, id: first.id };
  return data.boards[0] ? { type: 'board', project: data.boards[0].project } : null;
}

function stillThere(o) {
  if (o.type === 'mail') return data.mail.some(m => m.projectId === o.project && m.id === o.id);
  if (o.type === 'talk') return o.panes.length > 0;
  if (o.type === 'rules' || o.type === 'file' || o.type === 'specs' || o.type === 'video' || o.type === 'library' || o.type === 'libfile') return true;
  if (o.type === 'spec') return Boolean(findSpec(o.project, o.thread));
  return data.boards.some(b => b.project === o.project);
}

function render() {
  const count = data.waiting;
  $('waiting-count').innerHTML = count ? `<span class="dot pink"></span>${count} waiting on you` : '';
  $('tab-count').textContent = count || '';
  $('clock').textContent = clock(new Date());
  // Which Altiora code is live: off main, changed files, or the app running older code.
  $('code-banner').hidden = !data.code?.warnings.length;
  $('code-banner').textContent = (data.code?.warnings ?? []).join(' ');
  const counts = {};
  for (const r of data.team.rows) counts[r.state] = (counts[r.state] ?? 0) + 1;
  $('team-count').textContent = ['working', 'idle', 'asleep'].filter(k => counts[k]).map(k => `${counts[k]} ${k}`).join(' · ');
  document.body.dataset.mode = mode;
  document.body.toggleAttribute('data-split', splitOn());
  drawTest();
  for (const b of document.querySelectorAll('#modes button')) b.setAttribute('aria-current', b.dataset.mode === mode);
  renderMailbox();
  renderTalkList();
  renderTeam();
  renderView();
}

const stateClass = state => state.replace(/\s+/g, '-');
const since = iso => iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';

const roleLabel = r => r.role === 'lead' ? 'Project lead, ' + esc(r.name) : esc(r.name);

function renderTeam() {
  $('team-list').innerHTML = specSoFar() + data.team.rows.map(r => `<div class="member ${r.role}">
    <div class="row"><span class="name">${esc(r.who)}</span><span class="state ${stateClass(r.state)}">${esc(r.state)}${r.waitingFor ? ' · ' + esc(r.waitingFor) : ''}</span></div>
    <div class="small muted">${roleLabel(r)}</div>
    ${r.doing ? `<div>${esc(r.doing)}</div>` : ''}
    ${r.mailWaiting ? `<div class="age">${r.mailWaiting} mail waiting on your answer</div>` : ''}
    ${liveBuild(r.project)}
    <div class="small ${r.notesBehind ? 'behind' : 'muted'}">${r.notesBehind ? 'Notes behind: ' + esc(r.notesBehind) : r.notesSaved ? 'Notes saved ' + since(r.notesSaved) : 'No notes yet'}</div>
    <div class="links">
      <button type="button" class="linkish" data-talk="${esc(r.who)}">${r.state === 'asleep' || r.state === 'not started' ? 'Wake and talk' : 'Talk'}</button>
      ${r.project ? `<button type="button" class="linkish" data-board="${esc(r.project)}">Open board</button>` : ''}
    </div>
  </div>`).join('');
  $('team-error').hidden = !data.team.error;
  $('team-error').textContent = data.team.error ? `Couldn't read sessions: ${data.team.error}` : '';
}

// Only a build that is still going (or stopped for him) shows in the team panel.
function liveBuild(project) {
  const build = project && data.boards.find(b => b.project === project)?.build;
  return build && ['running', 'limit', 'stuck'].includes(build.status) ? buildCard(build) : '';
}

// A name dragged to a side of the conversation opens there, and dragged out
// of the window opens in a window of its own.
function renderTalkList() {
  const shown = shownPanes();
  $('talk-list').innerHTML = data.team.rows.map(r => `<li class="talk-row ${r.role}"><button type="button" data-talk="${esc(r.who)}" aria-current="${shown.includes(r.who)}" draggable="true">
      <span class="name">${esc(r.who)}</span>
      <span class="small muted">${r.role === 'manager' ? 'Overall picture, new projects' : r.role === 'publisher' ? 'Release videos and public pages' : r.role === 'researcher' ? 'Research and a second opinion' : esc(r.name)} · ${esc(r.state)}</span>
    </button></li>`).join('');
}

// A newer mail on the same board thread carries the older ones as its history,
// so an answered mail it follows leaves the list instead of showing twice.
// Ids count up on a board, and times only go to the minute, so ids give the order.
const sameThread = (a, b) => a.thread && a.projectId === b.projectId && a.thread === b.thread;
const seq = m => Number(m.id.slice(1));
const laterOnThread = m => data.mail.some(x => sameThread(x, m) && seq(x) > seq(m));
const earlierOnThread = m => data.mail.filter(x => sameThread(x, m) && seq(x) < seq(m)).sort((a, b) => seq(a) - seq(b));

function renderMailbox() {
  const waitingMail = data.mail.filter(m => !m.reply && !m.fyi);
  // Done with: filed in a folder per mod, and out of the mailbox after 30 days.
  // The board keeps every mail, so the leads still have the history.
  const doneAt = m => toDate(m.reply?.time ?? m.sent).getTime();
  const done = data.mail.filter(m => (m.reply || m.fyi) && !laterOnThread(m) && Date.now() - doneAt(m) < KEEP_DAYS * 86400000)
    .sort((a, b) => doneAt(b) - doneAt(a));
  const folders = Map.groupBy(done, m => m.project);
  const item = m => {
    const current = open?.type === 'mail' && open.project === m.projectId && open.id === m.id;
    const right = m.reply
      ? `<span class="muted">answered ${shortTime(m.reply.time)}</span>`
      : m.fyi ? `<span class="age fyi">For your info · ${waited(m.sent)}</span>` : `<span class="age ${m.urgency}">${cap(m.urgency)} · ${waited(m.sent)}</span>`;
    return `<li class="${m.reply ? 'answered' : 'open'}"><button type="button" data-mail="${esc(m.projectId)}|${esc(m.id)}" aria-current="${current}">
      <span class="row"><span class="who">${esc(m.from)} · ${esc(m.project)}</span>${right}</span>
      <span class="subject">${esc(m.question)}</span>
      <span class="preview">${m.reply ? (m.reply.fields.action === 'dismiss' ? 'You dismissed it, no answer' : m.reply.fields.withdrawn ? 'Withdrawn: ' + esc(m.reply.fields.withdrawn) : 'You: ' + esc(m.reply.fields.answer)) : 'Proposed: ' + esc(m.proposed)}</span>
    </button></li>`;
  };
  $('mail-list').innerHTML =
    (waitingMail.length ? waitingMail.map(item).join('') : '<li class="empty">Nothing is waiting on you.</li>') +
    [...folders].map(([project, list]) => `<li class="folder"><details data-folder="${esc(project)}"${openFolders.has(project) ? ' open' : ''}>
      <summary>${esc(project)} <span class="muted">${list.length}</span></summary>
      <ul>${list.map(item).join('')}</ul></details></li>`).join('') +
    (done.length ? `<li class="empty">Answered mail leaves the mailbox after ${KEEP_DAYS} days.</li>` : '');
}

const KEEP_DAYS = 30;
const openFolders = new Set(JSON.parse(localStorage.getItem('altiora-folders') ?? '[]'));

document.addEventListener('toggle', e => {
  const folder = e.target.dataset?.folder;
  if (folder === undefined) return;
  if (e.target.open) openFolders.add(folder);
  else openFolders.delete(folder);
  localStorage.setItem('altiora-folders', JSON.stringify([...openFolders]));
}, true);

function renderView() {
  document.body.toggleAttribute('data-open', Boolean(open) && phoneOpened);
  if (!open) {
    $('view').innerHTML = '<p class="muted">Nothing here yet.</p>';
    return;
  }
  if (open.type === 'mail') return renderMail(data.mail.find(m => m.projectId === open.project && m.id === open.id));
  if (open.type === 'board') return renderBoard(data.boards.find(b => b.project === open.project));
  if (open.type === 'file') return renderFile();
  if (open.type === 'talk') return renderTalk();
  if (open.type === 'rules') return renderRules();
  if (open.type === 'specs') return renderSpecs();
  if (open.type === 'spec') return renderSpec(open.project, open.thread);
  if (open.type === 'video') return renderVideo();
  if (open.type === 'library') return renderLibrary();
  if (open.type === 'libfile') return renderLibraryFile();
}

const LIB_TITLE = { context: 'Your files for the bots', made: 'Made by the bots' };
const LIB_HINT = {
  context: 'Bots read these and never change them. Every bot reads _all; a mod\'s folder is for its lead and helpers. Bossbot and Sir Beeps read them all. Drop files on a folder, or use Add files.',
  made: 'Documents the bots wrote. Each bot adds new files to its own folder only.',
};
const fileDate = iso => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const fileSize = n => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;

function renderLibrary() {
  const lib = data.library;
  if (!lib) {
    $('view').innerHTML = '<h1>Library</h1><p class="muted">No library set. Add "library" to settings.json.</p>';
    return;
  }
  if (!lib.exists) {
    $('view').innerHTML = `<h1>Library</h1><p class="muted">${esc(lib.root)} isn't there yet. Run altiora setup to make it.</p>`;
    return;
  }
  const card = f => {
    const path = `${f.top}/${f.name}`;
    const rows = f.files.map(x => `<li class="row">${x.text ? `<a href="#" data-lib-file="${esc(`${path}/${x.name}`)}">${esc(x.name)}</a>` : `<span>${esc(x.name)}</span>`}<span class="small muted">${fileSize(x.bytes)} · ${esc(fileDate(x.at))}</span></li>`).join('');
    return `<section class="build-card lib-card" ${f.top === 'context' ? `data-lib-drop="${esc(f.name)}"` : ''}>
      <div class="row"><strong>${esc(f.name === '_all' ? '_all (every bot)' : f.name)}</strong><span class="small muted">${f.files.length} ${f.files.length === 1 ? 'file' : 'files'}</span></div>
      ${rows ? `<ul class="lib-files">${rows}</ul>` : '<div class="small muted">Empty.</div>'}
      ${f.top === 'context' ? `<div class="row actions"><label class="btn">Add files<input type="file" multiple style="display:none" data-lib-add="${esc(f.name)}"></label></div>` : ''}
    </section>`;
  };
  const part = top => `<h2>${LIB_TITLE[top]}</h2><div class="meta">${LIB_HINT[top]}</div>${lib.folders.filter(f => f.top === top).map(card).join('') || '<p class="muted">No folders yet.</p>'}`;
  $('view').innerHTML = `
    <div><h1>Library</h1><div class="meta">${esc(lib.root)}</div></div>
    <p id="lib-error" class="error small" hidden></p>
    ${part('context')}
    ${part('made')}`;
}

async function renderLibraryFile() {
  const { path } = open;
  $('view').innerHTML = `<button type="button" class="back" data-back-file>&larr; Library</button><h1>${esc(path)}</h1><p class="muted">Loading</p>`;
  const res = await fetch(`/api/library/file?path=${encodeURIComponent(path)}`);
  const body = await res.json();
  if (open?.type !== 'libfile' || open.path !== path) return;
  $('view').querySelector('p').outerHTML = res.ok ? `<pre class="file">${esc(body.text)}</pre>` : `<p class="error">${esc(body.error)}</p>`;
}

async function addToLibrary(folder, files) {
  files = files.filter(f => f.file.size > 0);
  const big = files.find(f => f.file.size > MAX_FILE);
  const fail = text => {
    $('lib-error').hidden = false;
    $('lib-error').textContent = text;
  };
  if (big) return fail(`${big.rel} is over 18 MB, too big to add here. Copy it into the folder by hand.`);
  for (const f of files) {
    const res = await fetch('/api/library', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder, name: f.rel, data: await readAsDataURL(f.file) }) }).catch(() => null);
    if (!res?.ok) return fail(`${f.rel} didn't go in: ${res ? (await res.json()).error : 'the app is not answering'}`);
  }
  await refresh();
}

document.addEventListener('change', e => {
  const folder = e.target.dataset?.libAdd;
  if (folder) addToLibrary(folder, [...e.target.files].map(file => ({ file, rel: file.name })));
});

const libDrop = e => open?.type === 'library' && [...(e.dataTransfer?.types ?? [])].includes('Files') && e.target.closest?.('[data-lib-drop]');

document.addEventListener('dragover', e => {
  const box = libDrop(e);
  if (!box) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});

document.addEventListener('drop', async e => {
  const box = libDrop(e);
  if (!box) return;
  e.preventDefault();
  addToLibrary(box.dataset.libDrop, await droppedFiles(e.dataTransfer.items));
});

const CUT_STATUS = { new: 'not cut yet', drafting: 'making the draft', draft: 'draft ready to watch', finishing: 'making the final', final: 'final ready', failed: 'failed' };

function renderVideo() {
  // Redrawing would restart a draft he's watching.
  if ([...$('view').querySelectorAll('video')].some(v => !v.paused)) return;
  const { folder, list } = data.producer;
  const busy = list.some(v => ['drafting', 'finishing'].includes(v.status));
  const card = v => {
    const working = ['drafting', 'finishing'].includes(v.status);
    const ready = !v.missing.length;
    const player = kind => `<video controls preload="metadata" src="/api/video?name=${encodeURIComponent(v.name)}&kind=${kind}&at=${encodeURIComponent(v.at)}"></video>
      <div class="small muted">${esc(v[kind])}</div>`;
    return `<section class="build-card video-card">
      <div class="row"><strong>${esc(v.name)}</strong><span class="pill${v.status === 'failed' ? ' failed' : v.status === 'final' ? ' done' : ''}">${esc(CUT_STATUS[v.status] ?? v.status)}</span></div>
      <div class="small muted">${v.clips} ${v.clips === 1 ? 'clip' : 'clips'}${v.at ? ` · last change ${since(v.at)}` : ''}</div>
      ${v.missing.length ? `<div class="age">Missing: ${esc(v.missing.join(', '))}</div>` : ''}
      ${v.error ? `<p class="error small">${esc(v.error)}</p>` : ''}
      ${v.final ? player('final') : v.draft ? player('draft') : ''}
      ${v.draft && !v.draftCurrent && !working ? '<div class="small muted">The files changed since this draft. Make a new draft before the final.</div>' : ''}
      <div class="row actions">
        <button type="button" class="btn" data-cut="${esc(v.name)}|draft" ${!ready || busy ? 'disabled' : ''}>${v.draft ? 'Make a new draft' : 'Make a draft'}</button>
        <button type="button" class="btn primary" data-cut="${esc(v.name)}|final" ${!v.draftCurrent || busy ? 'disabled' : ''}>Make the final</button>
      </div>
    </section>`;
  };
  $('view').innerHTML = `
    <div><h1>Video</h1><div class="meta">One folder per video in ${esc(folder.replace(/\//g, "\\"))}\\inbox: the clips, your voice recording and your script. The final is cut only from a draft you've watched.</div></div>
    <p id="cut-error" class="error small" hidden></p>
    ${list.length ? list.map(card).join('') : '<p class="muted">No videos yet. Make a folder in the inbox and drop the clips, voice and script in it.</p>'}`;
}

async function startCut(name, quality) {
  const res = await fetch('/api/produce', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, quality }) });
  if (!res.ok) {
    $('cut-error').hidden = false;
    $('cut-error').textContent = (await res.json()).error;
    return;
  }
  await refresh();
}

const findSpec = (project, thread) => data.boards.find(b => b.project === project)?.specs.find(s => s.thread === thread);

// The spec waiting on an answer from this lead, if any.
function interviewFor(who) {
  const b = data.boards.find(x => x.lead === who);
  const s = b?.specs.find(x => x.pending) ?? b?.specs.find(x => !x.checks[4].ok);
  return s ? { board: b, spec: s } : null;
}

function renderSpecs() {
  const all = data.boards.flatMap(b => b.specs.map(s => ({ b, s })));
  $('view').innerHTML = `
    <div><h1>Specs</h1><div class="meta">Nothing is built until you approve its spec and its offline tests exist and fail.</div></div>
    ${all.length ? `<ul class="spec-list">${all.map(({ b, s }) => `<li><button type="button" data-spec="${esc(b.project)}|${esc(s.thread)}">
      <span class="row"><strong>${esc(s.title)}</strong>${specPill(s)}</span>
      <span class="small muted">${esc(b.name)} · lead ${esc(b.lead)} · ${s.checks.filter(c => c.ok).length} of 5 checks</span>
    </button></li>`).join('')}</ul>` : '<p class="muted">No specs yet. A lead starts one when you ask for something new.</p>'}`;
}

function specPill(s) {
  if (s.open) return '<span class="pill done">approved and locked</span>';
  if (s.pending) return '<span class="pill">question waiting on you</span>';
  if (s.ready) return '<span class="pill">waiting on your approval</span>';
  return '<span class="chip open">interview</span>';
}

function checksHtml(checks) {
  return `<ul class="checks">${checks.map((c, i) => `<li class="${c.ok ? 'ok' : i === 4 ? 'you' : 'no'}">
    <span class="mark" aria-hidden="true">${c.ok ? '✓' : i === 4 ? '' : '✕'}</span>
    <span><strong>${esc(c.name)}</strong><span class="small muted">${esc(c.detail)}</span></span></li>`).join('')}</ul>`;
}

// The build job: the four checks a zip waits on, the clock, the PR and the tries.
const BUILD_STATUS = { running: 'building', limit: 'stopped at the job limit', stuck: 'stuck, waiting on you', unverified: 'finished, not verified', ready: 'ready for your test', left: 'left as it is' };

function buildCard(build) {
  if (!build) return '';
  const checks = build.checks.map(c => `<li class="${c.ok ? 'ok' : c.ok === false ? 'no' : 'todo'}">
    <span class="mark" aria-hidden="true">${c.ok ? '✓' : c.ok === false ? '✕' : '·'}</span>
    <span><strong>${esc(c.label)}</strong><span class="small muted">${esc(c.detail || (c.ok === null ? 'not run yet' : ''))}</span></span></li>`).join('');
  const tries = build.tries.map(t => `<li>${esc(t.what || t.problem)}: Fixer ${t.fixer} of 2${t.fable ? ', Fable tried' : ''}</li>`).join('');
  return `<section class="build-card ${esc(build.status)}">
    <div class="row"><strong>Build: ${esc(build.thread)}</strong><span class="pill">${esc(BUILD_STATUS[build.status] ?? build.status)}</span></div>
    <div class="small muted">${esc(build.branch)} · ${build.minutes} of ${build.limit} min${build.refusals ? ` · guard refusals ${build.refusals}` : ''}</div>
    ${build.over ? `<div class="age">Over the job limit: ${esc(build.over)}</div>` : ''}
    <ul class="checks">${checks}</ul>
    ${build.pr ? `<div class="small"><a href="${esc(build.pr)}" target="_blank" rel="noopener">${esc(build.pr.replace('https://github.com/', ''))}</a>${build.merged ? ' · merged' : ''}</div>` : '<div class="small muted">No PR yet</div>'}
    ${tries ? `<ul class="tries small">${tries}</ul>` : ''}
  </section>`;
}

function renderSpec(project, thread) {
  const b = data.boards.find(x => x.project === project);
  const s = findSpec(project, thread);
  const sp = s.spec;
  const dir = `.altiora/specs/${thread}`;
  const sep = b.path.includes('\\') ? '\\' : '/';
  const specFile = b.path.replace(/board\.md$/, ['specs', thread, 'SPEC.md'].join(sep));
  const section = (name, cls = '') => sp?.sections[name] ? `<section><h2 class="${cls}">${esc(name)}</h2><div class="md">${markdown(sp.sections[name])}</div></section>` : '';
  const fails = s.tests.filter(t => t.status === 'fails').length;
  $('view').innerHTML = `
    <button type="button" class="back" data-mode="specs">&larr; Specs</button>
    <div>
      <div class="row-left"><h1>${esc(s.title)}</h1>${specPill(s)}</div>
      <div class="meta"><span>${esc(specFile)}</span><span class="who">lead ${esc(b.lead)}</span><span>${s.questions.length} questions${s.picks ? ', the rest on the lead\'s picks' : ''}</span></div>
    </div>
    <div class="spec-grid">
      <div class="spec-text">
        ${section('What it is')}${section('Rules')}${section('Known Kiln limits', 'gold')}${section('Out of scope')}
        <p class="lock small">${s.open ? 'Locked when you approved it. Nobody can edit SPEC.md or the tests; a change comes back to you as a mail.' : 'Locked when you approve. After that the Builder can\'t edit SPEC.md or the tests.'}</p>
        <p class="small"><a href="#" data-file-of="${esc(project)}|${esc(dir)}/interview.md">Your answers (interview.md)</a></p>
      </div>
      <aside class="spec-tests">
        <h2>Tests, in three layers</h2>
        <section>
          <div class="row"><strong>1 · Offline, without the game</strong><span class="${fails === s.tests.length && s.tests.length ? 'age' : 'muted'}">${fails} of ${s.tests.length} fail</span></div>
          <div class="small muted">Kiln.TestKit · ${esc(sp?.offline.project ?? '')}${s.ranAt ? ' · run ' + since(s.ranAt) : ' · not run yet'}</div>
          <ul class="tests">${s.tests.map(t => `<li class="${esc(t.status.replace(' ', '-'))}"><code>${esc(t.name)}</code><span class="small muted">${esc(t.status)}</span></li>`).join('')}</ul>
          <p class="small muted">Each one should fail because the feature is missing, not because the test is broken.</p>
        </section>
        <section><strong>2 · Automatic in game, ${esc(b.lead)} runs</strong><ul class="plain">${(sp?.inGame ?? []).map(x => `<li>${esc(x)}</li>`).join('')}</ul></section>
        <section><strong>3 · Your lettered steps</strong><ul class="plain">${(sp?.steps ?? []).map(x => `<li><strong>${esc(x.letter)}</strong> ${md(x.text)}</li>`).join('')}</ul></section>
        <h2>Before any build</h2>
        ${checksHtml(s.checks)}
      </aside>
    </div>`;
}

async function loadTalk(who) {
  const back = older[who];
  const res = await fetch(`/api/talk?who=${encodeURIComponent(who)}${back ? `&from=${back.from}` : ''}`);
  const body = await res.json();
  if (!talking(who)) return;
  // A new session started while he was reading back: the turn numbers were the
  // old session's, so start over from the newest page.
  if (back && res.ok && body.sessions !== back.sessions) {
    delete older[who];
    return loadTalk(who);
  }
  const before = talks[who]?.pending ?? pendingBy[who] ?? [];
  const pending = res.ok ? unsaved(before, body.turns) : before;
  keepPending(who, pending);
  talks[who] = res.ok ? { ...body, pending } : { who, error: body.error, turns: [], pending };
  if (part(who, 'turns')) drawTurns(who);
  else renderTalk();
}

// Scroll-back, per person: turns from before the newest page, with a divider
// where one session ended and the next began. Read from the transcripts on disk
// for him to read and copy; the session never gets any of it back.
//   turns    what has been loaded, oldest first
//   session  which session the next page comes from (0 = the oldest kept)
//   end      the turn that page stops before (null = that session's last)
//   from     where the newest page starts, so it stays put while turns land
const older = {};

const moreEarlier = who => {
  const talk = talks[who];
  if (!talk || !Array.isArray(talk.turns) || talk.error) return false;
  const back = older[who];
  return back ? !back.done : (talk.start ?? 0) > 0 || (talk.sessions ?? 0) > 1;
};

async function loadEarlier(who) {
  if (!moreEarlier(who)) return;
  const talk = talks[who];
  const sessions = talk.sessions ?? 1;
  const back = older[who] ??= (talk.start ?? 0) > 0
    ? { turns: [], session: sessions - 1, end: talk.start, from: talk.start, sessions }
    : { turns: [], session: sessions - 2, end: null, from: talk.start ?? 0, sessions };
  if (back.loading) return;
  if (back.session < 0) {
    back.done = true;
    return drawTurns(who);
  }
  back.loading = true;
  drawTurns(who);
  try {
    const res = await fetch(`/api/talk/earlier?who=${encodeURIComponent(who)}&session=${back.session}${back.end === null ? '' : `&end=${back.end}`}`);
    const page = await res.json();
    if (older[who] !== back) return;
    if (!res.ok) {
      back.done = true;
      back.error = page.error ?? 'couldn\'t load earlier turns';
      return;
    }
    // The first page of an older session ends where the next one began.
    const divider = back.end === null ? [{ divider: true, ended: page.ended, why: page.why }] : [];
    back.turns = [...page.turns.map(t => ({ ...t, old: true })), ...divider, ...back.turns];
    if (page.start > 0) back.end = page.start;
    else {
      back.session -= 1;
      back.end = null;
      if (back.session < 0) back.done = true;
    }
  } finally {
    back.loading = false;
    keepPlace(who);
  }
}

// Older turns go in above what he's reading, so the box keeps his place
// instead of jumping to the new top.
function keepPlace(who) {
  const box = part(who, 'turns');
  if (!box) return;
  const fromBottom = box.scrollHeight - box.scrollTop;
  box.dataset.reading = '1';
  drawTurns(who);
  box.scrollTop = box.scrollHeight - fromBottom;
}

const dayAndTime = iso => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

function earlierHtml(who, role) {
  const back = older[who];
  const top = back?.loading ? '<p class="muted small scroll-back">Loading earlier…</p>'
    : back?.error ? `<p class="error small scroll-back">${esc(back.error)}</p>`
    : moreEarlier(who) ? '<button type="button" class="linkish small scroll-back" data-earlier>Load earlier</button>'
    : back ? '<p class="muted small scroll-back">Start of the conversation</p>' : '';
  const rows = (back?.turns ?? []).map(t => t.divider
    ? `<div class="session-divider"><span>New session${t.ended ? ` · ${esc(dayAndTime(t.ended))}` : ''}${t.why ? ` · because ${esc(t.why)}` : ''}</span></div>`
    : `<div class="turn ${t.from} ${role} old">
      <div class="row">${t.from === 'you' ? 'You' : esc(who)}${t.time ? ' · ' + esc(dayAndTime(t.time)) : ''}</div>
      <div class="text md">${markdown(t.from === 'you' ? t.text : withoutOptions(t.text).text)}</div></div>`).join('');
  return top + rows;
}

// The panes already on screen are updated in place: rebuilding them on every
// refresh would drop the scroll position and the caret. They're rebuilt only
// when who is shown, or on which side, changes.
function renderTalk() {
  const shown = shownPanes();
  const drawn = [...$('view').querySelectorAll('.talk-pane')].map(p => p.dataset.who);
  if (drawn.join('|') === shown.join('|')) {
    for (const who of shown) updatePane(who);
    markFocus();
    return;
  }
  const typingIn = document.activeElement?.closest?.('.talk-pane [data-talk-form]') ? whoOf(document.activeElement) : null;
  const two = shown.length > 1;
  $('view').innerHTML = `<div class="talk-split${two ? ' two' : ''}"${two ? ` style="grid-template-columns: ${splitColumns()}"` : ''}>
    ${shown.map((who, n) => paneHtml(who, n, two)).join('<div class="split-divider" data-divider title="Drag to resize"></div>')}
  </div>`;
  for (const who of shown) {
    talks[who] ??= { who, turns: null, pending: pendingBy[who] ?? [] };
    const box = part(who, 'text');
    fit(box);
    drawShared(who);
    const draft = drafts[who];
    if (draft && typingIn === who) {
      box.focus();
      box.setSelectionRange(draft.at, draft.at);
    }
    followTurns(part(who, 'turns'));
    drawTurns(who);
    loadTalk(who);
  }
  markFocus();
}

function updatePane(who) {
  const r = data.team.rows.find(x => x.who === who);
  const state = part(who, 'state');
  state.className = `state ${stateClass(r.state)}`;
  state.textContent = r.state;
  part(who, 'wakes').textContent = r.state === 'asleep' || r.state === 'not started' ? ' (this wakes them)' : '';
  drawTurns(who);
}

function paneHtml(who, n, two) {
  const r = data.team.rows.find(x => x.who === who);
  return `<section class="talk-pane ${r.role}" data-who="${esc(who)}" aria-label="Talk with ${esc(who)}">
    <button type="button" class="back phone-only" data-back>&larr; Talk</button>
    <div class="talk-head">
      <div>
        <h1 class="${r.role}" draggable="true" data-drag-who="${esc(r.who)}" title="Drag to a side, or out of the window">${esc(r.who)}</h1>
        <div class="meta"><span>${roleLabel(r)}</span><span>${esc(r.folder)}</span><span class="state ${stateClass(r.state)}" data-part="state">${esc(r.state)}</span></div>
      </div>
      <span class="grow"></span>
      ${r.project ? `<button type="button" class="btn" data-board="${esc(r.project)}">Open board</button>` : ''}
      <button type="button" class="btn" disabled title="Voice comes after the first version">Call ${esc(r.who)}</button>
      ${two ? `<button type="button" class="btn icon" data-close-pane="${esc(r.who)}" title="Close this side" aria-label="Close ${esc(r.who)}'s side">&#x2715;</button>` : ''}
    </div>
    <div class="talk-body" data-dock="${placeTest()}">
      <div data-part="test"></div>
      <div class="turns" data-part="turns" tabindex="-1"></div>
    </div>
    <div data-part="question"></div>
    <div class="suggest" data-part="suggest" hidden></div>
    <ul class="cmd-menu" data-part="cmds" hidden></ul>
    ${askingAbout[r.who] ? `<div class="asking" data-part="asking"><span class="small muted">About your mail</span> <strong>${esc(askingAbout[r.who].question)}</strong> <button type="button" class="linkish" data-unask>not about this</button></div>` : ''}
    <form class="talk-form" data-talk-form>
      <div class="compose-head">
        <label for="talk-text-${n}">Message ${esc(r.who)}<span data-part="wakes">${r.state === 'asleep' || r.state === 'not started' ? ' (this wakes them)' : ''}</span></label>
        <span class="talk-status" data-part="status"></span>
      </div>
      <ul class="shared-list" data-part="shared" hidden></ul>
      <div class="plus">
        <button type="button" class="btn plus-btn" data-plus aria-haspopup="menu" aria-expanded="false" title="Share files or folders">+</button>
        <div class="plus-menu" role="menu" hidden>
          <label role="menuitem">Upload files<input type="file" multiple data-share-files hidden></label>
          <label role="menuitem">Upload a folder<input type="file" webkitdirectory data-share-files hidden></label>
          <button type="button" role="menuitem" data-browse>Pick a folder or file on this PC</button>
        </div>
      </div>
      <textarea id="talk-text-${n}" name="text" data-part="text" placeholder="Type, or say 'hey ${esc(r.who)}'">${esc(drafts[r.who]?.text ?? '')}</textarea>
      <button class="btn primary" data-part="send" ${sendingTo.has(who) ? 'disabled' : ''}>Send</button>
      <p class="hint small">Enter sends · Shift+Enter new line or next list item · Shift+↑ last message · Drop files or folders here to share them${two ? ' · Ctrl+[ and Ctrl+] switch sides' : ''}</p>
    </form>
    <p class="error" data-part="error" hidden></p>
  </section>`;
}

// Reading back: scrolling up stops the conversation following new lines until
// he's at the bottom again. Checking the position alone lost to the redraw:
// the first moment of a smooth scroll is still near the bottom.
function followTurns(turnsBox) {
  // Only his own scrolling ends it: a redraw while pictures load can land the
  // box at the bottom without him.
  const backAtBottom = () => setTimeout(() => {
    if (turnsBox.scrollHeight - turnsBox.scrollTop - turnsBox.clientHeight < 8) delete turnsBox.dataset.reading;
  }, 300);
  turnsBox.addEventListener('wheel', e => {
    if (e.deltaY < 0) turnsBox.dataset.reading = '1';
    else backAtBottom();
  }, { passive: true });
  // Dragging the scrollbar or a touch swipe sends no wheel event, so going up
  // counts however it happens. Only up: the event for our own jump to the bottom
  // lands a frame later, when pictures may have grown the box, and judging by
  // distance from the bottom took that for him reading back. And not a move up
  // that still sits at the bottom: that's the box growing taller, not him.
  let lastTop = turnsBox.scrollTop;
  turnsBox.addEventListener('scroll', () => {
    const below = turnsBox.scrollHeight - turnsBox.scrollTop - turnsBox.clientHeight;
    // Near the top on his own scroll up: bring in the page before.
    if (turnsBox.scrollTop < 60 && turnsBox.scrollTop < lastTop) loadEarlier(whoOf(turnsBox));
    if (turnsBox.scrollTop < lastTop - 2 && below > 8) turnsBox.dataset.reading = '1';
    else if (below < 8) backAtBottom();
    lastTop = turnsBox.scrollTop;
  }, { passive: true });
  turnsBox.addEventListener('keydown', e => {
    if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) turnsBox.dataset.reading = '1';
    if (['ArrowDown', 'PageDown', 'End'].includes(e.key)) backAtBottom();
  });
  stickToBottom.observe(turnsBox);
}

// Side by side, the pane he's in wears its person's colour.
function markFocus() {
  const two = splitOn();
  for (const p of document.querySelectorAll('#view .talk-pane')) p.classList.toggle('focus', two && p.dataset.who === open.who);
}

// The pair, who's in front and where the divider sits outlive a reload.
const SPLIT_KEY = 'altiora-split';
const savedSplit = JSON.parse(localStorage.getItem(SPLIT_KEY) ?? '{}');
let splitAt = savedSplit.at ?? 0.5;
const splitColumns = () => `minmax(0, ${splitAt}fr) 6px minmax(0, ${1 - splitAt}fr)`;

// A conversation dragged out runs in its own window, which leaves the main
// window's saved layout alone.
const ownWindow = new URLSearchParams(location.search).has('window');

function saveSplit() {
  if (open?.type !== 'talk' || ownWindow) return;
  localStorage.setItem(SPLIT_KEY, JSON.stringify({ panes: open.panes, who: open.who, at: splitAt }));
}

function rememberedTalk() {
  const s = JSON.parse(localStorage.getItem(SPLIT_KEY) ?? '{}');
  const there = w => data.team.rows.some(r => r.who === w);
  const panes = (s.panes ?? []).filter(there).slice(0, 2);
  if (!panes.length) panes.push(data.team.rows[0].who);
  return { type: 'talk', who: panes.includes(s.who) ? s.who : panes[0], panes };
}

// Shows a Talk layout and keeps it for next time.
function showTalk(panes, who) {
  mode = 'talk';
  open = { type: 'talk', panes, who };
  saveSplit();
  phoneOpened = true;
  render();
  // The talk-list click that got here took focus off the box.
  if (splitOn()) part(who, 'text')?.focus({ preventScroll: true });
}

const talkBase = () => open?.type === 'talk' ? open : rememberedTalk();

// Opening someone: their pane if they have one, else the pane he last used.
function openTalk(who) {
  const { panes, who: front } = talkBase();
  showTalk(panes.includes(who) ? panes : panes.map(w => w === front ? who : w), who);
}

// Dropped on a side: the person on the other side stays, and dragging one
// across to the other side swaps them.
function putOnSide(who, side) {
  const { panes } = talkBase();
  const staying = side === 'left' ? panes.at(-1) : panes[0];
  const other = staying === who ? panes.find(w => w !== who) : staying;
  if (!other) return openTalk(who);
  showTalk(side === 'left' ? [who, other] : [other, who], who);
}

function closePane(who) {
  const panes = open.panes.filter(w => w !== who);
  showTalk(panes, open.who === who ? panes[0] : open.who);
}

const drawnTurns = new WeakMap();
const drawnShot = new WeakMap();

// Keeps the conversation on its newest line when something other than a new
// turn moves the bottom: the step buttons or a mail card showing up under it
// shrink the box, and pictures and long replies grow its content after the scroll.
// drawTurns alone missed these, since nothing in the conversation had changed.
const stickToBottom = new ResizeObserver(entries => {
  for (const box of new Set(entries.map(e => e.target.closest('.turns')))) {
    if (box && !box.dataset.reading) box.scrollTop = box.scrollHeight;
  }
});

// What the owner has typed and not sent, per person, with where the cursor was.
// Kept in localStorage so a re-render, another conversation or a reload can't
// lose it; cleared only once a send goes through.
const drafts = JSON.parse(localStorage.getItem('altiora-drafts') ?? '{}');

function saveDraft(who, text, at) {
  if (text) drafts[who] = { text, at };
  else delete drafts[who];
  localStorage.setItem('altiora-drafts', JSON.stringify(drafts));
}

// What the owner sent, per person, newest last: the last 50, for Shift+Up.
const history = JSON.parse(localStorage.getItem('altiora-history') ?? '{}');

function rememberSent(who, text) {
  history[who] = [...(history[who] ?? []), text].slice(-50);
  localStorage.setItem('altiora-history', JSON.stringify(history));
}

// How far back Shift+Up has gone, and the draft that was in the box before it
// started, which Shift+Down past the newest message brings back.
let recall = null;

const showingRecalled = box => recall?.who === whoOf(box) && box.value === (history[whoOf(box)] ?? [])[recall.at];

function stepHistory(box, by) {
  const who = whoOf(box);
  const sent = history[who] ?? [];
  if (!showingRecalled(box)) {
    if (by > 0) return false;
    recall = { who, at: sent.length, draft: box.value };
  }
  const at = recall.at + by;
  if (at < 0) return true;
  if (at >= sent.length) {
    replaceRange(box, 0, box.value.length, recall.draft);
    recall = null;
    return true;
  }
  recall.at = at;
  replaceRange(box, 0, box.value.length, sent[at]);
  return true;
}

// Edits go through execCommand so Ctrl+Z still works and the input event saves the draft.
function replaceRange(box, from, to, text) {
  box.focus();
  box.setSelectionRange(from, to);
  const done = text ? document.execCommand('insertText', false, text) : from === to || document.execCommand('delete');
  if (done) return;
  box.setRangeText(text, from, to, 'end');
  box.dispatchEvent(new Event('input', { bubbles: true }));
}

function linesAround(box) {
  const { value, selectionStart, selectionEnd } = box;
  const from = selectionStart ? value.lastIndexOf('\n', selectionStart - 1) + 1 : 0;
  const end = value.indexOf('\n', selectionEnd);
  return { from, to: end === -1 ? value.length : end };
}

// Four kinds of marker: "+" is a main bullet, "-" (or * or •) a sub bullet,
// then "1." and "a.". Each level of a list sticks to one kind.
const markerKind = m => m[2] === '+' ? 'main' : m[2] ? 'sub' : /\d/.test(m[3]) ? 'number' : 'letter';

function nextMarker(m) {
  if (m[2]) return m[2];
  if (/\d/.test(m[3])) return `${Number(m[3]) + 1}${m[4]}`;
  return `${m[3] === 'z' ? 'z' : String.fromCharCode(m[3].charCodeAt(0) + 1)}${m[4]}`;
}

// The list items a new line under `before` sits in: the line just above it,
// then each item that one is nested under, nearest first.
function parents(before) {
  const found = [];
  for (const l of before.replace(/\n$/, '').split('\n').reverse()) {
    const m = l.match(LIST_ITEM);
    if (!m) break;
    if (!found.length || m[1].length < found.at(-1)[1].length) found.push(m);
  }
  return found;
}

// Typing the space after a marker at the start of a line moves the line to its
// level: back out to an item above of the same kind, or else one level under
// the line above. So "a." goes under "1.", "-" under "+", and "b." finds "a." again.
function placeMarker(box) {
  const { from } = linesAround(box);
  const at = box.selectionStart;
  if (at !== box.selectionEnd) return false;
  let typed = box.value.slice(from, at) + ' ';
  // A marker typed over the one Shift+Enter put there replaces it: "  c. - " is "- ".
  const carried = typed.match(LIST_ITEM);
  if (carried && carried[0] !== typed) typed = typed.slice(carried[0].length);
  const m = typed.match(LIST_ITEM);
  if (!m || m[0] !== typed) return false;
  const above = parents(box.value.slice(0, from));
  const same = above.find(p => markerKind(p) === markerKind(m));
  const indent = same ? same[1] : above.length ? above[0][1] + '  ' : '';
  replaceRange(box, from, at, indent + typed.trimStart());
  return true;
}

// Shift+Enter on a list line starts the next item. On a line that is only the
// marker, it steps out a level and carries on the list there ("  - " becomes
// "b. "), and at the top level the marker goes and the list ends.
function continueList(box) {
  const { from, to } = linesAround(box);
  const line = box.value.slice(from, to);
  const m = line.match(LIST_ITEM);
  if (!m || box.selectionStart !== box.selectionEnd || box.selectionStart < from + m[0].length) return false;
  if (line.slice(m[0].length).trim()) {
    replaceRange(box, box.selectionStart, box.selectionStart, `\n${m[1]}${nextMarker(m)} `);
    return true;
  }
  const parent = parents(box.value.slice(0, from)).find(p => p[1].length < m[1].length);
  replaceRange(box, from, to, parent ? `${parent[1]}${nextMarker(parent)} ` : '');
  return true;
}

function indentList(box, out) {
  const { from, to } = linesAround(box);
  const lines = box.value.slice(from, to).split('\n');
  if (!lines.some(l => LIST_ITEM.test(l))) return false;
  const head = box.value.slice(0, from);
  const done = [];
  for (const l of lines) {
    const shifted = !LIST_ITEM.test(l) ? l : out ? l.replace(/^ {1,2}/, '') : '  ' + l;
    done.push(renumber((head + done.map(d => d + '\n').join('')).replace(/\n$/, ''), shifted));
  }
  const moved = done.join('\n');
  const [start, end] = [box.selectionStart, box.selectionEnd];
  const firstShift = moved.split('\n')[0].length - lines[0].length;
  replaceRange(box, from, to, moved);
  box.setSelectionRange(Math.max(from, start + firstShift), end + moved.length - (to - from));
  return true;
}

// A numbered or lettered line that moved level goes on from the item above it
// at its new level, or starts over: indenting "3. sub" makes it "1. sub".
function renumber(before, line) {
  const m = line.match(LIST_ITEM);
  if (!m || m[3] === undefined) return line;
  let n = /\d/.test(m[3]) ? '1' : 'a';
  for (const above of before.split('\n').reverse()) {
    const am = above.match(LIST_ITEM);
    if (!am || am[1].length < m[1].length) break;
    if (am[1].length === m[1].length) {
      if (markerKind(am) === markerKind(m)) n = nextMarker(am).slice(0, -1);
      break;
    }
  }
  return line.replace(LIST_ITEM, `$1${n}$4 `);
}

// A screenshot the owner attached reaches the lead as a line with its path in the
// test's evidence folder (server.js testEvidence). Here it's the picture itself,
// small, opening full size in a new tab.
// Several come in one message when the app takes them from his screenshots folder.
const ATTACHED = /^The owner (?:attached|took) (?:a screenshot|\d+ screenshots) for step ([A-Z]):/;
const SHOT = /[\\/]\.altiora[\\/]tests[\\/]([^\\/]+)[\\/]evidence[\\/]([^\\/\s]+?\.(?:png|jpe?g|webp|gif))/g;

function attachment(t, talk) {
  const m = t.from === 'you' && talk.project ? t.text.match(ATTACHED) : null;
  if (!m) return null;
  const step = esc(m[1]);
  const shots = [...t.text.matchAll(SHOT)].map(([, build, file]) => {
    const src = `/api/evidence?project=${encodeURIComponent(talk.project)}&build=${encodeURIComponent(build)}&file=${encodeURIComponent(file)}`;
    return `<a class="shot" href="${src}" target="_blank" rel="noopener"><img src="${src}" alt="Your screenshot for step ${step}" loading="lazy"></a>`;
  });
  return `<p>${shots.length === 1 ? 'Screenshot' : `${shots.length} screenshots`} for step ${step}</p><div class="shots">${shots.join('')}</div>`;
}

// Redraws only when what it would draw has changed, and follows the bottom only
// if the owner was already there (within 80 px) or has just sent something.
function drawTurns(who, follow = false) {
  const box = part(who, 'turns');
  const talk = talks[who];
  if (!box || !talk) return;
  const role = data.team.rows.find(x => x.who === who)?.role;
  // A reply on a live line shows as it's written, until the transcript has it whole.
  const writing = talk.streaming ? [{ from: 'them', text: talk.streaming }] : [];
  const turns = [...(talk.turns ?? []), ...writing, ...talk.pending];
  const shown = withCommands(turns, commandLog[who] ?? []);
  let html;
  if (talk.error) html = `<p class="error">${esc(talk.error)}</p>`;
  else if (talk.turns === null && !talk.pending.length) html = '<p class="muted">Loading</p>';
  else if (!shown.length) html = `<p class="muted">Nothing said yet. Your first message starts ${esc(who)}.</p>`;
  else html = shown.map(t => t.from === 'cmd' ? commandHtml(t) : `<div class="turn ${t.from} ${role}${late(t) ? ' late' : ''}">
      <div class="row">${t.from === 'you' ? 'You' : esc(who)}${t.time ? ' · ' + since(t.time) : ''}${late(t) ? ' · not picked up yet' : ''}</div>
      <div class="text md">${attachment(t, talk) ?? sharedTurn(t, who) ?? markdown(t.from === 'you' ? t.text : withoutOptions(t.text).text)}</div></div>`).join('');
  if (!talk.error && shown.length) html = earlierHtml(who, role) + html;
  // Outside the conversation: its timer changes every second, and rewriting the
  // whole conversation that often fought his scrolling.
  const status = turns.length ? statusLine(who, turns) : '';
  const slot = part(who, 'status');
  if (slot && slot.dataset.html !== status) {
    slot.innerHTML = status;
    slot.dataset.html = status;
  }
  // Before the early return: a mail answered or arriving changes the cards
  // without changing the conversation.
  drawQuestion(who);
  drawOptions(who, turns.at(-1));
  // A screenshot he just took comes in while he's in the game: take him to it,
  // so the lead's answer is in view when he alt-tabs back.
  const lastShot = turns.findLast(t => ATTACHED.test(t.text));
  const shotKey = lastShot && `${lastShot.time}|${lastShot.text}`;
  if (shotKey && drawnShot.has(box) && drawnShot.get(box) !== shotKey) follow = true;
  if (shotKey) drawnShot.set(box, shotKey);
  if (follow) delete box.dataset.reading;
  const fresh = !drawnTurns.has(box);
  if (!fresh && drawnTurns.get(box) === html && !follow) return;
  const atBottom = !box.dataset.reading && box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  if (drawnTurns.get(box) !== html) {
    box.innerHTML = html;
    drawnTurns.set(box, html);
    for (const turn of box.children) stickToBottom.observe(turn);
  }
  if (fresh || follow || atBottom) box.scrollTop = box.scrollHeight;
  // The page itself can scroll too, with the test panel open: bring the newest line into view.
  if (follow) box.lastElementChild?.scrollIntoView({ block: 'nearest' });
  drawTest();
}

// A step older than ten minutes is from a turn that never finished (the process
// ended mid-turn), not work going on now.
const doingNow = talk => talk?.doing && Date.now() - Date.parse(talk.doing.time) < 10 * 60000;

// Beside "Message Hazel": where the owner's last message is, until they answer it.
// It used to take a row of its own under the conversation.
function statusLine(person, turns) {
  const who = esc(person);
  const talk = talks[person];
  if (talk.turn) {
    const secs = Math.round((Date.now() - Date.parse(talk.turn)) / 1000);
    const took = secs < 60 ? `${secs} s` : `${Math.floor(secs / 60)} min ${secs % 60} s`;
    return `<span class="thinking">${who} is working (${took})${doingNow(talk) ? `: ${esc(talk.doing.what)}` : ''}…</span><button type="button" class="linkish" data-stop-turn>Stop</button>`;
  }
  if (doingNow(talk)) return `<span class="thinking">${who} is working: ${esc(talk.doing.what)}…</span>`;
  if (data.team.rows.find(x => x.who === person)?.live === 'working') return `<span class="thinking">${who} is working…</span>`;
  const last = turns.at(-1);
  const d = talk.delivery;
  // Just sent: the server's record is still the message before this one.
  if (last?.from === 'you' && 'seen' in last && (!d || Date.parse(d.time) < Date.parse(last.time) - 5000)) return '<span class="delivery">Sending…</span>';
  if (!d || turns.some(t => t.from === 'them' && t.time > (d.landed ?? d.time))) return '';
  const says = {
    queued: 'Sending…',
    waiting: `Queued. ${who} is busy, and it goes in as soon as they're free.`,
    retrying: `Couldn't reach ${who} yet. Trying again.`,
    sent: `Sent. ${who} takes it as soon as they can.`,
    landed: `${who} has it.`,
    unconfirmed: `${who} never picked this up. Send it again.`,
    failed: 'This didn\'t get through. There\'s a mail about it on the board.',
  };
  return `<span class="delivery ${d.state}">${says[d.state]}</span>`;
}

// The interview question waiting on the owner, as a card: his lead's pick first.
// The guided test beside a lead's conversation: the steps as dots, the last
// result, the step he's on, and the buttons he uses with a controller in hand.
function testFor(who) {
  const b = data.boards.find(x => x.lead === who);
  return b?.test && b.test.status !== 'ended' ? { board: b, test: b.test } : null;
}

// What he types for the step, each command on its own line, or that the lead
// fires it. Commands go in game chat (Enter opens it).
function howTo(step, lead) {
  const typed = (step.type ?? []).map(c => `<div class="type-line"><span class="small muted">Type</span> <code class="mono">${esc(c)}</code></div>`).join('');
  const fired = step.fires ? `<div class="small">${esc(lead)} fires this. Nothing to type.</div>` : '';
  const none = step.none ? `<div class="small muted">No command: ${md(step.none)}</div>` : '';
  return typed + fired + none;
}

const dot = s => s.result === 'PASS' ? 'pass' : s.result === 'FAIL' ? 'fail' : '';

// A step he clicked to read, ahead or behind. The buttons below stay on the
// step he's on.
let viewing = null;

function stepView(t, lead, who) {
  const s = viewing?.who === who && t.steps.find(x => x.letter === viewing.letter);
  if (!s || s.letter === t.now?.letter) return '';
  const state = s.result ? `${s.result}${s.critical ? ', critical' : ''}` : 'not run yet';
  return `<div class="now-step step-view"><span class="small muted">Step ${esc(s.letter)} · ${esc(state)}</span><strong>${esc(s.letter)}. ${md(s.what)}</strong>${howTo(s, lead)}${s.pass ? `<div>Pass if: ${md(s.pass)}</div>` : ''}${s.evidence ? `<div class="small mono">${esc(s.evidence)}</div>` : ''}${s.note ? `<div class="small">${esc(s.note)}</div>` : ''}${s.from ? `<div class="small muted">Carried from ${esc(s.from)}</div>` : ''}
      <button type="button" class="btn" data-step="">Back to the step you're on</button></div>`;
}

// Where the test sits in the lead's pane: beside the conversation on the left or
// right, above or below it, or out in a window of its own. He drags it there, and
// the spot outlives a reload. Narrower than side by side allows, it goes above.
const TEST_DOCK_KEY = 'altiora-test-dock';
const testWindow = new URLSearchParams(location.search).has('test');
let testDock = localStorage.getItem(TEST_DOCK_KEY) ?? 'right';

const placeTest = () => testWindow ? 'top' : testDock === 'window' ? 'window' : wide.matches ? testDock : 'top';

function setTestDock(dock) {
  // Kept so closing the test's own window puts it back where it was.
  if (dock === 'window' && testDock !== 'window') localStorage.setItem(`${TEST_DOCK_KEY}-back`, testDock);
  testDock = dock;
  localStorage.setItem(TEST_DOCK_KEY, dock);
  drawTest();
}

const dockBack = () => localStorage.getItem(`${TEST_DOCK_KEY}-back`) ?? 'right';

// Crossing the width can move the test, and turns side by side on or off.
wide.addEventListener('change', () => data && render());

function drawTest() {
  const dock = placeTest();
  for (const who of shownPanes()) {
    const body = paneOf(who)?.querySelector('.talk-body');
    if (body) body.dataset.dock = dock;
    put(part(who, 'test'), dock === 'window' ? awayHtml(who) : testHtml(who));
  }
}

function awayHtml(who) {
  if (!testFor(who)) return '';
  return `<section class="test-panel away"><span class="small muted">The test is open in its own window.</span><button type="button" class="linkish" data-test-back="${esc(who)}">Bring it back here</button></section>`;
}

function put(slot, html) {
  if (!slot || slot.dataset.html === html) return;
  slot.innerHTML = html;
  slot.dataset.html = html;
}

function testHtml(who) {
  const found = testFor(who);
  const t = found?.test;
  const html = !t ? '' : `<section class="test-panel">
    <div class="row test-head"${testWindow ? '' : ` draggable="true" data-drag-test="${esc(who)}" title="Drag beside the conversation, above or below it, or out of the window"`}><strong>${testWindow ? '' : '<span class="grip" aria-hidden="true">&#x283F;</span> '}Test session: ${esc(t.build)}</strong><span class="small muted">${t.counts.pass} pass · ${t.counts.fail} fail · ${t.counts.left} to go${t.status !== 'running' ? ' · ' + esc(t.status) : ''}</span></div>
    <ol class="dots">${t.steps.map(s => `<li class="${dot(s)}${t.now?.letter === s.letter ? ' now' : ''}${viewing?.who === who && viewing.letter === s.letter ? ' viewing' : ''}"><button type="button" data-step="${esc(s.letter)}" title="${esc(s.letter + '. ' + plain(s.what) + (s.result ? ': ' + s.result : '') + (s.evidence ? ' (' + s.evidence + ')' : '') + (s.from ? ', carried from ' + s.from : ''))}">${esc(s.letter)}</button></li>`).join('')}</ol>
    ${stepView(t, found.board.lead, who)}
    ${t.last ? `<div class="last ${t.last.result === 'PASS' ? 'pass' : 'fail'}"><span class="small muted">Last step</span> <strong>${esc(t.last.letter)}: ${esc(t.last.result)}</strong>${t.last.result === 'FAIL' ? (t.last.critical ? ' Critical: stopped for a fix.' : ' Not critical, carried to the next test.') : ''}${t.last.evidence ? `<div class="small mono">${esc(t.last.evidence)}</div>` : ''}</div>` : ''}
    ${t.now ? `<div class="now-step"><span class="small muted">Now</span><strong>${esc(t.now.letter)}. ${md(t.now.what)}</strong>${howTo(t.now, found.board.lead)}${t.now.pass ? `<div>Pass if: ${md(t.now.pass)}</div>` : ''}</div>
    <div class="test-actions">
      <button type="button" class="btn primary" data-say="Done (step ${esc(t.now.letter)})">Done, I saw it</button>
      <button type="button" class="btn" data-off="${esc(t.now.letter)}">Something's off</button>
      <label class="btn">Screenshot or file<input type="file" accept="image/*,*/*" capture="environment" data-evidence="${esc(found.board.project)}|${esc(t.now.letter)}" hidden></label>
      <button type="button" class="btn" disabled title="Comes with voice">Hold to talk</button>
    </div>
    <label class="override small"><input type="checkbox" data-override="${esc(found.board.project)}|${esc(t.now.letter)}" ${t.now.override ? 'checked disabled' : ''}> Override proof for this step (logged; it still needs proof before release)</label>` : '<div class="small muted">Every step has a result.</div>'}
    <p class="small muted">Screenshots (Win+PrtScn) go to ${esc(who)} on their own, or paste one here.${testWindow ? ` <button type="button" class="linkish" data-test-back="${esc(who)}">Put it back beside ${esc(who)}</button>` : ''}</p>
  </section>`;
  return html;
}

// Answers a session offers as buttons: a fenced block marked options, one answer
// per line. The block comes out of the reply's text. A half-written one (the reply
// still coming in) is dropped until it closes, so it never flashes up as code.
const OPTIONS = /\n*```options[^\n]*\n([\s\S]*?)(?:```|$)/;

function withoutOptions(text) {
  const m = text.match(OPTIONS);
  if (!m) return { text, options: [] };
  const closed = m[0].trimEnd().endsWith('```');
  const options = closed ? m[1].split('\n').map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean).slice(0, 6) : [];
  return { text: text.slice(0, m.index) + text.slice(m.index + m[0].length), options };
}

// Only the newest reply's answers, and only while it is the last word: once he
// sends anything, or the reply is still being written, they go.
function drawOptions(who, last) {
  const slot = part(who, 'suggest');
  const talk = talks[who];
  if (!slot) return;
  const says = last?.from === 'them' && !talk.streaming && !talk.turn ? withoutOptions(last.text).options : [];
  const html = says.map(s => `<button type="button" class="btn" data-say="${esc(s)}">${esc(s)}</button>`).join('');
  if (slot.dataset.html === html) return;
  slot.innerHTML = html;
  slot.dataset.html = html;
  slot.hidden = !html;
}

async function sendEvidence(project, letter, file) {
  const data64 = await new Promise((ok, bad) => {
    const reader = new FileReader();
    reader.onload = () => ok(reader.result);
    reader.onerror = () => bad(reader.error);
    reader.readAsDataURL(file);
  });
  const res = await fetch('/api/test/evidence', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, letter, name: file.name, data: data64 }) });
  if (!res.ok) showTalkError(data.boards.find(b => b.project === project)?.lead, `The proof didn't go through: ${(await res.json()).error}`);
}

function drawQuestion(who) {
  const slot = part(who, 'question');
  if (!slot) return;
  // The lead's own answer buttons carry the interview question; no second card here.
  const html = mailCards(who);
  if (slot.dataset.html !== html) {
    slot.innerHTML = html;
    slot.dataset.html = html;
  }
}

// Mail from the lead he's talking to that waits on him (an approval, a test
// that's ready) shows here too, so he needn't leave the conversation. A button
// answers it exactly as the mail's own button does, and it files as answered.
// A drafted issue or PR still opens in Mail, where its text can be read and edited.
const talkReplying = new Set();

function mailCards(who) {
  const waiting = data.mail.filter(m => m.from === who && !m.reply && !m.fyi);
  return waiting.map(m => {
    const key = `${m.projectId}|${m.id}`;
    const answers = m.options.length ? m.options : [m.proposed].filter(Boolean);
    const busy = talkReplying.has(key) ? 'disabled' : '';
    const buttons = m.publish
      ? `<button type="button" class="btn pick" data-mail="${esc(key)}">Read it in Mail</button>`
      : answers.map((a, i) => `<button type="button" class="btn ${i === 0 ? 'pick' : ''}" data-talk-reply="${esc(key)}|${i}" ${busy}>${esc(a)}</button>`).join('');
    return `<div class="question">
      <div class="row-left"><span class="age">${esc(m.id)} · mail waiting on you</span><span class="small muted">${esc(m.project)}</span>${m.publish ? '' : `<button type="button" class="dismiss-x" data-dismiss="${esc(key)}" title="Dismiss without answering" aria-label="Dismiss without answering" ${busy}>&times;</button>`}</div>
      <div class="q">${esc(m.question)}</div>
      ${m.whyNow ? `<div class="small why">${esc(m.whyNow)}</div>` : ''}
      <div class="answers">${buttons}</div>
    </div>`;
  }).join('');
}

async function talkReply(button) {
  const [project, id, option] = button.dataset.talkReply.split('|');
  const key = `${project}|${id}`;
  const who = whoOf(button);
  talkReplying.add(key);
  drawQuestion(who);
  const res = await fetch('/api/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, id, option: Number(option) }),
  }).catch(() => null);
  talkReplying.delete(key);
  if (!res?.ok) showTalkError(who, res ? (await res.json()).error : 'Not sent: the Altiora app didn\'t answer.');
  await refresh();
}

// The x on a Talk card or Dismiss in Mail: clears the mail without answering it.
async function dismissMail(key, who) {
  const [project, id] = key.split('|');
  if (!confirm(`Dismiss ${id} without answering? Nothing is approved and the lead isn't woken. It stays on the board, marked dismissed.`)) return;
  talkReplying.add(key);
  if (who) drawQuestion(who);
  const res = await fetch('/api/mail/dismiss', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, id }),
  }).catch(() => null);
  talkReplying.delete(key);
  if (!res?.ok) {
    const error = res ? (await res.json()).error : 'Not dismissed: the Altiora app didn\'t answer.';
    if (who) showTalkError(who, error);
    else {
      $('reply-error').textContent = error;
      $('reply-error').hidden = false;
    }
  }
  replying = false;
  await refresh();
}

// "Spec so far" sits above the team while a lead's interview is open.
function specSoFar() {
  if (open?.type !== 'talk') return '';
  const found = interviewFor(open.who);
  if (!found) return '';
  const { spec: s, board: b } = found;
  const done = s.questions.filter(q => q.answer);
  const fails = s.tests.filter(t => t.status === 'fails').length;
  return `<div class="so-far">
    <div class="row"><h2>Spec so far</h2><span class="hint">updates live</span></div>
    <div class="small muted">${esc(s.title)} · written by <span class="rose">Spec interviewer</span>, never the Builder</div>
    <div class="small muted label">Decided</div>
    <ul class="plain small">${done.map(q => `<li>${esc(q.id)} · ${esc(q.answer)}${q.by && q.by !== 'Owner' ? ` <span class="muted">(${esc(q.by)})</span>` : ''}</li>`).join('') || '<li class="muted">Nothing yet</li>'}</ul>
    <div class="small muted label">Tests so far</div>
    <div class="small">Offline ${s.tests.length}${s.tests.length ? ` · <span class="age">${fails} fail</span>` : ''} · in game ${s.spec?.inGame.length ?? 0} · your steps ${s.spec?.steps.length ? `${s.spec.steps[0].letter} to ${s.spec.steps.at(-1).letter}` : 'none yet'}</div>
    <button type="button" class="linkish" data-spec="${esc(b.project)}|${esc(s.thread)}">Open the full draft</button>
  </div>`;
}

// Sent from here, but a minute on the session's transcript still doesn't have it.
const late = t => 'seen' in t && Date.now() - new Date(t.time) > 60000;

// Unsent messages per person. They outlive reopening the conversation and a
// reload, and go only once the transcript has them.
const pendingBy = JSON.parse(sessionStorage.getItem('altiora-pending') ?? '{}');

// One the app never took (it was closed, or the page reloaded mid-send) would
// sit at the bottom as "not picked up yet" for good. It goes back in the box instead.
for (const [who, list] of Object.entries(pendingBy)) {
  const lost = list.filter(p => !p.accepted);
  if (!lost.length) continue;
  pendingBy[who] = list.filter(p => p.accepted);
  if (!drafts[who]) saveDraft(who, lost.map(p => p.text).join('\n\n'));
}
sessionStorage.setItem('altiora-pending', JSON.stringify(pendingBy));

function keepPending(who, list) {
  pendingBy[who] = list;
  sessionStorage.setItem('altiora-pending', JSON.stringify(pendingBy));
}

// A message sent from here stays on screen until the session's transcript has
// it. The transcript lags the send by a few seconds, and the 4 s refresh used
// to wipe the message in between. Counting copies, so the same words sent twice
// still wait for the second one.
const copies = (turns, text) => (turns ?? []).filter(t => t.from === 'you' && t.text.trim() === text).length;

// Also gone once he has said something later that the transcript does have: a
// line takes messages in order, so this one went before it. Without that, a
// message from before the lead's session changed waited here forever.
function unsaved(pending, turns) {
  const lastYou = (turns ?? []).filter(t => t.from === 'you' && t.time).at(-1)?.time;
  return (pending ?? []).filter(p => copies(turns, p.text) <= p.seen && !(lastYou && lastYou > p.time));
}

// picked is an answer button's text. It goes on its own and leaves whatever he
// had typed, and anything he picked to share, in the box for later.
async function sendTalk(form, picked) {
  const box = form.elements.text;
  const typed = picked ?? box.value.trim();
  const who = whoOf(form);
  const talk = talks[who];
  const items = picked ? [] : sharing[who] ?? [];
  if (items.some(i => i.loading)) return showTalkError(who, 'Still uploading. Send once it finishes.');
  if (!typed && !items.length) return;
  if (!picked && isCommand(typed)) return sendCommand(form, typed);
  // Asked from a mail's "Ask in Talk": the lead sees which mail it's about.
  const about = picked ? null : askingAbout[who];
  const plain = typed.startsWith('//') ? typed.slice(1) : typed;
  const said = about ? `About your mail ${about.id} ("${about.question}"): ${plain}`.trim() : plain;
  // Built the same way server.js does, so the line waiting here matches the transcript.
  const text = [said, sharedLines(items)].filter(Boolean).join('\n\n');
  const turn = { from: 'you', text, time: new Date().toISOString(), seen: copies(talk.turns, text) };
  if (typed) rememberSent(who, typed);
  if (!picked) {
    recall = null;
    setShared(who, []);
    box.value = '';
    fit(box);
  }
  talk.pending = [...talk.pending, turn];
  keepPending(who, talk.pending);
  showTalkError(who, '');
  sendingTo.add(who);
  const send = part(who, 'send');
  send.disabled = true;
  drawTurns(who, true);
  // A closed or stuck app used to leave the message sitting here, Send greyed
  // out, as if it were on its way. The app answers this in well under a second.
  const res = await fetch('/api/talk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ who, text: said, re: about && { project: about.project, id: about.id }, shared: items.map(i => ({ path: i.path })) }),
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  sendingTo.delete(who);
  if (part(who, 'send')) part(who, 'send').disabled = false;
  if (res?.ok) {
    turn.accepted = true;
    keepPending(who, pendingBy[who] ?? []);
    if (!picked && drafts[who]?.text === typed) saveDraft(who, '');
    if (about && askingAbout[who] === about) {
      delete askingAbout[who];
      part(who, 'asking')?.remove();
    }
    return;
  }
  keepPending(who, (pendingBy[who] ?? []).filter(p => p.time !== turn.time || p.text !== text));
  if (talks[who]) talks[who].pending = pendingBy[who];
  drawTurns(who);
  if (!picked && !box.value) box.value = typed;
  if (!picked && !sharing[who]?.length) setShared(who, items);
  fit(box);
  showTalkError(who, res ? (await res.json()).error : 'Not sent: the Altiora app didn\'t answer. If it\'s closed, start it, then send again.');
}

// Slash commands (app/commands.js): the app answers them in the pane and the
// agent hears nothing. Their lines are kept on this PC, the last 40 per person,
// and sit in the conversation by time. A line starting // goes to the agent.
let commandList = [];
fetch('/api/commands').then(r => r.json()).then(list => { commandList = list; }).catch(() => {});
const commandLog = JSON.parse(localStorage.getItem('altiora-commands') ?? '{}');
const saveCommands = () => localStorage.setItem('altiora-commands', JSON.stringify(commandLog));
const isCommand = text => text.startsWith('/') && !text.startsWith('//');

function withCommands(turns, commands) {
  if (!commands.length) return turns;
  const out = [];
  let c = 0;
  for (const t of turns) {
    while (c < commands.length && t.time && commands[c].time < t.time) out.push(commands[c++]);
    out.push(t);
  }
  return [...out, ...commands.slice(c)];
}

function commandHtml(c) {
  return `<div class="turn cmd${c.ok === false ? ' refused' : ''}">
    <div class="row"><code>${esc(c.typed)}</code> · ${since(c.time)}</div>
    <div class="text md">${c.text === null ? '<span class="thinking">Running…</span>' : markdown(c.text)}</div></div>`;
}

async function sendCommand(form, typed) {
  const who = whoOf(form);
  const box = form.elements.text;
  rememberSent(who, typed);
  recall = null;
  box.value = '';
  fit(box);
  saveDraft(who, '');
  drawCommandMenu(who, '');
  showTalkError(who, '');
  const line = { from: 'cmd', typed, time: new Date().toISOString(), text: null };
  commandLog[who] = [...(commandLog[who] ?? []), line].slice(-40);
  saveCommands();
  drawTurns(who, true);
  // /kiln waits up to 20 s for the game.
  const res = await fetch('/api/talk/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ who, text: typed }),
    signal: AbortSignal.timeout(45000),
  }).catch(() => null);
  const answer = res ? await res.json().catch(() => null) : null;
  line.ok = Boolean(answer?.ok);
  line.text = answer?.text ?? answer?.error ?? 'The Altiora app didn\'t answer. If it\'s closed, start it, then try again.';
  saveCommands();
  drawTurns(who, true);
}

// Typing / opens the list of commands, narrowed as he types the word. A click
// or Tab puts the command in the box; Escape closes the list.
function commandMatches(value) {
  const m = /^\/(\S*)$/.exec(value);
  return m ? commandList.filter(c => c.name.startsWith(m[1].toLowerCase())) : [];
}

function drawCommandMenu(who, value) {
  const menu = part(who, 'cmds');
  if (!menu) return;
  const found = commandMatches(value);
  menu.hidden = !found.length;
  menu.innerHTML = found.map(c => `<li><button type="button" data-command="${esc(c.name)}"><code>/${esc(c.name)}</code>${c.args ? ` <span class="args">${esc(c.args)}</span>` : ''}<span class="what">${esc(c.what)}</span></button></li>`).join('');
}

function pickCommand(box, name) {
  const who = whoOf(box);
  box.value = `/${name} `;
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
  saveDraft(who, box.value, box.value.length);
  drawCommandMenu(who, '');
}

document.addEventListener('click', e => {
  const button = e.target.closest('[data-command]');
  if (!button) return;
  pickCommand(part(whoOf(button), 'text'), button.dataset.command);
});

// What he has picked to share with each person and not sent yet: files he
// dropped or uploaded (copied into that person's folder by the app) and folders
// or files picked on the PC (shared by their real path). Kept like drafts.
const sharing = JSON.parse(localStorage.getItem('altiora-sharing') ?? '{}');

function setShared(who, items) {
  if (items.length) sharing[who] = items;
  else delete sharing[who];
  localStorage.setItem('altiora-sharing', JSON.stringify(sharing, (k, v) => k === 'loading' ? undefined : v));
  if (talking(who)) drawShared(who);
}

// Same text as lib/share.js sharedLines.
function sharedLines(items) {
  if (!items.length) return '';
  return `Shared with you:\n${items.map(i => `- \`${i.path}\`${i.kind === 'folder' ? ' (folder)' : ''}`).join('\n')}`;
}

const baseName = path => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

function drawShared(who) {
  const slot = part(who, 'shared');
  if (!slot) return;
  const items = sharing[who] ?? [];
  slot.hidden = !items.length;
  slot.innerHTML = items.map((i, n) => `<li class="chip ${i.kind}${i.loading ? ' loading' : ''}" title="${esc(i.path ?? i.name)}">
    <span class="kind">${i.kind === 'folder' ? 'Folder' : 'File'}</span>
    <span class="name">${esc(i.name)}</span>
    ${i.loading ? `<span class="small">${esc(i.loading)}</span>` : ''}
    <button type="button" class="linkish" data-unshare="${n}" aria-label="Stop sharing ${esc(i.name)}">&times;</button>
  </li>`).join('');
}

function showTalkError(who, text) {
  const err = part(who, 'error');
  if (!err) return;
  err.textContent = text;
  err.hidden = !text;
}

function addShared(who, item) {
  const items = sharing[who] ?? [];
  if (item.path && items.some(i => i.path === item.path)) return;
  setShared(who, [...items, item]);
}

// A POST is held to 25 MB of base64 (server.js), which is about 18 MB of file.
const MAX_FILE = 18e6;
const MAX_DROP = { files: 500, bytes: 200e6 };

function batchStamp() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`;
}

const readAsDataURL = file => new Promise((ok, bad) => {
  const reader = new FileReader();
  reader.onload = () => ok(reader.result);
  reader.onerror = () => bad(reader.error);
  reader.readAsDataURL(file);
});

// Uploads one batch: loose files become one chip each, a folder one chip for
// the whole folder. `files` is [{ file, rel }], rel being "Folder/sub/x.txt"
// for a file inside a dropped or uploaded folder and the bare name otherwise.
async function uploadShared(who, files) {
  files = files.filter(f => f.file.size > 0);
  if (!files.length) return;
  const big = files.find(f => f.file.size > MAX_FILE);
  if (big) return showTalkError(who, `${big.rel} is over 18 MB, too big to copy. Use + then "Pick a folder or file on this PC" to share it where it is.`);
  const bytes = files.reduce((sum, f) => sum + f.file.size, 0);
  if (files.length > MAX_DROP.files || bytes > MAX_DROP.bytes) {
    return showTalkError(who, `That's ${files.length} files, ${Math.round(bytes / 1e6)} MB: too much to copy. Use + then "Pick a folder or file on this PC" to share it where it is.`);
  }
  showTalkError(who, '');
  const stamp = batchStamp();
  const groups = new Map();
  for (const f of files) {
    const top = f.rel.split('/')[0];
    const key = f.rel.includes('/') ? `folder:${top}` : `file:${f.rel}`;
    if (!groups.has(key)) groups.set(key, { name: top, kind: f.rel.includes('/') ? 'folder' : 'file', files: [] });
    groups.get(key).files.push(f);
  }
  for (const g of groups.values()) {
    const chip = { name: g.name, kind: g.kind, loading: 'uploading' };
    addShared(who, chip);
    let done = 0;
    for (const f of g.files) {
      chip.loading = g.files.length > 1 ? `${done}/${g.files.length}` : 'uploading';
      if (talking(who)) drawShared(who);
      const res = await fetch('/api/share', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ who, stamp, name: f.rel, data: await readAsDataURL(f.file) }),
      }).catch(() => null);
      if (!res?.ok) {
        setShared(who, (sharing[who] ?? []).filter(i => i !== chip));
        return showTalkError(who, `${f.rel} didn't upload: ${res ? (await res.json()).error : "the Altiora app didn't answer"}`);
      }
      const { path } = await res.json();
      // The folder's own path: the saved file's path less what's under the folder.
      chip.path = g.kind === 'folder' ? path.slice(0, path.length - f.rel.length + g.name.length) : path;
      done++;
    }
    delete chip.loading;
    setShared(who, sharing[who] ?? []);
  }
}

// A dropped folder only shows its contents through the entries API, a batch at
// a time; the browser never gives its real path.
async function droppedFiles(items) {
  const out = [];
  const walk = async (entry, at) => {
    if (entry.isFile) {
      const file = await new Promise((ok, bad) => entry.file(ok, bad));
      out.push({ file, rel: at + entry.name });
      return;
    }
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((ok, bad) => reader.readEntries(ok, bad));
      if (!batch.length) break;
      for (const child of batch) {
        if (out.length > MAX_DROP.files) return;
        await walk(child, `${at}${entry.name}/`);
      }
    }
  };
  // Taken before the first await: the browser empties the list once the drop event is over.
  const entries = [...items].filter(i => i.kind === 'file').map(i => i.webkitGetAsEntry?.() ?? i.getAsFile());
  for (const entry of entries) {
    if (entry instanceof File) out.push({ file: entry, rel: entry.name });
    else if (entry) await walk(entry, '');
  }
  return out;
}

// The picker for things on the PC: they're shared by their real path, nothing
// copied. It shares with the person whose + was pressed.
let browseWho = null;

async function browse(path) {
  let dialog = $('browse');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'browse';
    document.body.append(dialog);
  }
  const res = await fetch(`/api/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`);
  const found = await res.json();
  const who = browseWho;
  const row = (name, at, kind, extra = '') => `<li class="${kind}">
    ${kind === 'folder' ? `<button type="button" class="linkish name" data-browse-to="${esc(at)}">${esc(name)}</button>` : `<span class="name">${esc(name)}</span>`}
    ${extra}<button type="button" class="btn small-btn" data-pick="${esc(at)}" data-kind="${kind}">Share</button></li>`;
  let body;
  if (!res.ok) body = `<p class="error">${esc(found.error)}</p>`;
  else if (found.places) body = `<ul class="browse-list">${found.places.map(p => row(p, p, 'folder')).join('')}</ul>`;
  else {
    body = `<div class="browse-here">
        ${found.parent ? `<button type="button" class="btn small-btn" data-browse-to="${esc(found.parent)}">Up</button>` : '<button type="button" class="btn small-btn" data-browse-to="">Places</button>'}
        <span class="mono">${esc(found.path)}</span>
        <button type="button" class="btn primary small-btn" data-pick="${esc(found.path)}" data-kind="folder">Share this folder</button>
      </div>
      ${found.error ? `<p class="error">${esc(found.error)}</p>` : ''}
      <ul class="browse-list">
        ${found.folders.map(f => row(f.name, f.path, 'folder')).join('')}
        ${found.files.map(f => row(f.name, f.path, 'file', `<span class="small muted">${size(f.size)}</span>`)).join('')}
        ${!found.folders.length && !found.files.length ? '<li class="muted">Empty folder</li>' : ''}
      </ul>`;
  }
  dialog.innerHTML = `<div class="browse-head"><strong>Share with ${esc(who)} from this PC</strong>
      <button type="button" class="linkish" data-browse-close>Close</button></div>
    <form class="browse-go" data-browse-go>
      <input name="path" spellcheck="false" placeholder="Paste a path, like C:\\Dev\\Enshrouded" value="${esc(found.path ?? '')}">
      <button class="btn small-btn">Go</button>
    </form>
    <p class="small muted">Shared where it is, nothing copied. ${esc(who)} reads it from there.</p>
    ${body}`;
  if (!dialog.open) dialog.showModal();
}

function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

// His message as sent, with the shared block drawn as chips, and pictures the
// app copied for him shown small.
const SHARED_BLOCK = /(?:^|\n\n)Shared with you:\n((?:- `[^`]+`(?: \(folder\))?(?:\n|$))+)$/;

function sharedTurn(t, who) {
  const m = t.from === 'you' ? t.text.match(SHARED_BLOCK) : null;
  if (!m) return null;
  const said = t.text.slice(0, m.index);
  const chips = [...m[1].matchAll(/- `([^`]+)`( \(folder\))?/g)].map(([, path, folder]) => {
    const picture = !folder && /[\\/]\.altiora[\\/]shared[\\/]/.test(path) && /\.(png|jpe?g|webp|gif)$/i.test(path);
    const shot = picture ? `<a class="shot" href="/api/shared?who=${encodeURIComponent(who)}&path=${encodeURIComponent(path)}" target="_blank" rel="noopener"><img src="/api/shared?who=${encodeURIComponent(who)}&path=${encodeURIComponent(path)}" alt="${esc(baseName(path))}" loading="lazy"></a>` : '';
    return `<li class="chip ${folder ? 'folder' : 'file'}" title="${esc(path)}">${shot}<span class="kind">${folder ? 'Folder' : 'File'}</span><span class="name">${esc(baseName(path))}</span></li>`;
  });
  return `${said ? markdown(said) : ''}<ul class="shared-list sent">${chips.join('')}</ul>`;
}

// Enough markdown for what the sessions and the owner write: paragraphs, headings,
// bullet, numbered and lettered lists (nested by two spaces), tables, quotes,
// rules, fenced code, `code`, **bold**, *italic*, ~~struck~~ and links. Escaped
// first, so nothing typed can become live HTML. The only tags added are these,
// and links only for http and https.
const LIST_ITEM = /^(\s*)(?:([-+*•])|(\d+|[a-z])([.)])) /;
const HEADING = /^(#{1,6}) +(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/;
const QUOTE = /^ {0,3}&gt; ?/;
const TABLE_LINE = /\|/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const link = (url, label) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;

// Links, `code`, **bold**, *italic* and ~~struck~~ inside one line of already
// escaped text. A bare URL ends at an escaped quote or bracket too. Code is set
// aside first so stars and tildes inside it stay as typed.
const inline = s => {
  const code = [];
  return s
    .replace(/`([^`\n]+)`/g, (m, c) => `\uE000${code.push(c) - 1}\uE000`)
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<\uE000])*[^\s<.,;:!?)&\uE000])/g, (m, label, url, bare) => bare ? link(bare, bare) : link(url, label))
    .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g, (m, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*\w])\*(?![\s*])([^*\n]*[^\s*])\*(?![*\w])|(^|[^_\w])_(?![\s_])([^_\n]*[^\s_])_(?![_\w])/g, (m, p1, a, p2, b) => `${p1 ?? p2}<em>${a ?? b}</em>`)
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/\uE000(\d+)\uE000/g, (m, i) => `<code>${code[i]}</code>`);
};

// Test steps and spec lines are written in markdown; shown raw, step A read
// "A. **Load.**" with the stars.
const md = s => inline(esc(s ?? ''));
const plain = s => String(s ?? '').replace(/\*\*|`/g, '');

const markdown = text => blocks(esc(text));

// Works on text that is already escaped, so a quote can run its inside through again.
function blocks(text) {
  const parts = text.split(/```/).map((part, i) => i % 2 ? `<pre><code>${part.replace(/^[^\n]*\n/, '')}</code></pre>` : part);
  return parts.map((part, i) => i % 2 ? part : part.split(/\n{2,}/).map(block => {
    const lines = block.split('\n').filter(l => l.trim());
    // A block can mix text, a heading, a list and a table, with no blank line
    // between them, as Claude often writes it.
    const runs = [];
    const add = (kind, line) => {
      if (runs.at(-1)?.kind === kind && kind !== 'heading' && kind !== 'rule') runs.at(-1).lines.push(line);
      else runs.push({ kind, lines: [line] });
    };
    for (let n = 0; n < lines.length; n++) {
      const l = lines[n];
      if (runs.at(-1)?.kind === 'table' && TABLE_LINE.test(l)) add('table', l);
      else if (TABLE_LINE.test(l) && TABLE_LINE.test(lines[n + 1] ?? '') && TABLE_RULE.test(lines[n + 1])) { runs.push({ kind: 'table', lines: [l] }); n++; }
      else if (HEADING.test(l)) add('heading', l);
      else if (RULE.test(l)) add('rule', l);
      else if (QUOTE.test(l)) add('quote', l);
      else if (LIST_ITEM.test(l)) add('list', l);
      else add('text', l);
    }
    return runs.map(r => {
      if (r.kind === 'table') return table(r.lines);
      if (r.kind === 'heading') {
        const [, hashes, words] = r.lines[0].match(HEADING);
        return `<h4 class="h${hashes.length}">${inline(words)}</h4>`;
      }
      if (r.kind === 'rule') return '<hr>';
      if (r.kind === 'quote') return `<blockquote>${blocks(r.lines.map(l => l.replace(QUOTE, '')).join('\n'))}</blockquote>`;
      if (r.kind === 'list') return list(r.lines, inline);
      return `<p>${r.lines.map(inline).join('<br>')}</p>`;
    }).join('');
  }).join('')).join('');
}

// One row's cells. A pipe inside `code` or written \| stays in the cell.
function cells(line) {
  const out = [''];
  let code = false;
  const s = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { out[out.length - 1] += '|'; i++; continue; }
    if (s[i] === '`') code = !code;
    if (s[i] === '|' && !code) out.push('');
    else out[out.length - 1] += s[i];
  }
  return out.map(c => c.trim());
}

// The first line is the header; the rule line under it was dropped by blocks().
// Wide tables scroll sideways inside the bubble.
function table(lines) {
  const [head, ...rows] = lines.map(cells);
  const width = head.length;
  const row = (r, tag) => `<tr>${Array.from({ length: width }, (_, i) => `<${tag}>${inline(r[i] ?? '')}</${tag}>`).join('')}</tr>`;
  return `<div class="table-wrap"><table><thead>${row(head, 'th')}</thead><tbody>${rows.map(r => row(r, 'td')).join('')}</tbody></table></div>`;
}

// Every two spaces of indent is one level deeper.
function list(lines, inline) {
  const open = [];
  const shut = () => `</li></${['main', 'sub'].includes(open.pop()) ? 'ul' : 'ol'}>`;
  let html = '';
  for (const l of lines) {
    const m = l.match(LIST_ITEM);
    const [marker, indent, , n] = m;
    const depth = Math.min(Math.floor(indent.length / 2), open.length);
    const kind = markerKind(m);
    while (open.length > depth + 1) html += shut();
    if (open.length === depth + 1 && open.at(-1) !== kind) html += shut();
    if (open.length === depth + 1) html += '</li>';
    else {
      open.push(kind);
      html += kind === 'number' ? `<ol start="${n}">` : kind === 'letter' ? `<ol type="a" start="${n.charCodeAt(0) - 96}">` : '<ul>';
    }
    html += `<li>${inline(l.slice(marker.length))}`;
  }
  while (open.length) html += shut();
  return html;
}

function renderRules() {
  const { never, standing, used } = data.rules;
  const scopes = [['all', 'All mods'], ...data.boards.map(b => [b.project, b.name])];
  const scopeName = id => scopes.find(([k]) => k === id)?.[1] ?? id;
  $('view').innerHTML = `
    <div>
      <h1>What the staff may answer for you</h1>
      <div class="meta">Leads check these before mailing you. Every use is logged on the board.</div>
    </div>
    <div class="rules">
      <section aria-label="Standing answers">
        <h2>Standing answers</h2>
        <ul>${standing.map(s => `<li>
          <div class="row muted"><span>${esc(s.id)} · ${esc(scopeName(s.scope))}</span><span>used ${used[s.id] ?? 0} ${used[s.id] === 1 ? 'time' : 'times'}</span></div>
          <strong>${esc(s.question)}</strong><span>${esc(s.answer)}</span></li>`).join('') || '<li class="muted">None yet. When you give the same answer twice, a lead will ask whether to make it standing.</li>'}</ul>
        <form data-standing-form>
          <h3 class="small muted">Add one</h3>
          <label>For<select name="scope">${scopes.map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join('')}</select></label>
          <label>When a lead asks<input name="question" required></label>
          <label>The answer is<input name="answer" required></label>
          <button class="btn primary">Add standing answer</button>
        </form>
      </section>
      <section aria-label="Never-list">
        <div class="row"><h2>Never-list</h2><span class="age">always asks you</span></div>
        <p class="muted">No standing answer can cover these. Only you can change this list.</p>
        <ul>${never.map(n => `<li><span><span class="dot pink"></span> ${esc(n)}</span></li>`).join('')}</ul>
        <h3 class="small muted">Retries</h3><p>Two tries, then it comes to your mailbox with what was tried.</p>
        <h3 class="small muted">Permission prompts</h3><p>No agent answers another agent's prompt. What you've pre-accepted lives in Claude Code's settings, and editing those is yours.</p>
      </section>
    </div>`;
}

async function addStanding(form) {
  const body = Object.fromEntries(new FormData(form));
  const res = await fetch('/api/standing', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.ok) await refresh();
}

function setMode(next) {
  mode = next;
  open = defaultOpen();
  render();
}

// While a conversation is open, its transcript is read again: every second while
// a reply is on its way, so each step and the reply show as they land, and every
// 4 s otherwise. Side by side, each pane keeps its own pace.
let talkTicks = 0;
setInterval(() => {
  talkTicks++;
  for (const who of shownPanes()) {
    if (sendingTo.has(who)) continue;
    const talk = talks[who];
    const waiting = doingNow(talk) || talk?.streaming || talk?.pending?.length || talk?.turns?.at(-1)?.from === 'you';
    if (waiting || talkTicks % 4 === 0) loadTalk(who);
  }
}, 1000);

function renderMail(m) {
  if (m.publish) return renderSend(m);
  const board = data.boards.find(b => b.project === m.projectId);
  const answers = m.options.length ? m.options : [m.proposed].filter(Boolean);
  const onThread = m.thread ? board.entries.filter(e => e.fields.thread === m.thread && e.id !== m.id).slice(0, 5) : [];
  const earlier = earlierOnThread(m);
  const proof = m.proof.map(p => `<li><span class="dot green"></span>${p.link
    ? `<a href="#" data-file="${esc(p.link)}">${esc(p.label)}</a>`
    : esc(p.label)}</li>`).join('');
  const ask = `<button type="button" class="btn" data-ask="${esc(m.projectId)}|${esc(m.id)}">Ask ${esc(board.lead)} in Talk</button>`;
  const chat = `<button type="button" class="linkish" data-talk="${esc(board.lead)}">Open the chat with ${esc(board.lead)}</button>`;

  $('view').innerHTML = `
    <button type="button" class="back phone-only" data-back>&larr; Mailbox</button>
    <div>
      <h1>${esc(m.question)}</h1>
      <div class="meta">
        <span class="who">From ${esc(m.from)}, project lead, ${esc(m.project)}</span>
        <span>Sent ${esc(shortTime(m.sent))}</span>
        ${m.reply ? `<span class="pill done">Answered</span>` : m.fyi ? '<span class="pill fyi">For your info, nothing needed</span>' : `<span class="pill">${cap(m.urgency)} · waiting ${waited(m.sent)}</span>`}
      </div>
    </div>
    ${m.reply ? `<div class="actions">${ask}</div>` : `
    <label class="own-words">Notes for ${esc(m.from)} (optional: they go with the button you press, and ${esc(m.from)} reads them first)<textarea data-notes="${esc(mailKey(m))}">${esc(mailNotes[mailKey(m)] ?? '')}</textarea></label>
    <div class="actions">
      ${answers.map((a, i) => `<button type="button" class="btn ${i === 0 ? 'primary' : ''}" data-option="${i}">${esc(a)}</button>`).join('')}
      ${m.actions ? '' : '<button type="button" class="btn" data-own>Answer with just the notes</button>'}
      ${ask}
      <button type="button" class="btn" data-dismiss="${esc(mailKey(m))}" title="Clears it from waiting on you without answering. Nothing is approved.">Dismiss</button>
    </div>
    <p class="error" id="reply-error" hidden></p>`}
    <dl class="card">
      <dt>The question</dt><dd>${esc(m.body || m.question)}</dd>
      <dt>Proposed answer</dt><dd class="proposed">${esc(m.proposed)}</dd>
      ${m.whyNow ? `<dt>Why now</dt><dd>${esc(m.whyNow)}</dd>` : ''}
      ${proof ? `<dt>Proof</dt><dd><ul class="proof">${proof}</ul></dd>` : ''}
      ${m.whyYou ? `<dt>Why you</dt><dd class="muted">${esc(m.whyYou)}</dd>` : ''}
    </dl>
    ${m.talked.length ? `<div class="talked"><div class="row"><span>Talked about in Talk</span>${chat}</div>${m.talked.map(t => `<div><span class="muted small">You, ${esc(shortTime(t.time))}:</span> ${esc(t.text.replace(/^About your mail e\d+ \(".*?"\): /, ''))}</div>`).join('')}</div>` : ''}
    ${m.comments.map(c => `<div class="your-answer"><div class="row">Your comment · ${esc(shortTime(c.time))}</div>${esc(c.text)}</div>`).join('')}
    ${m.reply ? `<div class="your-answer"><div class="row">${m.reply.fields.action === 'dismiss' ? 'You dismissed it' : m.reply.fields.withdrawn ? `Withdrawn by ${esc(m.reply.author)}` : 'You'} · ${esc(shortTime(m.reply.time))}</div>${esc(m.reply.fields.withdrawn ?? m.reply.fields.answer)}${m.reply.body ? `<div class="small"><span class="muted">Notes:</span> ${esc(m.reply.body)}</div>` : ''}</div>` : ''}
    ${m.reply?.fields.talk === 'yes' ? `<div class="talked"><div class="row"><span>Carried on in Talk</span>${chat}</div></div>` : ''}
    ${m.endings.map(o => `<div class="ended"><div class="row"><span>How it ended</span><span class="muted">${esc(o.author)} · ${esc(shortTime(o.time))}</span></div>${esc(o.text)}</div>`).join('')}
    ${m.spec && findSpec(m.projectId, m.spec) ? `<div class="gate"><h3>Before any build</h3><p class="small muted">A build can't start until all five are true. A hook checks them, not the lead's word.</p>${checksHtml(findSpec(m.projectId, m.spec).checks)}${m.reply ? '' : '<p class="small muted">"Approve, build later" approves and locks the spec. The build starts when you say "build it". "Change something" reopens the interview in Talk.</p>'}</div>` : ''}
    ${earlier.length ? `<details class="earlier"><summary>Earlier on this thread (${earlier.length})</summary>${earlier.map(e => `<button type="button" class="linkish" data-mail="${esc(e.projectId)}|${esc(e.id)}"><strong>${esc(e.question)}</strong> <span class="muted">${e.reply ? 'You: ' + esc(e.reply.fields.action === 'dismiss' ? 'dismissed' : e.reply.fields.withdrawn ? 'withdrawn' : e.reply.fields.answer) : 'not answered'}${e.endings.length ? ' · ' + esc(e.endings.at(-1).text) : ''}</span></button>`).join('')}</details>` : ''}
    ${onThread.length ? `<div class="timeline"><h3>On the board, thread ${esc(m.thread)}</h3>${onThread.map(entryHtml).join('')}</div>` : ''}`;
}

// A GitHub issue or PR a lead drafted. What's in the envelope is exactly what
// the Publisher posts; pressing Approve and send seals it, edits included.
// { key, step: null | 'confirm' | 'back', editing, title, text }, kept across
// redraws so a refresh can't drop his edits.
let sendUi = null;

function renderSend(m) {
  const p = m.publish;
  const key = `${m.projectId}|${m.id}`;
  if (sendUi?.key !== key) sendUi = { key, step: null, editing: false, title: p.title, text: p.text, nexus: p.kind.startsWith('nexus-'), paste: p.kind === 'nexus-page' || p.kind === 'nexus-news' };
  const nexus = p.kind.startsWith('nexus-');
  const paste = p.kind === 'nexus-page' || p.kind === 'nexus-news';
  const what = { pr: 'pull request', issue: 'issue', 'nexus-file': 'file version', 'nexus-page': 'page text', 'nexus-news': 'news post' }[p.kind] ?? p.kind;
  const repo = p.repo.replace(/^github\.com\//, '');
  const sealedNow = Boolean(m.reply);
  const title = sealedNow ? p.title : sendUi.title;
  const text = sealedNow ? p.text : sendUi.text;
  const locked = !sendUi.editing || sealedNow;
  const blocked = p.missing || (p.changed && `${m.from} changed the draft after mailing it, so it isn't what this mail described. Send it back, or wait for a new mail.`);
  const n = p.nexus ?? {};
  const command = p.kind === 'nexus-file'
    ? `Nexus API: upload ${n.zip}, add it as version ${n.version} of file ${n.file} on ${repo} (${n.category}${n.archive ? ', older version archived' : ''}), then the text as its changelog`
    : paste ? `Puts the approved text on your clipboard and opens https://www.${repo}. You paste it and save. Nexus has no API for ${what}.`
    : p.kind === 'pr'
    ? `gh pr create --repo ${repo} --head ${p.head}${p.base ? ` --base ${p.base}` : ''} --title "<approved title>" --body-file <approved text>`
    : `gh issue create --repo ${repo} --title "<approved title>" --body-file <approved text>`;

  let status = '';
  if (m.outcome?.state === 'sent') status = `<div class="sent-box"><strong>Sent ${esc(shortTime(m.outcome.time))}.</strong> <a href="${esc(m.outcome.link)}" target="_blank" rel="noopener">Open it on ${nexus ? 'Nexus' : 'GitHub'}</a>.${nexus ? '' : ` ${esc(m.from)} is watching it for a reply.`}</div>`;
  else if (m.outcome?.state === 'handed') status = `<div class="sent-box"><strong>On your clipboard ${esc(shortTime(m.outcome.time))}.</strong> Paste it on <a href="${esc(m.outcome.link)}" target="_blank" rel="noopener">the Nexus page</a> and save.</div>`;
  else if (m.outcome) status = `<p class="error">Not sent: ${esc(m.outcome.why)}</p>`;
  else if (m.reply?.fields.action === 'publish') status = '<p class="muted">Sending. The Publisher is posting it now.</p>';
  else if (m.reply) status = `<div class="your-answer"><div class="row">${m.reply.fields.action === 'dismiss' ? 'You dismissed it' : m.reply.fields.withdrawn ? `Withdrawn by ${esc(m.reply.author)}` : 'You'} · ${esc(shortTime(m.reply.time))}</div>${esc(m.reply.fields.withdrawn ?? m.reply.fields.answer)}${m.reply.body ? `: ${esc(m.reply.body)}` : ''}</div>`;

  const pill = m.outcome?.state === 'sent' ? '<span class="pill done">Sent</span>'
    : m.outcome?.state === 'handed' ? '<span class="pill done">Yours to paste</span>'
    : m.reply ? `<span class="pill done">${m.outcome ? 'Not sent' : m.reply.fields.action === 'publish' ? 'Sending' : 'Answered'}</span>`
    : `<span class="pill">Waiting on you · ${waited(m.sent)}</span>`;

  $('view').innerHTML = `
    <button type="button" class="back phone-only" data-back>&larr; Mailbox</button>
    <div>
      <h1>${esc(m.question)}</h1>
      <div class="meta"><span class="who">From ${esc(m.from)}, project lead, ${esc(m.project)}</span><span>Sent ${esc(shortTime(m.sent))}</span>${pill}</div>
    </div>
    <dl class="card">
      <dt>Goes to</dt><dd>${nexus ? `https://www.${esc(repo)}, as ${what === 'file version' ? 'a new file version' : `a ${what}`}` : `${esc(repo)} on GitHub, as ${p.kind === 'pr' ? 'a pull request' : 'an issue'}`}</dd>
      <dt>Posted as</dt><dd>${nexus ? (paste ? 'you, by hand: nothing is posted for you' : 'you, with the Nexus API key on this PC') : `${esc(p.account)}, the GitHub login on this PC`}</dd>
      ${p.kind === 'nexus-file' ? `<dt>The zip</dt><dd>${esc(n.zip)}, version ${esc(n.version)}${n.description ? `: ${esc(n.description)}` : ''}</dd>` : ''}
      <dt>Why ${esc(m.from)} wants this</dt><dd>${esc(m.body)}</dd>
    </dl>
    ${status}
    ${m.reply ? '' : `${blocked ? `<p class="error">${esc(blocked)}</p>` : ''}${sendActions(m, what, repo, Boolean(blocked))}`}
    <p class="error" id="reply-error" hidden></p>
    <section class="envelope" aria-label="Exactly what will be posted">
      <div class="row"><strong>${sealedNow ? 'What was sealed when you pressed' : 'Exactly what will be posted'}</strong><span class="muted">${sealedNow ? (m.reply.fields.sealed ? `sealed ${esc(m.reply.fields.sealed.slice(0, 12))}${m.reply.fields.edited ? ', with your edits' : ''}` : '') : 'sealed when you press Approve'}</span></div>
      <label>Title<input data-send-title value="${esc(title)}" ${locked ? 'readonly' : ''}></label>
      <label>${p.kind === 'nexus-file' ? 'Changelog' : 'Text'}<textarea data-send-text ${locked ? 'readonly' : ''}>${esc(text)}</textarea></label>
      ${p.kind === 'pr' ? `<p class="small muted">Merges ${esc(p.head)} into ${esc(p.base || 'the default branch')}.</p>` : ''}
    </section>
    <details><summary class="small muted">The command the Publisher runs</summary><pre class="file">${esc(command)}</pre></details>`;
}

function sendActions(m, what, repo, blocked) {
  if (sendUi.step === 'confirm') return `<div class="confirm">
    <strong>${sendUi.paste ? `Put this ${what} on your clipboard and open the page?` : `Post this ${what} to ${esc(repo)} now?`}</strong>
    <p class="small muted">${sendUi.paste ? 'You paste and save it yourself.' : sendUi.nexus ? 'It goes up on Nexus at once.' : 'It can\'t be unsent. You can close it on GitHub afterwards.'}</p>
    <div class="actions"><button type="button" class="btn primary" data-send="yes">Yes, send it</button><button type="button" class="btn" data-send="cancel">Cancel</button></div>
  </div>`;
  if (sendUi.step === 'back') return `<form class="own-words" data-send-back>
    <label>What ${esc(m.from)} should change (optional)<textarea name="note"></textarea></label>
    <div class="actions"><button class="btn primary">Send back</button><button type="button" class="btn" data-send="cancel">Cancel</button></div>
  </form>`;
  return `<div class="actions">
    ${blocked ? '' : `<button type="button" class="btn primary" data-send="approve">Approve and send</button>
    <button type="button" class="btn" data-send="edit">${sendUi.editing ? 'Done editing' : 'Edit text'}</button>`}
    <button type="button" class="btn" data-send="back">Send back</button>
    <button type="button" class="btn" data-send="drop">Don't send</button>
  </div>`;
}

// The edits live in sendUi, not the page, so a redraw keeps them.
function keepEdits() {
  const title = $('view').querySelector('[data-send-title]');
  const text = $('view').querySelector('[data-send-text]');
  if (!sendUi || !title || title.readOnly) return;
  sendUi.title = title.value;
  sendUi.text = text.value;
}

async function sendAction(action) {
  keepEdits();
  const options = { yes: 0, back: 1, drop: 2 };
  if (action === 'approve') sendUi.step = 'confirm';
  else if (action === 'cancel') sendUi.step = null;
  else if (action === 'back' && !sendUi.step) sendUi.step = 'back';
  else if (action === 'edit') sendUi.editing = !sendUi.editing;
  if (action in options && (action !== 'back' || sendUi.step !== 'back')) {
    const choice = action === 'yes' ? { option: 0, title: sendUi.title, text: sendUi.text } : { option: options[action] };
    if (action === 'drop' && !confirm("Don't send this? The draft stays in the outbox, unsent.")) return;
    replying = false;
    return sendReply(choice);
  }
  // While he's working on it, live updates wait, as they do for a typed reply.
  replying = sendUi.editing || Boolean(sendUi.step);
  renderView();
  if (action === 'edit' && sendUi.editing) $('view').querySelector('[data-send-text]').focus();
  if (sendUi.step === 'confirm') $('view').querySelector('[data-send="yes"]').focus();
  if (sendUi.step === 'back') $('view').querySelector('[data-send-back] textarea').focus();
}

function entryHtml(e) {
  const skip = new Set(['thread']);
  const fields = Object.entries(e.fields).filter(([k]) => !skip.has(k))
    .map(([k, v]) => `${esc(k)}: ${esc([].concat(v).join('; '))}`).join(' · ');
  return `<div class="entry ${esc(e.kind)}">
    <div class="row"><span><span class="kind">${esc(e.kind)}</span> <span class="who ${e.author === 'Owner' ? 'owner' : e.author === 'watcher' ? 'watcher' : ''}">${esc(e.author)}</span></span>
      <span class="muted">${esc(e.id)} · ${esc(e.time)}</span></div>
    ${fields ? `<div class="fields">${fields}</div>` : ''}
    ${e.body ? `<div class="body">${esc(e.body)}</div>` : ''}
  </div>`;
}

function renderBoard(b) {
  const rows = b.threads.map(t => `<tr>
    <td><strong>${esc(t.title)}</strong><div class="small muted">${esc(t.name)}${t.branch ? ' · ' + esc(t.branch) : ''}</div></td>
    <td><span class="chip ${esc(t.progress)}">${esc(t.progress)}</span></td>
    <td><span class="chip ${esc(t.acceptance)}">${esc(t.acceptance)}</span></td>
    <td class="small muted">${esc(t.last.id)} ${esc(t.last.kind)}<br>${esc(t.last.time)}</td>
  </tr>`).join('');
  $('view').innerHTML = `
    <button type="button" class="back phone-only" data-back>&larr; Boards</button>
    <div>
      <h1>${esc(b.name)} board</h1>
      <div class="meta"><span class="who">Project lead ${esc(b.lead)}</span>${b.repo ? `<span>${esc(b.repo)}</span>` : ''}<span>${esc(b.path)}</span></div>
    </div>
    ${b.problems.length ? `<p class="error">This board has lines that don't parse: ${b.problems.map(esc).join('; ')}</p>` : ''}
    ${buildCard(b.build)}
    <table>
      <thead><tr><th>Thread</th><th>Progress</th><th>Acceptance</th><th>Last entry</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4" class="muted">No threads yet.</td></tr>'}</tbody>
    </table>
    ${b.scope.length ? `<div class="scope"><h3>Who owns what</h3><ul>${b.scope.map(s => `<li><strong>${esc(s.owner)}</strong>: ${s.covers.map(esc).join(', ')}</li>`).join('')}</ul></div>` : ''}
    <div class="timeline"><h3>Every entry, newest first</h3>${b.entries.map(entryHtml).join('')}</div>`;
}

async function renderFile() {
  const { project, path } = open;
  $('view').innerHTML = `<button type="button" class="back" data-back-file>&larr; Back</button><h1>${esc(path)}</h1><p class="muted">Loading</p>`;
  const res = await fetch(`/api/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`);
  const body = await res.json();
  if (open?.type !== 'file' || open.path !== path) return;
  $('view').querySelector('p').outerHTML = res.ok ? `<pre class="file">${esc(body.text)}</pre>` : `<p class="error">${esc(body.error)}</p>`;
}

// choice is { option: n } for a button or { answer: text } for his own words.
// Notes typed on a mail, kept per mail so a redraw can't drop them. They go out
// with whichever answer he presses.
const mailNotes = {};
const mailKey = m => `${m.projectId}|${m.id}`;

async function sendReply(choice) {
  const m = data.mail.find(x => x.projectId === open.project && x.id === open.id);
  const notes = (mailNotes[mailKey(m)] ?? '').trim();
  if ('option' in choice && notes && !('note' in choice)) choice = { ...choice, note: notes };
  if ('answer' in choice && !choice.answer) {
    const err = $('reply-error');
    err.textContent = 'Type your answer in the notes first.';
    err.hidden = false;
    return;
  }
  for (const b of $('view').querySelectorAll('button')) b.disabled = true;
  const res = await fetch('/api/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: m.projectId, id: m.id, ...choice }),
  });
  const answer = await res.json();
  if (!res.ok) {
    const err = $('reply-error');
    err.textContent = answer.error;
    err.hidden = false;
    for (const b of $('view').querySelectorAll('button')) b.disabled = false;
    return;
  }
  replying = false;
  delete mailNotes[mailKey(m)];
  await refresh();
  // Live work (the guided test, a reopened interview, "I'm in") carries on in
  // the lead's chat, so he lands there instead of on a closed mail.
  if (answer.talk) openTalk(answer.talk);
}

// The mail a question in Talk is about, per person, until it is sent.
const askingAbout = {};

// On a phone the open mail or board covers the list until "back".
let phoneOpened = false;

document.addEventListener('click', e => {
  const t = e.target.closest('button, a');
  if (!t) return;
  if (t.dataset.talkReply) {
    talkReply(t);
  } else if (t.dataset.dismiss) {
    dismissMail(t.dataset.dismiss, t.closest('.question') ? whoOf(t) : null);
  } else if (t.dataset.mail) {
    const [project, id] = t.dataset.mail.split('|');
    mode = 'mail';
    open = { type: 'mail', project, id };
    replying = false;
    phoneOpened = true;
    render();
  } else if (t.dataset.board) {
    open = { type: 'board', project: t.dataset.board };
    phoneOpened = true;
    render();
  } else if (t.dataset.talk) {
    openTalk(t.dataset.talk);
  } else if (t.dataset.closePane) {
    closePane(t.dataset.closePane);
  } else if ('earlier' in t.dataset) {
    loadEarlier(whoOf(t));
  } else if (t.dataset.ask) {
    const [project, id] = t.dataset.ask.split('|');
    const m = data.mail.find(x => x.projectId === project && x.id === id);
    const lead = data.boards.find(b => b.project === project).lead;
    askingAbout[lead] = { project, id, question: m.question };
    openTalk(lead);
    part(lead, 'text')?.focus();
  } else if ('unask' in t.dataset) {
    const who = whoOf(t);
    delete askingAbout[who];
    part(who, 'asking')?.remove();
  } else if (t.dataset.mode) {
    setMode(t.dataset.mode);
  } else if (t.dataset.cut) {
    const [name, quality] = t.dataset.cut.split('|');
    startCut(name, quality);
  } else if (t.dataset.spec) {
    const [project, thread] = t.dataset.spec.split('|');
    mode = 'specs';
    open = { type: 'spec', project, thread };
    phoneOpened = true;
    render();
  } else if (t.dataset.fileOf) {
    e.preventDefault();
    const [project, path] = t.dataset.fileOf.split('|');
    open = { type: 'file', project, path, back: open };
    renderView();
  } else if (t.dataset.off) {
    const box = part(whoOf(t), 'text');
    if (!box) return;
    box.value = `Something's off on ${t.dataset.off}: `;
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  } else if (t.dataset.say !== undefined) {
    const who = whoOf(t);
    const form = paneOf(who)?.querySelector('[data-talk-form]');
    if (form && !sendingTo.has(who)) sendTalk(form, t.dataset.say);
  } else if (t.dataset.file !== undefined) {
    e.preventDefault();
    open = { type: 'file', project: open.project, path: t.dataset.file, back: open };
    renderView();
  } else if (t.dataset.libFile !== undefined) {
    e.preventDefault();
    open = { type: 'libfile', path: t.dataset.libFile, back: open };
    renderView();
  } else if ('backFile' in t.dataset) {
    open = open.back;
    renderView();
  } else if ('back' in t.dataset) {
    phoneOpened = false;
    render();
  } else if (t.dataset.send) {
    sendAction(t.dataset.send);
  } else if (t.dataset.option !== undefined) {
    sendReply({ option: Number(t.dataset.option) });
  } else if ('own' in t.dataset) {
    const m = data.mail.find(x => x.projectId === open.project && x.id === open.id);
    sendReply({ answer: (mailNotes[mailKey(m)] ?? '').trim() });
  } else if ('cancel' in t.dataset) {
    replying = false;
    renderView();
  } else if (t.dataset.tab) {
    document.body.dataset.tab = t.dataset.tab;
    if (t.dataset.tab !== 'team') mode = t.dataset.tab;
    phoneOpened = false;
    for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-current', b === t);
    render();
  }
});

function closePlus() {
  for (const menu of document.querySelectorAll('.plus-menu')) menu.hidden = true;
  for (const b of document.querySelectorAll('[data-plus]')) b.setAttribute('aria-expanded', 'false');
}

document.addEventListener('click', e => {
  const t = e.target;
  const plus = t.closest('[data-plus]');
  if (plus) {
    const menu = plus.parentElement.querySelector('.plus-menu');
    const opening = menu.hidden;
    closePlus();
    menu.hidden = !opening;
    plus.setAttribute('aria-expanded', String(opening));
    return;
  }
  if (!t.closest('.plus-menu')) closePlus();
  if (t.closest('[data-browse]')) {
    closePlus();
    browseWho = whoOf(t);
    browse('');
  } else if (t.closest('[data-browse-to]')) {
    browse(t.closest('[data-browse-to]').dataset.browseTo);
  } else if (t.closest('[data-browse-close]')) {
    $('browse').close();
  } else if (t.closest('[data-pick]')) {
    const { pick, kind } = t.closest('[data-pick]').dataset;
    addShared(browseWho, { path: pick, name: baseName(pick), kind });
    $('browse').close();
    part(browseWho, 'text')?.focus();
  } else if (t.closest('[data-unshare]')) {
    const at = Number(t.closest('[data-unshare]').dataset.unshare);
    const who = whoOf(t);
    setShared(who, (sharing[who] ?? []).filter((_, n) => n !== at));
  }
});

document.addEventListener('submit', e => {
  if (e.target.matches('[data-browse-go]')) {
    e.preventDefault();
    browse(new FormData(e.target).get('path').trim());
  } else if (e.target.matches('[data-form]')) {
    e.preventDefault();
    sendReply({ answer: new FormData(e.target).get('answer') });
  } else if (e.target.matches('[data-send-back]')) {
    e.preventDefault();
    replying = false;
    sendReply({ option: 1, note: new FormData(e.target).get('note') });
  } else if (e.target.matches('[data-talk-form]')) {
    e.preventDefault();
    if (!sendingTo.has(whoOf(e.target))) sendTalk(e.target);
  } else if (e.target.matches('[data-standing-form]')) {
    e.preventDefault();
    addStanding(e.target);
  }
});

document.addEventListener('change', async e => {
  const t = e.target;
  if (t.matches('[data-share-files]') && t.files?.length && open?.type === 'talk') {
    closePlus();
    const files = [...t.files].map(file => ({ file, rel: file.webkitRelativePath || file.name }));
    t.value = '';
    uploadShared(whoOf(t), files);
  } else if (t.dataset.evidence && t.files?.[0]) {
    const [project, letter] = t.dataset.evidence.split('|');
    await sendEvidence(project, letter, t.files[0]);
    t.value = '';
  } else if (t.dataset.override && t.checked) {
    const [project, letter] = t.dataset.override.split('|');
    t.disabled = true;
    await fetch('/api/test/override', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, letter }) });
  }
});

// A screenshot pasted into the Talk box during a test is proof for the current
// step. Any other pasted file or picture is shared like a dropped one.
document.addEventListener('paste', e => {
  if (!e.target.closest?.('[data-talk-form]') || open?.type !== 'talk') return;
  const who = whoOf(e.target);
  const found = testFor(who);
  const files = [...(e.clipboardData?.items ?? [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
  if (!files.length) return;
  e.preventDefault();
  const image = files.find(f => f.type.startsWith('image/'));
  if (found?.test.now && image) return sendEvidence(found.board.project, found.test.now.letter, image);
  // A pasted screenshot is always called image.png: give each its own name.
  uploadShared(who, files.map((file, n) => ({ file, rel: file.name === 'image.png' ? `pasted-${n + 1}.png` : file.name })));
});

// Dropping on the conversation or the box shares what was dropped.
const droppingFiles = e => open?.type === 'talk' && [...(e.dataTransfer?.types ?? [])].includes('Files') && e.target.closest?.('#view');

document.addEventListener('dragover', e => {
  if (!droppingFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  document.body.toggleAttribute('data-dropping', true);
});

document.addEventListener('dragleave', e => {
  if (!e.relatedTarget || !e.relatedTarget.closest?.('#view')) document.body.removeAttribute('data-dropping');
});

document.addEventListener('drop', async e => {
  document.body.removeAttribute('data-dropping');
  if (!droppingFiles(e)) return;
  e.preventDefault();
  const who = whoOf(e.target);
  const files = await droppedFiles(e.dataTransfer.items);
  uploadShared(who, files);
});

// A text box grows a line at a time as he types or pastes, up to the cap in
// app.css, and scrolls only past that.
function fit(box) {
  if (!box) return;
  box.style.height = 'auto';
  box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
}

document.addEventListener('input', e => {
  if (e.target.matches('textarea')) fit(e.target);
  if (e.target.dataset.notes) mailNotes[e.target.dataset.notes] = e.target.value;
  if (e.target.closest('[data-talk-form]') && open?.type === 'talk') {
    saveDraft(whoOf(e.target), e.target.value, e.target.selectionStart);
    drawCommandMenu(whoOf(e.target), e.target.value);
  }
});

// The Talk box: Enter sends, Shift+Enter is a new line or the next list item,
// Tab indents a list line, Shift+Up and Shift+Down walk through what was sent.
// Plain Up and Down do too while the box is empty or holds an unedited old message.
// The mail boxes get the list keys too. Enter is a new line there, so either
// Enter carries a list on.
document.addEventListener('keydown', e => {
  const box = e.target.closest?.('textarea:not([readonly])');
  if (!box || e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
  const talking = Boolean(box.closest('[data-talk-form]'));
  const onFirstLine = !box.value.slice(0, box.selectionStart).includes('\n');
  const onLastLine = !box.value.slice(box.selectionEnd).includes('\n');
  const plainRecall = talking && (!box.value || showingRecalled(box));
  let handled = false;
  const commands = talking ? commandMatches(box.value) : [];
  if (commands.length && (e.key === 'Tab' || e.key === 'Escape')) {
    if (e.key === 'Tab') pickCommand(box, commands[0].name);
    else drawCommandMenu(whoOf(box), '');
    e.preventDefault();
    return;
  }
  if (e.key === ' ') {
    handled = placeMarker(box);
  } else if (e.key === 'Enter') {
    handled = talking && !e.shiftKey ? (box.form.requestSubmit(), true) : continueList(box);
  } else if (e.key === 'Tab') {
    handled = indentList(box, e.shiftKey);
  } else if (talking && e.key === 'ArrowUp' && (e.shiftKey || (plainRecall && onFirstLine))) {
    handled = stepHistory(box, -1);
  } else if (talking && e.key === 'ArrowDown' && (e.shiftKey || (plainRecall && onLastLine))) {
    handled = stepHistory(box, 1);
  }
  if (handled) e.preventDefault();
});

document.addEventListener('click', e => {
  const button = e.target.closest('[data-step]');
  if (!button) return;
  const letter = button.dataset.step;
  const who = whoOf(button);
  viewing = letter && !(viewing?.who === who && viewing.letter === letter) ? { who, letter } : null;
  drawTest();
});

document.addEventListener('click', async e => {
  if (!e.target.closest('[data-stop-turn]')) return;
  const who = whoOf(e.target);
  const res = await fetch('/api/talk/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ who }) });
  if (!res.ok) showTalkError(who, (await res.json()).error);
});

// The side panels fold away and stay folded across reloads.
const folded = JSON.parse(localStorage.getItem('altiora-folded') ?? '{}');

function showFolds() {
  for (const b of document.querySelectorAll('[data-pane]')) {
    const side = b.dataset.pane;
    document.body.toggleAttribute(`data-hide-${side}`, Boolean(folded[side]));
    b.setAttribute('aria-pressed', Boolean(folded[side]));
    b.title = `${folded[side] ? 'Show' : 'Hide'} the ${side} panel`;
  }
}

document.addEventListener('click', e => {
  const button = e.target.closest('[data-pane]');
  if (!button) return;
  folded[button.dataset.pane] = !folded[button.dataset.pane];
  localStorage.setItem('altiora-folded', JSON.stringify(folded));
  showFolds();
  drawTest();
});
showFolds();

document.body.dataset.tab = 'mail';
document.querySelector('#tabs button').setAttribute('aria-current', 'true');

// The server says "changed" once per change, so one held back while a mail reply
// is being typed is fetched when focus leaves the box. Talk updates in place and
// keeps its draft, so it never holds back. It used to, and a lead could read
// "not started" for as long as the message box had focus.
let held = false;
function liveUpdate() {
  held = replying || (open?.type !== 'talk' && Boolean($('view').querySelector('textarea:focus')));
  if (!held) refresh();
}
new EventSource('/api/events').onmessage = liveUpdate;
document.addEventListener('focusout', () => { if (held) setTimeout(liveUpdate); });
setInterval(() => { if (held) liveUpdate(); else if (data && !replying) render(); }, 60000);

// Side by side: the pane he clicks or types in is the one in front. A name
// clicked in the list opens there, and the rest of the app follows it.
function bringForward(e) {
  const who = e.target.closest?.('#view .talk-pane')?.dataset.who;
  if (!who || !splitOn() || open.who === who) return;
  open.who = who;
  saveSplit();
  markFocus();
  renderTalkList();
  renderTeam();
}
document.addEventListener('focusin', bringForward);
document.addEventListener('pointerdown', bringForward);

// Ctrl+[ and Ctrl+] go to the left and right message box.
document.addEventListener('keydown', e => {
  if (!e.ctrlKey || e.altKey || e.metaKey || !['[', ']'].includes(e.key) || !splitOn()) return;
  e.preventDefault();
  part(open.panes[e.key === '[' ? 0 : 1], 'text')?.focus();
});

// A name from the list, or a pane's own name, dragged to the left or right of
// the conversation opens on that side; in the middle it takes the one pane's
// place. Let go outside the window and it opens in a window of its own.
const WHO_TYPE = 'text/x-altiora-who';
let dragging = null;
let lastDragOver = 0;

const dropSide = document.createElement('div');
dropSide.id = 'drop-side';
dropSide.hidden = true;
document.body.append(dropSide);

document.addEventListener('dragstart', e => {
  const test = e.target.closest?.('#view [data-drag-test]');
  if (test) {
    dragging = { test: test.dataset.dragTest };
    e.dataTransfer.setData('text/plain', `Test for ${dragging.test}`);
    e.dataTransfer.effectAllowed = 'move';
    return;
  }
  const source = e.target.closest?.('#talk-list [data-talk], #view [data-drag-who]');
  if (!source) return;
  dragging = { who: source.dataset.talk ?? source.dataset.dragWho, fromPane: !source.dataset.talk };
  e.dataTransfer.setData(WHO_TYPE, dragging.who);
  e.dataTransfer.effectAllowed = 'move';
});

// Where a drop would land, and the box to light up for it. Side by side the
// divider splits left from right; with one pane the outer 30% on each side split it.
function dropZone(e) {
  if (dragging.test) return testZone(e);
  if (open?.type !== 'talk' || !e.target.closest?.('#view')) return null;
  const view = $('view').getBoundingClientRect();
  if (!wide.matches) return { side: null, box: view };
  if (splitOn()) {
    const bar = $('view').querySelector('[data-divider]').getBoundingClientRect();
    const side = e.clientX < bar.left + bar.width / 2 ? 'left' : 'right';
    return { side, box: paneOf(open.panes[side === 'left' ? 0 : 1]).getBoundingClientRect() };
  }
  const at = (e.clientX - view.left) / view.width;
  const half = { top: view.top, height: view.height, width: view.width / 2 };
  if (at < 0.3) return { side: 'left', box: { ...half, left: view.left } };
  if (at > 0.7) return { side: 'right', box: { ...half, left: view.left + view.width / 2 } };
  return { side: null, box: view };
}

// The test dropped on its lead's pane goes to the edge nearest the pointer.
function testZone(e) {
  const body = e.target.closest?.('.talk-pane')?.querySelector('.talk-body');
  if (!body || !wide.matches || whoOf(body) !== dragging.test) return null;
  const r = body.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  const away = { left: x, right: 1 - x, top: y, bottom: 1 - y };
  const dock = Object.keys(away).reduce((a, b) => away[b] < away[a] ? b : a);
  const across = dock === 'left' || dock === 'right';
  const w = across ? Math.min(380, r.width * 0.45) : r.width;
  const h = across ? r.height : Math.min(320, r.height * 0.4);
  return { dock, box: { left: dock === 'right' ? r.right - w : r.left, top: dock === 'bottom' ? r.bottom - h : r.top, width: w, height: h } };
}

function showDropSide(box) {
  dropSide.hidden = !box;
  if (box) Object.assign(dropSide.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
}

document.addEventListener('dragover', e => {
  if (!dragging) return;
  lastDragOver = performance.now();
  const zone = dropZone(e);
  showDropSide(zone?.box);
  if (!zone) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
});

document.addEventListener('dragleave', e => {
  if (dragging && !e.relatedTarget) showDropSide(null);
});

document.addEventListener('drop', e => {
  const zone = dragging && dropZone(e);
  showDropSide(null);
  if (!zone) return;
  e.preventDefault();
  if (zone.dock) setTestDock(zone.dock);
  else if (zone.side) putOnSide(dragging.who, zone.side);
  else openTalk(dragging.who);
});

// Firefox reports 0,0 for where a drag ended, so there the test is how long
// it's been since the pointer was last over the page.
function droppedOutside(e) {
  if (e.dataTransfer.dropEffect !== 'none') return false;
  if (!e.screenX && !e.screenY) return performance.now() - lastDragOver > 500;
  return e.screenX < window.screenX || e.screenX > window.screenX + window.outerWidth
    || e.screenY < window.screenY || e.screenY > window.screenY + window.outerHeight;
}

document.addEventListener('dragend', e => {
  const drag = dragging;
  dragging = null;
  showDropSide(null);
  if (!drag || !droppedOutside(e)) return;
  if (drag.test) {
    popTest(drag.test, e);
    return;
  }
  // Named per person, so dragging the same one out again brings that window forward.
  const left = Math.max(0, e.screenX - 360), top = Math.max(0, e.screenY - 40);
  const win = window.open(`/?window=1#talk/${encodeURIComponent(drag.who)}`, `altiora-${drag.who}`, `popup,width=720,height=860,left=${left},top=${top}`);
  if (!win) {
    alert(`The browser blocked the new window for ${drag.who}. Allow pop-ups for this page (the icon at the end of the address bar), then drag it out again.`);
    return;
  }
  if (drag.fromPane && splitOn() && open.panes.includes(drag.who)) closePane(drag.who);
});

// The test in a window of its own: the lead's pane with the test filling it and
// the message box under it, so "Something's off" still has somewhere to type.
function popTest(who, e) {
  const left = Math.max(0, e.screenX - 230), top = Math.max(0, e.screenY - 30);
  const win = window.open(`/?window=1&test=1#talk/${encodeURIComponent(who)}`, `altiora-test-${who}`, `popup,width=460,height=820,left=${left},top=${top}`);
  if (!win) {
    alert('The browser blocked the test\'s window. Allow pop-ups for this page (the icon at the end of the address bar), then drag it out again.');
    return;
  }
  setTestDock('window');
}

// The windows tell each other through storage: the main one shows the test again
// once its own window closes, and "Bring it back here" closes that window.
const testChannel = new BroadcastChannel('altiora-test');

if (testWindow) {
  document.body.toggleAttribute('data-test-window', true);
  if (testDock !== 'window') setTestDock('window');
  addEventListener('pagehide', () => localStorage.setItem(TEST_DOCK_KEY, dockBack()));
  testChannel.onmessage = e => { if (e.data === 'close') window.close(); };
} else {
  addEventListener('storage', e => {
    if (e.key !== TEST_DOCK_KEY || !e.newValue) return;
    testDock = e.newValue;
    if (data) drawTest();
  });
}

document.addEventListener('click', e => {
  if (!e.target.closest('[data-test-back]')) return;
  if (testWindow) {
    window.close();
    return;
  }
  testChannel.postMessage('close');
  setTestDock(dockBack());
});

// Dragging the bar between the two panes moves it, a quarter to three quarters.
document.addEventListener('pointerdown', e => {
  const bar = e.target.closest?.('[data-divider]');
  if (!bar) return;
  e.preventDefault();
  const grid = bar.parentElement;
  bar.setPointerCapture(e.pointerId);
  const move = ev => {
    const box = grid.getBoundingClientRect();
    splitAt = Math.min(0.75, Math.max(0.25, (ev.clientX - box.left) / box.width));
    grid.style.gridTemplateColumns = splitColumns();
  };
  const done = () => {
    bar.removeEventListener('pointermove', move);
    saveSplit();
  };
  bar.addEventListener('pointermove', move);
  bar.addEventListener('pointerup', done, { once: true });
  bar.addEventListener('lostpointercapture', done, { once: true });
});

// A double or triple click on a path or command in a message takes just that
// code, not the whole paragraph around it, so it copies clean.
document.addEventListener('click', e => {
  const code = e.detail >= 2 && e.target.closest?.('.md code');
  if (!code) return;
  const range = document.createRange();
  range.selectNodeContents(code);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
});

// Select part of a message and a Reply button turns up beside it, which quotes
// the selection into the message box.
const replyButton = document.createElement('button');
replyButton.type = 'button';
replyButton.className = 'btn reply-quote';
replyButton.textContent = 'Reply';
replyButton.hidden = true;
document.body.append(replyButton);

document.addEventListener('selectionchange', () => {
  const selection = getSelection();
  const text = selection.toString().trim();
  const turn = selection.rangeCount && selection.anchorNode?.parentElement?.closest('.talk-pane .turns .turn');
  if (!text || !turn) {
    replyButton.hidden = true;
    return;
  }
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  replyButton.style.left = `${Math.min(rect.right, innerWidth - 90)}px`;
  replyButton.style.top = `${Math.max(rect.top - 40, 4)}px`;
  replyButton.dataset.quote = text;
  replyButton.dataset.who = whoOf(turn);
  replyButton.hidden = false;
});

// mousedown, not click: a click would clear the selection first.
replyButton.addEventListener('mousedown', e => {
  e.preventDefault();
  const box = part(replyButton.dataset.who, 'text');
  if (!box) return;
  const quote = replyButton.dataset.quote.split('\n').map(line => `> ${line}`).join('\n');
  box.value = `${box.value.trim() ? box.value.trimEnd() + '\n\n' : ''}${quote}\n\n`;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  replyButton.hidden = true;
  getSelection().removeAllRanges();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
});
