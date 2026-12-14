// The mod's own git, for the build path: build start commits the approved spec
// and tests to main and cuts the branch, the checks record which commit they
// ran on, and build finish works on main at the merge commit.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function git(mod, args) {
  const r = spawnSync('git', args, { cwd: mod, encoding: 'utf8', windowsHide: true });
  if (r.error) throw new Error(`couldn't run git: ${r.error.message}`);
  return { code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

export const isRepo = mod => existsSync(join(mod, '.git'));

export function head(mod) {
  const r = git(mod, ['rev-parse', 'HEAD']);
  return r.code === 0 ? r.out : null;
}

export function branch(mod) {
  const r = git(mod, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return r.code === 0 ? r.out : null;
}

export function hasOrigin(mod) {
  return git(mod, ['remote']).out.split('\n').includes('origin');
}

// Files changed or new, as paths relative to the mod with forward slashes.
// .altiora\ and .claude\ are left out: the board, notes and job files change
// all the time, and .claude\settings.json is the lead's own settings that
// altiora setup writes. Neither is the mod's code.
export function changed(mod, { except = [] } = {}) {
  // Not through git(): its trim would eat the first line's leading status space.
  const r = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: mod, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git status failed in ${mod}: ${r.stderr}`);
  const keep = except.map(p => p.replace(/\\/g, '/').replace(/\/$/, '') + '/');
  return r.stdout.split('\n').filter(Boolean)
    .map(l => l.slice(3).replace(/^"|"$/g, '').replace(/\\/g, '/'))
    .map(p => p.includes(' -> ') ? p.split(' -> ')[1] : p)
    .filter(p => !p.startsWith('.altiora/') && !p.startsWith('.claude/') && !keep.some(k => p.startsWith(k) || p + '/' === k));
}
