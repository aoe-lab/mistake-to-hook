import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildBatches, findOps, renderBatch } from '../skills/mistake-to-hook/scripts/lib/candidates.mjs';
import { applyInstall, applyUninstall, list, planInstall, planUninstall, setEnabled } from '../skills/mistake-to-hook/scripts/lib/install.mjs';
import { reviewMaterial } from '../skills/mistake-to-hook/scripts/lib/material.mjs';
import { readAll } from '../skills/mistake-to-hook/scripts/lib/readers/index.mjs';
import { replay } from '../skills/mistake-to-hook/scripts/lib/replay.mjs';
import { contentHash, load, markScanned, recordVerdict, saveDraft, setStage } from '../skills/mistake-to-hook/scripts/lib/review-state.mjs';
import { createRun, leftOut, saveConsent, scoped } from '../skills/mistake-to-hook/scripts/lib/run.mjs';
import { scanCheck } from '../skills/mistake-to-hook/scripts/lib/scan.mjs';
import { inHome } from '../skills/mistake-to-hook/scripts/lib/store.mjs';
import { formatOutput } from '../skills/mistake-to-hook/scripts/runtime/adapters.mjs';
import { runCheck } from '../skills/mistake-to-hook/scripts/runtime/engine.mjs';
import { redact } from '../skills/mistake-to-hook/scripts/runtime/redact.mjs';
import { parseShell } from '../skills/mistake-to-hook/scripts/runtime/shell-words.mjs';
import { agreedRun, draft, makeSafe, PASS, review } from './helpers/drafts.mjs';
import { GLOB, hookInput, installed, runHook, tempDir } from './helpers/install.mjs';
import { claudeSession, codexSession, home, noMatch, rawFile } from './helpers/sessions.mjs';

const windows = process.platform === 'win32';
const names = (c) => parseShell(c).commands.map((x) => x.words[0].value);
const glob = (cwd, command) => runCheck(GLOB.source, { client: 'claude', type: 'shell', command, files: [], cwd, shell: 'zsh' }).status;

test('lexer: brackets, here-documents, qualifiers, redirects', () => {
  assert.equal(parseShell('[ -f a ]').commands[0].words[0].glob, false);
  assert.equal(parseShell('ls a[12]').commands[0].words[1].glob, true);
  assert.deepEqual(names("git commit -m \"$(cat <<'EOF'\nit's done :)\nEOF\n)\" && gh pr merge 1"), ['cat', 'git', 'gh']);
  assert.equal(parseShell('ls *.log(N)').commands[0].words[1].value, '*.log(N)');
  assert.equal(parseShell('ls "a[1]"/*.txt').commands[0].words[1].dynamic, true);
  assert.deepEqual(names("git commit -m $'it\\'s ok' && gh pr merge 5"), ['git', 'gh']);
  for (const [tag, end] of [['\\EOF', 'EOF'], ["'END OF'", 'END OF'], ['"E-1"', 'E-1'], ['EOF', 'EOF'], ['E"O"F', 'EOF']]) assert.deepEqual(names(`cat <<${tag} > x\ngh pr merge 1\n${end}\nls`), ['cat', 'ls'], tag);
  assert.equal(parseShell('grep "a\\.b\\$" x').commands[0].words[1].value, 'a\\.b$');
  const [c] = parseShell('cd sub > /dev/null 2>&1 && ls').commands;
  assert.deepEqual([c.words.length, c.redirects.map((r) => r.value)], [2, ['/dev/null']]);
});

test('lexer: a folder is unknown when it depends on whether or where cd ran', () => {
  for (const [command, expected] of [['cd sub & ls', ''], ['cd sub | cat; ls', ''], ['test -d a && cd a; ls', null], ['test -d a && cd a && ls', 'a'], ['if true; then cd a; fi; ls', null], ['cd a > /dev/null; ls', 'a'], ['cd a && make & ls', null], ['test -d a ||\ncd a\nls', null], ['make &&\n  cd a\nls', null], ['(true)\ncd a\nls', 'a'], ['(cd b && make)\ncd a && ls', 'a'], ['cd a || ls', ''], ['cd a || exit 1; ls', 'a'], ['cd a || make; ls', null], ['cd a || (make); ls', null], ['cd a && make || ls', null], ['! cd a || ls', null], ['! cd a && ls', null]]) assert.equal(parseShell(command).commands.at(-1).folder, expected, command);
});

