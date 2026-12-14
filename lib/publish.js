// The Publisher: posts one GitHub issue or pull request that the owner approved
// in the app, and nothing else. A lead drafts it as a file in
// <mod>\.altiora\outbox\ and sends one mail with `altiora outbox send`; only his
// press on that mail's "Approve and send" reaches publish() below.
//
// A draft file is fields, a blank line, then the text exactly as GitHub shows it:
//
//   kind: issue                      (or pr)
//   repo: github.com/frostdev-ops/kiln
//   title: Feature request: event when a container's contents change
//   head: Lumenlytics:docs-reload-name   (pr only: the branch to merge)
//   base: main                           (pr only, optional)
//
//   Hi Alex, ...
//
// When he presses, the text he was looking at (his edits included) is sealed:
// written to outbox\sealed\<mail id>.json with its sha256. The reply entry
// carries the hash, and publish() refuses if the sealed file no longer matches,
// so what goes out is what he saw when he pressed.
//
// The only gh calls here are `gh issue create`, `gh pr create` and `gh api user`.
// Never a comment, close, label or merge. ALTIORA_GH swaps in a stand-in script.
//
// Nexus Mods drafts (lib/nexus.js) have "page:" instead of "repo:":
//
//   kind: nexus-file      a new version of a file on the page, by the API;
//                         also file: <number>, zip: <path>, version: <x.y.z>,
//                         optional category:, description:, archive: no.
//                         The text is the changelog.
//   kind: nexus-page      new text for the page; handed to the owner to paste
//   kind: nexus-news      a news post; title is its title; handed to him to paste
//   page: nexusmods.com/enshrouded/mods/123
//   title: ...

import { createHash } from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { readJson, writeJson } from './files.js';
import { loadRules } from './rules.js';
import { staff } from './projects.js';
import { parseBoard } from './board.js';
import { NEXUS_KINDS, PASTE_KINDS, nexusFields, pageKey, uploadVersion, handOver } from './nexus.js';

// Repos the Publisher may post to, until rules.json has its own "publish" list.
export const ALLOWED = ['github.com/frostdev-ops/kiln'];
const KINDS = ['issue', 'pr', ...NEXUS_KINDS];
export const isNexus = kind => NEXUS_KINDS.includes(kind);
export const isPaste = kind => PASTE_KINDS.includes(kind);

// Where a draft may go: a GitHub repo on the allow-list, or a page on Nexus.
// Nexus has no allow-list: the API key only reaches the owner's own mods, and a
// paste happens in his own browser.
const fromPublisher = mod => {
  const pub = staff().find(x => x.role === 'publisher');
  return Boolean(pub) && resolve(mod).toLowerCase() === resolve(pub.folder).toLowerCase();
};

export const mayPost = key => Boolean(key) && (key.startsWith('nexusmods.com/') || allowList().includes(key));

export function allowList() {
  return (loadRules().publish ?? ALLOWED).map(repoKey).filter(Boolean);
}

