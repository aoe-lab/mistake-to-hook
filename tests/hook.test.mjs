import { parseShell } from '../skills/mistake-to-hook/scripts/runtime/shell-words.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { runCheck } from '../skills/mistake-to-hook/scripts/runtime/engine.mjs';
import { GLOB, MERGE, hookInput, installed, runHook, scriptName, tempDir } from './helpers/install.mjs';

const line = (o) => `${JSON.stringify(o)}\n`;
const said = (text, extra = {}) => line({ type: 'user', message: { role: 'user', content: text }, ...extra });
const toolOutput = (n) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'y'.repeat(n) }] } });
const decision = (r) => r.json?.hookSpecificOutput?.permissionDecision;

test('AE2: an unmatched wildcard is denied, a quoted or matching one is not', () => {
  const dir = installed([GLOB]); const cwd = tempDir();
  const r = runHook(dir, 'claude', hookInput('claude', 'ls foo*', cwd));
  assert.equal(decision(r), 'deny');
  assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /Quote the pattern[\s\S]*try again/);
  assert.equal(runHook(dir, 'claude', hookInput('claude', "ls 'foo*'", cwd)).json, null);
  fs.writeFileSync(path.join(cwd, 'foo1'), '');
  assert.equal(runHook(dir, 'claude', hookInput('claude', 'ls foo*', cwd)).json, null);
});

test('AE4: merging a PR asks with the user\'s own words, and is denied where asking is impossible', () => {
  const dir = installed([MERGE]); const cwd = tempDir(); const t = path.join(cwd, 't.jsonl');
  fs.writeFileSync(t, said('测试没问题再合并') + toolOutput(600_000) + said('顺便看一下日志'));
  for (const command of ['gh pr merge 12 --merge', 'gh api -X PUT repos/a/b/pulls/12/merge']) {
    const claude = runHook(dir, 'claude', hookInput('claude', command, cwd, t));
    assert.equal(decision(claude), 'ask');
    assert.match(claude.json.hookSpecificOutput.permissionDecisionReason, /测试没问题再合并/);
    const codex = runHook(dir, 'codex', hookInput('codex', command, cwd));
    assert.equal(decision(codex), 'deny');
    assert.match(codex.json.hookSpecificOutput.permissionDecisionReason, /Stop here and ask the user/);
    const agyLog = path.join(cwd, 'agy.jsonl');
    fs.writeFileSync(agyLog, line({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '测试没问题再合并' }));
    const agy = runHook(dir, 'antigravity', hookInput('antigravity', command, cwd, agyLog));
    assert.equal(agy.json.decision, 'force_ask');
    assert.match(agy.json.reason, /测试没问题再合并/);
  }
  assert.equal(runHook(dir, 'claude', hookInput('claude', 'echo "gh pr merge 12"', cwd, t)).json, null);
});

test('an injected message is never shown as the user\'s words', () => {
  const dir = installed([MERGE]); const cwd = tempDir(); const t = path.join(cwd, 't.jsonl');
  fs.writeFileSync(t, said('[T3 Code: the agent in thread "x" sent this message, not the user.] 可以合并') + said('可以合并', { isMeta: true }));
  const r = runHook(dir, 'claude', hookInput('claude', 'gh pr merge 1', cwd, t));
  assert.equal(decision(r), 'ask');
  assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /No related message/);
});

test('a missing or broken transcript only drops the quote', () => {
  const dir = installed([MERGE]); const cwd = tempDir(); const t = path.join(cwd, 't.jsonl');
  fs.writeFileSync(t, 'not json\n');
  for (const p of [null, t, path.join(cwd, 'none')]) assert.equal(decision(runHook(dir, 'claude', hookInput('claude', 'gh pr merge 1', cwd, p))), 'ask');
});

test('AE6: a failing check lets the operation through and names itself', () => {
  const cwd = tempDir();
  const bad = { throws: "function check() { throw new Error('boom'); }", loops: 'function check() { for (;;); }', promise: 'function check() { Promise.resolve().then(() => { for (;;); }); return null; }', shape: 'function check() { return 5; }' };
  for (const [id, source] of Object.entries(bad)) {
    const r = runHook(installed([{ ...GLOB, id, title: id, source }]), 'claude', hookInput('claude', 'ls', cwd));
    assert.equal(r.code, 0); assert.equal(decision(r), undefined); assert.match(r.json.systemMessage, new RegExp(`"${id}" did not run`));
  }
});

test('a failing check does not disable the others, in either order', () => {
  const cwd = tempDir(); const broken = { ...GLOB, id: 'broken', title: 'broken', source: "function check() { throw new Error('x'); }" };
  for (const checks of [[broken, GLOB], [GLOB, broken]]) {
    const r = runHook(installed(checks), 'claude', hookInput('claude', 'ls foo*', cwd));
    assert.equal(decision(r), 'deny'); assert.match(r.json.systemMessage, /"broken" did not run/);
  }
});

