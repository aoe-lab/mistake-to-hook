// Decides which step a draft check may take next. Nothing here trusts the model's memory.
import fs from 'node:fs';
import { CLIENTS } from '../runtime/adapters.mjs';
import { sha256 } from '../runtime/engine.mjs';
import { notJudged, tally } from './tally.mjs';
import { inHome, KEEP_DAYS, readJson, safeId, writeFile, writeJson } from './store.mjs';

export const MAX_REVISIONS = 2;
const MODES = ['deny', 'ask', 'note'];
const KINDS = ['syntax', 'unauthorized'];

const file = (id, name) => inHome('drafts', safeId(id), name);
export const readSource = (id) => fs.readFileSync(file(id, 'check.js'), 'utf8');
export const readMeta = (id) => readJson(file(id, 'meta.json'));
export const readState = (id) => readJson(file(id, 'state.json'));
const save = (id, state) => {
  writeJson(file(id, 'state.json'), state);
  return state;
};

/** Covers the script and everything the reviewer and the user agree to with it. */
export const contentHash = (source, meta) => sha256(JSON.stringify([source, meta]));

/** The reviewer copies this code from the material, which proves what the verdict is about: the version and, for the effect, the replay. */
export const versionCode = (id, stage, hash) =>
  (stage === 'effect' ? sha256(hash + fs.readFileSync(file(id, 'replay.json'), 'utf8')) : hash).slice(0, 12);

export function validateDraft(d) {
  const fail = (m) => {
    throw new Error(`invalid draft: ${m}`);
  };
  safeId(d.id);
  if (!d.title || !d.problem || !d.source) fail('title, problem and source are required');
  if (!MODES.includes(d.mode)) fail(`mode must be one of ${MODES.join(', ')}`);
  if (!KINDS.includes(d.kind)) fail(`kind must be one of ${KINDS.join(', ')}`);
  if (!Array.isArray(d.clients) || !d.clients.length || d.clients.some((c) => !CLIENTS.includes(c)))
    fail(`clients must list some of ${CLIENTS.join(', ')}`);
  if (!Array.isArray(d.types) || !d.types.length || d.types.some((t) => !['shell', 'edit'].includes(t)))
    fail('types must list "shell", "edit" or both');
  if (d.kind === 'unauthorized' && !d.words?.length) fail('an unauthorized check needs words to find what the user said');
  if (!Array.isArray(d.known)) fail('known must list the operation ids of past occurrences');
  if (d.errorPattern) {
    try {
      RegExp(d.errorPattern);
    } catch {
      fail('errorPattern is not a valid pattern');
    }
  }
  const ex = d.examples ?? [];
  if (!ex.some((e) => e.expect === 'hit') || !ex.some((e) => e.expect === 'pass')) fail('examples need at least one "hit" and one "pass"');
  const review = d.codeReview;
  if (
    !review?.by ||
    !Array.isArray(review.findings) ||
    review.findings.some((f) => !f?.problem || !f.result) ||
    (review.by === 'none' && !review.reason)
  )
    fail('codeReview must say who reviewed the code ({ by, findings: [{ problem, result }] }), or { by: "none", reason, findings: [] }');
  for (const e of ex) if (!e.op?.type || !e.op?.client) fail('each example needs op.client and op.type');
}

/** Stores a new draft, or a revision of one that was sent back. */
export function saveDraft(d, runId) {
  validateDraft(d);
  const { source, ...meta } = { ...d, words: d.words ?? [], errorPattern: d.errorPattern ?? null, run: runId };
  const old = readJson(file(d.id, 'state.json'), null);
  // Revisions are counted across scans: a new scan does not make a rejected check better.
  const recent = old && (readMeta(d.id).run === runId || Date.parse(old.history.at(-1)?.at) > Date.now() - KEEP_DAYS * 86400000);
  if (old?.stage === 'dropped' && recent)
    throw new Error(
      `"${d.id}" was dropped after ${MAX_REVISIONS} revisions; tell the user, and do not bring it back under another id unless they ask`,
    );
  const carried = recent && old.stage !== 'installed' ? old : null;
  writeFile(file(d.id, 'check.js'), source);
  writeJson(file(d.id, 'meta.json'), meta);
  return save(d.id, {
    stage: 'draft',
    hash: contentHash(source, meta),
    rejections: carried?.rejections ?? 0,
    session: carried?.session ?? null,
    history: old?.history ?? [],
    verdicts: {},
  });
}

/** Loads a draft and returns it to "draft" when its content no longer matches what was reviewed. */
export function load(id) {
  const source = readSource(id);
  const meta = readMeta(id);
  let state = readState(id);
  const hash = contentHash(source, meta);
  if (state.stage !== 'dropped' && state.hash !== hash)
    state = save(id, {
      ...state,
      stage: 'draft',
      hash,
      verdicts: {},
      history: [...state.history, { at: new Date().toISOString(), event: 'content changed' }],
    });
  return { source, meta, state };
}

