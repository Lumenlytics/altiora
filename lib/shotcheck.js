// The shot-checker, run by the app itself. Every picture the owner takes or pastes
// during a guided test goes here first, and the lead is woken once per burst with
// what the checker saw, never with the picture.
//
// It used to be the lead's job to send each picture to the helper. Each of those
// wakes resent the lead's whole conversation, and on 2026-12-12 a run of them took
// Blunderbolt past the 150k cap. A lead started for routine work also had no Agent
// tool to send them with.
//
// One `claude -p` per burst, on Haiku, with Read and nothing else, from a folder of
// its own so no project's settings, plugins or hooks load. The pictures' folder is
// added so Read may open them.

import { mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { claudeOnce } from './sessions.js';

const AGENT = join(dirname(fileURLToPath(import.meta.url)), '..', 'agents', 'shot-checker.md');

// The helper's own file is the one prompt, so the lead's helper and this run say the same.
export function checkerPrompt() {
  return readFileSync(AGENT, 'utf8').replace(/^---[\s\S]*?---\s*/, '').trim();
}

export function checkerAsk({ letter, what, pass, files }) {
  return [
    `Step ${letter}: ${what}`,
    `PASS: ${pass}`,
    '',
    files.length === 1 ? 'The picture:' : 'The pictures:',
    ...files,
  ].join('\n');
}

export function checkerArgs({ files }) {
  // The ask goes in on stdin: through cmd.exe an argument loses its line breaks.
  return [
    '-p',
    '--model', 'haiku',
    '--tools', 'Read',
    '--allowedTools', 'Read',
    '--add-dir', ...[...new Set(files.map(f => dirname(f)))],
    '--system-prompt', checkerPrompt(),
    '--setting-sources', 'local',
    '--strict-mcp-config',
    '--no-session-persistence',
  ];
}

// Its lines, one per picture: "<file name> | <what it shows> | MATCHES". A picture
// it gave no line for is CAN'T TELL, which is never a PASS.
export function parseVerdicts(text, files) {
  const lines = String(text ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  return files.map(file => {
    const name = String(file).split(/[\\/]/).pop().toLowerCase();
    const line = lines.find(l => l.toLowerCase().includes(name));
    if (!line) return { file, verdict: 'unclear', says: 'The shot-checker gave no line for this picture.' };
    const verdict = /DOESN.?T MATCH/i.test(line) ? 'differs' : /CAN.?T TELL/i.test(line) ? 'unclear' : /\bMATCHES\b/i.test(line) ? 'matches' : 'unclear';
    const parts = line.split('|').map(p => p.trim().replace(/\*\*/g, ''));
    const says = (parts.length >= 3 ? parts.slice(1, -1).join(' | ') : line.replace(/\*\*/g, '')).trim() || line;
    return { file, verdict, says };
  });
}

export async function checkShots({ letter, what, pass, files }) {
  const cwd = join(tmpdir(), 'altiora-shot-checker');
  mkdirSync(cwd, { recursive: true });
  const r = await claudeOnce(checkerArgs({ files }), cwd, { input: checkerAsk({ letter, what, pass, files }), env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } });
  if (r.code !== 0) throw new Error(`the shot-checker didn't run: ${(r.err || r.out).trim().slice(0, 300) || `exit ${r.code}`}`);
  return parseVerdicts(r.out, files);
}
