// Where each client keeps its hooks, and how this project's single entry looks there.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TOOLS } from '../runtime/operation.mjs';

export const TIMEOUT_SECONDS = 10;
const NAME = 'mistake-to-hook';
const MATCHERS = {
  claude: TOOLS.claude.join('|'),
  codex: `^(${TOOLS.codex.join('|')})$`,
  antigravity: `^(${TOOLS.antigravity.join('|')})$`,
};
const PI_MARK = '// Added by Mistake to Hook.';
const windows = process.platform === 'win32';

export function configFile(client, level, project, { home = os.homedir(), env = process.env } = {}) {
  const user = level === 'user';
  if (client === 'claude')
    return user
      ? path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json')
      : path.join(project, '.claude', 'settings.json');
  if (client === 'codex')
    return user ? path.join(env.CODEX_HOME || path.join(home, '.codex'), 'hooks.json') : path.join(project, '.codex', 'hooks.json');
  if (client === 'antigravity')
    return user ? path.join(home, '.gemini', 'config', 'hooks.json') : path.join(project, '.agents', 'hooks.json');
  if (client === 'pi')
    return user
      ? path.join(env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent'), 'extensions', `${NAME}.js`)
      : path.join(project, '.pi', 'extensions', `${NAME}.js`);
  throw new Error(`unknown client "${client}"`);
}

/** Prefers a link on PATH that leads to this Node.js, because it survives upgrades. */
export function nodePath(env = process.env) {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir) || /fnm_multishells|[\\/]node_modules[\\/]/.test(dir)) continue;
    const file = path.join(dir, windows ? 'node.exe' : 'node');
    try {
      if (fs.realpathSync(file) === fs.realpathSync(process.execPath)) return file;
    } catch {
      /* not here */
    }
  }
  return process.execPath;
}

/** Homes of version managers, and unlinked Homebrew versions, hold the version in the path. */
export const pinned = (node) => /[\\/]v?\d+(?:\.\d+)+[\\/]/.test(node);

const quote = (s) => `"${s.replace(/(["\\$`])/g, windows ? '$1' : '\\$1')}"`;

// How the entries of a project name the hook script.
const FROM_HERE = '.mistake-to-hook/runtime/hook.mjs';
const FROM_ROOT = `"$(git rev-parse --show-toplevel 2>/dev/null || pwd)/${FROM_HERE}"`;
const FROM_AGENTS = `../${FROM_HERE}`; // Antigravity starts a hook in the folder of its hooks.json
const FROM_CLAUDE = `\${CLAUDE_PROJECT_DIR}/${FROM_HERE}`;

/** The entry for a client. Project entries contain no path of this computer. */
export function entryFor(client, level, dir, node = nodePath()) {
  const user = level === 'user';
  const hook = path.join(dir, 'runtime', 'hook.mjs');
  if (client === 'pi')
    return `${PI_MARK} Ask your agent to uninstall it, or delete this file.\nexport { default } from ${JSON.stringify(user ? pathToFileURL(path.join(dir, 'runtime', 'pi-extension.js')).href : '../../.mistake-to-hook/runtime/pi-extension.js')};\n`;
  if (client === 'claude')
    return {
      matcher: MATCHERS.claude,
      hooks: [{ type: 'command', command: user ? node : 'node', args: [user ? hook : FROM_CLAUDE, 'claude'], timeout: TIMEOUT_SECONDS }],
    };
  const handler = { type: 'command', timeout: TIMEOUT_SECONDS };
  if (user) handler.command = `${windows ? 'node' : quote(node)} ${quote(hook)} ${client}`;
  else if (client === 'codex') Object.assign(handler, { command: `node ${FROM_ROOT} codex`, commandWindows: `node ${FROM_HERE} codex` });
  else handler.command = `node ${FROM_AGENTS} antigravity`;
  return { matcher: MATCHERS[client], hooks: [handler] };
}

