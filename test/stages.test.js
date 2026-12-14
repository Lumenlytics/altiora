import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { stageProblems, denyRules, stageFor, writeFolderSettings, accountSkills, loadStages } from '../lib/stages.js';

test('every stage, skill, helper and phase lines up in stages.json', () => {
  assert.deepEqual(stageProblems(['spec', 'build', 'test', 'routine']), []);
});

test('a phase with no stage is a problem, so a new one has to be added', () => {
  assert.ok(stageProblems(['release']).some(p => p.includes('lead.release')));
});

test('a lead gets the stage of its phase; staff always get routine', () => {
  assert.equal(stageFor('lead', 'build'), 'lead.build');
  assert.equal(stageFor('lead', undefined), 'lead.routine');
  assert.equal(stageFor('manager', 'build'), 'manager.routine');
});

test('a build lead can start its crew but no other helper, and no MCP tool', () => {
  const deny = denyRules('lead.build');
  assert.ok(deny.includes('mcp__*'));
  assert.ok(deny.includes('Agent(shot-checker)'));
  assert.ok(deny.includes('Agent(general-purpose)'));
  assert.ok(!deny.includes('Agent(builder)'));
  assert.ok(!deny.includes('Agent'));
  assert.ok(deny.includes('WebFetch'));
});

test('a stage with no helpers has no Agent tool at all', () => {
  assert.ok(denyRules('lead.routine').includes('Agent'));
});

test('Bossbot keeps the claude.ai connectors and the web; leads lose both', () => {
  const deny = denyRules('manager.routine');
  assert.ok(!deny.includes('mcp__*'));
  assert.ok(!deny.includes('WebSearch'));
  assert.equal(loadStages()['lead.spec'].connectors, false);
});

test('folder settings turn off other plugins and account skills, and keep his own keys', () => {
  const folder = mkdtempSync(join(tmpdir(), 'stage-'));
  mkdirSync(join(folder, '.claude'));
  writeFileSync(join(folder, '.claude', 'settings.local.json'), JSON.stringify({ model: 'mine', skillOverrides: { deploy: 'name-only' } }));
  writeFolderSettings(folder, 'lead.test', { plugins: ['altiora@altiora-local', 'humanize@synced', 'flightdeck@claude-flightdeck', 'cc-plugin-privacy@builtin'], userSkills: ['human-code', 'board'] });
  const local = JSON.parse(readFileSync(join(folder, '.claude', 'settings.local.json'), 'utf8'));
  assert.equal(local.model, 'mine');
  assert.equal(local.disableClaudeAiConnectors, true);
  assert.deepEqual(local.enabledPlugins, { 'humanize@synced': false, 'flightdeck@claude-flightdeck': false });
  assert.deepEqual(local.skillOverrides, { deploy: 'name-only', 'human-code': 'off' });
  assert.ok(local.permissions.deny.includes('mcp__*'));
  assert.ok(local.permissions.deny.includes('Agent(builder)'));
  writeFolderSettings(folder, 'manager.routine', { plugins: [], userSkills: [] });
  const after = JSON.parse(readFileSync(join(folder, '.claude', 'settings.local.json'), 'utf8'));
  assert.equal(after.disableClaudeAiConnectors, undefined);
  assert.ok(!after.permissions.deny.includes('mcp__*'), 'the last stage\'s rules come out');
  assert.ok(after.permissions.deny.includes('Agent'));
});

test('his own deny rules survive a stage change', () => {
  const folder = mkdtempSync(join(tmpdir(), 'stage-'));
  mkdirSync(join(folder, '.claude'));
  writeFileSync(join(folder, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { deny: ['Bash(rm -rf *)', 'WebFetch'] } }));
  writeFolderSettings(folder, 'lead.build', { plugins: [], userSkills: [] });
  writeFolderSettings(folder, 'manager.routine', { plugins: [], userSkills: [] });
  const deny = JSON.parse(readFileSync(join(folder, '.claude', 'settings.local.json'), 'utf8')).permissions.deny;
  assert.ok(deny.includes('Bash(rm -rf *)'));
});

test('account skills are found at the top and under synced', () => {
  const base = mkdtempSync(join(tmpdir(), 'skills-'));
  mkdirSync(join(base, 'mine'));
  writeFileSync(join(base, 'mine', 'SKILL.md'), '---\nname: mine\n---\n');
  mkdirSync(join(base, 'synced', 'org_1', 'human-code'), { recursive: true });
  writeFileSync(join(base, 'synced', 'org_1', 'human-code', 'SKILL.md'), '---\nname: human-code\n---\n');
  assert.deepEqual(accountSkills(base).sort(), ['human-code', 'mine']);
});

test('Johnny 5 keeps the web but not Edit, Agent, Artifact or the connectors', () => {
  assert.equal(stageFor('researcher', 'build'), 'researcher.routine');
  const deny = denyRules('researcher.routine');
  for (const t of ['WebSearch', 'WebFetch', 'Read', 'Write', 'Bash']) assert.ok(!deny.includes(t), t);
  for (const t of ['Edit', 'Agent', 'Artifact', 'NotebookEdit', 'mcp__*']) assert.ok(deny.includes(t), t);
});
