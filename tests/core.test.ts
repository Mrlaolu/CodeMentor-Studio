import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Workspace, hashText } from '../electron/core/workspace';
import { Store } from '../electron/core/store';
import { TaskActivity } from '../electron/core/learning';
import type { TutorEvent } from '../shared/types';

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-core-'));
  t.after(async () => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + 'codementor-core-')); await fs.rm(root, { recursive: true, force: true }); });
  const project = path.join(root, '中文 工程'); await fs.mkdir(project);
  return { root, project, ws: await Workspace.open(project, path.join(root, 'data')) };
}
test('Responses tutor preserves request prefixes and only appends changed code', async t => {
  const [{ Tutor }, { TutorSessions }] = await Promise.all([
    import('../electron/core/tutor.mjs'),
    import('../electron/core/tutor-sessions.mjs'),
  ]);
  const { root, project, ws } = await fixture(t);
  const file = 'cache-example.c';
  await ws.create(file, false);
  const requests: { prompt_cache_key?: string; input: { role?: string; content?: { text?: string }[] }[] }[] = [];
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const part of request.setEncoding('utf8')) raw += part;
    requests.push(JSON.parse(raw));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const item = { type: 'message', role: 'assistant', id: 'msg_fixture', content: [] };
    for (const event of [
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'OK' },
      { type: 'response.output_item.done', output_index: 0, item: { ...item, content: [{ type: 'output_text', text: 'OK' }] } },
      { type: 'response.completed', response: { id: 'resp_fixture', status: 'completed' } },
    ]) response.write('data: ' + JSON.stringify(event) + '\n\n');
    response.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise<void>(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));
  const { port } = server.address() as { port: number };
  const tutor = new Tutor();
  const sessions = new TutorSessions(root, { cwd: project });
  const connection = { endpoint: 'http://127.0.0.1:' + port + '/v1', protocol: 'openai-responses' as const, model: 'test-model', key: 'fixture-key' };
  async function ask(question: string, source?: string, conversationId?: string, editTurnId?: string, activity?: TaskActivity) {
    const events: TutorEvent[] = [];
    await tutor.ask({ id: randomUUID(), mode: 'chat', question, file: source === undefined ? undefined : file, source, conversationId, editTurnId },
      ws, connection, sessions, event => events.push(event), undefined, undefined, activity && {
        observe: () => activity.snapshot(Date.now(), conversationId), sent: () => activity.query(Date.now(), conversationId),
      });
    const done = events.find(event => event.kind === 'done');
    assert.ok(done, 'Tutor should complete and save the turn');
    return done.conversationId;
  }
  function userMessages(request: typeof requests[number]) {
    return request.input.filter(item => item.role === 'user').map(item => JSON.parse(item.content?.[0]?.text ?? '{}'));
  }
  const original = 'int version_before(void) { return 1; }\n/* ' + 'a'.repeat(23_900) + ' */';
  const changed = 'int version_after(void) { return 2; }';
  const conversationId = await ask('Question 1', original);
  for (let i = 2; i <= 6; i++) await ask('Question ' + i, original, conversationId);

  for (const [index, request] of requests.entries()) {
    const messages = userMessages(request);
    assert.deepEqual(messages[0], { question: 'Question 1', file, code: original });
    assert.equal(messages.filter(message => Object.hasOwn(message, 'code')).length, 1);
    assert.equal(request.prompt_cache_key, requests[0].prompt_cache_key);
    if (index > 0) assert.deepEqual(request.input.slice(0, requests[index - 1].input.length), requests[index - 1].input);
  }
  assert.ok(requests[0].prompt_cache_key);
  assert.deepEqual(userMessages(requests[1]), [
    { question: 'Question 1', file, code: original }, { question: 'Question 2', file, codeRef: 'previous' },
  ]);

  await ask('Changed code', changed, conversationId);
  assert.deepEqual(requests[6].input.slice(0, requests[5].input.length), requests[5].input);
  assert.deepEqual(userMessages(requests[6]).at(-1), { question: 'Changed code', file, code: changed });
  await ask('No code attached', undefined, conversationId);
  assert.deepEqual(userMessages(requests[7]).at(-1), { question: 'No code attached' });
  const saved = sessions.open(conversationId).turns;
  assert.equal(saved[0].code?.text, original);
  assert.equal(saved[1].code?.text, original);
  const otherId = await ask('A different conversation', original);
  assert.notEqual(otherId, conversationId);
  assert.notEqual(requests[8].prompt_cache_key, requests[0].prompt_cache_key);
  assert.deepEqual(userMessages(requests[8]), [{ question: 'A different conversation', file, code: original }]);
  const forkId = await ask('Edited second question', original, conversationId, saved[1].id);
  assert.notEqual(forkId, conversationId);
  assert.notEqual(requests[9].prompt_cache_key, requests[0].prompt_cache_key);
  await ask('Continue the fork', original, forkId);
  assert.equal(requests[10].prompt_cache_key, requests[9].prompt_cache_key);
  assert.deepEqual(userMessages(requests[10]), [
    { question: 'Question 1', file, code: original },
    { question: 'Edited second question', file, codeRef: 'previous' },
    { question: 'Continue the fork', file, codeRef: 'previous' },
  ]);
  const activity = new TaskActivity(Date.now(), () => {});
  activity.edit(Date.now(), 2, 0);
  const observedId = await ask('With learning context', original, undefined, undefined, activity);
  activity.reply(Date.now(), observedId, 'sample');
  await ask('Immediate follow-up', original, observedId, undefined, activity);
  const [before, after] = requests.slice(-2);
  // The stage and teaching strategy change the system instruction, not the replayed user turns.
  assert.match(JSON.stringify(before.input[0]), /L1_HINT/);
  assert.match(JSON.stringify(after.input[0]), /L2_EVIDENCE/);
  assert.deepEqual(after.input.slice(1, before.input.length), before.input.slice(1));
  assert.equal(after.prompt_cache_key, before.prompt_cache_key);
  assert.equal(userMessages(before)[0].learning.state, '已编辑代码');
  assert.equal(userMessages(after).at(-1).learning.state, '回复后直接追问');
  assert.equal(userMessages(after).at(-1).codeRef, 'previous');
});