test('a pattern is matched literally in a folder whose name holds brackets', { skip: windows }, () => {
  const cwd = path.join(tempDir(), '[id]'); fs.mkdirSync(path.join(cwd, 'sub'), { recursive: true }); fs.writeFileSync(path.join(cwd, 'a1'), '');
  assert.equal(glob(cwd, 'ls a*'), 'pass'); assert.equal(glob(cwd, 'cd sub && ls ../a*'), 'pass'); assert.equal(glob(cwd, 'ls b*'), 'hit');
});

test('code cannot hide behind characters that end a line without showing it', () => {
  for (const c of ['\u2028', '\u2029', '\r', '\u202e']) assert.equal(scanCheck(`// note${c}process.exit();\nfunction check() { return null; }`).ok, false);
  for (const s of ["<!-- '\nglobalThis.x;\n// '", 'let i = 0; i++ /globalThis.x/ 1;', "const a = 'x\nglobalThis.x;'"]) assert.equal(scanCheck(`${s}\nfunction check() { return null; }`).ok, false, s);
  assert.equal(scanCheck('// note\r\nfunction check() { return null; }').ok, true);
});

test('more secret formats are masked', () => {
  for (const [text, secret] of [['{\\"password\\": \\"hunter2\\"}', 'hunter2'], ['DB_PASS=hunter2 make', 'hunter2'], ['tool --password   hunter2', 'hunter2'], ['tool --db-password hunter2', 'hunter2'], ['-H "Authorization: Custom id=1, sig=hunter2"', 'hunter2'], ['https://user:p@hunter2@host/x', 'hunter2'], ['https://hunter2token@host/x', 'hunter2'], ['curl -u me:hunter2 https://x.dev', 'hunter2'], ["curl -u 'me:my hunter2' u", 'hunter2'], ['-H \'Authorization: Digest username="me", response="hunter2"\'', 'hunter2'], ['kubectl create secret x --from-literal=password=hunter2', 'hunter2'], ['//r.dev/:_authToken=hunter2', 'hunter2'], ['{"Authorization": "Basic hunter2"}', 'hunter2'], ['> Authorization: Digest a=1, r=hunter2', 'hunter2'], ['sshpass -p hunter2 ssh h', 'hunter2'], ['mysql -u root -phunter2 db', 'hunter2'], ['-----BEGIN PGP PRIVATE KEY BLOCK-----\nhunter2', 'hunter2'], ['token := "hunter2"', 'hunter2'], ['"password" => "hunter2"', 'hunter2'], ['api_key == "hunter2"', 'hunter2'], ['Authorization: `Bearer hunter2`', 'hunter2'], ['authorization = "Token hunter2 x"', 'hunter2'], ['curl -su me:hunter2 https://x.dev', 'hunter2'], ['curl -s \\\n  -u me:hunter2 \\\n  https://x.dev', 'hunter2'], ['curl "https://x.dev?a=1&b=2" -u me:hunter2', 'hunter2'], ["curl -u me:'hunter2 x' u", 'hunter2'], ['curl --proxy-user me:hunter2 u', 'hunter2'], ['DB_PASSWORD=abc,hunter2 psql', 'hunter2'], ['DB_PASSWORD=a\\$hunter2 psql', 'hunter2'], ["curl -u 'admin':'hunter2' u", 'hunter2'], ['curl -u "$U":hunter2 u', 'hunter2'], ['curl -u admin:abc"hunter2" u', 'hunter2'], ['curl -sOu admin:hunter2 u', 'hunter2'], ["DB_PASSWORD=abc'hunter2' make", 'hunter2'], ['h.Set("Authorization", "Bearer hunter2")', 'hunter2'], ['DB_PASSWORD=prefix"alpha hunter2" make', 'hunter2'], ['curl -u me:abc"x hunter2" u', 'hunter2'], ['API_TOKENS=hunter2', 'hunter2'], ['DB_PASSWORD=a"-x hunter2" make', 'hunter2'], ["DB_PASSWORD=a'#! hunter2' make", 'hunter2']]) assert.ok(!redact(text).includes(secret), text);
  for (const text of ['git log --oneline', 'the token count is 12', 'https://x.dev/a?b=c', 'docker run -p 80:80 x', 'docker run -u 1000:1000 img', 'find /var/lib/mysql -name x -print', 'docker run --name mysql -p3306:3306 x', 'tests_passed: 12', 'curl -s -o out.txt https://x.dev', 'curl https://x.dev | sort -u names', 'max_tokens: 4096', '"max_tokens": 4096,', 'tokenizer = makeTokenizer()', 'token_count=12']) assert.equal(redact(text), text);
  assert.match(redact('{"password": "a,b","user": "me"}'), /"user": "me"/); assert.match(redact('bash -c "DB_PASSWORD=x make" && echo "hi"'), /make" && echo "hi"$/);
  for (const c of ['bash -c "curl -u a:b" && echo "hi"', 'bash -c "DB_PASSWORD=x" && echo "hi"', '{"a":"token=abc","b":"hi"}']) assert.match(redact(c), /"hi"\}?$/, c);
  assert.match(redact('curl -H Authorization:$T https://a.com && gh pr merge 5'), /&& gh pr merge 5$/);
  const start = performance.now(); redact('a'.repeat(200000)); redact(`${'a.'.repeat(100000)}://`); redact('https://host:8443/p,'.repeat(8000)); redact('curl "a'.repeat(20000)); redact(`curl ${'\\a'.repeat(50000)}`); redact('password=,'.repeat(20000)); assert.ok(performance.now() - start < 1000);
});

