import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseCodeMode } from '../skills/mistake-to-hook/scripts/lib/readers/codex.mjs';
import { readAll } from '../skills/mistake-to-hook/scripts/lib/readers/index.mjs';
import { redact } from '../skills/mistake-to-hook/scripts/runtime/redact.mjs';
import { agySession, claudeSession, codexSession, home, noMatch, piSession, rawFile } from './helpers/sessions.mjs';

process.env.SHELL = '/bin/zsh';
const read = async (h) => Object.fromEntries((await readAll({ home: h, env: {} })).map((r) => [r.client, r]));

test('AE1: a copied session is counted once', async () => {
  const h = home();
  claudeSession(h, 's1', '/p/a', [noMatch('a*'), noMatch('b*')]);
  const f = claudeSession(h, 's2', '/p/a', [noMatch('c*')]);
  fs.copyFileSync(f, f.replace('s2', 's3'));
  const { claude } = await read(h);
  assert.equal(claude.ops.length, 3);
  assert.equal(new Set(claude.ops.map((o) => o.session)).size, 2);
  assert.ok(claude.ops.every((o) => o.ok === false));
});

test('AE8: an unreadable client is reported and the others still work', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const h = home();
  claudeSession(h, 's1', '/p', ['hello']);
  const f = agySession(h, 'c1', [{ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'hi' }]);
  const brain = path.resolve(f, '../../../..');
  fs.chmodSync(brain, 0);
  try {
    const r = await read(h);
    assert.equal(r.antigravity.status, 'unreadable'); assert.match(r.antigravity.reason, /EACCES|permission/i);
    assert.equal(r.claude.status, 'ok'); assert.equal(r.codex.status, 'no data');
  } finally { fs.chmodSync(brain, 0o755); }
});

test('codex: reads literal commands, their folder and exit code, and counts what it cannot read', async () => {
  const h = home();
  codexSession(h, 'x', '/p', [
    { type: 'custom_tool_call', name: 'exec', call_id: '1', input: 'text((await tools.exec_command({cmd:"ls \\"a b\\"", workdir: "sub"})).output)' },
    { type: 'custom_tool_call_output', call_id: '1', output: [{ type: 'text', text: '{"exit_code":2,"output":"boom"}' }] },
    { type: 'custom_tool_call', name: 'exec', call_id: '2', input: 'const c = "rm"; await tools.exec_command({cmd: c + " x"}); await tools.exec_command({cmd: `ls ${c}`}); await tools.exec_command({cmd: "ls " + c})' },
    { type: 'custom_tool_call', name: 'exec', call_id: '3', input: 'await tools.apply_patch("*** Begin Patch\\n*** Update File: gen.go\\n@@\\n-a\\n+b\\n*** End Patch")' },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'do not do that' }] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] },
  ]);
  const { codex } = await read(h);
  assert.deepEqual(codex.ops.map((o) => [o.type, o.command, o.ok]), [['shell', 'ls "a b"', false], ['edit', '', null]]);
  assert.equal(codex.ops[0].cwd, path.resolve('/p', 'sub'));
  assert.deepEqual(codex.ops[1].files, [{ path: 'gen.go', text: 'b\n' }]);
  assert.equal(codex.stats.unparsed, 3);
  assert.deepEqual(codex.messages.map((m) => m.text), ['do not do that']);
  assert.equal(parseCodeMode('tools.exec_command({"cmd":"pwd"})').calls[0].command, 'pwd');
});

test('claude and pi edits and commands become the same kind of record', async () => {
  const h = home();
  claudeSession(h, 's1', '/p', [{ edit: '/p/gen.go', text: 'new' }]);
  piSession(h, 'p1', '/q', [
    { role: 'user', content: 'go' },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'a', name: 'edit', arguments: { path: 'gen.go', edits: [{ oldText: 'a', newText: 'new' }] } }, { type: 'toolCall', id: 'b', name: 'bash', arguments: { command: 'false' } }] },
    { role: 'toolResult', toolCallId: 'b', toolName: 'bash', isError: true, content: [{ type: 'text', text: 'failed' }] },
  ]);
  const { claude, pi } = await read(h);
  assert.deepEqual(claude.ops[0].files, [{ path: '/p/gen.go', text: 'new' }]);
  assert.equal(pi.ops[0].files[0].path, 'gen.go');
  assert.deepEqual(pi.ops.map((o) => [o.type, o.ok, o.shell]), [['edit', null, 'bash'], ['shell', false, 'bash']]);
});

