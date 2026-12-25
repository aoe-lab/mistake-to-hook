// pi blocks an operation when a handler throws, so everything here catches its own errors.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, effectiveMode } from './adapters.mjs';
import { runChecks } from './engine.mjs';
import { fromTool, shellOf } from './operation.mjs';
import { recentUserWords } from './transcript.mjs';

const dir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** The entries of the current session, or null. Without them the user is still asked, only without a quote. */
const entries = (ctx) => {
  try {
    return ctx.sessionManager.getBranch();
  } catch {
    return null;
  }
};

export default function mistakeToHook(pi) {
  const notes = new Map();
  pi.on('tool_call', async (event, ctx) => {
    const tell = (text) => {
      try {
        if (ctx.hasUI) ctx.ui.notify(text, 'warning');
        else console.error(text);
      } catch {
        /* nothing left to report to */
      }
    };
    try {
      const op = fromTool('pi', event.toolName, event.input);
      if (!op) return undefined;
      const result = runChecks(dir, { ...op, client: 'pi', cwd: ctx.cwd, shell: op.shell ?? shellOf('pi') });
      const words = result.hits.filter((h) => h.kind === 'unauthorized').flatMap((h) => h.words);
      const quote = words.length ? recentUserWords('pi', entries(ctx), words) : null;
      const mode = effectiveMode('pi', result.mode, ctx.hasUI);
      const text = describe(result, mode, quote);
      if (text.user) tell(text.user);
      if (mode === 'deny') return { block: true, reason: text.agent };
      if (mode === 'ask' && !(await ctx.ui.confirm('Mistake to Hook', text.confirm)))
        return { block: true, reason: describe(result, 'deny', quote).agent };
      if (mode === 'note') {
        notes.set(event.toolCallId, text.agent);
        tell(text.agent);
      }
    } catch (e) {
      tell(`Mistake to Hook did not check this operation: ${String(e?.message ?? e).slice(0, 200)}`);
    }
    return undefined;
  });
  pi.on('tool_result', async (event) => {
    const note = notes.get(event.toolCallId);
    if (!note) return undefined;
    notes.delete(event.toolCallId);
    return { content: [...(event.content ?? []), { type: 'text', text: note }] };
  });
}