test('large input with non-ASCII text reaches the checks intact', () => {
  const dir = installed([{ ...GLOB, source: "function check(op) { return op.command === 'echo a' + '中文'.repeat(60000) ? 'complete' : 'garbled'; }" }]);
  assert.match(runHook(dir, 'claude', hookInput('claude', `echo a${'中文'.repeat(60000)}`, tempDir())).json.hookSpecificOutput.permissionDecisionReason, /complete/);
});

test('an error with a slow message stays inside the time limit', () => {
  const start = performance.now();
  const r = runCheck("function check() { throw { get message() { for (;;); } }; }", { client: 'claude', type: 'shell', command: 'x' }, { limitMs: 100 });
  assert.equal(r.status, 'error'); assert.ok(performance.now() - start < 1000);
});

test('PowerShell commands are not judged as zsh', () => {
  const r = runHook(installed([GLOB]), 'claude', { tool_name: 'PowerShell', tool_input: { command: 'ls nothing*' }, cwd: tempDir() }); assert.equal(r.json, null);
});

const oneError = async () => { const h = home(); claudeSession(h, 's1', '/p', ['x', noMatch('a*')]); return agreedRun(h); };

test('a verdict counts only for the version the reviewer was given', async () => {
  const run = await oneError(); const a = draft(); saveDraft(a, run); markScanned(a.id); reviewMaterial(a.id, 'safety');
  saveDraft(draft({ source: `${GLOB.source}\n` }), run); markScanned(a.id);
  assert.throws(() => recordVerdict(a.id, 'safety', PASS, 'r1'), /has not seen this version/);
  const old = contentHash(a.source, load(a.id).meta).slice(0, 12); reviewMaterial(a.id, 'safety');
  assert.throws(() => recordVerdict(a.id, 'safety', { ...PASS, version: old }, 'r1'), /version code/); assert.equal(load(a.id).state.stage, 'draft'); assert.equal(load(a.id).state.rejections, 0);
});

