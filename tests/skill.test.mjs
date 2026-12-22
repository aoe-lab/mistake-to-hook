import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ROOT, tempDir } from './helpers/install.mjs';

const dir = path.join(ROOT, 'skills/mistake-to-hook');
const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').replaceAll('\r\n', '\n');

test('SKILL.md follows the Agent Skills format and its references exist', () => {
  const head = /^---\n([\s\S]*?)\n---\n/.exec(text)[1]; const get = (k) => new RegExp(`^${k}: (.+)$`, 'm').exec(head)?.[1] ?? '';
  assert.equal(get('name'), path.basename(dir)); assert.ok(get('description').length > 0 && get('description').length <= 1024); assert.ok(text.split('\n').length < 500);
  const refs = [...text.matchAll(/`(references\/[\w-]+\.md)`/g)].map((m) => m[1]); assert.ok(refs.length >= 4);
  for (const r of refs) assert.ok(fs.existsSync(path.join(dir, r)), r);
});

test('every command the instructions use exists', () => {
  const docs = [text, ...fs.readdirSync(path.join(dir, 'references')).map((f) => fs.readFileSync(path.join(dir, 'references', f), 'utf8'))].join('\n');
  const usage = spawnSync(process.execPath, [path.join(dir, 'scripts/cli.mjs')], { encoding: 'utf8', env: { ...process.env, MISTAKE_TO_HOOK_HOME: tempDir() } }).stderr;
  const real = /<([^>]+)>/.exec(usage)[1].split('|'); for (const [, c] of docs.matchAll(/`m2h ([a-z]+)/g)) assert.ok(real.includes(c), c);
});
