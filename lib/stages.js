// Which tools each stage of work gets. stages.json is the only list: a session
// starts with its stage's tools and nothing else, and a job that needs another
// tool goes to a helper that has it, or to the owner as "need X" in Mail. The
// toolkit never grows in the middle of a session (The owner's pick, 2026-12-11).
//
// A stage is the role plus, for a lead, the phase it was started for: lead.spec,
// lead.build, lead.test, lead.routine. Bossbot 9000, Sir Beeps-a-lot and Johnny 5 run one
// session each, so they have one stage each.
//
// Flags only take at the start of a session: a resume without them went from 14
// tools back to 29 (measured 2026-12-12), and a flag on a background resume
// makes Claude Code start a renamed copy (seen 2026-12-11). So the deny rules
// go in the folder's .claude\settings.local.json too, which every resume reads
// again, and on the start and the Talk line as well.

import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Built-in tools a stage can be denied. A tool missing from this list is never
// denied, so a new Claude Code tool shows up everywhere until it's added here.
// Skill and ToolSearch stay in every stage: without them no skill loads.
export const KNOWN_TOOLS = [
  'Agent', 'Artifact', 'Bash', 'PowerShell', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'NotebookEdit',
  'WebFetch', 'WebSearch', 'TodoWrite', 'Monitor', 'SendMessage',
  'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TaskStop', 'TaskOutput',
  'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'RemoteTrigger', 'PushNotification',
  'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree',
];

// Claude Code's own agent types, which no stage hands work to.
const BUILT_IN_AGENTS = ['general-purpose', 'Explore', 'Plan', 'statusline-setup', 'claude', 'fork'];

export function loadStages() {
  return JSON.parse(readFileSync(join(ROOT, 'stages.json'), 'utf8')).stages;
}

export function stageFor(role, phase) {
  const stages = loadStages();
  const own = role === 'lead' ? `lead.${phase ?? 'routine'}` : `${role}.routine`;
  return stages[own] ? own : `${role}.routine`;
}

export const helperNames = () => readdirSync(join(ROOT, 'agents')).filter(f => f.endsWith('.md')).map(f => f.slice(0, -3));
export const skillNames = () => readdirSync(join(ROOT, 'skills'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);

export function helperTools(name) {
  const path = join(ROOT, 'agents', `${name}.md`);
  if (!existsSync(path)) return null;
  const line = readFileSync(path, 'utf8').match(/^tools:\s*(.+)$/m)?.[1];
  return line ? line.split(',').map(t => t.trim()).filter(Boolean) : null;
}

// The deny rules a stage starts with. Helpers only get tools their lead has
// (a subagent's pool is the session's pool), which the checks below hold to.
export function denyRules(name) {
  const stage = loadStages()[name];
  if (!stage) throw new Error(`no stage "${name}" in stages.json`);
  const deny = KNOWN_TOOLS.filter(t => !stage.tools.includes(t));
  if (!stage.connectors) deny.push('mcp__*');
  if (stage.tools.includes('Agent')) {
    const others = [...BUILT_IN_AGENTS, ...helperNames().filter(h => !stage.helpers.includes(h))];
    // Plugin agents answer to both spellings.
    for (const a of others) deny.push(`Agent(${a})`, `Agent(altiora:${a})`);
  }
  return deny;
}

// Goes before another --flag: --disallowedTools takes every word up to the next one.
export const launchArgs = name => ['--disallowedTools', ...denyRules(name)];

// What every resume of the session reads again: claude.ai connectors off (unless
// the stage uses one), every plugin but Altiora off, and the account's own
// skills hidden. Keys the owner set himself in the file stay as they are.
export function writeFolderSettings(folder, name, { plugins = [], userSkills = accountSkills() } = {}) {
  const stage = loadStages()[name];
  const path = join(folder, '.claude', 'settings.local.json');
  const local = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  if (stage.connectors) delete local.disableClaudeAiConnectors;
  else local.disableClaudeAiConnectors = true;
  const enabled = { ...local.enabledPlugins };
  // Claude Code's own built-in plugins (privacy, telemetry and the like) stay as they are.
  for (const id of plugins) if (!/^altiora@/i.test(id) && !/@builtin$/i.test(id)) enabled[id] = false;
  if (Object.keys(enabled).length) local.enabledPlugins = enabled;
  // Our rules from the last stage come out first; his own deny rules stay.
  const marker = join(folder, '.altiora', 'stage.json');
  const before = existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')).deny ?? [] : [];
  const deny = denyRules(name);
  const kept = (local.permissions?.deny ?? []).filter(r => !before.includes(r));
  local.permissions = { ...local.permissions, deny: [...new Set([...kept, ...deny])] };
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, JSON.stringify({ stage: name, deny }, null, 2) + '\n');
  const overrides = { ...local.skillOverrides };
  for (const skill of userSkills) if (!stage.skills.includes(skill)) overrides[skill] = 'off';
  if (Object.keys(overrides).length) local.skillOverrides = overrides;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(local, null, 2) + '\n');
  return path;
}

// Skills in ~/.claude/skills, the ones synced from claude.ai included
// (~/.claude/skills/synced/<id>/<name>/SKILL.md).
export function accountSkills(base = join(homedir(), '.claude', 'skills')) {
  if (!existsSync(base)) return [];
  const found = [];
  const look = (dir, depth) => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const skill = join(dir, d.name, 'SKILL.md');
      if (existsSync(skill)) found.push(readFileSync(skill, 'utf8').match(/^name:\s*(.+)$/m)?.[1].trim() ?? d.name);
      else if (depth < 2) look(join(dir, d.name), depth + 1);
    }
  };
  look(base, 0);
  return [...new Set(found)];
}

// What `npm run check` and `altiora doctor` hold the stages to. A new skill,
// helper or phase stays red here until stages.json says which stage gets it.
export function stageProblems(phases = []) {
  const stages = loadStages();
  const skills = skillNames();
  const helpers = helperNames();
  const problems = [];
  for (const role of ['manager', 'publisher', 'researcher', 'lead']) if (!stages[`${role}.routine`]) problems.push(`no ${role}.routine stage`);
  for (const phase of phases) if (!stages[`lead.${phase}`]) problems.push(`phase "${phase}" has no lead.${phase} stage`);
  for (const [name, stage] of Object.entries(stages)) {
    for (const key of ['tools', 'skills', 'helpers']) if (!Array.isArray(stage[key])) problems.push(`${name} has no ${key} list`);
    if (problems.length) continue;
    for (const t of ['Skill', 'ToolSearch']) if (!stage.tools.includes(t)) problems.push(`${name} is missing ${t}, which every stage needs`);
    for (const s of stage.skills) if (!skills.includes(s)) problems.push(`${name} names skill "${s}", which isn't in skills/`);
    if (stage.helpers.length && !stage.tools.includes('Agent')) problems.push(`${name} has helpers but no Agent tool to start them`);
    for (const h of stage.helpers) {
      const tools = helperTools(h);
      if (!tools) { problems.push(`${name} names helper "${h}", which has no agents/${h}.md with a tools line`); continue; }
      const missing = tools.filter(t => !stage.tools.includes(t));
      if (missing.length) problems.push(`helper ${h} uses ${missing.join(', ')}, which ${name} doesn't have, so it can't either`);
    }
  }
  const all = Object.values(stages);
  for (const s of skills) if (!all.some(st => st.skills?.includes(s))) problems.push(`skill "${s}" is in no stage: add it to stages.json`);
  for (const h of helpers) if (!all.some(st => st.helpers?.includes(h))) problems.push(`helper "${h}" is in no stage: add it to stages.json`);
  return problems;
}
