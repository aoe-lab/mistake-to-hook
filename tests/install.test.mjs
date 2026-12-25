import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { applyInstall, applyUninstall, list, planInstall, planUninstall, setEnabled } from '../skills/mistake-to-hook/scripts/lib/install.mjs';
import { configFile, entryFor, hasEntry, pinned } from '../skills/mistake-to-hook/scripts/lib/configs.mjs';
import { fromTool, TOOLS } from '../skills/mistake-to-hook/scripts/runtime/operation.mjs';
import { runChecks } from '../skills/mistake-to-hook/scripts/runtime/engine.mjs';
import { load } from '../skills/mistake-to-hook/scripts/lib/review-state.mjs';
import { replay } from '../skills/mistake-to-hook/scripts/lib/replay.mjs';
import { inHome } from '../skills/mistake-to-hook/scripts/lib/store.mjs';
import { agreedRun, draft, makeSafe, PASS, review } from './helpers/drafts.mjs';
import { hookInput, runHook, tempDir } from './helpers/install.mjs';
import { claudeSession, noMatch } from './helpers/sessions.mjs';

const windows = process.platform === 'win32';
let h; let run; let claude; let codex;
const ready = (over) => { const d = draft(over); makeSafe(d, run); replay(d.id); review(d.id, 'effect', PASS, 'reviewer-1'); };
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
  fs.appendFileSync(list({ level: 'user' }).checks[0].script, ' '); assert.match(status(), /changed after approval/); assert.match(hit().systemMessage, /needs a new review/);
});

test('a missing entry is reported', () => { install(['claude']); write(claude, {}); assert.match(list({ level: 'user' }).problems[0], /entry is missing/); });

test('removing one of two checks keeps the entry', () => {
  ready({ id: 'second' }); install(['claude'], { ids: ['zsh-glob', 'second'] }); uninstall({ ids: ['second'] });
  assert.equal(json(claude).hooks.PreToolUse.length, 1); assert.deepEqual(json(inHome('registry.json')).checks.map((c) => c.id), ['zsh-glob']);
});

const again = (over) => { const d = draft(over); makeSafe(d, run); replay(d.id); review(d.id, 'effect'); };

test('a change of mode is a new version: clients that were not chosen are named and do not change silently', () => {
  again({ mode: 'note' }); install(['claude', 'codex']); again({ mode: 'deny' });
  const plan = planInstall({ ids: ['zsh-glob'], clients: ['claude'], level: 'user' }); assert.ok(plan.warnings.some((w) => /stops working in codex/.test(w)), plan.warnings.join());
  applyInstall(plan.plan); const result = (client) => runChecks(inHome(), { client, type: 'shell', command: 'ls nothing-here*', files: [], cwd: h, shell: 'zsh' }).mode;
  assert.deepEqual([result('claude'), result('codex')], ['deny', null]);
});

test('an update that fails half way leaves the installed checks working', { skip: windows }, () => {
  again({ id: 'second' }); const ids = ['zsh-glob', 'second']; install(['claude'], { ids }); for (const id of ids) again({ id, source: `${draft().source}\n// new` });
  const plan = planInstall({ ids, clients: ['claude'], level: 'user' }); const blocked = plan.checks[1].file; fs.mkdirSync(inHome('checks', blocked));
  assert.throws(() => applyInstall(plan.plan)); assert.deepEqual(list({ level: 'user' }).checks.map((c) => c.status), ['on', 'on']); assert.equal(load('second').state.stage, 'ready');
  fs.rmdirSync(inHome('checks', blocked)); install(['claude'], { ids }); install(['claude'], { ids }); assert.equal(fs.readdirSync(inHome('checks')).length, 2);
});

test('an installation can be repaired without the draft, and a changed script restored', () => {
  install(['claude']); const { script } = list({ level: 'user' }).checks[0]; fs.rmSync(inHome('drafts'), { recursive: true }); write(claude, {}); fs.appendFileSync(script, ' ');
  const r = install(['claude']); assert.ok(r.results[0].ok); assert.deepEqual([list({ level: 'user' }).problems, list({ level: 'user' }).checks[0].status], [[], 'on']);
  fs.appendFileSync(script, ' '); fs.rmSync(inHome('approved'), { recursive: true }); assert.throws(() => install(['claude']), /not on this computer/);
});

