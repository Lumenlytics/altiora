// Spell checking for every typing box in the app (The owner, 2026-12-12: the
// browser's own checker showed nothing on his PC).
//
// A textarea can't style a single word, so each box gets a see-through copy
// laid over it with the same font and wrapping, where only the lines under
// words show: red wavy under a wrong word, blue under one it fixed for him.
//
// When a word ends (space, punctuation or Enter) and it's on the typo list
// below, or the server is sure of the fix, the word is swapped as he types and
// marked blue so he can read it back. Clicking a marked word, left or right
// button, opens a list like Word's: suggestions, Add to dictionary, Ignore,
// and for a fixed word, Change back. Ctrl+Z right after a fix puts his word
// back and leaves it alone for the rest of the visit. (2026-12-12 evening: he
// right-clicked like in Word and got the browser's menu, and only list typos
// were fixed.)
//
// The dictionary is on the server (lib/spell.js), which also knows the team's
// and mods' names and the words he adds.

const TYPOS = {
  teh: 'the', hte: 'the', taht: 'that', thta: 'that', adn: 'and', nad: 'and', ot: 'to', fo: 'of',
  waht: 'what', wnat: 'want', jsut: 'just', becuase: 'because', becasue: 'because', beacuse: 'because', becaus: 'because',
  recieve: 'receive', recieved: 'received', beleive: 'believe', belive: 'believe', acheive: 'achieve', wierd: 'weird',
  definately: 'definitely', definatly: 'definitely', definetly: 'definitely', seperate: 'separate', seperately: 'separately',
  occured: 'occurred', occuring: 'occurring', occurence: 'occurrence', untill: 'until', thier: 'their', freind: 'friend',
  tommorow: 'tomorrow', tomorow: 'tomorrow', tommorrow: 'tomorrow', wich: 'which', whcih: 'which', woudl: 'would',
  wouldnt: "wouldn't", coudl: 'could', couldnt: "couldn't", shoudl: 'should', shouldnt: "shouldn't", dont: "don't",
  doesnt: "doesn't", didnt: "didn't", isnt: "isn't", wasnt: "wasn't", wont: "won't", cant: "can't", ive: "I've",
  im: "I'm", youre: "you're", theyre: "they're", thats: "that's", whats: "what's", heres: "here's",
  theres: "there's", alot: 'a lot', aswell: 'as well', everytime: 'every time', noone: 'no one', infact: 'in fact',
  goverment: 'government', enviroment: 'environment', neccessary: 'necessary', necesary: 'necessary', neccesary: 'necessary',
  accomodate: 'accommodate', adress: 'address', arguement: 'argument', begining: 'beginning', calender: 'calendar',
  commited: 'committed', comming: 'coming', completly: 'completely', concious: 'conscious', curiousity: 'curiosity',
  existance: 'existence', finaly: 'finally', foward: 'forward', fourty: 'forty', grammer: 'grammar', happend: 'happened',
  independant: 'independent', knowlege: 'knowledge', liason: 'liaison', libary: 'library', lisence: 'license',
  maintainance: 'maintenance', millenium: 'millennium', mispell: 'misspell', noticable: 'noticeable', occassion: 'occasion',
  persistant: 'persistent', posession: 'possession', prefered: 'preferred', probaly: 'probably', probly: 'probably',
  publically: 'publicly', realy: 'really', reccomend: 'recommend', recomend: 'recommend', refered: 'referred',
  relevent: 'relevant', remeber: 'remember', rember: 'remember', resistence: 'resistance', responsability: 'responsibility',
  succesful: 'successful', successfull: 'successful', sucess: 'success', suprise: 'surprise', tounge: 'tongue',
  truely: 'truly', unforseen: 'unforeseen', unfortunatly: 'unfortunately', usualy: 'usually', vaccum: 'vacuum',
  wether: 'whether', wheather: 'whether', writting: 'writing', yeild: 'yield', agian: 'again', allready: 'already',
  anwser: 'answer', awnser: 'answer', baout: 'about', abotu: 'about', bascially: 'basically',
  basicly: 'basically', befor: 'before', buisness: 'business', chnage: 'change', chagne: 'change', comapny: 'company',
  diffrent: 'different', differnt: 'different', doign: 'doing', eveyr: 'every', excercise: 'exercise', exmaple: 'example',
  exapmle: 'example', firends: 'friends', fucntion: 'function', funciton: 'function', gerat: 'great', hapen: 'happen',
  haev: 'have', ahve: 'have', hwo: 'how', konw: 'know', knwo: 'know', liek: 'like', lenght: 'length', mabye: 'maybe',
  mkae: 'make', amke: 'make', msot: 'most', ned: 'need', nwo: 'now', onyl: 'only', ohter: 'other', otehr: 'other',
  peopel: 'people', poeple: 'people', pritn: 'print', problme: 'problem', porblem: 'problem', questoin: 'question',
  rigth: 'right', siad: 'said', soem: 'some', smae: 'same', somethign: 'something', soemthing: 'something',
  sentance: 'sentence', shoud: 'should', tahn: 'than', thne: 'then', tehn: 'then', tehy: 'they', thsi: 'this',
  tihs: 'this', thigns: 'things', thign: 'thing', tiem: 'time', tyhe: 'the', udpate: 'update', updaet: 'update',
  verison: 'version', vesion: 'version', wiht: 'with', whit: 'with', wokr: 'work', wrok: 'work', yuo: 'you', yoru: 'your',
  youa: 'you', screenhot: 'screenshot', screenshto: 'screenshot', settigns: 'settings', setings: 'settings',
};

