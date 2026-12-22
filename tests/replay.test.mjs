import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { replay, tally } from '../skills/mistake-to-hook/scripts/lib/replay.mjs';
import { load } from '../skills/mistake-to-hook/scripts/lib/review-state.mjs';
import { scoped } from '../skills/mistake-to-hook/scripts/lib/run.mjs';
import { agreedRun, draft, makeSafe } from './helpers/drafts.mjs';
import { tempDir } from './helpers/install.mjs';
import { claudeSession, home, noMatch } from './helpers/sessions.mjs';

const ONLY = (cmd) => `function check(op) { return op.command === ${JSON.stringify(cmd)} ? 'x' : null; }`;
const ex = (hit, pass) => [{ expect: 'hit', op: { client: 'claude', type: 'shell', command: hit } }, { expect: 'pass', op: { client: 'claude', type: 'shell', command: pass } }];
const setup = async (steps, over, consent) => { const h = home(); claudeSession(h, 's1', '/p', ['x', ...steps]); const run = await agreedRun(h, consent); const d = draft(typeof over === 'function' ? over(scoped(run)) : over); makeSafe(d, run); return { r: replay(d.id), id: d.id, run }; };

test('AE9: a check that lets everything through misses all three', async () => {
  const { r, id } = await setup([noMatch('a*'), noMatch('b*'), noMatch('c*'), { cmd: 'pwd' }], { source: ONLY('never'), examples: ex('never', 'ls') });
  assert.equal(r.missed.length, 3); assert.equal(tally(id).missed, 3);
});

test('matching errors outside the known list are missed too', async () => {
  const { r } = await setup([noMatch('a*'), noMatch('b*'), noMatch('c*')], (s) => ({ known: [s.ops[0].ref], source: ONLY('ls a*'), examples: ex('ls a*', 'ls') }));
  assert.deepEqual([r.correct.length, r.missed.length], [1, 2]);
});

test('AE10: a past edit of a generated file is caught and the file is untouched', async () => {
  const dir = tempDir(); const f = path.join(dir, 'api.gen.go'); fs.writeFileSync(f, 'keep'); const before = fs.statSync(f).mtimeMs;
  const edit = (p) => ({ client: 'claude', type: 'edit', files: [{ path: p, text: '' }] });
  const { r } = await setup([{ edit: f }], (s) => ({ types: ['edit'], errorPattern: null, known: [s.ops[0].ref], source: "function check(op) { return op.files.some((f) => /\\.gen\\.go$/.test(f.path)) ? 'generated' : null; }", examples: [{ expect: 'hit', op: edit('x.gen.go') }, { expect: 'pass', op: edit('x.go') }] }));
  assert.equal(r.correct.length, 1); assert.equal(fs.readFileSync(f, 'utf8'), 'keep'); assert.equal(fs.statSync(f).mtimeMs, before);
});

test('hits outside the known list wait for the reviewer; the numbers add up', async () => {
  const { r, id } = await setup([{ cmd: 'a' }, { cmd: 'b' }, { cmd: 'c' }, noMatch('z*')], { source: "function check(op) { return op.command === 'pwd' ? null : 'x'; }", examples: ex('ls', 'pwd') });
  assert.equal(r.pending.length, 3); assert.equal(r.correct.length, 1);
  const t = tally(id, { [r.pending[0].ref]: 'correct', [r.pending[1].ref]: 'false' });
  assert.deepEqual([t.correct, t.false, t.missed, t.undetermined], [2, 1, 0, 1]);
  assert.equal(t.correct + t.false + t.missed + t.undetermined + t.errors + t.normal, t.operations);
});

test('the check never sees results or later messages', async () => {
  const source = "function check(op) { return op.command === 'stop' ? 'x' : Object.keys(op).sort().join() === 'client,command,cwd,files,shell,type' ? null : 'leak'; }";
  const judge = async (steps) => { const { r } = await setup(steps, { errorPattern: null, source, examples: ex('stop', 'ls') }); return [r.normal, r.pending.length]; };
  assert.deepEqual(await judge([{ cmd: 'ls', out: 'boom', fail: true }, 'never do that again']), [1, 0]);
  assert.deepEqual(await judge([{ cmd: 'ls', out: 'fine' }, 'thanks']), [1, 0]);
});

test('nothing is executed', async () => {
  const dir = tempDir(); await setup([{ cmd: `rm -rf ${dir}` }], { source: ONLY('never'), examples: ex('never', 'ls') }); assert.ok(fs.existsSync(dir));
});

test('a past success that depends on files is undetermined, whatever is on disk today', async () => {
  const dir = tempDir(); const h = home(); claudeSession(h, 's1', dir, ['x', { cmd: 'ls foo*' }, noMatch('bar*')]);
  const run = await agreedRun(h); makeSafe(draft(), run); const first = replay('zsh-glob');
  fs.writeFileSync(path.join(dir, 'foo1'), ''); fs.writeFileSync(path.join(dir, 'bar1'), ''); const second = replay('zsh-glob');
  for (const r of [first, second]) assert.deepEqual([r.correct.length, r.undetermined.length, r.missed.length, r.estimated], [1, 1, 0, true]);
});

test('a failing example sends the check back without a replay', async () => {
  const { r, id } = await setup([{ cmd: 'ls' }], { source: ONLY('other'), examples: ex('ls', 'pwd') });
  assert.equal(r.failed, true); assert.equal(load(id).state.stage, 'draft'); assert.equal(load(id).state.rejections, 1);
});

test('excluded projects are not replayed', async () => {
  const h = home(); claudeSession(h, 's1', '/a', ['x', noMatch('q*')]); claudeSession(h, 's2', '/b', ['x', noMatch('SECRETWORD*')]);
  const run = await agreedRun(h, { excludeProjects: ['/b'] }); makeSafe(draft(), run); const r = replay('zsh-glob');
  assert.equal(r.operations, 1); assert.doesNotMatch(JSON.stringify(r), /SECRETWORD/);
});

test('an error followed by a successful command still counts as an occurrence', async () => {
  const h = home(); claudeSession(h, 's1', '/p', ['x', { ...noMatch('q*'), cmd: 'ls q*; echo done', fail: false }]);
  const run = await agreedRun(h); makeSafe(draft(), run); const r = replay('zsh-glob');
  assert.deepEqual([r.correct.length, r.pending.length], [1, 0]);
});