test('UTF-8 project: create folders, read, save, rename and collect source files', async t => {
  const { ws } = await fixture(t);
  await ws.create('src', true); await ws.create('src/main.cpp', false);
  const original = await ws.read('src/main.cpp');
  const saved = await ws.save('src/main.cpp', '// 中文\nint main() {}\n', original.hash);
  assert.equal(saved.hash, hashText(saved.content));
  assert.equal((await ws.read('src/main.cpp')).content, saved.content);
  await ws.rename('src/main.cpp', 'src/start.cpp');
  assert.equal((await ws.tree())[0].children?.[0].name, 'start.cpp');
  assert.equal((await ws.sources('project', 'src/start.cpp')).length, 1);
});
test('path traversal, absolute paths, Windows streams, protected paths and device names are rejected', async t => {
  const { ws } = await fixture(t);
  for (const bad of ['../secret', '..\\secret', 'C:\\secret', '/etc/passwd', '.git/config', 'a/../../x', 'NUL.cpp', 'CON', 'file.txt:stream', 'x.', 'a//b', 'x\0.cpp', 'file?.cpp']) await assert.rejects(() => ws.create(bad, false));
});
test('junctions cannot escape the authorized project, including create destinations', async t => {
  const { ws, root, project } = await fixture(t);
  const external = path.join(root, 'external'); await fs.mkdir(external); await fs.writeFile(path.join(external,'secret.txt'), 'secret');
  await fs.symlink(external, path.join(project, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => ws.read('link/secret.txt'), /链接/);
  await assert.rejects(() => ws.create('link/new.cpp', false), /链接/);
  assert.equal((await ws.tree()).length, 0);
});
test('saving never silently overwrites an external edit', async t => {
  const { ws, project } = await fixture(t);
  await ws.create('main.cpp', false); const file = await ws.read('main.cpp');
  await fs.writeFile(path.join(project,'main.cpp'), 'external edit');
  await assert.rejects(() => ws.save('main.cpp', 'my edit', file.hash), /外部/);
  assert.equal((await ws.read('main.cpp')).content, 'external edit');
});
test('file creation and rename reject an existing destination', async t => {
  const { ws } = await fixture(t);
  await ws.create('a.cpp', false); await ws.create('b.cpp', false);
  await assert.rejects(() => ws.create('a.cpp', false));
  await assert.rejects(() => ws.rename('a.cpp', 'b.cpp'), /已经存在/);
  assert.equal((await ws.tree()).length, 2);
});
test('workspace copy keeps original files, creates unique names and skips folder junctions', async t => {
  const { ws, root, project } = await fixture(t);
  await fs.mkdir(path.join(project, 'src'));
  const binary = Buffer.from([0, 1, 255]);
  await fs.writeFile(path.join(project, 'src', 'data.bin'), binary);
  const external = path.join(root, 'external');
  await fs.mkdir(external);
  await fs.symlink(external, path.join(project, 'src', 'link'), process.platform === 'win32' ? 'junction' : 'dir');

  const copies = await Promise.all([ws.copy('src/data.bin', 'src'), ws.copy('src/data.bin', 'src')]);
  assert.deepEqual(copies.sort(), ['src/data - 副本 2.bin', 'src/data - 副本.bin']);
  assert.equal(await ws.copy('src', ''), 'src - 副本');
  assert.deepEqual(await fs.readFile(path.join(project, 'src - 副本', 'data.bin')), binary);
  await assert.rejects(() => fs.lstat(path.join(project, 'src - 副本', 'link')), { code: 'ENOENT' });
  await assert.rejects(() => ws.copy('src', 'src'), /自己/);
  await assert.rejects(() => ws.copy('src/data.bin', 'src/link'), /链接/);
  await assert.rejects(() => ws.copy('src/data.bin', '../external'), /无效/);
});
test('binary, non-UTF8 and oversized files fail without rewriting bytes', async t => {
  const { ws, project } = await fixture(t);
  await fs.writeFile(path.join(project, 'binary.dat'), Buffer.from([0,1,2]));
  await fs.writeFile(path.join(project, 'gbk.cpp'), Buffer.from([0xd6,0xd0]));
  await fs.writeFile(path.join(project, 'huge.cpp'), Buffer.alloc(2 * 1024 * 1024 + 1, 65));
  await assert.rejects(() => ws.read('binary.dat'), /二进制/);
  await assert.rejects(() => ws.read('gbk.cpp'), /UTF-8/);
  await assert.rejects(() => ws.read('huge.cpp'), /2 MB/);
  assert.deepEqual(await fs.readFile(path.join(project,'gbk.cpp')), Buffer.from([0xd6,0xd0]));
});
test('history retains actual before/after versions, capped at 30, without duplicate saves', async t => {
  const { ws } = await fixture(t);
  await ws.create('main.cpp', false);
  for (let i=0; i<34; i++) { const file = await ws.read('main.cpp'); await ws.save('main.cpp', `// version ${i}`, file.hash); }
  const history = await ws.history('main.cpp');
  assert.equal(history.length, 30); assert.equal(history[0].content, '// version 33');
  const f = await ws.read('main.cpp'); await ws.save(f.path, f.content, f.hash);
  assert.equal((await ws.history(f.path)).length, 30);
});
test('project source enumeration ignores .git and build artifacts', async t => {
  const { ws, project } = await fixture(t);
  await fs.mkdir(path.join(project,'.git')); await fs.writeFile(path.join(project,'.git','hidden.cpp'), '');
  await fs.writeFile(path.join(project,'main.c'), ''); await fs.writeFile(path.join(project,'tool.exe'), '');
  assert.deepEqual((await ws.tree()).map(e=>e.name), ['main.c']);
  assert.equal((await ws.sources('project','main.c')).length, 1);
  await assert.rejects(() => ws.sources('file', 'data.txt'), /源文件/);
});
test('settings persist validated values, recent projects and workspace trust', async t => {
  const { root, project } = await fixture(t); const store = new Store(path.join(root,'store')); await store.load();
  await store.update({ fontSize: 18, theme: 'light', autoSave: false, timeoutMs: 5000 }); await store.visit(project); await store.visit(project); await store.trust(project);
  const loaded = new Store(store.root); await loaded.load();
  assert.equal(loaded.value.fontSize,18); assert.equal(loaded.value.autoSave,false); assert.equal(loaded.value.recentWorkspaces.length,1); assert.ok(loaded.trusted.has(project));
  await assert.rejects(() => store.update({ timeoutMs: 0 })); await assert.rejects(() => store.update({ standard: '-bad' as any }));
  await store.update({ recentWorkspaces: ['unapproved'] }); assert.deepEqual(store.value.recentWorkspaces,[project]);
});
test('failed settings writes do not grant trust or leak into later queued updates', async t => {
  const { root, project } = await fixture(t);
  const store = new Store(root);
  await store.load();
  const blocked = path.join(root, 'settings.tmp');
  await fs.mkdir(blocked);
  await assert.rejects(store.trust(project));
  await assert.rejects(store.update({ fontSize: 21 }));
  assert.equal(store.trusted.has(project), false);
  assert.equal(store.value.fontSize, 14);
  await fs.rmdir(blocked);
  await Promise.all([store.visit(project), store.update({ theme: 'dark' }), store.update({ autoSave: false })]);
  const restored = new Store(root);
  await restored.load();
  assert.deepEqual(restored.value, { ...store.value, theme: 'dark', autoSave: false, recentWorkspaces: [project], fontSize: 14 });
  assert.equal(restored.trusted.has(project), false);
});

test('partial and malformed JSONL rows do not hide earlier events or swallow the next append', async t => {
  const { root } = await fixture(t);
  const store = new Store(root);
  const log = path.join(root, 'events.jsonl');
  await store.event('first', 'ok');
  await fs.appendFile(log, 'null\n{"time":"x","type":"x","detail":"x","learning":{"kind":"sample"}}\n{"type":');
  assert.deepEqual((await store.events(1)).map(row => row.type), ['first']);
  await store.event('second', 'ok');
  assert.deepEqual((await store.events(Infinity)).map(row => row.type), ['second', 'first']);
  await fs.appendFile(log, 'x'.repeat(2 * 1024 * 1024) + '\n'.repeat(1000));
  await store.event('third', 'ok');
  assert.deepEqual((await store.events(2)).map(row => row.type), ['third', 'second']);
});

test('damaged settings are preserved for recovery and defaults still load', async t => {
  const { root } = await fixture(t); await fs.writeFile(path.join(root,'settings.json'), '{broken'); const store = new Store(root); await store.load();
  assert.equal(store.value.fontSize,14); assert.equal(store.value.adaptiveTutor,true); assert.equal(store.value.classroomSync,true); assert.ok((await fs.readdir(root)).some(f=>f.startsWith('settings-recovery-')));
});
test('local learning metadata can be listed and deleted', async t => {
  const { root } = await fixture(t); const store = new Store(path.join(root,'events')); await store.load();
  await store.event('run.done','passed; exit=0; 20ms','main.cpp');
  assert.equal((await store.events())[0].type,'run.done'); await store.clearEvents(); assert.deepEqual(await store.events(),[]);
});
test('display and completion preferences persist with validated bounds',async t=>{
  const {root}=await fixture(t);const store=new Store(path.join(root,'preferences'));await store.load();
  await store.update({uiZoom:125,uiFontSize:16,fontSize:30,completionEnabled:false,clangdPath:'C:/tools/clangd.exe',explorerWidth:285,studyWidth:560});
  const restored=new Store(store.root);await restored.load();assert.equal(restored.value.uiZoom,125);assert.equal(restored.value.uiFontSize,16);assert.equal(restored.value.fontSize,30);assert.equal(restored.value.completionEnabled,false);
  assert.equal(restored.value.explorerWidth,285);assert.equal(restored.value.studyWidth,560);
  for(const input of [{uiZoom:50},{uiZoom:151},{uiFontSize:19},{fontSize:33},{completionEnabled:'yes'},{explorerWidth:129},{studyWidth:229},{studyWidth:Infinity}])await assert.rejects(()=>store.update(input as any));
});