const known = new Map();      // word -> true (right) or false (wrong), as the server said
const fixes = new Map();      // wrong word -> the fix the server is sure of
const ignored = new Set();    // words he chose to leave alone this visit
const boxes = new Set();
let lastFix = null;

// Chunks that aren't prose: paths, links, file names, code and anything with digits.
const NOT_PROSE = /[\\/@:_=<>{}[\]#|~$%^*+0-9]|\.[A-Za-z]/;

// Each word worth checking, with where it sits.
function words(text) {
  const out = [];
  const code = [];
  for (const m of text.matchAll(/```[\s\S]*?(?:```|$)|`[^`\n]*`?/g)) code.push([m.index, m.index + m[0].length]);
  for (const chunk of text.matchAll(/\S+/g)) {
    const at = chunk.index;
    if (NOT_PROSE.test(chunk[0].replace(/[.,!?;:]+$/, '')) || code.some(([a, b]) => at >= a && at < b)) continue;
    for (const w of chunk[0].matchAll(/[A-Za-z][A-Za-z']*[A-Za-z]|[A-Za-z]/g)) {
      const word = w[0].replace(/'+$/, '');
      // Acronyms and joined-up names (LivingLarder, iOS) are left alone.
      if (word.length < 2 || /[A-Z]/.test(word.slice(1))) continue;
      out.push({ word, start: at + w.index, end: at + w.index + word.length });
    }
  }
  return out;
}

const bad = word => known.get(word) === false && !ignored.has(word.toLowerCase());

function esc(s) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// Asks the server about words it hasn't judged yet.
async function ask(list) {
  const want = [...new Set(list)].filter(w => !known.has(w));
  if (!want.length) return;
  try {
    const res = await post('/api/spell', { words: want });
    if (!res.ok) return;
    const { wrong, fixes: sure = {} } = await res.json();
    const no = new Set(wrong);
    for (const w of want) known.set(w, !no.has(w));
    for (const [w, fix] of Object.entries(sure)) fixes.set(w, fix);
  } catch {
    // Unchecked words just stay unmarked.
  }
}

let checking = null;
async function check() {
  await ask([...boxes].flatMap(box => words(box.value).map(w => w.word)));
  boxes.forEach(draw);
}

function soon() {
  clearTimeout(checking);
  checking = setTimeout(check, 250);
}

const COPY = ['boxSizing', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing',
  'textTransform', 'textIndent', 'tabSize', 'paddingTop', 'paddingLeft', 'paddingBottom', 'borderTopWidth', 'borderRightWidth',
  'borderBottomWidth', 'borderLeftWidth', 'borderRadius'];

// Lines the copy up with its box: same size, place, font and scroll.
function place(box) {
  const copy = box.spellCopy;
  if (!copy) return;
  if (!box.isConnected || !box.offsetParent) {
    copy.hidden = true;
    return;
  }
  copy.hidden = false;
  const cs = getComputedStyle(box);
  for (const p of COPY) copy.style[p] = cs[p];
  const bar = box.offsetWidth - box.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
  copy.style.paddingRight = `${parseFloat(cs.paddingRight) + bar}px`;
  copy.style.width = `${box.offsetWidth}px`;
  copy.style.height = `${box.offsetHeight}px`;
  const a = box.getBoundingClientRect();
  const b = copy.getBoundingClientRect();
  if (Math.abs(a.left - b.left) > 0.5) copy.style.left = `${(parseFloat(copy.style.left) || 0) + a.left - b.left}px`;
  if (Math.abs(a.top - b.top) > 0.5) copy.style.top = `${(parseFloat(copy.style.top) || 0) + a.top - b.top}px`;
  copy.scrollTop = box.scrollTop;
  copy.scrollLeft = box.scrollLeft;
}

// The fixes still standing in the box, as {start, right, typed}.
const fixedIn = box => (box.spellFixed ??= []).filter(f => box.value.slice(f.start, f.start + f.right.length) === f.right);

function draw(box) {
  const copy = box.spellCopy;
  if (!copy) return;
  const text = box.value;
  box.spellFixed = fixedIn(box);
  const marks = [
    ...words(text).filter(w => bad(w.word)).map(w => ({ start: w.start, end: w.end, html: `<mark class="spell-bad" data-at="${w.start}">` })),
    ...box.spellFixed.map((f, i) => ({ start: f.start, end: f.start + f.right.length, html: `<mark class="spell-fixed" data-fix="${i}">` })),
  ].sort((a, b) => a.start - b.start);
  let html = '';
  let at = 0;
  for (const m of marks) {
    if (m.start < at) continue;
    html += esc(text.slice(at, m.start)) + m.html + esc(text.slice(m.start, m.end)) + '</mark>';
    at = m.end;
  }
  // The trailing space keeps a last empty line as tall as the box's.
  html += esc(text.slice(at)) + ' ';
  if (copy.dataset.html !== html) {
    copy.innerHTML = html;
    copy.dataset.html = html;
  }
  place(box);
}

function attach(box) {
  if (box.spellCopy || box.readOnly || box.getAttribute('spellcheck') === 'false') return;
  box.spellcheck = false;
  const copy = document.createElement('div');
  copy.className = 'spell-copy';
  copy.setAttribute('aria-hidden', 'true');
  box.before(copy);
  box.spellCopy = copy;
  box.spellLast = box.value;
  boxes.add(box);
  box.addEventListener('scroll', () => place(box), { passive: true });
  sizes.observe(box);
  draw(box);
  soon();
}

const sizes = new ResizeObserver(entries => entries.forEach(e => place(e.target)));

// Boxes come and go with every redraw.
function sweep() {
  for (const box of boxes) {
    if (!box.isConnected) {
      boxes.delete(box);
      sizes.unobserve(box);
      box.spellCopy?.remove();
    }
  }
  document.querySelectorAll('textarea').forEach(attach);
}

new MutationObserver(sweep).observe(document.body, { childList: true, subtree: true });
sweep();
// Something showing up above a box moves it without resizing it.
setInterval(() => boxes.forEach(place), 400);

// Edits go through execCommand so Ctrl+Z still works and the app sees the input.
function swap(box, start, end, text) {
  box.focus();
  box.setSelectionRange(start, end);
  document.execCommand('insertText', false, text);
}

// Swaps a word and puts the cursor back where he was, moved by the change.
function replaceWord(box, start, typed, right) {
  const [from, to] = [box.selectionStart, box.selectionEnd];
  const end = start + typed.length;
  const by = right.length - typed.length;
  swap(box, start, end, right);
  box.setSelectionRange(from >= end ? from + by : from, to >= end ? to + by : to);
}

// Keeps the fixes' places right as text goes in or out before them; a fix the
// edit touched is dropped.
function shiftFixes(box) {
  const before = box.spellLast ?? '';
  const after = box.value;
  box.spellLast = after;
  if (!box.spellFixed?.length || before === after) return;
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  const oldEnd = before.length - s;
  const by = after.length - before.length;
  box.spellFixed = box.spellFixed.flatMap(f => {
    const end = f.start + f.right.length;
    if (end <= p) return [f];
    if (f.start >= oldEnd) return [{ ...f, start: f.start + by }];
    return [];
  });
}

function cased(typed, fix) {
  if (typed === typed.toUpperCase() && typed.length > 1) return fix.toUpperCase();
  if (typed[0] === typed[0].toUpperCase()) return fix[0].toUpperCase() + fix.slice(1);
  return fix;
}

// The word that ends at `end`, if it's prose: { start, typed }.
function wordBefore(box, end) {
  const text = box.value;
  const m = text.slice(0, end).match(/(\S*?)([A-Za-z']+)$/);
  if (!m || NOT_PROSE.test(m[1])) return null;
  const typed = m[2].replace(/^'+|'+$/g, '');
  const start = end - m[2].length + m[2].indexOf(typed);
  if (!typed || text.slice(0, start).split('`').length % 2 === 0) return null;
  return { start, typed };
}

const fixFor = typed => ignored.has(typed.toLowerCase()) ? null
  : TYPOS[typed.toLowerCase()] ? cased(typed, TYPOS[typed.toLowerCase()])
  : fixes.get(typed) ?? null;

function applyFix(box, start, typed, right) {
  replaceWord(box, start, typed, right);
  box.spellLast = box.value;
  box.spellFixed = [...fixedIn(box), { start, right, typed }];
  lastFix = { box, typed, right };
  draw(box);
}

// At the end of a word: fix it now if the answer is known, else ask the server
// and fix it when it answers, if the word is still there and he's still in the box.
async function fixBefore(box, end, wait = true) {
  const w = wordBefore(box, end);
  if (!w) return;
  const now = fixFor(w.typed);
  if (now) return applyFix(box, w.start, w.typed, now);
  if (!wait || known.has(w.typed)) return;
  await ask([w.typed]);
  const later = fixFor(w.typed);
  if (later && document.activeElement === box && box.value.slice(w.start, w.start + w.typed.length) === w.typed) applyFix(box, w.start, w.typed, later);
  else draw(box);
}

document.addEventListener('input', e => {
  const box = e.target;
  if (!boxes.has(box)) return;
  shiftFixes(box);
  if (e.inputType === 'historyUndo' && lastFix?.box === box && box.value.includes(lastFix.typed)) {
    ignored.add(lastFix.typed.toLowerCase());
    lastFix = null;
  }
  if (e.inputType !== 'historyUndo' && !(e.inputType === 'insertText' && e.data === lastFix?.right)) lastFix = null;
  if (e.inputType === 'insertText' && /^[\s.,!?;:)]$/.test(e.data ?? '')) fixBefore(box, box.selectionStart - 1);
  draw(box);
  soon();
}, true);

