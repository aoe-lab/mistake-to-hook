// Private files under ~/.mistake-to-hook (or MISTAKE_TO_HOOK_HOME).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHECK_ID } from '../runtime/engine.mjs';

export const home = () => process.env.MISTAKE_TO_HOOK_HOME || path.join(os.homedir(), '.mistake-to-hook');
export const inHome = (...parts) => path.join(home(), ...parts);

export const KEEP_DAYS = 7;
const two = (n) => String(n).padStart(2, '0');
/** The day on this computer's calendar, as YYYY-MM-DD. */
export const localDay = (time) => {
  const d = new Date(time);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Writes through a temporary file. Keeps the mode of an existing file unless one is given. */
export function writeFile(file, text, mode) {
  ensureDir(path.dirname(file));
  const keep = mode ?? (fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600);
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: keep });
    fs.chmodSync(tmp, keep);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export const readJson = (file, fallback) => {
  if (!fs.existsSync(file)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`not found: ${file}`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};
export const writeJson = (file, data) => writeFile(file, `${JSON.stringify(data, null, 2)}\n`);

export function safeId(id) {
  if (!CHECK_ID.test(String(id))) throw new Error(`invalid id "${id}": use lower-case letters, digits and hyphens`);
  return id;
}
