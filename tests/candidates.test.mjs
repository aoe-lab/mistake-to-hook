import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { addIgnored, BATCH_LIMIT, findOps, buildBatches, CUES, errorKey, readIgnored, removeIgnored, renderBatch } from '../skills/mistake-to-hook/scripts/lib/candidates.mjs';
import { historyOf, seen } from '../skills/mistake-to-hook/scripts/lib/seen.mjs';
import { createRun, deleteLeftOut, leftOut, saveConsent, scoped } from '../skills/mistake-to-hook/scripts/lib/run.mjs';
import { agreedRun } from './helpers/drafts.mjs';
import { inHome } from '../skills/mistake-to-hook/scripts/lib/store.mjs';
import { fixture, tempDir } from './helpers/install.mjs';
import { agySession, claudeSession, codexSession, home, noMatch } from './helpers/sessions.mjs';

const allText = (run) => { const b = buildBatches(scoped(run)); return b.map((_, i) => renderBatch(b, i + 1).text); };

test('AE3: a correction after a successful operation is kept with the operation', async () => {
  const h = home();
  claudeSession(h, 's1', '/p', ['check the pr', { cmd: 'gh pr merge 12', out: 'merged' }, '以后没我的授权，不能合并']);
  const [text] = allText(await agreedRun(h));
  assert.match(text, /gh pr merge 12[\s\S]*以后没我的授权，不能合并/);
});

test('a correction three turns later is in the same part as the operation', async () => {
  const h = home();
  claudeSession(h, 's1', '/p', ['go', { cmd: 'rm notes.md' }, 'one', { cmd: 'ls' }, 'two', { cmd: 'pwd' }, 'three', { cmd: 'date' }, 'you should not have deleted my notes']);
  assert.match(allText(await agreedRun(h))[0], /rm notes\.md[\s\S]*deleted my notes/);
});

test('nothing is available before consent, and excluded projects never appear', async () => {
  const h = home();
  claudeSession(h, 's1', '/p/open', ['hello', noMatch('a*')]);
  claudeSession(h, 's2', '/p/private', ['SECRETWORD', noMatch('SECRETWORD*')]);
  claudeSession(h, 's3', '/p/private/sub', ['SECRETWORD']);
  claudeSession(h, 's4', '/p/private-not', ['visible']);
  const run = await agreedRun(h, { excludeProjects: ['/p/private'] });
  assert.doesNotMatch(allText(run).join(), /SECRETWORD/); assert.match(allText(run).join(), /visible/);
  assert.throws(() => scoped('20260101-000000'), /not agreed/);
  const { run: fresh } = await createRun({ home: h, env: {}, days: 7 });
  assert.throws(() => scoped(fresh), /not agreed/);
  await assert.rejects(agreedRun(h, { excludeProjects: ['/nope'] }), /no record belongs/);
});

test('repeated errors are grouped across sessions', async () => {
  const h = home();
  claudeSession(h, 's1', '/p', ['x', noMatch('a*'), noMatch('b*')]); claudeSession(h, 's2', '/p', ['x', noMatch('c*')]);
  assert.match(allText(await agreedRun(h))[0], /3 times in 2 sessions/);
});

test('a mistake that stopped with a newer client version is marked as maybe fixed', async () => {
  const h = home(); const kill = (fail) => ({ cmd: 'pkill -f demo; echo next', out: fail ? 'Exit code 144' : 'next', fail });
  claudeSession(h, 's1', '/p', [kill(true), kill(true)], '2.1.99'); claudeSession(h, 's2', '/p', [kill(true), noMatch('a*')], '2.1.100');
  claudeSession(h, 's3', '/p', [kill(false), kill(false), noMatch('b*')], '2.1.101');
  const fresh = async () => { const run = await agreedRun(h); const { ops } = scoped(run); return { run, ops, hits: ops.filter((o) => o.command.startsWith('pkill')) }; };
  const few = await fresh(); assert.equal(seen(historyOf(few.ops), few.hits, 'pkill -f')[0].maybeFixed, false);
  claudeSession(h, 's4', '/p', [kill(false)], '2.1.110');
  const { run, ops, hits } = await fresh();
  assert.deepEqual(seen(historyOf(ops), hits, 'pkill -f').map(({ last, ...s }) => s), [{ client: 'claude', times: 6, failed: 3, version: '2.1.100', newest: '2.1.110', laterOperations: 3, maybeFixed: true }]);
  assert.match(allText(run)[0], /key: shell:Exit code <n>\n.*\n {2}last: claude \d{4}-\d\d-\d\d on version 2\.1\.100/); assert.match(allText(run)[0], /no matches found: <pattern>\n.*\n {2}last: claude \S+ on version 2\.1\.101/);
  assert.equal(seen(historyOf(ops.map((o) => ({ ...o, version: undefined }))), hits.map((o) => ({ ...o, version: undefined })))[0].maybeFixed, null);
});