// Enter sends in Talk, so the last word is fixed before the send reads the box:
// only from what's already known, since there's no time to ask.
document.addEventListener('keydown', e => {
  const box = e.target;
  if (e.key !== 'Enter' || !boxes.has(box) || box.selectionStart !== box.selectionEnd || e.isComposing) return;
  fixBefore(box, box.selectionStart, false);
}, true);

// The list for a marked word.
let menu = null;

function closeMenu() {
  menu?.remove();
  menu = null;
}

// The mark under a point, if any: the copy can't take clicks, so it's measured.
function markAt(box, x, y) {
  for (const mark of box.spellCopy?.querySelectorAll('mark') ?? []) {
    for (const r of mark.getClientRects()) {
      if (x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 4) return mark;
    }
  }
  return null;
}

function showMenu(r, html, onPick) {
  closeMenu();
  menu = document.createElement('div');
  menu.className = 'spell-menu';
  menu.setAttribute('role', 'menu');
  menu.style.left = `${Math.max(4, Math.min(r.left, innerWidth - 260))}px`;
  menu.style.top = `${r.bottom + 4}px`;
  menu.innerHTML = html;
  document.body.append(menu);
  const m = menu.getBoundingClientRect();
  // Below the bottom of the window: open upward instead.
  if (m.bottom > innerHeight) menu.style.top = `${Math.max(4, r.top - m.height - 4)}px`;
  menu.addEventListener('mousedown', e => e.preventDefault());
  menu.addEventListener('contextmenu', e => e.preventDefault());
  menu.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) onPick(b);
  });
  return menu;
}

