// The Producer: Publisher's second job. Turns a folder of game clips, the owner's
// voice recording and his script into a captioned video. Only his press in the
// app starts a cut; no lead or CLI command can.
//
// One video is one folder in <_video>\inbox\<name>\ holding:
//   clips    .mp4 .mkv .mov, joined in file-name order
//   voice    one .wav .mp3 .m4a or .flac, laid over the footage
//   script   one .md or .txt: what he says. A "# Heading" line is the title card;
//            [square brackets] are notes to himself and never become captions.
//
// Whisper (whisper.cpp) only finds when each word is spoken. The captions use
// the script's own words, so a mod name is spelled the way he wrote it.
// HyperFrames renders the title card from library\title\index.html (or the one
// shipped next to this file). FFmpeg does the rest.
//
// A draft is small and quick. The final is made only from a draft he has seen,
// and only while the inputs are the ones that draft was made from.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { join, extname, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './files.js';
import { settings } from './projects.js';

const CLIP = new Set(['.mp4', '.mkv', '.mov']);
const VOICE = new Set(['.wav', '.mp3', '.m4a', '.flac']);
const SCRIPT = new Set(['.md', '.txt']);
const SHIPPED_TITLE = join(dirname(fileURLToPath(import.meta.url)), 'producer-title.html');
const TITLE_SECONDS = 4;
// Game sound under his voice. Loud enough to feel the world, low enough to hear him.
const GAME_VOLUME = 0.15;

const QUALITY = {
  draft: { width: 960, height: 540, fps: 30, crf: 32, preset: 'ultrafast', audio: '96k' },
  final: { width: 1920, height: 1080, fps: 60, crf: 18, preset: 'slow', audio: '192k' },
};

export function config() {
  // ALTIORA_PRODUCER (JSON) lets the offline tests swap in stand-in tools.
  const own = { ...settings().producer, ...JSON.parse(process.env.ALTIORA_PRODUCER ?? '{}') };
  return {
    folder: own.folder ?? 'C:/Dev/Enshrouded/_video',
    ffmpeg: own.ffmpeg ?? 'ffmpeg',
    ffprobe: own.ffprobe ?? 'ffprobe',
    whisper: own.whisper ?? 'C:/Dev/Tools/whisper/whisper-cli.exe',
    whisperModel: own.whisperModel ?? 'C:/Dev/Tools/whisper/ggml-base.en.bin',
    hyperframes: own.hyperframes ?? 'npx hyperframes',
  };
}

const inboxDir = () => join(config().folder, 'inbox');
const workDir = name => join(inboxDir(), name, '.producer');
const statePath = name => join(workDir(name), 'state.json');

// Folder names come from the page, so nothing with a path in it gets through.
export function validName(name) {
  return typeof name === 'string' && /^[\w .()-]+$/.test(name) && !name.startsWith('.') && existsSync(join(inboxDir(), name));
}

export function inputs(name) {
  const dir = join(inboxDir(), name);
  const files = readdirSync(dir, { withFileTypes: true }).filter(f => f.isFile()).map(f => f.name).sort();
  const pick = set => files.filter(f => set.has(extname(f).toLowerCase())).map(f => join(dir, f));
  return { clips: pick(CLIP), voices: pick(VOICE), scripts: pick(SCRIPT) };
}

// What's missing, in words he can fix the folder from. Empty when it's ready.
export function problems({ clips, voices, scripts }) {
  const out = [];
  if (!clips.length) out.push('no clips (.mp4, .mkv or .mov)');
  if (voices.length !== 1) out.push(voices.length ? `${voices.length} voice files; keep one` : 'no voice recording (.wav, .mp3, .m4a or .flac)');
  if (scripts.length !== 1) out.push(scripts.length ? `${scripts.length} scripts; keep one` : 'no script (.md or .txt)');
  return out;
}

// Changes when any input is added, removed or re-saved.
export function fingerprint({ clips, voices, scripts }) {
  const parts = [...clips, ...voices, ...scripts].map(f => `${basename(f)}:${statSync(f).size}:${statSync(f).mtimeMs}`);
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
}

export function readState(name) {
  return readJson(statePath(name)) ?? { status: 'new' };
}

