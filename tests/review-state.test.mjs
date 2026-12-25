import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { replay } from '../skills/mistake-to-hook/scripts/lib/replay.mjs';
import { load, markScanned, recordVerdict, reject, saveDraft } from '../skills/mistake-to-hook/scripts/lib/review-state.mjs';
import { createRun, saveConsent } from '../skills/mistake-to-hook/scripts/lib/run.mjs';
import { inHome } from '../skills/mistake-to-hook/scripts/lib/store.mjs';
import { agreedRun, draft, FAIL, makeSafe, PASS, review } from './helpers/drafts.mjs';
import { claudeSession, home, noMatch } from './helpers/sessions.mjs';

const start = async () => { const h = home(); claudeSession(h, 's1', '/p', ['x', noMatch('a*'), { cmd: 'ls' }]); return agreedRun(h); };
const stage = (id) => load(id).state.stage;
const safety = (id, v, s = 'r1') => { markScanned(id); return review(id, 'safety', v, s); };

test('AE5: a check rejected three times is dropped and another one is not affected', async () => {
  const run = await start();
  makeSafe(draft({ id: 'other' }), run);
  for (let i = 0; i < 3; i++) { saveDraft(draft({ title: `try ${i}` }), run); safety('zsh-glob', FAIL); }
  assert.equal(stage('zsh-glob'), 'dropped'); assert.equal(stage('other'), 'safe');
  assert.throws(() => saveDraft(draft(), run), /was dropped/);
  assert.throws(() => replay('zsh-glob'), /dropped/);
});

test('a malformed verdict counts as a rejection', async () => {
  const run = await start();
  for (const v of [null, { pass: true }, { pass: 'yes', reasons: ['x'] }]) { saveDraft(draft({ id: 'bad' }), run); if (stage('bad') === 'dropped') break; assert.notEqual(safety('bad', v).stage, 'safe'); if (stage('bad') === 'dropped') break; }
  assert.equal(stage('bad'), 'dropped');
});

test('safety review needs the local scan, and replay needs the safety review', async () => {
  const run = await start(); saveDraft(draft(), run);
  assert.throws(() => recordVerdict('zsh-glob', 'safety', PASS, 'r1'), /local scan/);
  assert.throws(() => replay('zsh-glob'), /"draft"/);
});

test('changing one character after approval returns the check to draft and it is not run', async () => {
  const run = await start(); makeSafe(draft(), run);
  fs.appendFileSync(inHome('drafts/zsh-glob/check.js'), '\n');
  assert.throws(() => replay('zsh-glob'), /"draft"/);
  makeSafe(draft(), run); replay('zsh-glob'); review('zsh-glob', 'effect', PASS, 'reviewer-1');
  assert.equal(stage('zsh-glob'), 'ready');
  fs.appendFileSync(inHome('drafts/zsh-glob/check.js'), ' '); assert.equal(stage('zsh-glob'), 'draft');
});

test('the effect review must continue the same session', async () => {
  const run = await start(); makeSafe(draft(), run); replay('zsh-glob');
  assert.throws(() => review('zsh-glob', 'effect', PASS, 'someone-else'), /must continue/); assert.equal(stage('zsh-glob'), 'draft');
});

test('missed occurrences need a written reason', async () => {
  const run = await start(); const d = draft({ source: 'function check(op) { return op.command === "ls foo*" && op.cwd === "/work" ? "x" : null; }', examples: [{ expect: 'hit', op: { client: 'claude', type: 'shell', command: 'ls foo*' } }, { expect: 'pass', op: { client: 'claude', type: 'shell', command: 'ls' } }] });
  makeSafe(d, run); assert.equal(replay(d.id).missed.length, 1);
  assert.equal(review(d.id, 'effect', PASS, 'reviewer-1').stage, 'draft');
  makeSafe(d, run); replay(d.id);
  assert.equal(review(d.id, 'effect', { ...PASS, missedReason: 'covered elsewhere' }, 'reviewer-1').stage, 'ready');
});

test('a rejected version cannot be passed without a new draft', async () => {
  const run = await start(); saveDraft(draft(), run); safety('zsh-glob', FAIL);
  assert.throws(() => recordVerdict('zsh-glob', 'safety', PASS, 'r1'), /local scan/);
});

test('incomplete drafts are refused', async () => {
  const run = await start(); const [hit, pass] = draft().examples;
  for (const over of [{ examples: [hit] }, { examples: [pass] }, { id: '../x' }, { mode: 'warn' }, { kind: 'unauthorized' }, { errorPattern: '(' }, { clients: [] }]) assert.throws(() => saveDraft(draft(over), run), /invalid/);
});

test('an effect review of an unauthorized operation must list what is not covered', async () => {
  const run = await start(); const d = draft({ kind: 'unauthorized', words: ['ls'], errorPattern: null }); makeSafe(d, run); replay(d.id);
  assert.equal(review(d.id, 'effect', PASS, 'reviewer-1').stage, 'draft');
  makeSafe(d, run); const judged = Object.fromEntries(replay(d.id).pending.map((p) => [p.ref, 'correct']));
  assert.equal(review(d.id, 'effect', { ...PASS, judged, notCovered: [] }, 'reviewer-1').stage, 'ready');
});

test('a draft must say who reviewed its code', async () => {
  const run = await start();
  for (const codeReview of [undefined, { by: 'x' }, { by: 'none', findings: [] }, { by: 'x', findings: [{ problem: 'p' }] }]) assert.throws(() => saveDraft(draft({ codeReview }), run), /codeReview/);
  saveDraft(draft({ codeReview: { by: 'none', reason: 'no subagents here', findings: [] } }), run);
});

test('a new scan does not reset the revisions, but an old rejection does not count for ever', async () => {
  const h = home(); claudeSession(h, 's1', '/p', ['x', noMatch('a*')]); let run = await agreedRun(h); const again = async () => { ({ run } = await createRun({ home: h, env: {}, days: 7 })); saveConsent(run, {}); };
  for (let i = 0; i < 3; i++) { saveDraft(draft({ title: `try ${i}` }), run); safety('zsh-glob', FAIL); await again(); }
  assert.throws(() => saveDraft(draft(), run), /was dropped/);
  const file = inHome('drafts/zsh-glob/state.json'); const s = JSON.parse(fs.readFileSync(file, 'utf8')); for (const e of s.history) e.at = '2020-01-01T00:00:00Z'; fs.writeFileSync(file, JSON.stringify(s));
  assert.equal(saveDraft(draft(), run).rejections, 0);
});
