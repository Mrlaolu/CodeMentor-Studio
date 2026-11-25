import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Workspace} from '../electron/core/workspace';
import {ClangdService} from '../electron/core/clangd';
import {defaults} from '../electron/core/store';
const bundled=path.resolve('vendor/clangd_23.1.0/bin/clangd.exe');
async function fixture(t:{after(fn:()=>Promise<void>):void},file:string,content:string){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'codementor-clangd-'));const service=new ClangdService(bundled);
  t.after(async()=>{service.stop();assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'codementor-clangd-'));await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  await fs.writeFile(path.join(root,file),content);return {root,service,workspace:await Workspace.open(root,path.join(root,'data'))};
}
test('real clangd completes C++ struct members from an included project header',{timeout:30000},async t=>{
  const content='#include "student.h"\nint main(){ Student student; student. }';
  const f=await fixture(t,'main.cpp',content);await fs.writeFile(path.join(f.root,'student.h'),'struct Student { int grade; void greet(); };');
  const items=await f.service.complete(f.workspace,defaults,{file:'main.cpp',content,line:2,column:content.split('\n')[1].indexOf('.')+2});
  assert.ok(items.some(i=>i.label.includes('grade')),JSON.stringify(items));assert.ok(items.some(i=>i.label.includes('greet')));
  assert.equal((await f.service.getStatus(defaults)).state,'ready');
});
test('real clangd resolves MinGW C++ standard-library member completion',{timeout:30000},async t=>{
  const content='#include <vector>\nint main(){ std::vector<int> values; values. }';const f=await fixture(t,'main.cpp',content);
  const items=await f.service.complete(f.workspace,defaults,{file:'main.cpp',content,line:2,column:content.split('\n')[1].indexOf('.')+2});
  assert.ok(items.some(i=>i.label.includes('push_back')),JSON.stringify(items));assert.ok(items.some(i=>i.label.includes('size')));
});
test('C completion, unsaved edits and UTF-16 cursor positions work',{timeout:30000},async t=>{
  const content='struct Person { int age; };\nint main(){ /* 中文😀 */ struct Person p; p. }';const f=await fixture(t,'main.c',content);
  const request={file:'main.c',content,line:2,column:content.split('\n')[1].indexOf('.')+2};
  assert.ok((await f.service.complete(f.workspace,defaults,request)).some(i=>i.label.includes('age')));
  const updated=content.replace('int age','int score');assert.ok((await f.service.complete(f.workspace,defaults,{...request,content:updated})).some(i=>i.label.includes('score')));
  assert.deepEqual(await f.service.complete(f.workspace,{...defaults,completionEnabled:false},request),[]);
  await assert.rejects(()=>f.service.complete(f.workspace,defaults,{...request,file:'../outside.c'}));
});

test('real clangd marks and clears diagnostics for unsaved C++ code', { timeout: 30000 }, async t => {
  const valid = 'int main() { return 0; }';
  const file = 'main.cpp';
  const f = await fixture(t, file, valid);
  const invalid = 'int main() { return unknown_value; }';
  const diagnostics = await f.service.diagnose(f.workspace, defaults, { file, content: invalid });
  assert.ok(diagnostics.some(issue => issue.severity === 'error' && issue.line === 1 && issue.endColumn > issue.column && issue.message.includes('unknown_value')));
  assert.deepEqual(await f.service.diagnose(f.workspace, defaults, { file, content: valid }), []);
  assert.equal(await fs.readFile(path.join(f.root, file), 'utf8'), valid);
});