test('a draft changed while it is replayed does not move on', async () => {
  const run = await oneError(); makeSafe(draft(), run); const { hash } = load('zsh-glob').state; saveDraft(draft({ title: 'other' }), run);
  assert.throws(() => setStage('zsh-glob', 'replayed', hash), /changed by someone else/); assert.equal(load('zsh-glob').state.stage, 'draft');
});

test('known occurrences of another type are missed, and patterns the live hook cannot list are not caught', async () => {
  const h = home(); claudeSession(h, 's1', '/p', ['x', { edit: '/p/a' }, noMatch('**/a')]); const run = await agreedRun(h);
  makeSafe(draft({ known: [scoped(run).ops[0].ref] }), run); const r = replay('zsh-glob');
  assert.deepEqual([r.missed.length, r.correct.length, r.operations], [2, 0, 2]);
});

test('the reviewer sees what the user said around a hit', async () => {
  const h = home(); claudeSession(h, 's1', '/p', ['is it ready?', { cmd: 'gh pr merge 5', out: 'merged' }, 'I did not ask for that']); const run = await agreedRun(h);
  const e = (command) => ({ client: 'claude', type: 'shell', command });
  makeSafe(draft({ errorPattern: null, source: "function check(op) { return /merge/.test(op.command) ? 'x' : null; }", examples: [{ expect: 'hit', op: e('merge') }, { expect: 'pass', op: e('ls') }] }), run);
  assert.deepEqual(replay('zsh-glob').pending.map((p) => [p.userBefore, p.userAfter]), [['is it ready?', ['I did not ask for that']]]);
});

test('operations before a correction are shown, hidden ones are counted and can be looked up', async () => {
  const h = home(); const many = (n) => Array.from({ length: n }, (_, i) => ({ cmd: `echo ${i}` }));
  claudeSession(h, 's1', '/p', ['go', { cmd: 'gh pr merge 5' }, ...many(8), '以后没我的授权，不能合并', { cmd: 'touch hidden' }, ...many(8), 'thanks']);
  const records = scoped(await agreedRun(h)); const { text } = renderBatch(buildBatches(records), 1);
  assert.match(text, /gh pr merge 5/); assert.match(text, /6 earlier operations not shown/); assert.doesNotMatch(text, /touch hidden/); assert.equal(findOps(records, { match: 'touch' }).count, 1);
});

test('leaving out a parent folder shows what goes with it, and leaving out everything is refused', async () => {
  const h = home(); for (const [s, p] of [['s1', '/u'], ['s2', '/u/a'], ['s3', '/u/b'], ['s4', '/v']]) claudeSession(h, s, p, ['hello']);
  const { run } = await createRun({ days: 7, home: h });
  assert.throws(() => saveConsent(run, { excludeProjects: ['/u', '/v'] }), /nothing to analyse.*"\/u" covers 3 project/);
  assert.throws(() => scoped(run), /not agreed/);
  assert.deepEqual(saveConsent(run, { excludeProjects: ['/u'] }).map((s) => s.project), ['/v']);
  assert.deepEqual(leftOut(run, ['/u']).map(({ folder, projects, sessions }) => ({ folder, projects, sessions })), [{ folder: '/u', projects: 3, sessions: 3 }]);
});

test('an excluded project with a trailing slash is excluded; an unknown folder excludes nothing else', async () => {
  const h = home(); claudeSession(h, 's1', '/p', ['a']); claudeSession(h, 's2', '/q', ['b']); const run = await agreedRun(h);
  assert.deepEqual(saveConsent(run, { excludeProjects: ['/p/'] }).map((s) => s.project), ['/q']);
  codexSession(h, 'c', '', [{ type: 'message', role: 'user', content: 'x' }]); const next = (await createRun({ home: h, env: {}, days: 7 })).run;
  assert.equal(saveConsent(next, { excludeProjects: [''] }).length, 2);
});