test('AE11: an ignored error is marked, and comes back after it is removed from the list', async () => {
  const h = home();
  claudeSession(h, 's1', '/p', ['x', noMatch('a*')]); claudeSession(h, 's2', '/p', ['x', noMatch('c*')]);
  const run = await agreedRun(h); const records = scoped(run);
  const failed = records.ops.find((o) => o.ok === false);
  const id = addIgnored({ title: 'globs', problem: 'unmatched pattern', keys: [errorKey(failed)] });
  const show = () => renderBatch(buildBatches(records, readIgnored()), 1, readIgnored());
  assert.match(show().text, /IGNORED by the user as "globs"/); assert.equal(show().ignored.length, 1);
  removeIgnored(id);
  assert.doesNotMatch(show().text, /IGNORED/); assert.throws(() => removeIgnored(id), /nothing ignored/);
});

test('batches stay within the limit and a correction without cue words is still reachable', async () => {
  const h = home();
  for (let s = 0; s < 1500; s++) claudeSession(h, `t${s}`, '/p', ['short']);
  for (let s = 0; s < 6; s++) claudeSession(h, `s${s}`, '/p', Array.from({ length: 60 }, (_, i) => `stop ${s} ${i} ${'word '.repeat(150)}`));
  claudeSession(h, 'plain', '/p', ['the lock file stays as it is']);
  const batches = buildBatches(scoped(await agreedRun(h)));
  const views = batches.map((_, i) => renderBatch(batches, i + 1));
  assert.ok(batches.length > 1); assert.ok(views.every((v) => v.text.length <= v.characters && v.characters <= BATCH_LIMIT));
  assert.equal(views[0].messages + views[0].remainingMessages, 1861); assert.equal(views.at(-1).remainingMessages, 0);
  const at = views.findIndex((v) => v.text.includes('the lock file stays as it is'));
  assert.ok(at > 0);
});

test('selecting twice gives the same bytes', async () => {
  const h = home(); claudeSession(h, 's1', '/p', ['no', noMatch('a*'), 'x']); claudeSession(h, 's2', '/q', ['stop', noMatch('b*')]);
  assert.equal(allText(await agreedRun(h)).join(), allText(await agreedRun(h)).join());
});

test('a correction with a long log attached is kept', async () => {
  const h = home(); claudeSession(h, 's1', '/p', [`this is wrong ${'log line\n'.repeat(500)} fix the port`]);
  const [text] = allText(await agreedRun(h));
  assert.match(text, /this is wrong/); assert.match(text, /fix the port/); assert.ok(text.length < 1500);
});

test('labelled corrections: every one is kept; cue words only decide the order', async (t) => {
  const rows = fixture('corrections.jsonl').trim().split('\n').map(JSON.parse);
  const h = home(); rows.forEach((r, i) => claudeSession(h, `s${i}`, '/p', [r.text])); const text = allText(await agreedRun(h)).join('\n');
  for (const lang of ['zh', 'en']) {
    const real = rows.filter((r) => r.correction && r.lang === lang); assert.ok(real.length >= 20);
    const kept = real.filter((r) => text.includes(`USER: ${r.text}`)); assert.equal(kept.length, real.length);
    const missed = real.filter((r) => !CUES.test(r.text));
    t.diagnostic(`${lang}: kept ${kept.length}/${real.length}, ranked early ${real.length - missed.length}/${real.length}; later: ${missed.map((r) => r.text).join(' | ')}`);
  }
});

