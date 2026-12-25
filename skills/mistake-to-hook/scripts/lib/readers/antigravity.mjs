// Checked against a few real sessions: the result of call number i in step n is the record with step index n + 1 + i.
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
    try {
      for (const l of fs.readFileSync(path.join(path.dirname(brain), 'history.jsonl'), 'utf8').split('\n')) {
        try {
          const o = JSON.parse(l);
          if (o.conversationId) map.set(o.conversationId, o.workspace ?? '');
        } catch {
          /* skip */
        }
      }
    } catch {
      /* optional file */
    }
    workspaces.set(brain, map);
  }
  return workspaces.get(brain).get(id) ?? '';
}

export async function read(file, c) {
  const dir = path.resolve(file, '../../..');
  const session = path.basename(dir);
  const cwd = workspaceOf(path.dirname(dir), session);
  const waiting = new Map();
  await eachLine(file, c, /"step_index"/, (o, n) => {
    if (typeof o.type !== 'string') return;
    c.known++;
    const base = { session, project: cwd, cwd, time: timeOf(o.created_at), line: n };
    const text = userText('antigravity', o);
    if (text) c.addMessage({ ...base, text });
    if (Array.isArray(o.tool_calls) && o.tool_calls.length)
      o.tool_calls.forEach((t, i) => {
        const id = t.id ?? `${session}:${o.step_index}:${i}`;
        const op = fromTool('antigravity', t.name, t.args);
        const folder = t.args?.Cwd || cwd;
        c.start(session, cwd || folder, true); // the history file may not name the session
        if (op) {
          c.addOp({ ...base, ...op, cwd: folder, id, shell: shellOf('antigravity') });
          waiting.set(o.step_index + 1 + i, id);
        }
      });
    else if (waiting.has(o.step_index) && o.source === 'MODEL' && o.type !== 'PLANNER_RESPONSE' && o.status !== 'RUNNING')
      c.result(
        waiting.get(o.step_index),
        typeof o.exit_code === 'number' ? o.exit_code === 0 : o.status !== 'ERROR' && !/exit code:? [1-9]/i.test(o.content ?? ''),
        String(o.content ?? ''),
      );
  });
}
