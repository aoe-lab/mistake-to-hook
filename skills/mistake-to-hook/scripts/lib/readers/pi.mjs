import path from 'node:path';
import { contentText } from '../../runtime/human.mjs';
import { fromTool, shellOf } from '../../runtime/operation.mjs';
import { userText } from '../../runtime/transcript.mjs';
import { eachLine, timeOf } from './common.mjs';

export const root = (home, env) => path.join(env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent'), 'sessions');
export const accept = (p) => p.endsWith('.jsonl');

export async function read(file, c) {
  let session = path.basename(file, '.jsonl');
  let cwd = '';
  await eachLine(file, c, /"type":\s*"(?:session|message)"/, (o, n) => {
    if (o.type === 'session') {
      session = o.id ?? session;
      cwd = o.cwd ?? '';
      c.known++;
      return;
    }
    if (o.type !== 'message') return;
    c.known++;
    const base = { session, project: cwd, cwd, time: timeOf(o.timestamp), line: n };
    const text = userText('pi', o);
    if (text) c.addMessage({ ...base, text });
    if (o.message?.role === 'toolResult') c.result(o.message.toolCallId, o.message.isError !== true, contentText(o.message.content));
    for (const b of Array.isArray(o.message?.content) ? o.message.content : []) {
      if (b?.type === 'toolCall') {
        const t = fromTool('pi', b.name, b.arguments);
        if (t) c.addOp({ ...base, ...t, id: b.id, shell: t.shell ?? shellOf('pi') });
      }
    }
  });
}
