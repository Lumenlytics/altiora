// The spell checker behind every typing box in the app. nspell with the
// Hunspell en-US dictionary, loaded once on first use, plus Altiora's own
// words (lib/spell-words.txt), the team's and mods' names, and the owner's own
// additions, kept in words.local.txt beside settings.local.json (git ignores it).
// Nothing goes online.

import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = dirname(dirname(fileURLToPath(import.meta.url)));
const OWN = () => process.env.ALTIORA_WORDS ?? join(HOME, 'words.local.txt');

let speller = null;
const extra = new Set();

const lines = path => existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/).map(w => w.trim()).filter(w => w && !w.startsWith('#')) : [];

async function load() {
  if (speller) return speller;
  const [{ default: nspell }, { default: en }] = await Promise.all([import('nspell'), import('dictionary-en')]);
  speller = nspell(en);
  for (const word of [...lines(join(HOME, 'lib', 'spell-words.txt')), ...lines(OWN())]) speller.add(word);
  return speller;
}

// Names change as mods and staff come and go, so they're added on every check.
export function knowNames(names) {
  for (const name of names) {
    for (const word of String(name ?? '').split(/[^A-Za-z']+/)) {
      if (word.length > 1 && !extra.has(word)) {
        extra.add(word);
        speller?.add(word);
      }
    }
  }
}

const ok = (s, word) => extra.has(word) || s.correct(word) || s.correct(word.replace(/'s$/, ''));

// The words of `words` the dictionary doesn't know.
export async function wrongWords(words) {
  const s = await load();
  for (const word of extra) s.add(word);
  return [...new Set(words.map(String).filter(w => w.length > 1 && w.length < 40))].filter(w => !ok(s, w));
}

// nspell's own order put "reedy" before "ready" for "redy". Suggestions are
// ranked by how likely the slip is (typo cost below), common words a little ahead.
let common = null;

async function ranked(word) {
  const s = await load();
  common ??= new Set(lines(join(HOME, 'lib', 'spell-common.txt')).flatMap(l => l.toLowerCase().split(/\s+/)));
  const w = String(word).slice(0, 40);
  const score = x => typo(w.toLowerCase(), x.toLowerCase()) - (common.has(x.toLowerCase()) ? 0.25 : 0);
  return s.suggest(w).map((x, i) => ({ x, i, by: score(x) })).sort((a, b) => a.by - b.by || a.i - b.i);
}

export async function suggest(word) {
  return (await ranked(word)).map(o => o.x).slice(0, 6);
}

// The fix to make without asking, or null. Only when one suggestion is clearly
// the likeliest slip: "perminently" -> "permanently", "langauge" -> "language".
// Short words, capitalised words (names) and close calls are left underlined:
// "perma" could be "perms" or "perm", "spelt" anything.
export async function autoFix(word) {
  const w = String(word);
  if (w.length < 4 || w !== w.toLowerCase() || w.includes("'")) return null;
  const [best, next] = await ranked(w);
  if (!best || best.x !== best.x.toLowerCase()) return null;
  const limit = w.length <= 5 ? 0.5 : 1.5;
  if (best.by > limit || (next && next.by - best.by < 0.5)) return null;
  return best.x;
}

const VOWELS = 'aeiouy';
const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const near = (a, b) => ROWS.some((row, r) => {
  const i = row.indexOf(a);
  if (i < 0) return false;
  return [ROWS[r - 1], row, ROWS[r + 1]].some(other => other && [i - 1, i, i + 1].some(k => other[k] === b));
});

// How far `typed` is from `word` as typing slips go: a swapped pair, a doubled
// letter typed twice and a wrong vowel cost half an edit, a missed double letter
// a little more (so "redy" is "ready" before "reedy"), a key next to the
// right one three quarters, a missed vowel three quarters, anything else one.
export function typo(typed, word) {
  const a = typed, b = word;
  const d = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) d[i][0] = d[i - 1][0] + 1;
  for (let j = 1; j <= b.length; j++) d[0][j] = d[0][j - 1] + 1;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const x = a[i - 1], y = b[j - 1];
      const sub = x === y ? 0 : VOWELS.includes(x) && VOWELS.includes(y) ? 0.5 : near(x, y) ? 0.75 : 1;
      const extra = i > 1 && a[i - 2] === x ? 0.5 : 1;
      const missed = j > 1 && b[j - 2] === y ? 0.6 : VOWELS.includes(y) ? 0.75 : 1;
      d[i][j] = Math.min(d[i - 1][j] + extra, d[i][j - 1] + missed, d[i - 1][j - 1] + sub);
      if (i > 1 && j > 1 && x === b[j - 2] && a[i - 2] === y) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 0.5);
    }
  }
  return d[a.length][b.length];
}

// His "Add to dictionary": kept for good, and known at once.
export async function addWord(word) {
  const w = String(word ?? '').trim();
  if (!/^[A-Za-z][A-Za-z'-]{0,39}$/.test(w)) throw new Error('only a single word can be added');
  const s = await load();
  if (!lines(OWN()).includes(w)) appendFileSync(OWN(), `${w}\n`);
  s.add(w);
  return w;
}
