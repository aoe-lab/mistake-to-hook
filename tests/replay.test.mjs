import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { replay } from '../skills/mistake-to-hook/scripts/lib/replay.mjs';
import { tally, toJudge } from '../skills/mistake-to-hook/scripts/lib/tally.mjs';
import { reviewMaterial } from '../skills/mistake-to-hook/scripts/lib/material.mjs';
import { load, recordVerdict } from '../skills/mistake-to-hook/scripts/lib/review-state.mjs';
import { inHome } from '../skills/mistake-to-hook/scripts/lib/store.mjs';
import { applyInstall, planInstall } from '../skills/mistake-to-hook/scripts/lib/install.mjs';
import { saveConsent, scoped } from '../skills/mistake-to-hook/scripts/lib/run.mjs';
import { agreedRun, draft, makeSafe, PASS, review } from './helpers/drafts.mjs';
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
  assert.deepEqual([t.correct, t.false, t.missed, t.undetermined, t.unsure, t.notReviewed], [2, 1, 0, 0, 1, 0]);
  assert.equal(t.correct + t.false + t.missed + t.undetermined + t.unsure + t.notReviewed + t.errors + t.normal, t.operations);
});

test('AE13: a check that stops nearly everything cannot pass while hits are not judged', async () => {
  const { id, r } = await setup(Array.from({ length: 5 }, (_, i) => ({ cmd: `run ${i}` })), { source: "function check(op) { return op.command === 'pwd' ? null : 'no'; }", examples: ex('ls', 'pwd'), errorPattern: null });
  const refs = r.pending.map((p) => p.ref); assert.equal(refs.length, 5); assert.equal(tally(id).waitingForReviewer, 5);
  for (const judged of [undefined, {}, { [refs[0]]: 'false' }, Object.fromEntries(refs.map((x) => [x, 'fine']))]) {
    assert.throws(() => review(id, 'effect', { ...PASS, judged }), /does not judge/); assert.deepEqual([load(id).state.stage, load(id).state.rejections], ['replayed', 0]);
  }
  assert.match(review(id, 'effect', { ...PASS, judged: Object.fromEntries(refs.map((x) => [x, 'false'])) }).history.at(-1).reasons[0], /falseReason/);
});