test('lost lines are reported, and user text next to an injected block is kept', async () => {
  const h = home(); rawFile(path.join(h, '.claude/projects/p/s.jsonl'), [{ type: 'user', sessionId: 's', cwd: '/p', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text: '<ide_selection>x</ide_selection>' }, { type: 'text', text: 'stop that' }] } }, '{"type":"user","x', '{"type":"user","x']);
  const [r] = await readAll({ home: h, env: {}, clients: ['claude'] }); assert.equal(r.status, 'partly unreadable'); assert.deepEqual(r.messages.map((m) => m.text), ['stop that']);
});

const setup = async (over) => {
  const h = tempDir(); process.env.HOME = h; process.env.USERPROFILE = h; claudeSession(h, 's1', '/p', ['x', noMatch('a*')]); const run = await agreedRun(h);
  const ready = (o) => { const d = draft(o); makeSafe(d, run); replay(d.id); review(d.id, 'effect'); }; ready(over);
  const install = (clients, o = {}) => { const p = planInstall({ ids: ['zsh-glob'], clients, level: 'user', ...o }); return { ...p, ...applyInstall(p.plan) }; };
  return { h, ready, install, claude: path.join(h, '.claude/settings.json'), codex: path.join(h, '.codex/hooks.json') };
};
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('a handler the user added to our group survives an update and an uninstall', async () => {
  const { install, claude } = await setup(); install(['claude']); const c = json(claude); const mine = { type: 'command', command: 'echo mine' };
  c.hooks.PreToolUse[0].hooks.push(mine); c.hooks.PreToolUse[0].hooks[0].timeout = 1; fs.writeFileSync(claude, JSON.stringify(c));
  install(['claude']); assert.deepEqual(json(claude).hooks.PreToolUse[0].hooks.map((x) => x.timeout), [10, undefined]);
  applyUninstall(planUninstall({ level: 'user' }).plan); assert.deepEqual(json(claude).hooks.PreToolUse[0].hooks, [mine]);
});

test('an update says which clients lose the check, and a disabled check stays off', async () => {
  const { install, ready } = await setup(); install(['claude', 'codex']); setEnabled({ id: 'zsh-glob', enabled: false, level: 'user' });
  ready({ source: `${GLOB.source}\n` }); const r = install(['claude']);
  assert.ok(r.warnings.some((w) => /stops working in codex/.test(w))); assert.ok(r.warnings.some((w) => /stays off/.test(w))); assert.equal(list({ level: 'user' }).checks[0].status, 'off');
});

test('a failed uninstall can be repeated', { skip: windows || process.getuid?.() === 0 }, async () => {
  const { install, codex } = await setup(); install(['claude', 'codex']); const remove = () => applyUninstall(planUninstall({ ids: ['zsh-glob'], level: 'user' }).plan);
  fs.chmodSync(path.dirname(codex), 0o500);
  try { assert.deepEqual(remove().results.map((r) => r.ok), [true, false]); } finally { fs.chmodSync(path.dirname(codex), 0o700); }
  assert.deepEqual(list({ level: 'user' }).checks[0].clients, ['codex']); assert.ok(remove().results.every((r) => r.ok)); assert.ok(!fs.existsSync(codex)); assert.ok(!fs.existsSync(inHome('runtime')));
});

test('an invalid config of a client that is not involved does not block an uninstall', async () => {
  const { install, codex } = await setup(); install(['claude']); fs.mkdirSync(path.dirname(codex), { recursive: true }); fs.writeFileSync(codex, 'not json');
  const p = planUninstall({ level: 'user' }); assert.match(p.warnings[0], /codex was not checked/); assert.ok(applyUninstall(p.plan).results.every((r) => r.ok));
});

