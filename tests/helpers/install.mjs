import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../skills/mistake-to-hook/scripts/runtime/engine.mjs';

// With one of these set, a test would change the real settings of a client.
for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) delete process.env[k];

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const RUNTIME = path.join(ROOT, 'skills/mistake-to-hook/scripts/runtime');
export const fixture = (name) => fs.readFileSync(path.join(ROOT, 'tests/fixtures', name), 'utf8');
const temps = [];
process.on('exit', () => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });
export const tempDir = () => { const d = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'm2h-')); temps.push(d); return d; };
process.env.MISTAKE_TO_HOOK_HOME = tempDir(); // no test may write to the real folder, also when it runs alone

export const GLOB = { id: 'zsh-glob', title: 'Unmatched wildcard', mode: 'deny', kind: 'syntax', words: [], source: fixture('checks/zsh-glob.js') };
export const MERGE = { id: 'pr-merge', title: 'Merge without approval', mode: 'ask', kind: 'unauthorized', words: ['merge', '合并'], source: fixture('checks/pr-merge.js') };

export const scriptName = (c) => `${c.id}.${sha256(c.source).slice(0, 12)}.js`;
/** Lays out an installed directory the way the installer does. */
export function installed(checks) {
  const dir = tempDir();
  fs.cpSync(RUNTIME, path.join(dir, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'checks'));
  for (const c of checks) fs.writeFileSync(path.join(dir, 'checks', scriptName(c)), c.source);
  fs.writeFileSync(path.join(dir, 'registry.json'), JSON.stringify({ version: 1, checks: checks.map(({ source, ...c }) => ({ types: ['shell', 'edit'], clients: ['claude', 'codex', 'antigravity', 'pi'], enabled: true, ...c, sha256: sha256(source), file: scriptName({ id: c.id, source }) })) }));
  return dir;
}

export function runHook(dir, client, input, env = {}) {
  const r = spawnSync(process.execPath, [path.join(dir, 'runtime/hook.mjs'), client], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: { ...process.env, SHELL: '/bin/zsh', ...env } });
  return { code: r.status, json: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr };
}

export const hookInput = (client, command, cwd, transcript = null) => (client === 'antigravity'
  ? { toolCall: { name: 'run_command', args: { CommandLine: command } }, cwd, workspacePaths: [cwd], transcriptPath: transcript, hookEventName: 'PreToolUse' }
  : { tool_name: 'Bash', tool_input: { command }, cwd, transcript_path: transcript, hook_event_name: 'PreToolUse' });