test('a command that the user combined with ours is never changed', () => {
  for (const [client, file] of [['claude', claude], ['codex', codex]]) {
    install([client]); const c = json(file); const hook = c.hooks.PreToolUse[0].hooks[0]; hook.command = client === 'claude' ? 'my-audit' : `my-audit; ${hook.command}`; write(file, c); const before = fs.readFileSync(file, 'utf8');
    assert.throws(() => install([client]), /edited by hand/); assert.throws(() => uninstall(), /edited by hand/); assert.equal(fs.readFileSync(file, 'utf8'), before); write(file, {}); uninstall();
  }
});

test('a script in the project that leads outside it is not read', { skip: windows }, () => {
  const p = tempDir(); const o = { level: 'project', project: p }; again({ id: 'other' }); install(['claude'], { ids: ['other'], ...o }); const { script } = list(o).checks[0];
  const secret = path.join(h, 'secret.txt'); write(secret, 'SECRETWORD'); fs.rmSync(script); fs.symlinkSync(secret, script); assert.throws(() => planInstall({ ids: ['zsh-glob'], clients: ['claude'], ...o }), /outside the project/);
});

test('a project keeps the line endings of its scripts, and leaves no folder behind', () => {
  const p = tempDir(); const o = { level: 'project', project: p }; install(['claude', 'codex'], o); assert.equal(fs.readFileSync(path.join(p, '.mistake-to-hook/.gitattributes'), 'utf8'), '* -text\n');
  uninstall(o); assert.deepEqual(fs.readdirSync(p), []);
});

