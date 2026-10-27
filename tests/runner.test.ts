import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../electron/core/workspace';
import { detectCompilers, normalizeOutput, parseDiagnostics } from '../electron/core/runner';
import { RunnerHost as Runner } from '../electron/core/runner-host';
import { defaults } from '../electron/core/store';
import { examples } from '../shared/examples';
import type { RunEvent, RunRequest } from '../shared/types';

async function fixture(t: { after(fn: () => Promise<void>): void }, files: Record<string,string>, extra?: (e: RunEvent, runner: Runner) => void) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'codementor-run-'));
  const project = path.join(root,'中文 路径 & spaces'); await fs.mkdir(project);
  for (const [name,text] of Object.entries(files)) await fs.writeFile(path.join(project,name), text);
  const ws = await Workspace.open(project, path.join(root,'data'));
  const events: RunEvent[] = [];
  let resolve!: (e: RunEvent) => void;
  const done = new Promise<RunEvent>(r => resolve=r);
  const runner = new Runner(path.join(root,'builds'), e => { events.push(e); extra?.(e,runner); if(e.kind === 'done') resolve(e); },path.resolve('dist-electron/electron/core/runner-worker.js'));
  t.after(async () => { await runner.stop(); if(runner.busy) await done; assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'codementor-run-')); await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}); });
  return { runner, ws, events, done, root, project };
}
const request: RunRequest = { file:'main.cpp',mode:'file',action:'run',stdin:'' };
const allOutput = (events:RunEvent[], stream='stdout') => events.filter(e=>e.stream===stream).map(e=>e.text).join('').replace(/\r\n/g,'\n');
test('installed GCC and G++ are discovered with real version output', async () => { const info = await detectCompilers(defaults); assert.ok(info.cpp?.version.includes('g++')); assert.ok(info.c?.version.includes('gcc')); });
test('C++ compiles in a Unicode/space/metacharacter path and compares actual sample output', {timeout:90000}, async t => {
  const ex=examples[0]; const f=await fixture(t,ex.files); await f.runner.start(f.ws,{...request,action:'test',stdin:ex.input,expected:ex.output},defaults);
  assert.equal((await f.done).verdict,'passed'); assert.equal(allOutput(f.events),'42\n');
});
test('C uses gcc and stdin, produces the expected square', {timeout:90000}, async t => {
  const ex=examples[1]; const f=await fixture(t,ex.files); await f.runner.start(f.ws,{...request,file:'main.c',action:'test',stdin:ex.input,expected:ex.output},defaults);
  assert.equal((await f.done).verdict,'passed'); assert.equal(allOutput(f.events),'49\n');
});
test('BFS project links multiple translation units and executes its public sample', {timeout:90000}, async t => {
  const ex=examples[2]; const f=await fixture(t,ex.files); await f.runner.start(f.ws,{...request,mode:'project',action:'test',stdin:ex.input,expected:ex.output},defaults);
  assert.equal((await f.done).verdict,'passed'); assert.equal(allOutput(f.events),ex.output);
});
test('compile failure supplies a real source position and never starts the executable', {timeout:90000}, async t => {
  const f=await fixture(t,{'main.cpp':'int main() {\n  missing_symbol;\n}\n'}); await f.runner.start(f.ws,request,defaults);
  const result=await f.done; assert.equal(result.verdict,'compile-error'); assert.equal(result.diagnostics?.[0].file,'main.cpp'); assert.equal(result.diagnostics?.[0].line,2); assert.equal(f.events.some(e=>e.phase==='running'),false);
});
test('runtime nonzero exit is preserved', {timeout:90000}, async t => { const f=await fixture(t,{'main.cpp':'int main(){return 7;}'}); await f.runner.start(f.ws,request,defaults); const result=await f.done; assert.equal(result.verdict,'runtime-error'); assert.equal(result.exitCode,7); });
test('incorrect output is a wrong answer, not a successful sample', {timeout:90000}, async t => { const f=await fixture(t,examples[0].files); await f.runner.start(f.ws,{...request,action:'test',stdin:'1 2\n',expected:'4\n'},defaults); assert.equal((await f.done).verdict,'wrong-answer'); });
test('build-only action does not execute the program', {timeout:90000}, async t => { const f=await fixture(t,{'main.cpp':'int main(){return 7;}'}); await f.runner.start(f.ws,{...request,action:'build'},defaults); assert.equal((await f.done).verdict,'built'); assert.equal(f.events.some(e=>e.phase==='running'),false); });
test('stdin can be supplied after the process starts', {timeout:90000}, async t => {
  const f=await fixture(t,examples[0].files,(e,r)=>{if(e.phase==='running')setTimeout(()=>r.input('5 8\n',true),100);});
  await f.runner.start(f.ws,request,defaults); assert.equal((await f.done).verdict,'finished'); assert.equal(allOutput(f.events),'13\n');
});
test('infinite loop is terminated by the configured timeout', {timeout:90000}, async t => {
  const f=await fixture(t,{'main.cpp':'int main(){while(true){}}'}); await f.runner.start(f.ws,request,{...defaults,timeoutMs:1000}); assert.equal((await f.done).verdict,'timeout'); assert.equal(f.runner.busy,false);
});
test('explicit stop terminates an active process and blocks concurrent execution', {timeout:90000}, async t => {
  const f=await fixture(t,{'main.cpp':'int main(){while(true){}}'},(e,r)=>{if(e.phase==='running')setTimeout(()=>void r.stop(),150);});
  await f.runner.start(f.ws,request,defaults); await assert.rejects(()=>f.runner.start(f.ws,request,defaults),/已有/); assert.equal((await f.done).verdict,'stopped');
});
test('unbounded output is stopped at the output limit', {timeout:90000}, async t => {
  const f=await fixture(t,{'main.cpp':'#include <cstdio>\nint main(){while(true) std::puts("01234567890123456789012345678901234567890123456789");}'});
  await f.runner.start(f.ws,request,defaults); assert.equal((await f.done).verdict,'output-limit'); assert.ok(allOutput(f.events).length<=1024*1024);
});
test('missing compiler fails clearly and unlocks the runner', {timeout:90000}, async t => {
  const f=await fixture(t,examples[0].files); await assert.rejects(()=>f.runner.start(f.ws,request,{...defaults,compilerCpp:path.join(f.root,'missing.exe')}),/未找到/); assert.equal(f.runner.busy,false);
});
test('diagnostic parser handles drive colons and comparison normalizes CRLF/trailing blanks', () => {
  const root=process.platform==='win32'?'C:\\project':'/project'; const filename=path.join(root,'main.cpp');
  assert.deepEqual(parseDiagnostics(`${filename}:3:7: error: broken`,root),[{file:'main.cpp',line:3,column:7,severity:'error',message:'broken'}]);
  assert.equal(normalizeOutput('a  \r\nb\r\n'), 'a\nb'); assert.notEqual(normalizeOutput('a b'),normalizeOutput('ab'));
});
