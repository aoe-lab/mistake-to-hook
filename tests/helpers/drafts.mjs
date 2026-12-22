import { createRun, saveConsent } from '../../skills/mistake-to-hook/scripts/lib/run.mjs';
import { markScanned, recordVerdict, saveDraft } from '../../skills/mistake-to-hook/scripts/lib/review-state.mjs';
import { GLOB } from './install.mjs';
import { tempDir } from './install.mjs';

/** Gives the test its own private folder, a run over `h`, and the user's consent. */
export async function agreedRun(h, consent = {}) {
  process.env.MISTAKE_TO_HOOK_HOME = tempDir();
  const { run } = await createRun({ home: h, env: {}, days: 7 });
  saveConsent(run, consent);
  return run;
}
export const draft = (over = {}) => ({
  id: 'zsh-glob', title: 'Unmatched pattern', problem: 'zsh stops on a pattern without matches', source: GLOB.source, mode: 'deny', kind: 'syntax', clients: ['claude', 'codex'], types: ['shell'], known: [], errorPattern: 'no matches found',
  examples: [{ expect: 'hit', op: { client: 'claude', type: 'shell', command: 'ls foo*' }, files: [] }, { expect: 'pass', op: { client: 'claude', type: 'shell', command: 'ls foo*' }, files: ['foo1'] }],
  ...over,
});
export const PASS = { pass: true, reasons: ['fine'] };
export const FAIL = { pass: false, reasons: ['too broad'] };
export function makeSafe(d, run) { saveDraft(d, run); markScanned(d.id); return recordVerdict(d.id, 'safety', PASS, 'reviewer-1'); }
