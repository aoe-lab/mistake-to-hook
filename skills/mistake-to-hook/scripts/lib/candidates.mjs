// Picks what the model reads: repeated errors, and every user message with the operations before it.
import { historyOf, seen, seenLine } from './seen.mjs';
import { inHome, readJson, writeJson } from './store.mjs';

export const BATCH_LIMIT = 100000;
const ERRORS_FIRST = 0.5; // share of the first batch for repeated errors; the rarest ones follow after it
const HEADINGS = 500; // room for the headings and the notice around the text
const SEPARATOR = 2;
const OPS_PER_TURN = 3;
const OPS_BEFORE_CORRECTION = 15;
const OVERLAP_TURNS = 4;
const TURNS_PER_PART = 40;
const PART_LIMIT = BATCH_LIMIT / 2; // with the shared turns, a part always fits into one batch
export const CUES =
  /不要|别再|不能|不对|错了|搞错|为什么又|怎么又|说过|禁止|以后|没让|谁让|不应该|重新|撤销|\b(?:no|don'?t|stop|wrong|never|again|instead|why did|shouldn'?t|revert|undo|not what|told you|always)\b/i;

const cut = (t, n) => {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

// "(eval):1: ", "zsh:1: " and "/bin/bash: line 1: " name the shell of one client, not the error.
const SHELL_PREFIX = /^(?:\(eval\)|(?:\S*\/)?(?:zsh|bash|sh|dash))(?::\s*(?:line )?\d+)?:\s*/;
export function errorKey(op) {
  const lines = op.output
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const line =
    lines.find((l) => /error|not found|no matches|denied|not permitted|cannot|can't|fail|blocked|invalid|refused/i.test(l)) ??
    lines[0] ??
    '';
  return `${op.type}:${line
    .replace(SHELL_PREFIX, '')
    .replace(/(["'`]).*?\1/g, '<q>')
    .replace(/(?:[A-Za-z]:)?[~.]?[\\/][^\s:,;)]+/g, '<path>')
    .replace(/\b[0-9a-f]{7,}\b/gi, '<hex>')
    .replace(/\d+/g, '<n>')
    .replace(/(no matches found:).*/i, '$1 <pattern>')
    .slice(0, 160)}`;
}

export function errorGroups(ops) {
  const groups = new Map();
  for (const o of ops) {
    if (o.ok !== false || !o.output) continue;
    const key = errorKey(o);
    if (!groups.has(key)) groups.set(key, { key, ops: [], sessions: new Set() });
    const g = groups.get(key);
    g.ops.push(o);
    g.sessions.add(o.session);
  }
  return [...groups.values()].filter((g) => g.sessions.size >= 2).sort((a, b) => b.ops.length - a.ops.length);
}

/** One line for an operation. An edit shows the start of its new text. */
const line = (o, n) =>
  o.type === 'edit'
    ? cut(`edit ${o.files.map((f) => `${f.path}${f.text ? ` => ${cut(f.text, Math.floor(n / 2))}` : ''}`).join(', ')}`, n * 2)
    : cut(o.command, n);

/** Splits each session into parts of consecutive turns; neighbouring parts share a few turns. */
function conversationParts({ ops, messages }) {
  const sessions = new Map();
  const at = (r) => {
    const k = `${r.client}:${r.session}`;
    if (!sessions.has(k)) sessions.set(k, { client: r.client, session: r.session, project: r.project, items: [] });
    return sessions.get(k).items;
  };
  for (const o of ops) at(o).push({ line: o.line, time: o.time, op: o });
  for (const m of messages) at(m).push({ line: m.line, time: m.time, message: m });
  const parts = [];
  for (const s of sessions.values()) {
    if (!s.items.some((i) => i.message)) continue;
    s.items.sort((a, b) => a.time - b.time || a.line - b.line || (a.op ? -1 : 1)); // subagents write to files of their own, so lines of one session can overlap
    const turns = [];
    let before = [];
    for (const i of s.items) {
      if (i.op) before.push(i.op);
      else {
        turns.push({ before, message: i.message });
        before = [];
      }
    }
    const shownTurns = turns.map((t) => {
      const shown = t.before.slice(CUES.test(t.message.text) ? -OPS_BEFORE_CORRECTION : -OPS_PER_TURN);
      const hidden = t.before.length - shown.length;
      return [
        ...(hidden ? [`(${hidden} earlier operations not shown)`] : []),
        ...shown.map((o) => `[${o.ref}${o.ok === false ? ' failed' : ''}] ${line(o, 160)}`),
        `USER: ${t.message.text}`,
      ].join('\n');
    });
    for (let i = 0, end; i < turns.length; i = end) {
      let size = 0;
      end = i;
      while (end < turns.length && end - i < TURNS_PER_PART && (end === i || size + shownTurns[end].length < PART_LIMIT))
        size += shownTurns[end++].length + 1;
      const own = turns.slice(i, end);
      const text = [
        `## ${s.client} | ${s.project} | session ${s.session.slice(0, 8)}`,
        ...shownTurns.slice(Math.max(0, i - OVERLAP_TURNS), end),
      ].join('\n');
      parts.push({ text, messages: own.length, cues: own.filter((t) => CUES.test(t.message.text)).length });
    }
  }
  return parts.sort((a, b) => b.cues / b.messages - a.cues / a.messages || b.cues - a.cues);
}

/** Keys saved before the shell's name was left out of them still match. */
const currentKey = (key) => key.replace(/^(shell:)(?:(?:\(eval\)|zsh|bash|sh|dash)(?::\s*(?:line )?<n>)?|<path>: line <n>):\s*/, '$1');