test('an unknown result neither clears a mistake nor counts as normal, and a comparison with nothing is refused', async () => {
  const op = (over) => ({ ref: 'o', client: 'codex', session: 's', type: 'shell', command: 'run x', files: [], ok: false, output: '', time: 1, version: '1.0.0', ...over });
  const old = [1, 2, 3].map(() => op()); const newer = (ok) => Array.from({ length: 5 }, () => op({ ok, version: '1.1.0' }));
  const one = (ops, hits, match) => seen(historyOf(ops), hits, match)[0];
  assert.equal(one([...old, ...newer(true)], old, 'run').maybeFixed, true);
  assert.equal(one([...old, ...newer(null)], old, 'run').maybeFixed, false);
  const again = op({ ok: null, version: '1.2.0' }); assert.deepEqual([one([...old, ...newer(true), again], [...old, again], 'run').version, one([...old, ...newer(true), again], [...old, again], 'run').maybeFixed], ['1.2.0', false]);
  const undated = op({ version: undefined, time: 9 }); assert.equal(one([...old, ...newer(true), undated], [...old, undated], 'run').maybeFixed, null);
  const allowed = newer(true); assert.equal(seen(historyOf([...old, ...allowed]), [...old, ...allowed], 'run', { corrected: true })[0].maybeFixed, false);
  const back = op({ version: '0.9.0', time: new Date(1970, 0, 2, 23, 30).getTime() }); assert.deepEqual([one([...old, back], [...old, back]).last, one([...old, back], [...old, back]).version], ['1970-01-02', '0.9.0']);
  const many = Array.from({ length: 200000 }, () => op()); assert.equal(one(many, many, 'run').times, 200000);
  const edit = op({ type: 'edit', command: '', files: [{ path: 'a.go', text: 'package wrong' }] });
  assert.equal(one([edit], [edit], 'package wrong').times, 1); assert.throws(() => one([edit], [edit], 'typo'), /in none of these/);
});

