#!/usr/bin/env node
// SessionStart hook: tells a session who it is and hands it its notes, the end of
// its board and the owner's rules, before its first turn. Runs on startup, resume,
// /clear and after compaction, so a woken lead starts from its notes every time.
//
// It also writes <folder>\.altiora\session-env.json: which Altiora folder and
// commit this session's hooks were loaded from, and whether dotnet and gh are on
// the PATH this session sees. `altiora doctor` and the app read it, since
// neither can see a background session's PATH from outside. And it records the
// session's inbox pipe (lib/inbox.js), so the app can hand it a message without
// a restart.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { roleFor, startContext } from '../lib/roles.js';
import { writeJson } from '../lib/files.js';
import { ALTIORA, checkout } from '../lib/clock.js';
import { recordInbox } from '../lib/inbox.js';

const call = JSON.parse(readFileSync(0, 'utf8'));
const who = roleFor(call.cwd ?? process.cwd());
if (!who) process.exit(0);

try {
  const version = cmd => {
    const r = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true, shell: process.platform === 'win32' });
    return r.status === 0 ? r.stdout.trim().split('\n')[0] : null;
  };
  const code = checkout();
  writeJson(join(who.folder, '.altiora', 'session-env.json'), {
    at: new Date().toISOString(),
    session: call.session_id ?? null,
    source: call.source ?? null,
    loadedFrom: { folder: ALTIORA, commit: code.commit, branch: code.branch, changed: code.changed.length },
    dotnet: version('dotnet'),
    gh: version('gh'),
  });
} catch {
  // A record that couldn't be written never stops the session from starting.
}

try {
  recordInbox(call.session_id);
} catch {
  // Without it the app wakes this session the old way, by resuming it.
}

process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: startContext(who) },
}));