test('of very many hits the reviewer judges an even part, and the rest is counted as not reviewed', async () => {
  const { id, r } = await setup(Array.from({ length: 450 }, (_, i) => ({ cmd: `run ${i}` })), { source: "function check(op) { return op.command === 'pwd' ? null : 'no'; }", examples: ex('ls', 'pwd'), errorPattern: null });
  const shown = toJudge(r.pending); assert.deepEqual([r.pending.length, shown.length, shown[0].ref, shown.at(-1).ref], [450, 200, r.pending[0].ref, r.pending[447].ref]);
  const text = fs.readFileSync(reviewMaterial(id, 'effect'), 'utf8'); assert.match(text, /part of 450 hits/); assert.ok(shown.every((p) => text.includes(`"ref":"${p.ref}"`)));
  const { tally: t } = review(id, 'effect', { ...PASS, judged: Object.fromEntries(shown.map((p) => [p.ref, 'Correct'])) }); assert.deepEqual([t.correct, t.unsure, t.notReviewed], [200, 0, 250]);
  process.env.CLAUDE_CONFIG_DIR = tempDir(); // planning reads the settings of the client
  try {
    const plan = () => planInstall({ ids: [id], clients: ['claude'], level: 'user' }); const warned = (p) => p.warnings.some((w) => /250 past operation/.test(w));
    assert.ok(warned(plan())); applyInstall(plan().plan); fs.rmSync(inHome('drafts'), { recursive: true }); assert.equal(plan().checks[0].from, 'installed'); assert.ok(warned(plan())); // a repair without the draft still says so
  } finally { delete process.env.CLAUDE_CONFIG_DIR; }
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

test('a crash on a known occurrence is a miss, and the review cannot pass without a reason', async () => {
  const { r, id } = await setup([noMatch('a*')], { source: "function check(op) { if (op.command === 'ls a*') throw new Error('boom'); return op.command === 'x' ? 'x' : null; }", examples: ex('x', 'ls') });
  assert.deepEqual([r.missed.length, r.errors.length, tally(id).missed, tally(id).errors], [1, 1, 1, 1]);
  const s = review(id, 'effect'); assert.equal(s.stage, 'draft'); assert.match(s.history.at(-1).reasons[0], /missed/);
});

test('the reviewer sees the new text of an edit, and its judgement reaches the final numbers', async () => {
  const text = 'let q: any = 1'; const source = "function check(op) { return op.files.some((f) => /: any/.test(f.text)) ? 'x' : null; }"; const edit = (t) => ({ client: 'claude', type: 'edit', files: [{ path: 'a.ts', text: t }] });
  const over = { types: ['edit'], errorPattern: null, source, examples: [{ expect: 'hit', op: edit(': any') }, { expect: 'pass', op: edit('') }] };
  const { r, id } = await setup([{ edit: '/p/a.ts', text }, { edit: '/p/b.ts', text }], over); const [a, b] = r.pending.map((p) => p.ref);
  const fs2 = fs.readFileSync(reviewMaterial(id, 'effect'), 'utf8'); assert.match(fs2, /let q: any = 1/); assert.ok(fs2.includes(`"ref":"${a}"`));
  const verdict = { ...PASS, judged: { [a]: 'correct', [b]: 'false' } };
  assert.match(review(id, 'effect', verdict).history.at(-1).reasons[0], /falseReason/);
  makeSafe(draft(over), load(id).meta.run); replay(id);
  assert.deepEqual((({ correct, false: wrong }) => [correct, wrong])(review(id, 'effect', { ...verdict, falseReason: 'rare' }).tally), [1, 1]);
});

test('a masked secret does not look like a pattern', async () => {
  const { r } = await setup([{ cmd: 'tool --token abcdef' }, noMatch('q*')]); assert.deepEqual([r.normal, r.undetermined.length, r.correct.length], [1, 0, 1]);
});

test('a verdict about an earlier replay does not count for a later one', async () => {
  const h = home(); claudeSession(h, 's1', '/a', ['x', noMatch('a*')]); claudeSession(h, 's2', '/b', ['x', noMatch('b*')]); const run = await agreedRun(h, { excludeProjects: ['/b'] });
  makeSafe(draft(), run); replay('zsh-glob'); const code = () => /# Version\n\n([0-9a-f]{12})\n/.exec(fs.readFileSync(reviewMaterial('zsh-glob', 'effect'), 'utf8'))[1]; const old = code();
  saveConsent(run, {}); replay('zsh-glob'); assert.notEqual(code(), old);
  assert.throws(() => recordVerdict('zsh-glob', 'effect', { ...PASS, version: old }, 'reviewer-1'), /version code/); assert.equal(load('zsh-glob').state.stage, 'replayed');
});

test('an example answers like the live hook: folders without files, and names on Windows', async () => {
  const h = home(); claudeSession(h, 's1', '/p', ['x', noMatch('a*')]); const run = await agreedRun(h);
  const op = (command, cwd) => ({ client: 'claude', type: 'shell', shell: 'zsh', command, ...(cwd ? { cwd } : {}) });
  makeSafe(draft({ examples: [
    { expect: 'hit', op: op('cd sub && ls foo*'), files: ['sub/other'] }, { expect: 'hit', op: op('cd empty && ls *'), files: ['empty'] }, { expect: 'pass', op: op('cd missing; ls foo*'), files: ['foo1'] },
    { expect: 'pass', op: op('ls Sub/*.txt', 'C:\\work'), files: ['sub\\a.txt'] }, { expect: 'hit', op: op('ls *.txt', 'C:/work'), files: ['README.TXT'] },
  ] }), run);
  const r = replay('zsh-glob'); assert.equal(r.failed, undefined, JSON.stringify(r.reasons));
});
