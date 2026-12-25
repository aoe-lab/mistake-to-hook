// Numbers of a replay, shared by the review and the final confirmation.
import { inHome, readJson, safeId } from './store.mjs';

export const replayFile = (id) => inHome('drafts', safeId(id), 'replay.json');
export const readReplay = (id) => readJson(replayFile(id));

const MAX_JUDGED = 200;
/** The hits the reviewer has to judge. From a very long list it gets an evenly spread part. */
export const toJudge = (list) =>
  list.length <= MAX_JUDGED ? list : Array.from({ length: MAX_JUDGED }, (_, i) => list[Math.floor((i * list.length) / MAX_JUDGED)]);
const answer = (judged, ref) => String(judged[ref]).toLowerCase();
export const notJudged = (judged, r) =>
  toJudge(r.pending)
    .filter((p) => !['correct', 'false', 'unknown'].includes(answer(judged, p.ref)))
    .map((p) => p.ref);

/**
 * Final numbers, using the reviewer's judgement for hits outside the known list.
 * A known occurrence where the script failed counts as missed and as an error.
 * `undetermined`: the files of that time are unknown. `unsure`: the reviewer could not decide. `notReviewed`: nobody looked at it.
 */
export function tally(id, judged = null, r = readReplay(id)) {
  const shown = toJudge(r.pending);
  const count = (v) => (judged ? shown.filter((p) => answer(judged, p.ref) === v).length : 0);
  const correct = count('correct');
  const wrong = count('false');
  return {
    correct: r.correct.length + correct,
    false: wrong,
    missed: r.missed.length,
    undetermined: r.undetermined.length,
    ...(judged
      ? { unsure: shown.length - correct - wrong, notReviewed: r.pending.length - shown.length }
      : { waitingForReviewer: r.pending.length }),
    errors: r.errors.length,
    normal: r.normal,
    operations: r.operations,
    outsideClients: r.outsideClients,
    estimated: r.estimated,
    medianMs: r.medianMs,
    maxMs: r.maxMs,
  };
}