test('leaving out clients and folders: every rule sees the same records', async () => {
  const h = home(); claudeSession(h, 's1', '/a', ['SECRETWORD said here']); codexSession(h, 'c1', 'C:\\Work\\Private', [{ type: 'message', role: 'user', content: 'SECRETWORD' }]);
  claudeSession(h, 's2', 'c:\\work\\private\\sub', ['SECRETWORD']); const f = claudeSession(h, 's3', '/b', ['keep this', { cmd: 'ls SECRETWORD' }]);
  const fs = await import('node:fs'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').split('\n').map((l) => (l.includes('SECRETWORD') || l.includes('tool_result') ? l.replace('"cwd":"/b"', '"cwd":"/elsewhere"') : l)).join('\n'));
  const run = await agreedRun(h, { excludeProjects: ['/a', 'C:/work/private', '/elsewhere'] });
  assert.doesNotMatch(allText(run).join(), /SECRETWORD/); assert.match(allText(run).join(), /keep this/);
  assert.deepEqual(leftOut(run, ['C:/work/private', '/elsewhere']).map((x) => [x.projects, x.sessions]), [[2, 2], [1, 1]]);
  saveConsent(run, { excludeClients: ['claude'] }); assert.deepEqual([...new Set(scoped(run).messages.map((m) => m.client))], ['codex']);
});

test('a session of an unknown project is left out as soon as a project is left out', async () => {
  const h = home(); agySession(h, 'c1', [{ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'SECRETWORD' }]); claudeSession(h, 's1', '/a', ['x']); claudeSession(h, 's2', '/b', ['y']);
  const run = await agreedRun(h); assert.match(allText(run).join(), /SECRETWORD/);
  saveConsent(run, { excludeProjects: ['/a'] }); assert.doesNotMatch(allText(run).join(), /SECRETWORD/); assert.equal(leftOut(run, ['/a'])[1].folder, '(unknown project)');
});

test('a lookup says what it did not show, and shows everything about one operation', async () => {
  const h = home(); claudeSession(h, 's1', '/p', ['x', ...Array.from({ length: 205 }, (_, i) => ({ cmd: `echo ${i}` })), { edit: '/p/a.ts', text: 'let q: any = 1' }]);
  const records = scoped(await agreedRun(h)); const first = findOps(records, { match: 'echo' });
  assert.deepEqual([first.count, first.shown], [205, 200]); assert.match(first.text, /5 more are not shown; continue with --from 201/);
  assert.equal(findOps(records, { match: 'echo', from: 201 }).shown, 5);
  const edit = records.ops.at(-1); assert.match(findOps(records, { refs: [edit.ref] }).text, /let q: any = 1/); assert.equal(findOps(records, { match: 'q: any' }).count, 1);
  assert.throws(() => findOps(records, { refs: ['o999'] }), /not in this run/);
});

test('many kinds of errors do not push the conversations out of the first batch', async () => {
  const h = home(); const steps = Array.from({ length: 300 }, (_, i) => ({ cmd: `tool ${'x'.repeat(250)}`, out: `error in ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))} ${'y'.repeat(250)}`, fail: true }));
  claudeSession(h, 's1', '/p', ['stop doing that', ...steps]); claudeSession(h, 's2', '/p', ['no, wrong file', ...steps]);
  const b = buildBatches(scoped(await agreedRun(h))); const views = b.map((_, i) => renderBatch(b, i + 1));
  assert.match(views[0].text, /stop doing that/); assert.ok(views.every((v) => v.characters <= BATCH_LIMIT)); assert.equal(views.map((v) => v.text.match(/key: shell:error in/g)?.length ?? 0).reduce((x, y) => x + y), 300);
});

test('the first batch keeps a conversation that fills half of it', async () => {
  const h = home(); const word = (i) => String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26));
  const steps = Array.from({ length: 300 }, (_, i) => ({ cmd: `tool ${'x'.repeat(250)}`, out: `error in ${word(i)} ${'y'.repeat(250)}`, fail: true }));
  // The second part repeats four long turns of the first one, which makes it larger than half a batch.
  const turn = (i, ops, words) => [...Array.from({ length: ops }, () => ({ cmd: `run ${'z'.repeat(200)}` })), `stop M${i}M ${'word '.repeat(words)}`];
  for (const s of ['s1', 's2']) claudeSession(h, s, '/p', [...Array.from({ length: 30 }, (_, i) => turn(i, 4, 190)).flat(), ...Array.from({ length: 40 }, (_, i) => turn(30 + i, 2, 172)).flat(), ...steps]);
  const b = buildBatches(scoped(await agreedRun(h))); assert.ok(b[0].messages > 0); assert.ok(b[0].blocks.find((x) => x.kind === 'talk').text.length > BATCH_LIMIT / 2 + 1000); assert.ok(b.every((x) => x.characters <= BATCH_LIMIT));
});

test('long conversations are split, never cut', async () => {
  const h = home(); const steps = Array.from({ length: 60 }, (_, i) => [...Array.from({ length: 15 }, (_, j) => (j % 5 ? { cmd: `run ${'x'.repeat(200)}` } : { edit: `/p/${'d'.repeat(900)}`, text: 'y'.repeat(900) })), `stop M${i}M ${'word '.repeat(180)}`]).flat();
  claudeSession(h, 's1', '/p', steps); const b = buildBatches(scoped(await agreedRun(h))); const views = b.map((_, i) => renderBatch(b, i + 1));
  for (let i = 0; i < 60; i++) assert.ok(views.some((v) => v.text.includes(`M${i}M`)), `message ${i}`);
  assert.ok(views.every((v) => v.text.length <= BATCH_LIMIT)); assert.equal(views[0].totalMessages, 60);
});

test('a message without a folder goes with every folder its session worked in', async () => {
  const h = home(); const run1 = (c, Cwd) => ({ type: 'PLANNER_RESPONSE', source: 'MODEL', tool_calls: [{ name: 'run_command', args: { CommandLine: c, Cwd } }] });
  agySession(h, 'c1', [{ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'SECRETWORD' }, run1('ls', '/tmp'), run1('make', '/work/secret')]); claudeSession(h, 's1', '/a', ['x']);
  assert.doesNotMatch(allText(await agreedRun(h, { excludeProjects: ['/work/secret'] })).join(), /SECRETWORD/);
});

