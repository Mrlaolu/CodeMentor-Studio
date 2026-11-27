import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace, hashText } from '../electron/core/workspace';
import { Store } from '../electron/core/store';

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-core-'));
  t.after(async () => { assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + 'codementor-core-')); await fs.rm(root, { recursive: true, force: true }); });
  const project = path.join(root, '中文 工程'); await fs.mkdir(project);
  return { root, project, ws: await Workspace.open(project, path.join(root, 'data')) };
}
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
test('damaged settings are preserved for recovery and defaults still load', async t => {
  const { root } = await fixture(t); await fs.writeFile(path.join(root,'settings.json'), '{broken'); const store = new Store(root); await store.load();
  assert.equal(store.value.fontSize,14); assert.ok((await fs.readdir(root)).some(f=>f.startsWith('settings-recovery-')));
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
