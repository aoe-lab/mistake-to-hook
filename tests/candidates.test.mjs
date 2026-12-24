import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addIgnored, BATCH_LIMIT, buildBatches, CUES, errorKey, readIgnored, removeIgnored, renderBatch } from '../skills/mistake-to-hook/scripts/lib/candidates.mjs';
import { seen } from '../skills/mistake-to-hook/scripts/lib/seen.mjs';
import { createRun, scoped } from '../skills/mistake-to-hook/scripts/lib/run.mjs';
import { agreedRun } from './helpers/drafts.mjs';
import { fixture } from './helpers/install.mjs';
import { claudeSession, home, noMatch } from './helpers/sessions.mjs';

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
  const few = await fresh(); assert.equal(seen(few.ops, few.hits, 'pkill -f')[0].maybeFixed, false);
  claudeSession(h, 's4', '/p', [kill(false)], '2.1.110');
  const { run, ops, hits } = await fresh();
  assert.deepEqual(seen(ops, hits, 'pkill -f').map(({ last, ...s }) => s), [{ client: 'claude', times: 6, failed: 3, version: '2.1.100', newest: '2.1.110', laterOperations: 3, maybeFixed: true }]);
  assert.match(allText(run)[0], /key: shell:Exit code <n>\n.*\n {2}last: claude \d{4}-\d\d-\d\d on version 2\.1\.100/); assert.match(allText(run)[0], /no matches found: <pattern>\n.*\n {2}last: claude \S+ on version 2\.1\.101/);
  assert.equal(seen(ops, hits.map((o) => ({ ...o, version: undefined })))[0].maybeFixed, null);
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