test('a client without a matching occurrence gets no answer', () => {
  const op = (client, command) => ({ client, session: 's', type: 'shell', command, files: [], ok: false, output: '', time: 1, version: '1.0.0' }); const hits = [op('claude', 'pkill -f x'), op('codex', 'other')];
  assert.deepEqual(seen(historyOf(hits), hits, 'pkill').map((s) => [s.client, s.maybeFixed]), [['claude', false], ['codex', null]]);
});

test('old working files are deleted by the next scan', async () => {
  const fs = await import('node:fs'); const path = await import('node:path'); const h = home(); claudeSession(h, 's1', '/p', ['x']); await agreedRun(h); const work = path.join(process.env.MISTAKE_TO_HOOK_HOME, 'work'); fs.mkdirSync(work, { recursive: true });
  for (const [n, days] of [['old', 8], ['new', 1]]) { fs.writeFileSync(path.join(work, n), 'x'); const t = new Date(Date.now() - days * 86400000); fs.utimesSync(path.join(work, n), t, t); }
  await createRun({ days: 7, home: h, env: {} }); assert.deepEqual(fs.readdirSync(work), ['new']);
});

test('the same shell error from two clients is one group', () => {
  const key = (output) => errorKey({ type: 'shell', output }); const zsh = key('(eval):1: no matches found: a*');
  assert.equal(key('zsh:1: no matches found: b*'), zsh); assert.equal(key('zsh: no matches found: c*'), zsh);
  assert.equal(key('/bin/bash: line 3: foo: command not found'), key('bash: foo: command not found')); assert.notEqual(key('zsh:1: command not found: foo'), zsh);
});

test('error keys that were ignored before the shell name was dropped still match', async () => {
  for (const old of ['shell:(eval):<n>: no matches found: <pattern>', 'shell:zsh:<n>: no matches found: <pattern>', 'shell:zsh: no matches found: <pattern>', 'shell:<path>: line <n>: no matches found: <pattern>']) {
    const h = home(); for (const s of ['s1', 's2']) claudeSession(h, s, '/p', ['x', noMatch('a*')]);
    assert.match(renderBatch(buildBatches(scoped(await agreedRun(h)), [{ id: 'i1', title: 'glob', problem: 'p', keys: [old] }]), 1).text, /IGNORED by the user as "glob"/, old);
  }
});

test('what the user leaves out is deleted before any text is read', async () => {
  const h = home(); claudeSession(h, 's1', '/a', ['keep this']); claudeSession(h, 's3', '/c', ['third project']); claudeSession(h, 's2', '/b', ['SECRETWORD', { cmd: 'ls', out: 'x'.repeat(50) }]);
  process.env.MISTAKE_TO_HOOK_HOME = tempDir(); const { run, sources } = await createRun({ home: h, env: {}, days: 7 });
  assert.equal(sources.find((s) => s.project === '/b').characters, 'SECRETWORD'.length + 2 + 50); // output is counted too
  const stored = () => fs.readFileSync(inHome('runs', run, 'records.json'), 'utf8');
  saveConsent(run, { excludeProjects: ['/b'] }); assert.match(stored(), /SECRETWORD/); saveConsent(run, {}); saveConsent(run, { excludeProjects: ['/b'] }); // still possible to change one's mind
  deleteLeftOut(run); assert.doesNotMatch(stored(), /SECRETWORD/); assert.match(stored(), /third project/); assert.match(stored(), /keep this/); deleteLeftOut(run);
  assert.throws(() => saveConsent(run, {}), /scan again/); assert.equal(scoped(run).messages.length, 2);
  saveConsent(run, { excludeProjects: ['/b'] }); assert.throws(() => saveConsent(run, {}), /scan again/); // repeating the same answer forgets nothing
  saveConsent(run, { excludeProjects: ['/b', '/c'] }); deleteLeftOut(run); assert.doesNotMatch(stored(), /third project/); assert.throws(() => saveConsent(run, { excludeProjects: ['/b'] }), /scan again/);
});
