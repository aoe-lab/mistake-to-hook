import { createRun, saveConsent } from '../../skills/mistake-to-hook/scripts/lib/run.mjs';
import { reviewMaterial } from '../../skills/mistake-to-hook/scripts/lib/material.mjs';
import { load, markScanned, recordVerdict, saveDraft, versionCode } from '../../skills/mistake-to-hook/scripts/lib/review-state.mjs';
import { GLOB, tempDir } from './install.mjs';

/** Gives the test its own private folder, a run over `h`, and the user's consent. */
export async function agreedRun(h, consent = {}) {
  process.env.MISTAKE_TO_HOOK_HOME = tempDir();
  process.env.SHELL = '/bin/zsh';
  const { run } = await createRun({ home: h, env: {}, days: 7 });
  saveConsent(run, consent);
  return run;
}
export const draft = (over = {}) => ({
  id: 'zsh-glob', title: 'Unmatched pattern', problem: 'zsh stops on a pattern without matches', source: GLOB.source, mode: 'deny', kind: 'syntax', clients: ['claude', 'codex'], types: ['shell'], known: [], errorPattern: 'no matches found', codeReview: { by: 'subagent', findings: [] },
  examples: [{ expect: 'hit', op: { client: 'claude', type: 'shell', shell: 'zsh', command: 'ls foo*' }, files: [] }, { expect: 'pass', op: { client: 'claude', type: 'shell', shell: 'zsh', command: 'ls foo*' }, files: ['foo1'] }],
  ...over,
});
export const PASS = { pass: true, reasons: ['fine'] };
export const FAIL = { pass: false, reasons: ['too broad'] };
export function makeSafe(d, run) { saveDraft(d, run); markScanned(d.id); return review(d.id, 'safety'); }
/** Hands the material to a reviewer and records the answer, like the skill does. */
export function review(id, stage, verdict = PASS, session = 'reviewer-1') { reviewMaterial(id, stage); return recordVerdict(id, stage, verdict && { version: versionCode(id, stage, load(id).state.hash), ...verdict }, session); }
