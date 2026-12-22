import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanCheck } from '../skills/mistake-to-hook/scripts/lib/scan.mjs';
import { GLOB, MERGE } from './helpers/install.mjs';

const wrap = (body) => `function check(op, tools) { ${body} }`;

test('sends back code that uses names a check does not need', () => {
  for (const body of ["import('fs')", "require('fs')", 'process.exit()', "eval('1')", "fetch('x')", 'return globalThis', "new Function('x')", "op['constructor']", 'op.constructor', "op['const' + 'ructor']", 'op[`con${"s"}tructor`]', 'return `${process.pid}`', "op['\\x63onstructor']", 'pr\\u006fcess.exit()']) assert.equal(scanCheck(wrap(body)).ok, false, body);
});

test('accepts the same words as text to match, and lists them for the reviewer', () => {
  const r = scanCheck(wrap("if (/git fetch|require\\(/.test(op.command) || op.command.includes('process.env')) return 'eval is not allowed'; /* import */ return null; // fetch"));
  assert.deepEqual(r.blocked, []);
  assert.deepEqual(r.mentioned.sort(), ['eval', 'fetch', 'process', 'require']);
});

test('accepts the sample checks and rejects a script without a check', () => {
  assert.equal(scanCheck(GLOB.source).ok, true);
  assert.equal(scanCheck(MERGE.source).ok, true);
  assert.equal(scanCheck('const a = 1;').ok, false);
});
