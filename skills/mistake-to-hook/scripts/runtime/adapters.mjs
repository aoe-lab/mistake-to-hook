// Converts each client's hook input into an operation, and a result into that client's output.
import { fromTool, shellOf } from './operation.mjs';

export const CLIENTS = ['claude', 'codex', 'antigravity', 'pi'];
export const CAN_ASK = { claude: true, codex: false, antigravity: true, pi: true };
export const CAN_NOTE = { claude: true, codex: true, antigravity: false, pi: true };

/** Returns { op, transcript }; op is null when no check applies to this kind of tool. */
export function parseInput(client, i) {
  const [name, input, cwd, transcript] =
    client === 'antigravity'
      ? [i.toolCall?.name, i.toolCall?.args, i.toolCall?.args?.Cwd ?? i.cwd ?? i.workspacePaths?.[0], i.transcriptPath]
      : [i.tool_name, i.tool_input, i.cwd, i.transcript_path];
  if (typeof name !== 'string') throw new Error('the hook input has no tool name');
  const op = fromTool(client, name, input);
  return { op: op && { ...op, client, cwd: cwd ?? '', shell: op.shell ?? shellOf(client) }, transcript: transcript ?? null };
}

const STOP =
  "This needs the user's own authorization. Stop here and ask the user to handle it. Do not reach the same result with another command.";
const RETRY = 'Fix the command as described and try again.';

export function effectiveMode(client, mode, hasUI = true) {
  if (mode === 'ask' && (!CAN_ASK[client] || !hasUI)) return 'deny';
  return mode;
}

/** Builds the texts for a result: `agent` goes to the model, `user` to the person. */
export function describe(result, mode, quote) {
  const list = result.hits.map((h) => `${h.title}: ${h.reason}`).join('\n');
  const unauthorized = result.hits.some((h) => h.kind === 'unauthorized');
  const said = unauthorized
    ? quote
      ? `You recently said: "${quote}"`
      : 'No related message from you could be found in the recent part of this session.'
    : '';
  const problem = result.problems.length ? `Mistake to Hook: ${result.problems.join('; ')}` : '';
  const agent = mode === 'deny' ? `${list}\n${unauthorized ? STOP : RETRY}` : list;
  return { agent, confirm: [list, said].filter(Boolean).join('\n'), user: problem };
}

/** JSON to print for the client, or null to print nothing. */
export function formatOutput(client, result, quote) {
  const mode = effectiveMode(client, result.mode);
  const text = describe(result, mode, quote);
  if (client === 'antigravity') {
    if (mode === 'deny') return { decision: 'deny', reason: [text.agent, text.user].filter(Boolean).join('\n') };
    if (mode === 'ask') return { decision: 'force_ask', reason: [text.confirm, text.user].filter(Boolean).join('\n') };
    return { decision: 'allow', ...(text.user ? { reason: text.user } : {}) };
  }
  const specific = { hookEventName: 'PreToolUse' };
  if (mode === 'deny') Object.assign(specific, { permissionDecision: 'deny', permissionDecisionReason: text.agent });
  if (mode === 'ask') Object.assign(specific, { permissionDecision: 'ask', permissionDecisionReason: text.confirm });
  if (mode === 'note') specific.additionalContext = text.agent;
  const user = [mode === 'note' ? text.agent : '', text.user].filter(Boolean).join('\n');
  if (!mode && !user) return null;
  return { ...(user ? { systemMessage: user } : {}), ...(mode ? { hookSpecificOutput: specific } : {}) };
}