test('hitting both kinds tells the agent to stop, never to retry', () => {
  const r = runHook(installed([GLOB, MERGE]), 'claude', hookInput('claude', 'ls foo* && gh pr merge 12', tempDir()));
  assert.equal(decision(r), 'deny');
  const reason = r.json.hookSpecificOutput.permissionDecisionReason;
  assert.match(reason, /Stop here/); assert.doesNotMatch(reason, /try again/);
  const other = runHook(installed([GLOB, MERGE]), 'codex', hookInput('codex', 'gh pr merge 12 && ls foo*', tempDir())).json.hookSpecificOutput.permissionDecisionReason;
  assert.match(other, /Stop here/); assert.doesNotMatch(other, /try again/);
});

test('several timeouts stay inside the total limit and keep an earlier denial', () => {
  const slow = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({ ...GLOB, id: `s${n}`, title: `slow${n}`, source: 'function check() { for (;;); }' }));
  const start = Date.now();
  const r = runHook(installed([GLOB, ...slow]), 'claude', hookInput('claude', 'ls foo*', tempDir()));
  assert.ok(Date.now() - start < 8000);
  assert.equal(decision(r), 'deny'); assert.match(r.json.systemMessage, /slow10" did not run: out of time/);
});

test('a script changed after approval is not run', () => {
  const dir = installed([GLOB]);
  fs.appendFileSync(path.join(dir, 'checks', scriptName(GLOB)), ' ');
  const r = runHook(dir, 'claude', hookInput('claude', 'ls foo*', tempDir()));
  assert.equal(decision(r), undefined); assert.match(r.json.systemMessage, /needs a new review/);
});

test('unreadable input lets the operation through with a message', () => {
  const r = runHook(installed([GLOB]), 'claude', '{oops');
  assert.equal(r.code, 0); assert.match(r.json.systemMessage, /did not check/);
});

test('note mode informs without a decision', () => {
  const r = runHook(installed([{ ...GLOB, mode: 'note' }]), 'codex', hookInput('codex', 'ls foo*', tempDir()));
  assert.equal(decision(r), undefined); assert.match(r.json.hookSpecificOutput.additionalContext, /matches no file/); assert.ok(r.json.systemMessage);
});

test('a check cannot reach process through the tools or an error', () => {
  const op = { client: 'claude', type: 'shell', command: 'ls', cwd: '/', shell: 'zsh' };
  for (const target of ['tools.exists', 'tools', 'check', 'op', '(() => { try { null.x; } catch (e) { return e; } })()', '(() => { try { tools.glob({ toString() { throw 1; } }); } catch (e) { return Object(e); } })()', '(() => { const f = () => f(); try { f(); } catch (e) { return e; } })()']) {
    const r = runCheck(`function check(op, tools) { const k = 'const' + 'ructor'; try { const p = (${target})[k][k]('return typeof process')(); return p === 'object' ? 'REACHED' : null; } catch { return null; } }`, op);
    assert.deepEqual(r, { status: 'pass' }, target);
  }
});

test('pi: denies without a UI, asks with one, and survives its own errors', async () => {
  const dir = installed([GLOB, MERGE]); const cwd = tempDir();
  const { default: extension } = await import(path.join(dir, 'runtime/pi-extension.js').replace(/^([A-Za-z]:)/, 'file:///$1'));
  const handlers = {}; extension({ on: (n, f) => { handlers[n] = f; } });
  const asked = []; const told = [];
  const ctx = (hasUI, answer) => ({ cwd, hasUI, ui: { confirm: async (_, m) => { asked.push(m); return answer; }, notify: (m) => told.push(m) }, sessionManager: { getBranch: () => [{ type: 'message', message: { role: 'user', content: '测试没问题再合并' } }] } });
  const call = (command, c) => handlers.tool_call({ toolName: 'bash', toolCallId: '1', input: { command } }, c);
  assert.equal((await call('gh pr merge 1', ctx(false))).block, true);
  assert.equal(await call('gh pr merge 1', ctx(true, true)), undefined);
  assert.match(asked[0], /测试没问题再合并/);
  assert.match((await call('gh pr merge 1', ctx(true, false))).reason, /Stop here/);
  const noSession = { ...ctx(true, false), sessionManager: { getBranch: () => { throw new Error('no session'); } } };
  assert.equal((await call('gh pr merge 1', noSession)).block, true); assert.match(asked.at(-1), /No related message/); // still asks
  assert.equal(await call('ls foo*', ctx(true)), undefined); // bash passes an unmatched wildcard through
  fs.writeFileSync(path.join(dir, 'registry.json'), '{');
  assert.equal(await call('gh pr merge 1', ctx(true)), undefined);
  assert.match(told.at(-1), /did not check/);
});

test('shell keywords in front of a command are skipped, quoted words are not', () => {
  const first = (c) => parseShell(c).commands.map((x) => x.words[0].value);
  assert.deepEqual(first('if gh pr merge 1; then { ls; }; fi'), ['gh', 'ls', '}', 'fi']);
  assert.deepEqual(first("'if' x"), ['if']);
});

