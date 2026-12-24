// Builds made-up session files in a temporary home folder.
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from './install.mjs';

export const NOW = Date.now();
let clock = 0;
const iso = () => new Date(NOW - 3600000 + (clock += 1000)).toISOString();
const write = (file, lines) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'); return file; };

export const home = () => tempDir();
let ids = 0;
/** steps: ['user text'] or { cmd, out, fail } or { edit: path, text } */
export function claudeSession(h, name, project, steps, version) {
  const base = () => ({ sessionId: name, cwd: project, timestamp: iso(), version });
  const lines = steps.flatMap((s) => {
    if (typeof s === 'string') return [{ ...base(), type: 'user', message: { role: 'user', content: s } }];
    const id = `toolu_${++ids}`;
    const use = s.edit ? { name: 'Edit', input: { file_path: s.edit, old_string: 'a', new_string: s.text ?? 'b' } } : { name: 'Bash', input: { command: s.cmd } };
    return [{ ...base(), type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, ...use }] } }, { ...base(), type: 'user', toolUseResult: {}, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: s.out ?? '', is_error: !!s.fail }] } }];
  });
  return write(path.join(h, '.claude/projects', project.replace(/[^a-z0-9]/gi, '-'), `${name}.jsonl`), lines);
}
export const codexSession = (h, name, cwd, payloads, version) => write(path.join(h, '.codex/sessions/2026/12/22', `rollout-${name}.jsonl`), [{ timestamp: iso(), type: 'session_meta', payload: { id: name, cwd, cli_version: version } }, ...payloads.map((payload) => ({ timestamp: iso(), type: 'response_item', payload }))]);
export const piSession = (h, name, cwd, messages) => write(path.join(h, '.pi/agent/sessions/x', `${name}.jsonl`), [{ type: 'session', version: 3, id: name, timestamp: iso(), cwd }, ...messages.map((message) => ({ type: 'message', id: `m${++ids}`, timestamp: iso(), message }))]);
export const agySession = (h, name, steps) => write(path.join(h, '.gemini/antigravity-cli/brain', name, '.system_generated/logs/transcript.jsonl'), steps.map((s, i) => ({ step_index: i, status: 'DONE', created_at: iso(), ...s })));
export const rawFile = write;
export const noMatch = (p) => ({ cmd: `ls ${p}`, out: `Exit code 1\n(eval):1: no matches found: ${p}`, fail: true });
