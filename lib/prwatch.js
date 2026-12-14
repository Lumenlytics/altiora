// Reads one pull request through gh and turns what changed into events for the
// lead. No Claude involved. GitHub's REST API, through the owner's own gh login.
// ALTIORA_GH swaps in a stand-in script, which the offline tests use.
//
// An event carries a signature. A signature is handled once: the watcher keeps
// the ones it has passed on in <mod>\.altiora\watch.json, so the same red check
// on the same commit never wakes anyone twice.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readJson, writeJson, withLock } from './files.js';

function gh(path, extra = []) {
  const cmd = process.env.ALTIORA_GH ? [process.execPath, process.env.ALTIORA_GH] : ['gh'];
  const run = spawnSync(cmd[0], [...cmd.slice(1), 'api', ...extra, path], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  if (run.error) throw new Error(`gh didn't run: ${run.error.message}`);
  if (run.status !== 0) throw new Error(`gh api ${path}: ${(run.stderr || run.stdout).trim().split('\n')[0]}`);
  return JSON.parse(run.stdout || '{}');
}

// Squash-merges the PR, but only if its head is still the commit the checks ran
// on: GitHub refuses the merge when sha no longer matches. Only `altiora build
// merge` calls this; the guard refuses a merge from a session's own shell.
export function mergePr({ repo, number }, sha) {
  return gh(`repos/${repo}/pulls/${number}/merge`, ['-X', 'PUT', '-f', 'merge_method=squash', '-f', `sha=${sha}`]);
}

// "https://github.com/RyrinsRealm/LivingLarder/pull/12" or "RyrinsRealm/LivingLarder#12".
export function parsePr(text) {
  const m = String(text).match(/([\w.-]+)\/([\w.-]+)(?:\/pull\/|#)(\d+)/);
  return m ? { repo: `${m[1]}/${m[2]}`, number: Number(m[3]) } : null;
}

export function readPr({ repo, number }) {
  const pr = gh(`repos/${repo}/pulls/${number}`);
  const head = pr.head.sha;
  const runs = gh(`repos/${repo}/commits/${head}/check-runs?per_page=100`).check_runs ?? [];
  return {
    repo, number, head,
    url: pr.html_url,
    title: pr.title,
    state: pr.state,
    merged: Boolean(pr.merged),
    mergeCommit: pr.merged ? pr.merge_commit_sha ?? null : null,
    mergeable: pr.mergeable,
    mergeState: pr.mergeable_state,
    checks: runs.map(r => ({ name: r.name, status: r.status, conclusion: r.conclusion, summary: r.output?.summary ?? '', url: r.html_url })),
    reviews: gh(`repos/${repo}/pulls/${number}/reviews?per_page=100`).map(r => ({ id: r.id, state: r.state, body: r.body ?? '', by: r.user?.login ?? '', commit: r.commit_id })),
    comments: gh(`repos/${repo}/pulls/${number}/comments?per_page=100`).map(c => ({ id: c.id, body: c.body ?? '', path: c.path, line: c.line, by: c.user?.login ?? '', reply: Boolean(c.in_reply_to_id) })),
    files: gh(`repos/${repo}/pulls/${number}/files?per_page=100`).map(f => f.filename),
  };
}

// Text from GitHub goes into a lead's prompt. Keep it plain and short: no HTML
// comments (where bots hide instructions), no control characters.
export function clean(text, max = 600) {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const plain = String(text).replace(/<!--[\s\S]*?-->/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\s+\n/g, '\n').trim();
  return plain.length > max ? plain.slice(0, max - 3) + '...' : plain;
}

const FAILED = ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'];

// isTest(path) says whether a changed file is a test file. A crew's own reply to
// a comment (written by the PR's own login) is not a new problem.
/**
 * @param {any} pr
 * @param {{ isTest?: (path: string) => boolean, self?: string }} [opts]
 */
export function prEvents(pr, opts = {}) {
  const { isTest = () => false, self = '' } = opts;
  const out = [];
  if (pr.merged) return [{ sig: `merged:${pr.number}`, kind: 'merged', text: `PR #${pr.number} was merged.` }];
  if (pr.state === 'closed') return [{ sig: `closed:${pr.number}:${pr.head}`, kind: 'closed', text: `PR #${pr.number} was closed without merging.` }];

  const tests = pr.files.filter(isTest);
  if (tests.length) out.push({ sig: `test-edit:${pr.head}`, kind: 'test-edit', text: `This PR changes test files the Builder may not touch: ${tests.join(', ')}.` });

  if (pr.mergeable === false || pr.mergeState === 'dirty') {
    out.push({ sig: `conflict:${pr.head}`, kind: 'conflict', problem: 'conflict', text: `PR #${pr.number} has a merge conflict with its base branch.` });
  }

  // Checks are judged once every one of them has finished, so a slow job doesn't
  // look like a pass and a fast failure doesn't wake anyone twice.
  const pending = pr.checks.filter(c => c.status !== 'completed');
  const red = pr.checks.filter(c => c.status === 'completed' && FAILED.includes(c.conclusion));
  if (!pending.length && red.length) {
    out.push({
      sig: `red:${pr.head}`, kind: 'checks-red', problem: `red:${red.map(c => c.name).sort().join('+')}`,
      text: `Checks failed on ${pr.head.slice(0, 7)}: ${red.map(c => `${c.name}${c.summary ? ` (${clean(c.summary, 300)})` : ''}`).join('; ')}.`,
    });
  }

  for (const r of pr.reviews) {
    if (r.state !== 'CHANGES_REQUESTED' || r.commit !== pr.head) continue;
    out.push({ sig: `review:${r.id}`, kind: 'changes', problem: `review:${r.id}`, text: `${r.by} asked for changes: ${clean(r.body) || '(see the review comments)'}` });
  }
  for (const c of pr.comments) {
    if (c.reply || (self && c.by === self)) continue;
    out.push({ sig: `comment:${c.id}`, kind: 'comment', problem: `comment:${c.id}`, text: `Review comment from ${c.by} on ${c.path}${c.line ? `:${c.line}` : ''}: ${clean(c.body)}` });
  }

  const blocking = out.some(e => ['conflict', 'checks-red', 'changes', 'test-edit'].includes(e.kind));
  if (!pending.length && !blocking && pr.mergeable === true) {
    const green = pr.checks.length ? `all ${pr.checks.length} checks passed` : 'this repo runs no checks';
    out.push({ sig: `ready:${pr.head}`, kind: 'ready', text: `PR #${pr.number} is ready to merge on ${pr.head.slice(0, 7)}: ${green}, no changes asked for, no conflict.` });
  }
  return out;
}

export function watchPath(mod) {
  return join(mod, '.altiora', 'watch.json');
}

export function readWatch(mod) {
  return readJson(watchPath(mod), { seen: [] });
}

export function markSeen(mod, sigs) {
  withLock(watchPath(mod), () => {
    const watch = readWatch(mod);
    watch.seen = [...new Set([...watch.seen, ...sigs])].slice(-500);
    watch.polled = new Date().toISOString();
    writeJson(watchPath(mod), watch);
  });
}