export function requireStage(id, stages, action) {
  const d = load(id);
  if (!stages.includes(d.state.stage))
    throw new Error(`cannot ${action} "${id}": it is at "${d.state.stage}", expected ${stages.map((s) => `"${s}"`).join(' or ')}`);
  return d;
}

export function reject(id, by, reasons) {
  const { state } = load(id);
  const rejections = state.rejections + 1;
  return save(id, {
    ...state,
    rejections,
    stage: rejections > MAX_REVISIONS ? 'dropped' : 'draft',
    verdicts: {},
    scanned: null,
    material: {},
    history: [...state.history, { at: new Date().toISOString(), event: 'rejected', by, reasons }],
  });
}

export const STAGE_BEFORE = { safety: 'draft', effect: 'replayed' };

/** Records a reviewer's verdict: { version, pass, reasons, judged?, missedReason?, notCovered? }. */
export function recordVerdict(id, stage, verdict, session) {
  if (!STAGE_BEFORE[stage]) throw new Error('stage must be "safety" or "effect"');
  const { state, meta } = requireStage(id, [STAGE_BEFORE[stage]], `record the ${stage} review of`);
  if (stage === 'safety' && state.scanned !== state.hash) throw new Error(`run the local scan of "${id}" first: save the draft again`);
  if (state.material?.[stage] !== state.hash)
    throw new Error(`create the ${stage} review material of "${id}" again: the reviewer has not seen this version`);
  if (!session) throw new Error('the reviewer session id is required');
  if (stage === 'effect' && state.session !== session) {
    save(id, { ...state, stage: 'draft', session: null, verdicts: {} });
    throw new Error('the effect review must continue the safety review session; the check went back to the safety review');
  }
  const wellFormed =
    verdict &&
    typeof verdict.pass === 'boolean' &&
    Array.isArray(verdict.reasons) &&
    verdict.reasons.length > 0 &&
    verdict.reasons.every((r) => typeof r === 'string') &&
    (verdict.judged === undefined || verdict.judged === null || (typeof verdict.judged === 'object' && !Array.isArray(verdict.judged)));
  const uncovered = stage === 'effect' && verdict?.pass === true && meta.kind === 'unauthorized' && !Array.isArray(verdict.notCovered);
  if (!wellFormed) return reject(id, stage, ['the verdict was not in the required format']);
  if (verdict.version !== versionCode(id, stage, state.hash))
    throw new Error(
      `the verdict does not carry the version code of the current ${stage} material of "${id}", so nothing was recorded; send the reviewer the current file again`,
    );
  if (uncovered) return reject(id, stage, ['the verdict does not list the forms that are not covered (notCovered)']);
  if (!verdict.pass) {
    save(id, { ...state, session });
    return reject(id, stage, verdict.reasons);
  }
  if (stage === 'effect') {
    const r = readJson(file(id, 'replay.json'));
    if (r.hash !== state.hash) throw new Error(`replay "${id}" again: its content changed`);
    const open = notJudged(verdict.judged ?? {}, r);
    if (open.length)
      throw new Error(
        `the verdict does not judge ${open.length} hit(s) of "${id}", so nothing was recorded; ask the same reviewer to add them to "judged" as correct, false or unknown: ${open.slice(0, 20).join(', ')}${open.length > 20 ? ', …' : ''}`,
      );
    if (tally(id, verdict.judged ?? {}, r).false && !verdict.falseReason)
      return reject(id, stage, ['normal operations were stopped and the verdict does not say why that is acceptable (falseReason)']);
    if (r.missed.length && !verdict.missedReason)
      return reject(id, stage, [`${r.missed.length} known occurrence(s) were missed and the verdict gives no reason`]);
  }
  return save(id, {
    ...state,
    session,
    stage: stage === 'safety' ? 'safe' : 'ready',
    verdicts: { ...state.verdicts, [stage]: verdict },
    ...(stage === 'effect' ? { tally: tally(id, verdict.judged ?? {}) } : {}),
  });
}

/** Refuses to continue when the draft is no longer the version the caller worked with. */
function current(id, hash) {
  const { state } = load(id);
  if (state.hash !== hash) throw new Error(`"${id}" was changed by someone else in the meantime; start again from its new version`);
  return state;
}
export const markScanned = (id, hash = load(id).state.hash) => save(id, { ...current(id, hash), scanned: hash });
export const markMaterial = (id, stage, hash) => {
  const s = current(id, hash);
  return save(id, { ...s, material: { ...s.material, [stage]: hash } });
};
export function setStage(id, stage, hash) {
  const s = current(id, hash);
  return save(id, { ...s, stage, material: stage === 'replayed' ? { safety: s.material?.safety } : s.material });
}