function saveState(name, next) {
  writeJson(statePath(name), { ...readState(name), ...next, at: new Date().toISOString() });
}

// Every video in the inbox with where it stands, newest first.
export function videos() {
  const dir = inboxDir();
  if (!existsSync(dir)) return { folder: config().folder, list: [] };
  const list = readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.'))
    .map(d => {
      const found = inputs(d.name);
      const state = readState(d.name);
      const missing = problems(found);
      const print = missing.length ? '' : fingerprint(found);
      return {
        name: d.name,
        clips: found.clips.length,
        missing,
        status: state.status,
        error: state.error ?? '',
        draft: state.draft ?? '',
        final: state.final ?? '',
        at: state.at ?? '',
        // A draft made from other files than the ones there now can't be finalised.
        draftCurrent: Boolean(state.draft && state.draftOf === print),
        modified: statSync(join(dir, d.name)).mtimeMs,
      };
    })
    .sort((a, b) => b.modified - a.modified);
  return { folder: config().folder, list };
}

export function parseScript(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const heading = lines.find(l => /^#\s+\S/.test(l));
  const spoken = lines
    .filter(l => !/^#/.test(l))
    .join('\n')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { title: heading ? heading.replace(/^#\s+/, '').trim() : '', spoken };
}

const norm = word => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// Lines of up to seven words, breaking after a sentence ends.
export function captionLines(spoken) {
  const words = spoken.split(' ').filter(Boolean);
  const lines = [];
  let line = [];
  for (const [i, w] of words.entries()) {
    line.push({ text: w, index: i });
    if (line.length >= 7 || /[.!?]["')]?$/.test(w) || (line.length >= 4 && /[,;:]$/.test(w))) {
      lines.push(line);
      line = [];
    }
  }
  if (line.length) lines.push(line);
  return { words, lines };
}

// Matches the script's words to Whisper's timed words (longest common
// subsequence), so a word Whisper misheard still gets a time from its neighbours.
export function align(scriptWords, heard) {
  const a = scriptWords.map(norm);
  const b = heard.map(h => norm(h.text));
  const n = a.length, m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] && a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const times = new Array(n).fill(null);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] && a[i] === b[j]) {
      times[i] = { start: heard[j].start, end: heard[j].end };
      i++, j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else j++;
  }
  // Unmatched words share the gap between the matched ones either side.
  const end = heard.at(-1)?.end ?? 0;
  for (let i = 0; i < n; i++) {
    if (times[i]) continue;
    let k = i;
    while (k < n && !times[k]) k++;
    const from = i ? times[i - 1].end : 0;
    const to = k < n ? times[k].start : end;
    const step = (to - from) / (k - i);
    for (let x = i; x < k; x++) times[x] = { start: from + step * (x - i), end: from + step * (x - i + 1) };
    i = k;
  }
  return times;
}

const stamp = s => {
  const ms = Math.max(0, Math.round(s * 1000));
  const p = (v, w = 2) => String(v).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

export function toSrt(lines, times) {
  const cues = lines.map(line => ({
    start: times[line[0].index].start,
    end: times[line.at(-1).index].end,
    text: line.map(w => w.text).join(' '),
  }));
  for (const [i, c] of cues.entries()) {
    c.end = Math.max(c.end, c.start + 0.6);
    if (cues[i + 1]) c.end = Math.min(c.end, cues[i + 1].start);
  }
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n');
}

// whisper-cli -oj with one word per segment: transcription[].offsets in ms.
export function heardWords(json) {
  return (json.transcription ?? [])
    .map(s => ({ text: s.text.trim(), start: s.offsets.from / 1000, end: s.offsets.to / 1000 }))
    .filter(w => norm(w.text));
}

function run(command, args, opts = {}) {
  // A path with spaces in it (C:\Program Files\...) is one program, not a command and its arguments.
  const [exe, ...pre] = existsSync(command) ? [command] : command.split(' ');
  // npx is a .cmd on Windows, and Node only starts those through a shell.
  const shell = process.platform === 'win32' && !/\.exe$/i.test(exe);
  const quoted = shell ? [...pre, ...args].map(a => /[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a) : [...pre, ...args];
  return new Promise((ok, bad) => {
    execFile(exe, quoted, { windowsHide: true, maxBuffer: 64e6, timeout: 60 * 60000, shell, ...opts }, (err, stdout, stderr) => {
      if (!err) return ok(String(stdout));
      const tail = String(stderr || err.message).trim().split('\n').slice(-3).join(' ');
      bad(new Error(err.code === 'ENOENT' ? `${exe} isn't installed or isn't where settings say (${exe})` : `${basename(exe)} failed: ${tail}`));
    });
  });
}

async function probe(file) {
  const out = await run(config().ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file]);
  const info = JSON.parse(out);
  return { duration: Number(info.format.duration), audio: info.streams.some(s => s.codec_type === 'audio') };
}

// Timing is the slow part, so it's kept until the voice file changes.
async function timing(name, voice) {
  const cfg = config();
  const work = workDir(name);
  const key = `${basename(voice)}:${statSync(voice).mtimeMs}`;
  const cached = readJson(join(work, 'words.json'));
  if (cached?.key === key) return cached.words;
  const wav = join(work, 'voice-16k.wav');
  await run(cfg.ffmpeg, ['-y', '-v', 'error', '-i', voice, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
  if (!existsSync(cfg.whisperModel)) throw new Error(`no Whisper model at ${cfg.whisperModel}`);
  await run(cfg.whisper, ['-m', cfg.whisperModel, '-f', wav, '-ml', '1', '-sow', '-oj', '-of', join(work, 'whisper')]);
  const words = heardWords(JSON.parse(readFileSync(join(work, 'whisper.json'), 'utf8')));
  writeJson(join(work, 'words.json'), { key, words });
  return words;
}

const escapeHtml = text => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function titleCard(name, title) {
  const cfg = config();
  const own = join(cfg.folder, 'library', 'title', 'index.html');
  const template = existsSync(own) ? own : SHIPPED_TITLE;
  const out = join(workDir(name), 'title.mp4');
  const key = createHash('sha256').update(title + readFileSync(template, 'utf8')).digest('hex').slice(0, 16);
  if (existsSync(out) && readJson(join(workDir(name), 'title.json'))?.key === key) return out;
  const project = join(workDir(name), 'title');
  rmSync(project, { recursive: true, force: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'index.html'), readFileSync(template, 'utf8').replaceAll('{{title}}', escapeHtml(title)));
  writeFileSync(join(project, 'meta.json'), JSON.stringify({ name: 'title' }));
  const assets = join(dirname(own), 'assets');
  if (template === own && existsSync(assets)) {
    mkdirSync(join(project, 'assets'));
    for (const f of readdirSync(assets)) copyFileSync(join(assets, f), join(project, 'assets', f));
  }
  await run(cfg.hyperframes, ['render', '--output', out], { cwd: project });
  writeJson(join(workDir(name), 'title.json'), { key });
  return out;
}

// One ffmpeg pass: title card, then the clips joined, held on their last frame
// if the voice runs longer, cut a second after it ends, captions burned in,
// game sound under the voice.
export function assembleArgs({ title, clips, voice, voiceSeconds, quality, out }) {
  const q = QUALITY[quality];
  const fit = `scale=${q.width}:${q.height}:force_original_aspect_ratio=decrease,pad=${q.width}:${q.height}:(ow-iw)/2:(oh-ih)/2,fps=${q.fps},setsar=1,format=yuv420p`;
  const audio = 'aresample=48000,aformat=channel_layouts=stereo';
  const body = voiceSeconds + 1;
  const inputs = [];
  const graph = [];
  let i = 0;
  if (title) inputs.push('-i', title);
  const titleIn = title ? i++ : -1;
  const pairs = [];
  for (const c of clips) {
    inputs.push('-i', c.file);
    graph.push(`[${i}:v]${fit}[v${i}]`);
    graph.push(c.audio ? `[${i}:a]${audio}[a${i}]` : `anullsrc=r=48000:cl=stereo,atrim=0:${c.duration}[a${i}]`);
    pairs.push(`[v${i}][a${i}]`);
    i++;
  }
  inputs.push('-i', voice);
  const voiceIn = i;
  graph.push(`${pairs.join('')}concat=n=${clips.length}:v=1:a=1[cv][ca]`);
  graph.push(`[cv]tpad=stop_mode=clone:stop_duration=${body},trim=0:${body},setpts=PTS-STARTPTS,subtitles=captions.srt:force_style='FontName=Atkinson Hyperlegible,FontSize=20,Outline=2,Shadow=0,MarginV=28'[bv]`);
  graph.push(`[ca]apad,atrim=0:${body},volume=${GAME_VOLUME}[game]`);
  graph.push(`[${voiceIn}:a]${audio},apad,atrim=0:${body}[voice]`);
  graph.push('[voice][game]amix=inputs=2:duration=first:normalize=0[ba]');
  if (title) {
    graph.push(`[${titleIn}:v]${fit},trim=0:${TITLE_SECONDS},setpts=PTS-STARTPTS[tv]`);
    graph.push(`anullsrc=r=48000:cl=stereo,atrim=0:${TITLE_SECONDS}[ta]`);
    graph.push('[tv][ta][bv][ba]concat=n=2:v=1:a=1[outv][outa]');
  }
  const [v, a] = title ? ['[outv]', '[outa]'] : ['[bv]', '[ba]'];
  return ['-y', '-v', 'error', ...inputs, '-filter_complex', graph.join(';'), '-map', v, '-map', a,
    '-c:v', 'libx264', '-preset', q.preset, '-crf', String(q.crf), '-c:a', 'aac', '-b:a', q.audio, '-movflags', '+faststart', out];
}

const running = new Set();
export const busy = name => running.has(name);

// The app and Sir Beeps-a-lot's CLI are separate processes, so the one-at-a-time
// rule also reads the state files. A cut whose process died doesn't count.
function cuttingElsewhere() {
  return videos().list.find(v => {
    if (!['drafting', 'finishing'].includes(v.status)) return false;
    const pid = readState(v.name).pid;
    if (!pid || pid === process.pid) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  })?.name;
}

// Starts a cut and returns at once; the state file says how it went.
// Returns why it can't start, or '' when it has.
export function start(name, quality) {
  if (!validName(name)) return 'no such video in the inbox';
  if (!QUALITY[quality]) return 'quality is draft or final';
  const other = [...running][0] ?? cuttingElsewhere();
  if (other) return `the Producer is already cutting ${other}; one at a time`;
  const found = inputs(name);
  const missing = problems(found);
  if (missing.length) return `not ready: ${missing.join(', ')}`;
  const print = fingerprint(found);
  const state = readState(name);
  if (quality === 'final' && !(state.draft && state.draftOf === print)) return 'make a draft of these files first; the final is cut only from a draft you have seen';
  running.add(name);
  saveState(name, { status: quality === 'draft' ? 'drafting' : 'finishing', error: '', pid: process.pid });
  cut(name, quality, found, print)
    .then(out => saveState(name, quality === 'draft' ? { status: 'draft', draft: out, draftOf: print } : { status: 'final', final: out }))
    .catch(err => saveState(name, { status: 'failed', error: err.message }))
    .finally(() => running.delete(name));
  return '';
}

async function cut(name, quality, found, print) {
  const cfg = config();
  const work = workDir(name);
  mkdirSync(work, { recursive: true });
  const voice = found.voices[0];
  const { title, spoken } = parseScript(readFileSync(found.scripts[0], 'utf8'));
  if (!spoken) throw new Error('the script has no spoken words');
  const heard = await timing(name, voice);
  if (!heard.length) throw new Error('Whisper heard no words in the voice recording');
  const { words, lines } = captionLines(spoken);
  writeFileSync(join(work, 'captions.srt'), toSrt(lines, align(words, heard)));
  const clips = [];
  for (const file of found.clips) clips.push({ file, ...await probe(file) });
  const voiceSeconds = (await probe(voice)).duration;
  const titleFile = await titleCard(name, title || name);
  const outDir = join(cfg.folder, quality === 'draft' ? 'drafts' : 'final');
  mkdirSync(outDir, { recursive: true });
  const out = join(outDir, `${name}${quality === 'draft' ? `-draft-${print.slice(0, 6)}` : ''}.mp4`);
  await run(cfg.ffmpeg, assembleArgs({ title: titleFile, clips, voice, voiceSeconds, quality, out }), { cwd: work });
  return out;
}