const BOM = /^\uFEFF/;
/** Numbers JavaScript would write differently, such as 12345678901234567890 or 1.0, keep their text. */
const keepNumbers = (key, value, context) =>
  typeof value === 'number' && context?.source !== undefined && String(value) !== context.source ? JSON.rawJSON(context.source) : value;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function parse(text, file) {
  let data;
  try {
    data = JSON.parse(text.replace(BOM, ''), keepNumbers);
  } catch (e) {
    throw new Error(`${file} is not valid JSON, so nothing was changed: ${e.message}`);
  }
  if (!isObject(data)) throw new Error(`${file} does not contain a JSON object, so nothing was changed`);
  return data;
}
const print = (data, before) => {
  const indent = /^[ \t]+(?=")/m.exec(before ?? '')?.[0] ?? '  ';
  const text =
    (before?.match(BOM)?.[0] ?? '') + JSON.stringify(data, null, indent) + (before === null || before.endsWith('\n') ? '\n' : '');
  return before?.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text;
};
/**
 * Position of our handler as [group, handler], or null. Other handlers in the same group belong to the user.
 * A command that runs our script together with something else was changed by the user, so nothing touches it.
 */
function locate(list, dir) {
  if (list.some((g) => isObject(g) && Array.isArray(g.hooks) && g.hooks.some((x) => mentionsOurs(x, dir) && !isOurs(x, dir))))
    throw new Error(
      'a hook entry runs the Mistake to Hook script in a command that was edited by hand or belongs to another folder, so nothing was changed; restore or remove that entry yourself, then try again',
    );
  for (const [g, group] of list.entries()) {
    const h = isObject(group) && Array.isArray(group.hooks) ? group.hooks.findIndex((x) => isOurs(x, dir)) : -1;
    if (h >= 0) return [g, h];
  }
  return null;
}
const slashes = (v) => String(v ?? '').replace(/\\+/g, '/');
const mentionsOurs = (h, dir) =>
  [h?.command, h?.commandWindows, ...(Array.isArray(h?.args) ? h.args : [])].some((text) =>
    ['.mistake-to-hook', slashes(dir)].some((d) => slashes(text).includes(`${d}/runtime/hook.mjs`)),
  );
/** Whether the handler has exactly the form entryFor() writes. The Node.js path may be another one. */
function isOurs(h, dir) {
  if (!mentionsOurs(h, dir)) return false;
  const hook = path.join(dir, 'runtime', 'hook.mjs');
  if (Array.isArray(h.args))
    return (
      /(?:^|\/)node[\w.-]*$/i.test(slashes(h.command)) &&
      h.args.length === 2 &&
      [slashes(hook), FROM_CLAUDE].includes(slashes(h.args[0])) &&
      h.args[1] === 'claude'
    );
  const script = (c) => /^(?:node|"[^"]*\/node[\w.-]*") (.+) (?:codex|antigravity)$/i.exec(slashes(c))?.[1];
  return [h.command, ...(h.commandWindows === undefined ? [] : [h.commandWindows])].every((c) =>
    [slashes(quote(hook)), FROM_ROOT, FROM_HERE, FROM_AGENTS].includes(script(c)),
  );
}

/** Adds our entry last, or updates it in place. Returns whether anything changed. */
function upsert(list, entry, dir) {
  const at = locate(list, dir);
  const old = JSON.stringify(list);
  if (!at) list.push(entry);
  else if (list[at[0]].hooks.length === 1) list[at[0]] = entry;
  else list[at[0]].hooks[at[1]] = entry.hooks[0];
  return JSON.stringify(list) !== old;
}
/** Takes our handler out. Returns null when there is none, else whether later handlers moved up. */
function takeOut(list, dir) {
  const at = locate(list, dir);
  if (!at) return null;
  const own = list[at[0]].hooks;
  const shifted = at[0] < list.length - 1 || at[1] < own.length - 1;
  own.splice(at[1], 1);
  if (!own.length) list.splice(at[0], 1);
  return shifted;
}

/** Text of the config with the entry added last, or updated in place. `before` is null for a new file. */
export function addEntry(client, before, entry, dir, file) {
  if (client === 'pi') {
    if (before !== null && !before.startsWith(PI_MARK)) throw new Error(`${file} exists and was not created by Mistake to Hook`);
    return { text: entry, created: [] };
  }
  const data = before === null ? {} : parse(before, file);
  if (client === 'antigravity') {
    const created = [];
    if (data[NAME] === undefined) {
      data[NAME] = {};
      created.push(NAME);
    }
    const own = data[NAME];
    if (!isObject(own)) throw new Error(`"${NAME}" in ${file} is not an object, so nothing was changed`);
    if (own.PreToolUse === undefined) {
      own.PreToolUse = [];
      created.push('PreToolUse');
    }
    if (!Array.isArray(own.PreToolUse)) throw new Error(`"PreToolUse" in ${file} is not a list, so nothing was changed`);
    return { text: upsert(own.PreToolUse, entry, dir) ? print(data, before) : before, created };
  }
  const created = [];
  if (data.hooks === undefined) {
    data.hooks = {};
    created.push('hooks');
  }
  if (!isObject(data.hooks)) throw new Error(`"hooks" in ${file} is not an object, so nothing was changed`);
  if (data.hooks.PreToolUse === undefined) {
    data.hooks.PreToolUse = [];
    created.push('PreToolUse');
  }
  if (!Array.isArray(data.hooks.PreToolUse)) throw new Error(`"PreToolUse" in ${file} is not a list, so nothing was changed`);
  return { text: upsert(data.hooks.PreToolUse, entry, dir) ? print(data, before) : before, created };
}

/** Text without the entry; null means the file should be deleted. `created` lists what the installation added around it; without a record, everything around it stays. */
export function removeEntry(client, before, dir, file, created = []) {
  if (before === null) return { text: null, found: false, shifted: false };
  if (client === 'pi')
    return before.startsWith(PI_MARK) ? { text: null, found: true, shifted: false } : { text: before, found: false, shifted: false };
  const data = parse(before, file);
  let found = false;
  let shifted = false;
  if (client === 'antigravity') {
    const own = data[NAME];
    const list = own?.PreToolUse;
    found = Array.isArray(list) && takeOut(list, dir) !== null;
    if (found && !list.length && created.includes('PreToolUse')) delete own.PreToolUse;
    if (found && created.includes(NAME) && !Object.keys(own).some((k) => k !== 'enabled')) delete data[NAME];
  } else {
    const list = data.hooks?.PreToolUse;
    if (Array.isArray(list)) {
      const moved = takeOut(list, dir);
      found = moved !== null;
      shifted = moved === true;
      if (found && !list.length && created.includes('PreToolUse')) delete data.hooks.PreToolUse;
      if (found && !Object.keys(data.hooks).length && created.includes('hooks')) delete data.hooks;
    }
  }
  if (!found) return { text: before, found, shifted };
  return { text: created.includes('file') && !Object.keys(data).length ? null : print(data, before), found, shifted };
}

/** The Node.js path written in an entry, when it can be read from there. */
export function registeredNode(client, text) {
  if (client !== 'claude' && client !== 'codex') return undefined;
  const handlers = parse(text, client).hooks.PreToolUse.flatMap((g) => g.hooks ?? []);
  if (client === 'claude') return handlers.find((h) => h.args?.[0]?.includes('hook.mjs') && h.args[1] === 'claude')?.command;
  return /"([^"]+)" "[^"]*hook\.mjs" /.exec(handlers.map((h) => h.command).find((c) => c?.includes('hook.mjs')) ?? '')?.[1];
}

export const hasEntry = (client, before, dir, file) => removeEntry(client, before, dir, file).found;