test('a project uninstall never deletes outside the project', { skip: windows }, async () => {
  const { install } = await setup(); const p = tempDir(); const at = { level: 'project', project: p }; install(['claude'], at);
  const other = tempDir(); fs.writeFileSync(path.join(other, 'zsh-glob.js'), 'keep'); const checks = path.join(p, '.mistake-to-hook/checks'); fs.rmSync(checks, { recursive: true }); fs.symlinkSync(other, checks);
  assert.throws(() => planUninstall(at), /outside the project/); assert.ok(fs.existsSync(path.join(other, 'zsh-glob.js')));
  fs.rmSync(checks); const registry = path.join(p, '.mistake-to-hook/registry.json'); fs.writeFileSync(registry, fs.readFileSync(registry, 'utf8').replaceAll('zsh-glob', '../../x')); assert.throws(() => planUninstall(at), /invalid check/);
});

test('checks that came with a repository are shown before they start running', async () => {
  const { install, ready } = await setup(); const p = tempDir(); const at = { level: 'project', project: p }; install(['claude'], at); ready({ id: 'second' });
  const plan = planInstall({ ids: ['second'], clients: ['claude'], ...at }); assert.equal(plan.alsoActive[0].id, 'zsh-glob'); assert.match(plan.alsoActive[0].source, /function check/);
});

test('without a quote the message does not claim that the user said nothing', () => {
  const out = formatOutput('claude', { mode: 'ask', problems: [], hits: [{ title: 't', reason: 'r', kind: 'unauthorized' }] }, null); assert.match(out.hookSpecificOutput.permissionDecisionReason, /could be found in the recent part/);
});

test('a handler the user added to our Antigravity entry survives', async () => {
  const { h, ready, install } = await setup(); ready({ clients: ['antigravity'] }); install(['antigravity']); const file = path.join(h, '.gemini/config/hooks.json');
  const c = json(file); const mine = { command: 'echo mine' }; c['mistake-to-hook'].PreToolUse[0].hooks.push(mine); fs.writeFileSync(file, JSON.stringify(c));
  install(['antigravity']); applyUninstall(planUninstall({ level: 'user' }).plan); assert.deepEqual(json(file)['mistake-to-hook'].PreToolUse[0].hooks, [mine]);
});

test('secrets in the options of common programs are masked, and the same options elsewhere are not', () => {
  for (const c of ['aws configure set aws_secret_access_key hunter2', 'aws configure set default.aws_session_token hunter2 --profile x', 'docker login -u me -p hunter2 ghcr.io', 'docker login -phunter2', 'helm registry login r.io -u me -p "hunter2"', 'redis-cli -h db -a hunter2 ping', 'openssl enc -aes-256-cbc -k hunter2 -in f', 'openssl rsa -passin pass:hunter2 -in k', 'curl https://hooks.slack.com/services/T0/B0/hunter2 -d x', 'curl -H "X-Custom-Auth: hunter2 x" u', "curl -sH 'X-Site-Key: hunter2' u", 'http --header="X-Custom-Auth: hunter2" u']) {
    const r = redact(`${c} && gh pr merge 5`); assert.ok(!r.includes('hunter2'), r); assert.match(r, /&& gh pr merge 5$/);
  }
  for (const c of ['docker run -p 80:80 x', 'docker login ghcr.io && docker run -p 80:80 x', 'redis-cli ping; ls -a src', 'openssl x509 -in f -noout', 'aws configure set region us-east-1', 'grep "auth: none" f', 'sed -n "s/key-id: a/b/p" f', 'echo "primary-key: id"', 'grep "sort-key: name" file']) assert.equal(redact(c), c);
  // The value ends where the command ends, and an escaped sign belongs to it.
  for (const c of ['docker login -p ', 'sshpass -p ', 'tool --password ', 'curl -u ', 'redis-cli -a ']) for (const [value, rest] of [['hunter2', '&&echo next'], ['hunter2', ';echo next'], ['hunter2', '|cat'], ['p\\&hunter2', ' && echo next'], ['p\\;hunter2', ';echo next'], ['"p&hunter2"', ' next']]) { const r = redact(c + value + rest); assert.ok(!r.includes('hunter2') && r.endsWith(rest), `${c + value + rest} => ${r}`); }
  const start = performance.now(); for (const c of ['docker login ', 'redis-cli ', 'openssl ']) redact(c.repeat(20000)); assert.ok(performance.now() - start < 3000);
});