test('a half-written line is skipped and counted; an unknown format is reported', async () => {
  const h = home();
  fs.appendFileSync(claudeSession(h, 's1', '/p', ['one', { cmd: 'ls' }]), '{"type":"user","message":{"ro');
  rawFile(path.join(h, '.pi/agent/sessions/x/p.jsonl'), [{ kind: 'new' }, { kind: 'newer' }]);
  const { claude, pi } = await read(h);
  assert.equal(claude.ops.length, 1); assert.equal(claude.messages.length, 1); assert.deepEqual([claude.stats.cutLines, claude.stats.badLines, claude.status], [1, 0, 'ok']);
  assert.equal(pi.status, 'unknown format');
});

test('windows line endings are read', async () => {
  const h = home(); const f = claudeSession(h, 's1', 'C:\\work', [{ cmd: 'dir' }, 'ok then']);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replaceAll('\n', '\r\n'));
  const { claude } = await read(h);
  assert.equal(claude.ops[0].project, 'C:\\work'); assert.equal(claude.messages.length, 1); assert.equal(claude.stats.badLines, 0);
});

test('a session belongs to the folder it started in, and keeps the folder of each operation', async () => {
  const h = home(); const f = claudeSession(h, 's1', '/p', ['a', { cmd: 'ls' }]);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').split('\n').map((l, i) => (i ? l.replace('"/p"', '"/p/sub"') : l)).join('\n'));
  const { claude } = await read(h); assert.deepEqual([claude.ops[0].project, claude.ops[0].cwd], ['/p', '/p/sub']);
});

test('two reads give the same result', async () => {
  const h = home(); claudeSession(h, 's1', '/p', ['a', noMatch('x*')]); claudeSession(h, 's2', '/p', ['b']);
  assert.equal(JSON.stringify(await read(h)), JSON.stringify(await read(h)));
});

test('secrets are masked in everything a session is turned into', async () => {
  const h = home(); const s = 'API_TOKEN=s3cr3tvalue';
  claudeSession(h, 's1', '/p', [`use ${s}`, { cmd: `${s} make`, out: `ran ${s}` }, { edit: '/p/a', text: s }]);
  assert.doesNotMatch(JSON.stringify(await read(h)), /s3cr3tvalue/);
});

test('codex: a folder belongs only to its own call', () => {
  const { calls } = parseCodeMode('tools.exec_command({cmd:"pwd"}); tools.exec_command({cmd:"echo workdir: \'x\'"}); tools.exec_command({"cmd":"ls", workdir:"sub"})');
  assert.deepEqual(calls.map((c) => c.workdir), [undefined, undefined, 'sub']);
});

test('secrets are masked and the rest stays', () => {
  const cases = [['curl -H "Authorization: Bearer abcdef1234567890" https://x.dev/a', 'abcdef1234567890', 'https://x.dev/a'], ['git clone https://me:hunter2@git.dev/r.git', 'hunter2', 'git.dev/r.git'], ['API_TOKEN=s3cr3tvalue make run', 's3cr3tvalue', 'make run'], ['-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----\ndone', 'MIIabc', 'done'], ['{"password": "p@ss w0rd", "a": 1}', 'p@ss w0rd', '"a": 1'], ['mysql --password=topsecret db', 'topsecret', 'db'], ['use ghp_abcdefghijklmnopqrstuvwxyz0123', 'ghp_abc', 'use']];
  for (const [text, secret, rest] of cases) { const r = redact(text); assert.ok(!r.includes(secret), r); assert.ok(r.includes(rest), r); }
  assert.equal(redact('ls -la token.txt'), 'ls -la token.txt');
});

test('antigravity: results belong to their step, and the project is known from the commands', async () => {
  const h = home(); const call = (name, args) => ({ name, args });
  agySession(h, 'c1', [
    { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'go' },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', tool_calls: [call('view_file', {}), call('run_command', { CommandLine: 'false', Cwd: '/p' })] },
    { type: 'GENERIC', source: 'MODEL', content: 'file' }, { type: 'GENERIC', source: 'MODEL', content: 'boom', exit_code: 1 },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', tool_calls: [call('run_command', { CommandLine: 'sleep 9', Cwd: '/p' })] }, { type: 'GENERIC', source: 'MODEL', status: 'RUNNING', content: '' },
    { type: 'PLANNER_RESPONSE', source: 'MODEL', tool_calls: [call('edit_file', { Path: 'a.go', Target: 'x', Replacement: 'y' })] }, { type: 'CODE_ACTION', source: 'MODEL', content: 'done' },
  ]);
  const { antigravity } = await read(h);
  assert.deepEqual(antigravity.ops.map((o) => [o.command, o.ok, o.output, o.project]), [['false', false, 'boom', '/p'], ['sleep 9', null, '', '/p'], ['', true, 'done', '/p']]);
  assert.equal(antigravity.messages[0].project, '/p'); assert.equal(antigravity.status, 'ok');
});

