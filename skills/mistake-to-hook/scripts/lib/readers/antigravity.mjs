// Written from documentation and third-party descriptions; not yet checked against real sessions.
import fs from 'node:fs';
import path from 'node:path';
import { fromTool, shellOf } from '../../runtime/operation.mjs';
import { userText } from '../../runtime/transcript.mjs';
import { eachLine, timeOf } from './common.mjs';

export const root = (home) => path.join(home, '.gemini', 'antigravity-cli', 'brain');
export const accept = (p) => /[\\/]\.system_generated[\\/]logs[\\/]transcript\.jsonl$/.test(p);

const workspaces = new Map();
function workspaceOf(brain, id) {
  if (!workspaces.has(brain)) {
    const map = new Map();
    try { for (const l of fs.readFileSync(path.join(path.dirname(brain), 'history.jsonl'), 'utf8').split('\n')) { try { const o = JSON.parse(l); if (o.conversationId) map.set(o.conversationId, o.workspace ?? ''); } catch { /* skip */ } } } catch { /* optional file */ }
    workspaces.set(brain, map);
  }
  return workspaces.get(brain).get(id) ?? '';
}

export async function read(file, c) {
  const dir = path.resolve(file, '../../..'); const session = path.basename(dir); const cwd = workspaceOf(path.dirname(dir), session);
  const waiting = [];
  await eachLine(file, c, /"step_index"/, (o, n) => {
    if (typeof o.type !== 'string') return;
    c.known++;
    const base = { session, project: cwd, cwd, time: timeOf(o.created_at), line: n };
    const text = userText('antigravity', o);
    if (text) c.addMessage({ ...base, text });
    if (Array.isArray(o.tool_calls)) o.tool_calls.forEach((t, i) => {
      const id = t.id ?? `${session}:${o.step_index}:${i}`;
      const op = fromTool('antigravity', t.name, t.args);
      if (op) { c.addOp({ ...base, ...op, cwd: t.args?.Cwd ?? cwd, id, shell: shellOf('antigravity') }); waiting.push(id); }
    });
    else if (waiting.length && o.source === 'MODEL' && ['RUN_COMMAND', 'CODE_ACTION'].includes(o.type)) c.result(waiting.shift(), o.status !== 'ERROR' && !/exit code:? [1-9]/i.test(o.content ?? ''), String(o.content ?? ''));
  });
}
