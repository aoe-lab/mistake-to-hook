// Numbers of a replay, shared by the review and the final confirmation.
import { inHome, readJson, safeId } from './store.mjs';

export const replayFile = (id) => inHome('drafts', safeId(id), 'replay.json');
export const readReplay = (id) => readJson(replayFile(id));

/**
 * Final numbers, using the reviewer's judgement for hits outside the known list.
 * A known occurrence where the script failed counts as missed and as an error.
 */
export function tally(id, judged = {}, r = readReplay(id)) {
  const count = (v) => r.pending.filter((p) => String(judged[p.ref] ?? 'unknown').toLowerCase() === v).length;
  const correct = count('correct'); const wrong = count('false');
  return {
    correct: r.correct.length + correct, false: wrong, missed: r.missed.length,
    undetermined: r.undetermined.length + r.pending.length - correct - wrong,
    errors: r.errors.length, normal: r.normal, operations: r.operations, outsideClients: r.outsideClients, estimated: r.estimated, medianMs: r.medianMs, maxMs: r.maxMs,
  };
}