// "https://github.com/Frostdev-Ops/kiln.git", "frostdev-ops/kiln" -> "github.com/frostdev-ops/kiln".
export function repoKey(text) {
  const m = String(text ?? '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\.git$/, '').replace(/\/+$/, '')
    .match(/^(?:github\.com\/)?([\w.-]+)\/([\w.-]+)$/);
  return m ? `github.com/${m[1]}/${m[2]}` : null;
}

export const repoName = key => key.replace(/^github\.com\//, '');
export const outboxDir = mod => join(mod, '.altiora', 'outbox');
const sealedPath = (mod, mailId) => join(outboxDir(mod), 'sealed', `${mailId}.json`);

// Throws with what's wrong, in words a lead can fix the file from.
export function readDraft(mod, file) {
  const path = resolve(mod, file);
  if (relative(outboxDir(mod), path).startsWith('..')) throw new Error(`${file} isn't in ${outboxDir(mod)}`);
  if (!existsSync(path)) throw new Error(`no draft at ${path}`);
  const lines = readFileSync(path, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const fields = {};
  let n = 0;
  for (; n < lines.length && lines[n].trim(); n++) {
    const kv = lines[n].match(/^([a-z]+):\s?(.*)$/);
    if (!kv) throw new Error(`line ${n + 1} of the draft should be "field: value" (or blank, before the text): ${lines[n]}`);
    fields[kv[1]] = kv[2].trim();
  }
  const nexus = isNexus(fields.kind);
  /** @type {{ file: string, kind: string, repo: string, title: string, head: string, base: string, body: string, nexus?: any }} */
  const draft = {
    file: relative(mod, path).replace(/\\/g, '/'),
    kind: fields.kind,
    repo: nexus ? pageKey(fields.page) : repoKey(fields.repo),
    title: fields.title ?? '',
    head: fields.head ?? '',
    base: fields.base ?? '',
    body: lines.slice(n + 1).join('\n').trim(),
  };
  if (!KINDS.includes(draft.kind)) throw new Error(`the draft needs "kind:" one of ${KINDS.join(', ')}`);
  if (nexus) draft.nexus = nexusFields(draft.kind, fields, mod);
  else if (!draft.repo) throw new Error(`the draft's repo should look like github.com/owner/name, not "${fields.repo ?? ''}"`);
  if (!draft.title) throw new Error('the draft needs a title');
  if (!draft.body) throw new Error('the draft has no text after its fields');
  if (draft.kind === 'pr' && !draft.head) throw new Error('a pr draft needs "head: owner:branch", the branch to merge');
  return draft;
}

// A Nexus draft's own fields (the zip's hash among them) are part of what he
// approves. GitHub drafts hash as they always did, so old mails still match.
/** @param {{ kind: string, repo: string, title: string, head: string, base: string, body: string, nexus?: object }} draft */
export function hashOf({ kind, repo, title, head, base, body, nexus }) {
  return createHash('sha256').update(JSON.stringify([kind, repo, title, head, base, body, ...(nexus ? [nexus] : [])])).digest('hex');
}

export function seal(mod, mailId, draft) {
  const hash = hashOf(draft);
  writeJson(sealedPath(mod, mailId), { ...draft, hash, sealedAt: new Date().toISOString() });
  return hash;
}

export function readSealed(mod, mailId) {
  return readJson(sealedPath(mod, mailId));
}

function ghCommand() {
  return process.env.ALTIORA_GH ? [process.execPath, process.env.ALTIORA_GH] : ['gh'];
}

// The account gh is signed in as on this PC: who a post goes out as.
export function ghLogin() {
  const [exe, ...pre] = ghCommand();
  const run = spawnSync(exe, [...pre, 'api', 'user', '--jq', '.login'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  if (run.error || run.status !== 0) throw new Error(`can't tell which GitHub account gh is signed in as: ${(run.error?.message ?? run.stderr ?? '').trim().split('\n')[0]}`);
  return run.stdout.trim();
}

export function ghArgs(sealed, bodyFile) {
  const repo = repoName(sealed.repo);
  if (sealed.kind === 'issue') return ['issue', 'create', '--repo', repo, '--title', sealed.title, '--body-file', bodyFile];
  return ['pr', 'create', '--repo', repo, '--head', sealed.head, ...(sealed.base ? ['--base', sealed.base] : []), '--title', sealed.title, '--body-file', bodyFile];
}

// the owner's press, as the board records it: a reply to that mail, signed
// the owner, with the Approve and send action and the hash of what he sealed.
// Only the app writes one (a lead's or the Manager's own reply entry can only
// withdraw a mail), so a sealed file with no such reply is refused.
export function approvedOnBoard(mod, mailId, hash) {
  const path = join(mod, '.altiora', 'board.md');
  if (!existsSync(path)) return false;
  const { entries } = parseBoard(readFileSync(path, 'utf8'));
  const mailEntry = entries.find(e => e.id === mailId && e.kind === 'mail');
  if (!mailEntry || mailEntry.fields.publish === undefined) return false;
  return entries.some(e => e.kind === 'reply' && e.author === 'Owner' && e.fields.re === mailId && e.fields.action === 'publish' && e.fields.sealed === hash);
}

// Posts the sealed text for one mail. Resolves to the new issue or PR's URL.
// Every check is made again here, right before gh runs: his approval on the
// board, the seal, the allow-list and the account named on the mail.
export function publish(mod, mailId, hash, account) {
  if (!approvedOnBoard(mod, mailId, hash)) return Promise.reject(new Error(`The owner hasn't approved ${mailId} with Approve and send, so nothing was posted`));
  const sealed = readSealed(mod, mailId);
  if (!sealed || hashOf(sealed) !== hash || sealed.hash !== hash) return Promise.reject(new Error('the sealed text changed after the owner pressed Approve and send, so nothing was posted'));
  if (!mayPost(sealed.repo)) return Promise.reject(new Error(`${sealed.repo} isn't on the Publisher's allow-list`));
  if (isNexus(sealed.kind) && !fromPublisher(mod)) return Promise.reject(new Error('Nexus posts go only through the Publisher, and this one came from somewhere else'));
  if (sealed.kind === 'nexus-file') return uploadVersion(sealed);
  if (isPaste(sealed.kind)) {
    try {
      return Promise.resolve(handOver(sealed));
    } catch (err) {
      return Promise.reject(err);
    }
  }
  let login;
  try {
    login = ghLogin();
  } catch (err) {
    return Promise.reject(err);
  }
  if (account && login.toLowerCase() !== account.toLowerCase()) return Promise.reject(new Error(`gh is signed in as ${login}, but the mail said it would post as ${account}`));

  const bodyFile = join(tmpdir(), `altiora-publish-${mailId}-${process.pid}.md`);
  mkdirSync(dirname(bodyFile), { recursive: true });
  writeFileSync(bodyFile, sealed.body);
  const [exe, ...pre] = ghCommand();
  return new Promise((ok, bad) => {
    execFile(exe, [...pre, ...ghArgs(sealed, bodyFile)], { timeout: 60000, windowsHide: true }, (err, stdout, stderr) => {
      rmSync(bodyFile, { force: true });
      if (err) return bad(new Error(`gh ${sealed.kind} create failed: ${(stderr || err.message).trim().split('\n').at(-1)}`));
      const url = String(stdout).match(/https:\/\/github\.com\/\S+/)?.[0];
      if (!url) return bad(new Error(`gh finished but printed no link: ${String(stdout).trim().slice(0, 200)}`));
      ok(url);
    });
  });
}