export function buildBatches(records, ignored = []) {
  const skip = new Map(ignored.flatMap((i) => i.keys.map((k) => [currentKey(k), i.title])));
  const groups = errorGroups(records.ops);
  const history = historyOf(records.ops);
  const errors = groups.map((g) =>
    [
      `- ${g.ops.length} times in ${g.sessions.size} sessions${skip.has(g.key) ? ` | IGNORED by the user as "${skip.get(g.key)}"` : ''} | key: ${g.key}`,
      `  operations: ${g.ops
        .slice(0, 200)
        .map((o) => o.ref)
        .join(' ')}`,
      ...seen(history, g.ops).map((s) => `  ${seenLine(s)}`),
      ...g.ops.slice(0, 3).map((o) => `  e.g. [${o.ref}] ${o.client} ${o.shell} | ${line(o, 300)}\n    => ${cut(o.output, 300)}`),
    ].join('\n'),
  );
  const talk = conversationParts(records).map((p) => ({ ...p, kind: 'talk' }));
  const first = [];
  const rare = [];
  let size = 0;
  // The first batch is often the only one that is read, so it always holds a conversation too.
  const room = talk.length ? Math.min(BATCH_LIMIT * ERRORS_FIRST, BATCH_LIMIT - HEADINGS - SEPARATOR - talk[0].text.length) : Infinity;
  for (const text of errors) {
    size += text.length + SEPARATOR;
    (size <= room ? first : rare).push({ text, messages: 0, kind: 'error' });
  }
  const batches = [];
  let current = null;
  const blocks = [...first, ...talk];
  while (blocks.length) {
    const b = blocks.shift();
    if (rare.length && b.kind === 'talk' && current && current.characters + SEPARATOR + b.text.length > BATCH_LIMIT) {
      blocks.unshift(...rare.splice(0), b);
      continue;
    }
    if (!current || (current.characters + SEPARATOR + b.text.length > BATCH_LIMIT && current.blocks.length)) {
      current = { blocks: [], characters: HEADINGS, messages: 0 };
      batches.push(current);
    }
    current.blocks.push({ ...b, text: b.text.slice(0, BATCH_LIMIT - HEADINGS - SEPARATOR) });
    current.characters += SEPARATOR + current.blocks.at(-1).text.length;
    current.messages += b.messages;
    if (!blocks.length && rare.length) blocks.push(...rare.splice(0));
  }
  return batches;
}

export function renderBatch(batches, n, ignored = []) {
  const b = batches[n - 1];
  if (!b) throw new Error(`there is no batch ${n}; this run has ${batches.length}`);
  const rest = batches.slice(n);
  const pick = (k) =>
    b.blocks
      .filter((x) => x.kind === k)
      .map((x) => x.text)
      .join('\n\n') || '(none)';
  return {
    batch: n,
    batches: batches.length,
    messages: b.messages,
    characters: b.characters,
    totalMessages: batches.reduce((s, x) => s + x.messages, 0),
    remainingMessages: rest.reduce((s, x) => s + x.messages, 0),
    remainingCharacters: rest.reduce((s, x) => s + x.characters, 0),
    ignored: ignored.map(({ id, title, problem }) => ({ id, title, problem })),
    text: `# Repeated errors\n\n${pick('error')}\n\n# Conversations\n\n${pick('talk')}`,
  };
}

/** Looks up operations that a batch did not show. */
export function findOps({ ops }, { session = '', match = '', refs = [], from = 1, limit = 200 }) {
  if (refs.length) {
    // everything that was stored about these operations
    const wanted = new Set(refs);
    const found = ops.filter((o) => wanted.has(o.ref));
    if (found.length !== wanted.size) throw new Error('some operation ids are not in this run');
    return {
      count: found.length,
      shown: found.length,
      text: found
        .map((o) =>
          [
            `[${o.ref}] ${o.client} ${o.session.slice(0, 8)} | folder: ${o.cwd} | ${o.ok === null ? 'result unknown' : o.ok ? 'ok' : 'failed'}`,
            ...(o.type === 'edit' ? o.files.map((f) => `edit ${f.path}\n${f.text}`) : [o.command]),
            `=> ${o.output}`,
          ].join('\n'),
        )
        .join('\n\n'),
    };
  }
  const wanted = match.toLowerCase();
  const found = ops.filter(
    (o) =>
      o.session.startsWith(session) &&
      `${o.command}\n${o.files.map((f) => `${f.path}\n${f.text}`).join('\n')}`.toLowerCase().includes(wanted),
  );
  const page = found.slice(from - 1, from - 1 + limit);
  const next = from + page.length;
  const more = next <= found.length ? `\n(${found.length - next + 1} more are not shown; continue with --from ${next})` : '';
  return {
    count: found.length,
    shown: page.length,
    text:
      page.map((o) => `[${o.ref}${o.ok === false ? ' failed' : ''}] ${o.client} ${o.session.slice(0, 8)} ${line(o, 300)}`).join('\n') +
      more,
  };
}

const listFile = () => inHome('ignored.json');
export const readIgnored = () => readJson(listFile(), []);
export function addIgnored({ title, problem, keys = [] }) {
  if (!title || !problem) throw new Error('title and problem are required');
  const list = readIgnored();
  const id = `i${Math.max(0, ...list.map((i) => Number(i.id.slice(1)))) + 1}`;
  writeJson(listFile(), [...list, { id, title, problem, keys, added: new Date().toISOString() }]);
  return id;
}
export function removeIgnored(id) {
  const list = readIgnored();
  if (!list.some((i) => i.id === id)) throw new Error(`nothing ignored has the id "${id}"`);
  writeJson(
    listFile(),
    list.filter((i) => i.id !== id),
  );
}