test('a client whose results or projects cannot be read is not reported as fine', async () => {
  const h = home(); const step = (n) => [{ type: 'PLANNER_RESPONSE', source: 'MODEL', tool_calls: [{ name: 'run_command', args: { CommandLine: `c${n}` } }] }, { type: 'NEW_KIND', source: 'OTHER' }];
  agySession(h, 'c1', [1, 2, 3].flatMap(step)); const { antigravity } = await read(h);
  assert.equal(antigravity.status, 'partly unreadable'); assert.match(antigravity.reason, /3 of 3 operation\(s\) have no readable result.*project of 1 session/);
});

test('codex: older function calls are read with their version', async () => {
  const h = home(); codexSession(h, 'x', '/p', [
    { type: 'function_call', name: 'shell', call_id: '1', arguments: JSON.stringify({ command: ['bash', '-lc', 'make'], workdir: '/w' }) }, { type: 'function_call_output', call_id: '1', output: '{"exit_code":2}' }, { type: 'function_call', name: 'exec_command', call_id: '2', arguments: '{oops' }], '0.9.1');
  const { codex } = await read(h); assert.deepEqual(codex.ops.map((o) => [o.command, o.cwd, o.ok, o.version]), [['make', path.resolve('/p', '/w'), false, '0.9.1']]); assert.equal(codex.stats.unparsed, 1);
});

test('codex: only calls in real code count, and a folder that cannot be read counts as unparsed', () => {
  const read = (src) => { const { calls, unparsed } = parseCodeMode(src); return [calls.map((c) => c.command), unparsed]; };
  assert.deepEqual(read('// tools.exec_command({cmd:"a"})\n/* tools.exec_command({cmd:"b"}) */ const s = \'tools.exec_command({cmd:"c"})\'; const r = /["\']/g;\nawait tools.exec_command({cmd:"pwd"})'), [['pwd'], 0]);
  assert.deepEqual(read('text(`${(await tools.exec_command({cmd:"pwd"})).output} it\'s`); tools.exec_command({cmd:"ls"})'), [['pwd', 'ls'], 0]);
  assert.deepEqual(read('const o = { of: 6, in: 1 }; o.of / 2; o.in / 2; tools.exec_command({cmd:"ls /tmp"})'), [['ls /tmp'], 0]);
  assert.deepEqual(read('const t = "a\\\r\ntools.exec_command({cmd:\'fake\'})"; tools.exec_command({cmd:"p\\\r\nwd"})'), [['pwd'], 0]);
  assert.deepEqual(read('const quote = () => /"/; await tools.exec_command({cmd:"pwd"})'), [['pwd'], 0]);
  assert.deepEqual(read('tools.exec_command({cmd:"a", workdir: "/p/private" + "-repo"}); tools.exec_command({cmd:"b", workdir}); tools.exec_command({cmd:"c", workdir: dir})'), [[], 3]);
  assert.deepEqual(read(String.raw`tools.exec_command({cmd:"\xZZ"}); tools.exec_command({cmd:"\u{110000}"}); tools.exec_command({cmd:"\u{61}\x62\u0063"})`), [['abc'], 2]);
});

test('codex: a session belongs to the folder it started in, and a missing output is not a success', async () => {
  const h = home(); const f = codexSession(h, 'x', '/private', [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] }]);
  const at = new Date().toISOString(); const add = (type, payload) => fs.appendFileSync(f, `${JSON.stringify({ timestamp: at, type, payload })}\n`);
  add('turn_context', { cwd: '/public' }); add('response_item', { type: 'function_call', name: 'exec_command', call_id: '1', arguments: '{"cmd":"ls"}' }); add('response_item', { type: 'function_call_output', call_id: '1' });
  const { codex } = await read(h); assert.deepEqual(codex.ops.map((o) => [o.project, o.cwd, o.ok]), [['/private', '/public', null]]);
});

test('one record in an unknown form, or a broken line in the middle, is reported and the rest is read', async () => {
  const h = home(); agySession(h, 'c1', [{ type: 'PLANNER_RESPONSE', source: 'MODEL', tool_calls: [null] }, { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'stop that' }]);
  const f = claudeSession(h, 's1', '/p', ['one', 'two'], 123); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('\n', '\n{"type":"user","mess\n'));
  const { antigravity, claude } = await read(h);
  assert.deepEqual([antigravity.messages.length, antigravity.stats.badLines, antigravity.status], [1, 1, 'partly unreadable']);
  assert.deepEqual([claude.messages.length, claude.stats.badLines, claude.status], [2, 1, 'partly unreadable']);
});
