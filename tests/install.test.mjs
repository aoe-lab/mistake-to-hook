import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { applyInstall, applyUninstall, list, planInstall, planUninstall, setEnabled } from '../skills/mistake-to-hook/scripts/lib/install.mjs';
import { load, recordVerdict } from '../skills/mistake-to-hook/scripts/lib/review-state.mjs';
import { replay } from '../skills/mistake-to-hook/scripts/lib/replay.mjs';
import { inHome } from '../skills/mistake-to-hook/scripts/lib/store.mjs';
import { agreedRun, draft, makeSafe, PASS } from './helpers/drafts.mjs';
import { hookInput, runHook, tempDir } from './helpers/install.mjs';
import { claudeSession, noMatch } from './helpers/sessions.mjs';

const windows = process.platform === 'win32';
let h; let run; let claude; let codex;
const ready = (over) => { const d = draft(over); makeSafe(d, run); replay(d.id); recordVerdict(d.id, 'effect', PASS, 'reviewer-1'); };
const write = (f, v, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 4), { mode }); };
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const install = (clients, o = {}) => applyInstall(planInstall({ ids: ['zsh-glob'], clients, level: 'user', ...o }).plan);
const uninstall = (o = {}) => applyUninstall(planUninstall({ level: 'user', ...o }).plan);
const userHook = (n) => ({ matcher: 'Bash', hooks: [{ type: 'command', command: `echo ${n}` }] });

beforeEach(async () => {
  h = tempDir(); process.env.HOME = h; process.env.USERPROFILE = h;
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k];
  assert.equal(os.homedir(), h); // guards the real configuration
  claudeSession(h, 's1', '/p', ['x', noMatch('a*')]); run = await agreedRun(h); process.env.HOME = h;
  claude = path.join(h, '.claude/settings.json'); codex = path.join(h, '.codex/hooks.json');
  ready();
});

test('AE7: install then uninstall leaves the user entries as they were', () => {
  const before = { model: 'x', hooks: { PreToolUse: [userHook(1), userHook(2)], Stop: [userHook(3)] } }; write(claude, before);
  install(['claude']);
  const list3 = json(claude).hooks.PreToolUse; assert.deepEqual(list3.slice(0, 2), before.hooks.PreToolUse); assert.equal(list3.length, 3);
  const r = uninstall(); assert.deepEqual(json(claude), before); assert.equal(fs.readFileSync(claude, 'utf8'), JSON.stringify(before, null, 4));
  assert.ok(fs.existsSync(r.results[0].backup)); assert.ok(!fs.existsSync(inHome('runtime'))); assert.ok(!fs.existsSync(inHome('registry.json')));
});

test('empty lists the user already had stay', () => {
  const before = { hooks: { PreToolUse: [] } }; write(claude, before); install(['claude']); uninstall(); assert.deepEqual(json(claude), before);
});

test('the installed entry really runs and blocks', { skip: windows }, () => {
  install(['claude']); const { command, args } = json(claude).hooks.PreToolUse[0].hooks[0];
  const env = { ...process.env, SHELL: '/bin/zsh' }; const input = JSON.stringify(hookInput('claude', 'ls nothing-here*', h));
  const decide = (r) => JSON.parse(r.stdout).hookSpecificOutput.permissionDecision;
  assert.equal(decide(spawnSync(command, args, { input, encoding: 'utf8', env })), 'deny');
  install(['codex']); const line = json(codex).hooks.PreToolUse[0].hooks[0].command;
  assert.equal(decide(spawnSync('/bin/sh', ['-c', line], { input, encoding: 'utf8', env })), 'deny');
});

test('missing files are created and removed again, for every client', () => {
  ready({ clients: ['claude', 'codex', 'antigravity', 'pi'] }); const r = install(['claude', 'codex', 'antigravity', 'pi']);
  assert.ok(r.results.every((x) => x.ok)); assert.deepEqual(list({ level: 'user' }).problems, []);
  assert.equal(list({ level: 'user' }).checks[0].status, 'on'); uninstall();
  for (const x of r.results) assert.ok(!fs.existsSync(x.file), x.file);
});

test('AE12: a project config that leads outside the project stops everything', { skip: windows }, () => {
  const p = tempDir(); const real = path.join(h, 'real.json'); write(real, { a: 1 }); fs.mkdirSync(path.join(p, '.claude')); fs.symlinkSync(real, path.join(p, '.claude/settings.json'));
  assert.throws(() => planInstall({ ids: ['zsh-glob'], clients: ['claude'], level: 'project', project: p }), /outside the project/);
  assert.deepEqual(json(real), { a: 1 }); assert.ok(!fs.existsSync(path.join(p, '.mistake-to-hook')));
  fs.symlinkSync(h, path.join(p, '.mistake-to-hook')); assert.throws(() => planInstall({ ids: ['zsh-glob'], clients: ['codex'], level: 'project', project: p }), /outside the project/);
});

