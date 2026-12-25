import path from 'node:path';
import { contentText } from '../../runtime/human.mjs';
import { fromTool, shellOf } from '../../runtime/operation.mjs';
import { userText } from '../../runtime/transcript.mjs';
import { eachLine, timeOf } from './common.mjs';

export const root = (home, env) => path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
export const accept = (p) => p.endsWith('.jsonl');

export async function read(file, c) {
  const session = path.basename(file, '.jsonl');
  await eachLine(file, c, /"tool_use"|"tool_result"|"type":\s*"user"/, (o, n) => {
    if (o.type !== 'user' && o.type !== 'assistant') return;
    c.known++;
    const base = {
      session: o.sessionId ?? session,
      project: o.cwd ?? '',
      cwd: o.cwd ?? '',
      time: timeOf(o.timestamp),
      line: n,
      version: o.version,
    };
    c.start(base.session, base.cwd, base.session === session);
    const text = userText('claude', o);
    if (text) c.addMessage({ ...base, text });
    for (const b of Array.isArray(o.message?.content) ? o.message.content : []) {
      if (b?.type === 'tool_use') {
        const t = fromTool('claude', b.name, b.input);
        if (t) c.addOp({ ...base, ...t, id: b.id, shell: t.shell ?? shellOf('claude') });
      }
      if (b?.type === 'tool_result') c.result(b.tool_use_id, b.is_error !== true, contentText(b.content));
    }
  });
}
