// Status line for lead and Manager sessions. Claude Code hands it the session's
// data on stdin each time it redraws; Pro and Max sessions include how much of
// the 5-hour window is used. That reading goes to <home>\.altiora\usage.json so
// the job limit can count it. Prints a short line for the status bar.

import { writeJson } from '../lib/files.js';
import { join } from 'node:path';
import { home } from '../lib/projects.js';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw || '{}');
const window = input.rate_limits?.five_hour;

if (window?.used_percentage != null) {
  writeJson(join(home(), '.altiora', 'usage.json'), { percent: window.used_percentage, resetsAt: window.resets_at ?? null, at: new Date().toISOString() });
}

const parts = [input.model?.display_name ?? 'Claude'];
if (window?.used_percentage != null) parts.push(`5-hour ${Math.round(window.used_percentage)}%`);
if (input.context_window?.used_percentage != null) parts.push(`context ${Math.round(input.context_window.used_percentage)}%`);
console.log(parts.join(' · '));