async function suggestions(word) {
  try {
    const res = await post('/api/spell/suggest', { word });
    return res.ok ? (await res.json()).suggestions : [];
  } catch {
    return [];
  }
}

const options = list => list.map(s => `<button type="button" role="menuitem" data-spell-use="${esc(s)}">${esc(s)}</button>`).join('');

async function openBad(box, mark) {
  const start = Number(mark.dataset.at);
  const w = words(box.value).find(x => x.start === start);
  if (!w) return;
  const r = mark.getBoundingClientRect();
  const mine = showMenu(r, '<p class="muted small">Looking…</p>', () => {});
  const list = await suggestions(w.word);
  if (menu !== mine) return;
  showMenu(r, `${list.length ? options(list) : '<p class="muted small">No suggestions</p>'}
    <hr><button type="button" role="menuitem" data-spell-add>Add "${esc(w.word)}" to dictionary</button>
    <button type="button" role="menuitem" data-spell-ignore>Ignore</button>`, async b => {
    const now = words(box.value).find(x => x.start === w.start && x.word === w.word);
    if (b.dataset.spellUse !== undefined && now) replaceWord(box, now.start, now.word, b.dataset.spellUse);
    if ('spellIgnore' in b.dataset) ignored.add(w.word.toLowerCase());
    if ('spellAdd' in b.dataset) {
      const res = await post('/api/spell/add', { word: w.word });
      if (res.ok) known.set(w.word, true);
    }
    closeMenu();
    boxes.forEach(draw);
  });
}

