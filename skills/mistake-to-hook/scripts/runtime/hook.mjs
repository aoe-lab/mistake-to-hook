#!/usr/bin/env node
// Entry point registered in the client: node hook.mjs <client>
// Always exits 0. Any failure lets the operation through and tells the user.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const client = process.argv[2];
const dir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let output = null;
try {
  const { parseInput, formatOutput } = await import('./adapters.mjs');
  const { runChecks } = await import('./engine.mjs');
  const { recentUserWords } = await import('./transcript.mjs');
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) raw += chunk;
  const { op, transcript } = parseInput(client, JSON.parse(raw));
  if (op) {
    const result = runChecks(dir, op);
    const words = result.hits.filter((h) => h.kind === 'unauthorized').flatMap((h) => h.words);
    output = formatOutput(client, result, words.length ? recentUserWords(client, transcript, words) : null);
  }
} catch (e) {
  const message = `Mistake to Hook did not check this operation: ${String(e?.message ?? e).slice(0, 200)}`;
  output = client === 'antigravity' ? { decision: 'allow', reason: message } : { systemMessage: message };
}
if (!output && client === 'antigravity') output = { decision: 'allow' };
if (output) process.stdout.write(JSON.stringify(output));