test('a project installation holds no path of this computer and can be removed', () => {
  const p = tempDir(); const plan = planInstall({ ids: ['zsh-glob'], clients: ['claude', 'codex'], level: 'project', project: p });
  assert.ok(plan.warnings.some((w) => /runs its code/.test(w))); applyInstall(plan.plan);
  for (const f of ['.claude/settings.json', '.codex/hooks.json', '.mistake-to-hook/registry.json']) { const t = fs.readFileSync(path.join(p, f), 'utf8'); assert.ok(!t.includes(h) && !t.includes(p), f); }
  uninstall({ level: 'project', project: p }); assert.ok(!fs.existsSync(path.join(p, '.mistake-to-hook')));
});

test('a linked user config keeps its link', { skip: windows }, () => {
  const real = path.join(h, 'dotfiles/settings.json'); write(real, { a: 1 }); fs.symlinkSync(real, claude); install(['claude']);
  assert.ok(fs.lstatSync(claude).isSymbolicLink()); assert.equal(json(real).hooks.PreToolUse.length, 1);
});

test('invalid JSON stops the installation and the file is untouched', () => {
  write(claude, '{ // comment\n}'); assert.throws(() => install(['claude']), /not valid JSON/); assert.equal(fs.readFileSync(claude, 'utf8'), '{ // comment\n}');
});

test('installing twice adds one entry and one record', () => {
  install(['claude']); install(['claude']); assert.equal(json(claude).hooks.PreToolUse.length, 1); assert.equal(json(inHome('registry.json')).checks.length, 1);
});

test('one client fails, the others are installed', { skip: windows || process.getuid?.() === 0 }, () => {
  ready({ clients: ['claude', 'codex', 'pi'] }); write(codex, { hooks: {} }); const plan = planInstall({ ids: ['zsh-glob'], clients: ['claude', 'codex', 'pi'], level: 'user' });
  fs.chmodSync(path.dirname(codex), 0o500);
  try { assert.deepEqual(applyInstall(plan.plan).results.map((x) => x.ok), [true, false, true]); } finally { fs.chmodSync(path.dirname(codex), 0o700); }
  assert.deepEqual(json(codex), { hooks: {} }); assert.deepEqual(json(inHome('registry.json')).checks[0].clients, ['claude', 'pi']);
});

test('a hook added later is kept, and Codex users are told to trust it again', () => {
  install(['codex']); const c = json(codex); c.hooks.PreToolUse.push(userHook(9)); write(codex, c);
  const plan = planUninstall({ level: 'user' }); assert.match(plan.warnings[0], /trust them again/); applyUninstall(plan.plan); assert.deepEqual(json(codex).hooks.PreToolUse, [userHook(9)]);
});

test('file modes are kept and backups are private', { skip: windows }, () => {
  write(claude, { a: 1 }, 0o600); const mode = (f) => fs.statSync(f).mode & 0o777; const r = install(['claude']); assert.equal(mode(claude), 0o600); assert.equal(mode(r.results[0].backup), 0o600);
  uninstall(); assert.equal(mode(claude), 0o600);
});

test('a config changed after the plan was shown is left alone', () => {
  write(claude, { a: 1 }); const { plan } = planInstall({ ids: ['zsh-glob'], clients: ['claude'], level: 'user' }); write(claude, { a: 2 });
  assert.throws(() => applyInstall(plan), /changed after you saw the plan/); assert.deepEqual(json(claude), { a: 2 });
});

test('unreviewed or changed checks cannot be installed', () => {
  makeSafe(draft({ id: 'half' }), run); assert.throws(() => planInstall({ ids: ['half'], clients: ['claude'], level: 'user' }), /"safe"/);
  const { plan } = planInstall({ ids: ['zsh-glob'], clients: ['claude'], level: 'user' }); fs.appendFileSync(inHome('drafts/zsh-glob/check.js'), ' ');
  assert.throws(() => applyInstall(plan), /"draft"/); assert.ok(!fs.existsSync(claude)); assert.equal(load('zsh-glob').state.stage, 'draft');
});

test('disable stops a check, enable restores it, and an edited script is reported', () => {
  install(['claude']); const status = () => list({ level: 'user' }).checks[0].status; const hit = () => runHook(inHome(), 'claude', hookInput('claude', 'ls nothing-here*', h)).json;
  setEnabled({ id: 'zsh-glob', enabled: false, level: 'user' }); assert.equal(status(), 'off'); assert.equal(hit(), null);
  setEnabled({ id: 'zsh-glob', enabled: true, level: 'user' }); assert.equal(status(), 'on');
  fs.appendFileSync(inHome('checks/zsh-glob.js'), ' '); assert.match(status(), /changed after approval/); assert.match(hit().systemMessage, /needs a new review/);
});

test('a missing entry is reported', () => { install(['claude']); write(claude, {}); assert.match(list({ level: 'user' }).problems[0], /entry is missing/); });

test('removing one of two checks keeps the entry', () => {
  ready({ id: 'second' }); install(['claude'], { ids: ['zsh-glob', 'second'] }); uninstall({ ids: ['second'] });
  assert.equal(json(claude).hooks.PreToolUse.length, 1); assert.deepEqual(json(inHome('registry.json')).checks.map((c) => c.id), ['zsh-glob']);
});