async function openFixed(box, mark) {
  const f = fixedIn(box)[Number(mark.dataset.fix)];
  if (!f) return;
  const r = mark.getBoundingClientRect();
  const mine = showMenu(r, '<p class="muted small">Looking…</p>', () => {});
  const list = (await suggestions(f.typed)).filter(s => s.toLowerCase() !== f.right.toLowerCase());
  if (menu !== mine) return;
  showMenu(r, `<p class="muted small">Fixed from "${esc(f.typed)}"</p>
    <button type="button" role="menuitem" data-spell-back>Change back to "${esc(f.typed)}"</button>
    ${options(list.slice(0, 4))}
    <hr><button type="button" role="menuitem" data-spell-keep>Keep "${esc(f.right)}"</button>`, b => {
    const still = box.spellFixed.find(x => x.start === f.start && x.right === f.right);
    box.spellFixed = box.spellFixed.filter(x => x !== still);
    if (still && 'spellBack' in b.dataset) {
      ignored.add(f.typed.toLowerCase());
      replaceWord(box, f.start, f.right, f.typed);
    }
    if (still && b.dataset.spellUse !== undefined) replaceWord(box, f.start, f.right, b.dataset.spellUse);
    closeMenu();
    boxes.forEach(draw);
  });
}

function openFor(box, mark) {
  if (mark.classList.contains('spell-fixed')) openFixed(box, mark);
  else openBad(box, mark);
}

document.addEventListener('click', e => {
  if (menu && !menu.contains(e.target)) closeMenu();
  const box = e.target;
  if (!boxes.has(box) || box.selectionStart !== box.selectionEnd) return;
  const mark = markAt(box, e.clientX, e.clientY);
  if (mark) openFor(box, mark);
});

// Right-click on a marked word opens our list instead of the browser's menu,
// as in Word. Anywhere else the browser's menu is left alone.
document.addEventListener('contextmenu', e => {
  const box = e.target;
  if (!boxes.has(box)) return;
  const mark = markAt(box, e.clientX, e.clientY);
  if (!mark) return;
  e.preventDefault();
  openFor(box, mark);
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && menu) closeMenu();
  else if (menu && !['Shift', 'Control', 'Alt'].includes(e.key)) closeMenu();
});