test('the entries cover every tool a check can judge, and project entries run', () => {
  for (const client of ['claude', 'codex', 'antigravity']) { const { matcher } = entryFor(client, 'user', '/x'); for (const t of TOOLS[client]) { assert.match(t, new RegExp(`^(?:${matcher})$`)); assert.ok(fromTool(client, t, { command: 'x', CommandLine: 'x' }), t); } }
  const p = tempDir(); spawnSync('git', ['init', '-q', p]); const op = (command) => ({ client: 'claude', type: 'shell', command });
  again({ clients: ['claude', 'codex', 'antigravity', 'pi'], errorPattern: null, source: "function check(op) { return op.command.includes('nothing-here') ? 'found' : null; }", examples: [{ expect: 'hit', op: op('ls nothing-here*') }, { expect: 'pass', op: op('ls') }] }); install(['claude', 'codex', 'antigravity', 'pi'], { level: 'project', project: p }); const sub = path.join(p, 'sub'); fs.mkdirSync(sub);
  const run1 = (client, command, args, cwd, shell) => { const r = spawnSync(command, args, { input: JSON.stringify(hookInput(client, 'ls nothing-here*', p)), encoding: 'utf8', cwd, shell, env: { ...process.env, SHELL: '/bin/zsh', PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}` } }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout || '{}'); };
  const hook = (client) => { const d = json(configFile(client, 'project', p)); return (client === 'antigravity' ? d['mistake-to-hook'] : d.hooks).PreToolUse[0].hooks[0]; };
  const c = hook('claude'); assert.equal(run1('claude', c.command, c.args.map((a) => a.replace('${CLAUDE_PROJECT_DIR}', p)), sub).hookSpecificOutput.permissionDecision, 'deny');
  const x = hook('codex'); assert.equal(run1('codex', windows ? x.commandWindows : x.command, [], windows ? p : sub, true).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(run1('antigravity', hook('antigravity').command, [], path.join(p, '.agents'), true).decision, 'deny');
});

test('the pi file of a project loads, and a file the user wrote is left alone', async () => {
  const p = tempDir(); const o = { level: 'project', project: p }; again({ clients: ['pi'] }); install(['pi'], o); const file = configFile('pi', 'project', p);
  const { default: extension } = await import(pathToFileURL(file)); const on = []; extension({ on: (n) => on.push(n) }); assert.ok(on.includes('tool_call'));
  const mine = configFile('pi', 'user'); write(mine, '// mine'); assert.throws(() => planInstall({ ids: ['zsh-glob'], clients: ['pi'], level: 'user' }), /not created by/); assert.equal(fs.readFileSync(mine, 'utf8'), '// mine');
});

test('a client that loses its last check loses its entry in the same step', () => {
  again({ mode: 'note' }); write(codex, { hooks: { PreToolUse: [userHook(1)] } }); install(['claude', 'codex']); again({ mode: 'deny' });
  const plan = planInstall({ ids: ['zsh-glob'], clients: ['claude'], level: 'user' }); assert.ok(plan.configs.some((c) => c.client === 'codex' && c.removes)); assert.ok(applyInstall(plan.plan).results.every((r) => r.ok));
  assert.deepEqual(json(codex).hooks.PreToolUse, [userHook(1)]); assert.deepEqual(list({ level: 'user' }).problems, []);
});

test('an entry is ours whatever the Node.js program is called', () => {
  for (const node of ['/usr/bin/node-22', '/usr/bin/nodejs', 'C:\\Program Files\\nodejs\\node.exe']) for (const client of ['claude', 'codex']) {
    const file = client === 'claude' ? claude : codex; const entry = entryFor(client, 'user', inHome(), node); write(file, { hooks: { PreToolUse: [entry] } }); assert.ok(hasEntry(client, fs.readFileSync(file, 'utf8'), inHome(), file), node);
  }
});

test('numbers, a byte-order mark and the final newline of a config survive', () => {
  const before = '\uFEFF{\n  "big": 12345678901234567890,\n  "one": 1.0\n}\n'; write(claude, before); install(['claude']);
  const text = fs.readFileSync(claude, 'utf8'); assert.match(text, /^\uFEFF\{\n {2}"big": 12345678901234567890,\n {2}"one": 1\.0,/); assert.deepEqual(list({ level: 'user' }).problems, []);
  uninstall(); assert.equal(fs.readFileSync(claude, 'utf8'), before);
});

test('a Node.js path that holds a version is recognised', () => {
  for (const p of ['/u/.nvm/versions/node/v22.1.0/bin/node', '/u/mise/installs/node/24.1/bin/node', 'C:\\nvm\\v22.1.0\\node.exe']) assert.ok(pinned(p), p);
  for (const p of ['/opt/homebrew/bin/node', '/usr/bin/node', 'C:\\Program Files\\nodejs\\node.exe']) assert.ok(!pinned(p), p);
});

test('settings that were there before, and entries without a record of their installation, keep everything around them', () => {
  const agy = configFile('antigravity', 'user'); const before = { 'mistake-to-hook': { enabled: false, PreToolUse: [] } }; write(agy, before);
  again({ clients: ['claude', 'antigravity'] }); install(['antigravity']); assert.equal(json(agy)['mistake-to-hook'].PreToolUse.length, 1); uninstall(); assert.deepEqual(json(agy), before);
  again({ clients: ['claude'] }); install(['claude']); fs.rmSync(inHome('installed.json')); uninstall(); assert.deepEqual(json(claude), { hooks: { PreToolUse: [] } });
});

test('a Windows command the user extended is not ours to change', () => {
  const p = tempDir(); const o = { level: 'project', project: p }; install(['codex'], o); const file = configFile('codex', 'project', p); const d = json(file);
  d.hooks.PreToolUse[0].hooks[0].commandWindows += ' & audit.exe'; write(file, d); assert.throws(() => uninstall(o), /edited by hand/); assert.match(fs.readFileSync(file, 'utf8'), /audit\.exe/);
  for (const script of ['/audit/runtime/hook.mjs', '/audit/.mistake-to-hook/runtime/hook.mjs']) {
    write(file, { hooks: { PreToolUse: [{ matcher: 'x', hooks: [{ type: 'command', commandWindows: 'node .mistake-to-hook/runtime/hook.mjs codex', command: `node "${script}" codex` }] }] } });
    assert.throws(() => uninstall(o), /edited by hand/, script);
  }
  write(claude, { hooks: { PreToolUse: [{ matcher: 'x', hooks: [{ type: 'command', command: 'node', args: ['/audit/.mistake-to-hook/runtime/hook.mjs', 'claude'] }] }] } }); assert.throws(() => install(['claude']), /another folder/);
});

test('listing a project reads nothing outside it', { skip: windows }, () => {
  const p = tempDir(); const o = { level: 'project', project: p }; install(['claude'], o); const registry = path.join(p, '.mistake-to-hook/registry.json'); const away = path.join(h, 'away.json');
  write(away, 'reading this would be a parse error'); fs.rmSync(registry); fs.symlinkSync(away, registry); assert.throws(() => list(o), /outside the project/);
});