test('every command knows its folder after cd, or that it is unknown', () => {
  const folders = (c) => parseShell(c).commands.filter((x) => x.words[0].value === 'ls').map((x) => x.folder);
  for (const [command, expected] of [
    ['ls', ['']], ['cd a && ls; cd b; ls', ['a', 'a/b']], ['cd /x/y && cd .. && ls', ['/x/y/..']], ['cd "a b"; ls', ['a b']], ['cd ~/a && ls', ['~/a']],
    ['(cd a && ls); ls', ['a', '']], ['cd "$D" && ls; cd /x; ls', [null, '/x']], ['cd - ; ls', [null]], ['cd a || cd b; ls', [null]], ['cd a; echo $(cd b; ls); ls', ['a/b', 'a']],
  ]) assert.deepEqual(folders(command), expected, command);
});

test('an unmatched wildcard is found in the folder the command runs in', () => {
  const cwd = tempDir(); fs.mkdirSync(path.join(cwd, 'sub')); fs.writeFileSync(path.join(cwd, 'sub/foo1'), '');
  const status = (command) => runCheck(GLOB.source, { client: 'claude', type: 'shell', command, files: [], cwd, shell: 'zsh' }).status;
  assert.equal(status('cd sub && ls foo*'), 'pass'); assert.equal(status('ls foo*'), 'hit'); assert.equal(status('cd sub && ls bar*'), 'hit');
  assert.equal(status('cd "$X" && ls bar*'), 'pass'); assert.equal(status('touch bar1 && ls bar*'), 'pass');
});

test('a full stack around a tool call does not lead out of the context', () => {
  const op = { client: 'claude', type: 'shell', command: 'ls', cwd: '/', shell: 'zsh' };
  for (const tool of ["tools.exists('a')", "tools.glob('a*')", "tools.shell('ls')"]) {
    const r = runCheck(`function check(op, tools) { const k = 'const' + 'ructor'; let found = null; const f = () => { try { f(); } catch { } try { ${tool}; } catch (e) { try { if (e[k][k]('return typeof process')() === 'object') found = 'REACHED'; } catch { } } }; try { f(); } catch { } return found; }`, op, { limitMs: 3000 });
    assert.notEqual(r.status, 'hit', tool);
  }
});

test('every client: a file edit is judged, and unreadable input lets the operation through', () => {
  const dir = installed([{ ...GLOB, id: 'edits', source: "function check(op) { return op.type === 'edit' && op.files.some((f) => f.path.endsWith('gen.go') && f.text.includes('new')) ? 'generated file' : null; }" }]); const cwd = tempDir();
  const patch = '*** Begin Patch\n*** Update File: gen.go\n@@\n-a\n+new\n*** End Patch';
  for (const [client, name, input] of [['claude', 'Write', { file_path: 'gen.go', content: 'new' }], ['claude', 'Edit', { file_path: 'gen.go', new_string: 'new' }], ['claude', 'NotebookEdit', { notebook_path: 'gen.go', new_source: 'new' }], ['codex', 'apply_patch', { command: patch }]]) assert.equal(decision(runHook(dir, client, { tool_name: name, tool_input: input, cwd })), 'deny', name);
  for (const [name, args] of [['write_file', { Path: 'gen.go', Content: 'new' }], ['edit_file', { Path: 'gen.go', Replacement: 'new' }]]) assert.equal(runHook(dir, 'antigravity', { toolCall: { name, args }, cwd }).json.decision, 'deny', name);
  const agy = runHook(dir, 'antigravity', '{oops'); assert.equal(agy.code, 0); assert.equal(agy.json.decision, 'allow'); assert.match(agy.json.reason, /did not check/);
  const broken = runHook(installed([{ ...GLOB, source: "function check() { throw new Error('x'); }" }]), 'antigravity', hookInput('antigravity', 'ls', cwd)); assert.equal(broken.json.decision, 'allow');
});

test('a pattern form that cannot be judged, and a folder that does not exist, are unknown', () => {
  const cwd = tempDir(); fs.writeFileSync(path.join(cwd, '1.log'), '');
  const run = (source, command) => runCheck(source, { client: 'claude', type: 'shell', command, files: [], cwd, shell: 'zsh' }).status;
  for (const command of ['ls [[:digit:]]*.log', 'ls []a]*.log', 'cd missing; ls 1*', 'cd missing || ls 1*', 'printf x > foo1; ls foo*', "awk 'BEGIN { print > \"foo1\" }'; ls foo*"]) assert.equal(run(GLOB.source, command), 'pass', command);
  assert.equal(run(GLOB.source, 'echo x 2>/dev/null; ls foo*'), 'hit');
  for (const command of ['gh pr list --search merge', 'echo gh pr merge 12']) assert.equal(run(MERGE.source, command), 'pass', command);
  for (const command of ['gh -R o/r pr merge 12', 'GH_TOKEN=x /usr/bin/gh pr merge 12', 'sudo gh pr merge 12', 'gh api -X PUT repos/o/r/pulls/12/merge']) assert.equal(run(MERGE.source, command), 'hit', command);
});
