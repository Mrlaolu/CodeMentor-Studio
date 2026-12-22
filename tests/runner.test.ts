import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { Workspace } from '../electron/core/workspace';
import { detectCompilers, detectDebugger, normalizeOutput, parseDiagnostics } from '../electron/core/runner';
import { RunnerHost as Runner } from '../electron/core/runner-host';
import { defaults } from '../electron/core/store';
import { examples } from '../shared/examples';
import type { RunEvent, RunRequest } from '../shared/types';
const execute=promisify(execFile);

async function fixture(t: { after(fn: () => Promise<void>): void }, files: Record<string,string>, extra?: (e: RunEvent, runner: Runner) => void) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'codementor-run-'));
  const project = path.join(root,'中文 路径 & spaces'); await fs.mkdir(project);
  for (const [name,text] of Object.entries(files)) await fs.writeFile(path.join(project,name), text);
  const ws = await Workspace.open(project, path.join(root,'data'));
  const events: RunEvent[] = [];
  let resolve!: (e: RunEvent) => void;
  const done = new Promise<RunEvent>(r => resolve=r);
  const runner = new Runner(path.join(root,'builds'), e => { events.push(e); extra?.(e,runner); if(e.kind === 'done') resolve(e); },path.resolve('dist-electron/electron/core/runner-worker.js'),path.resolve('native/bin/console-runner.exe'));
  t.after(async () => { await runner.stop(); if(runner.busy) await done;for(const e of events)if(e.kind==='console'&&e.consolePid)await execute('taskkill.exe',['/PID',String(e.consolePid),'/T','/F'],{windowsHide:true}).catch(()=>{}); assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'codementor-run-')); await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}); });
  return { runner, ws, events, done, root, project };
}
const request: RunRequest = { file:'main.cpp',mode:'file',action:'run',stdin:'' };
const allOutput = (events:RunEvent[], stream='stdout') => events.filter(e=>e.stream===stream).map(e=>e.text).join('').replace(/\r\n/g,'\n');
const consoleDriver = path.resolve('native/bin/console-input-test.exe');
async function debugConsoleSummary(root: string, pid: number, expected: RegExp) {
  const screen = path.join(root, 'debug-console.txt');
  let text = '';
  for (let attempt = 0; attempt < 12; attempt++) {
    await execute(consoleDriver, [String(pid), 'read', screen, ''], { windowsHide: true, timeout: 3000 });
    text = await fs.readFile(screen, 'utf8');
    if (/按任意键关闭/.test(text)) break;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  assert.match(text, expected);
  assert.match(text, /运行用时：\d+ ms/);
  assert.match(text, /按任意键关闭/);
  await execute(consoleDriver, [String(pid), 'send', screen, '\n'], { windowsHide: true, timeout: 3000 });
  for (let attempt = 0; attempt < 25; attempt++) {
    try { process.kill(pid, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') return; throw error; }
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  assert.fail('The debug console should close after a keypress');
}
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
test('GDB accepts console input and returns a project-relative crash stack', { timeout: 90000 }, async t => {
  const gdb = await detectDebugger(defaults);
  if (!gdb) return t.skip('GDB is not installed');
  const source = '#include <stdio.h>\nint main(void) {\n  int n;\n  if (scanf("%d", &n) != 1 || n != 42) return 7;\n  volatile int *pointer = 0;\n  return *pointer;\n}\n';
  const f = await fixture(t, { 'main.c': source });
  const driver = path.resolve('native/bin/console-input-test.exe');
  const console = new Promise<number>(resolve => {
    const check = setInterval(() => {
      const pid = f.events.find(event => event.kind === 'console')?.consolePid;
      if (pid) { clearInterval(check); resolve(pid); }
    }, 50);
    t.after(() => clearInterval(check));
  });
  await f.runner.start(f.ws, { ...request, file: 'main.c', action: 'debug', execution: 'console' }, { ...defaults, gdbPath: gdb.path });
  const pid = await Promise.race([console, f.done.then(event => { throw new Error(JSON.stringify(event)); })]);
  for (let attempt = 0; ; attempt++) {
    try {
      await execute(driver, [String(pid), 'send', path.join(f.root, 'unused.txt'), '42\n'], { windowsHide: true, timeout: 5000 });
      break;
    } catch (error) {
      if ((error as { code?: number }).code !== 4 || attempt === 14) throw new Error(JSON.stringify(f.events), { cause: error });
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
  const result = await f.done;
  assert.equal(result.verdict, 'runtime-error');
  assert.equal(result.runtimeFailure?.signal, 'SIGSEGV');
  assert.equal(result.runtimeFailure?.source, 'gdb');
  assert.ok(result.runtimeFailure?.stack.some(frame => frame.file === 'main.c' && frame.line === 6), JSON.stringify(result));
  await debugConsoleSummary(f.root, pid, /退出码：—（SIGSEGV）/);
});

test('GDB distinguishes a normal exit from a nonzero exit', { timeout: 90000 }, async t => {
  const gdb = await detectDebugger(defaults);
  if (!gdb) return t.skip('GDB is not installed');
  for (const code of [0, 13]) {
    const f = await fixture(t, { 'main.c': `#include <stdio.h>\nint main(void) { puts("output-kept"); return ${code}; }` });
    await f.runner.start(f.ws, { ...request, file: 'main.c', action: 'debug' }, { ...defaults, gdbPath: gdb.path });
    const result = await f.done;
    assert.equal(result.exitCode, code, JSON.stringify(result));
    assert.equal(result.verdict, code === 0 ? 'finished' : 'runtime-error');
    if (code !== 0) assert.equal(result.runtimeFailure?.exitCode, code);
    const pid = f.events.find(event => event.kind === 'console')?.consolePid;
    assert.ok(pid);
    await debugConsoleSummary(f.root, pid, new RegExp(`output-kept[\\s\\S]*退出码：${code}\\s`));
  }
});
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
test('compiler and linker errors without a source column remain visible diagnostics',()=>{
  const diagnostics=parseDiagnostics('main.cpp:4: error: expected semicolon\ncollect2.exe: error: ld returned 1 exit status\nfile.o: undefined reference to missing_function',process.cwd());
  assert.equal(diagnostics.length,3);assert.equal(diagnostics[0].line,4);assert.equal(diagnostics[1].line,0);assert.ok(diagnostics[2].message.includes('undefined reference'));
});
test('a real linker failure reports the cause and does not open a console',{timeout:90000},async t=>{
  const f=await fixture(t,{'main.cpp':'extern void missing_function();\nint main(){missing_function();}'});
  await f.runner.start(f.ws,{...request,execution:'console'},defaults);
  const result=await f.done;assert.equal(result.verdict,'compile-error');assert.ok(result.diagnostics?.some(d=>d.message.includes('undefined reference')));assert.equal(f.events.some(e=>e.kind==='console'),false);
});
test('external Windows console accepts real console input and preserves output after program exit',{timeout:90000},async t=>{
  const text='#include <stdio.h>\nint main(){int a,b;if(scanf("%d%d",&a,&b)!=2)return 7;printf("<answer>%d</answer>\\n",a+b);return 0;}';
  const f=await fixture(t,{'main.c':text},(e)=>{if(e.kind==='console'&&e.consolePid)setTimeout(()=>void execute(path.resolve('native/bin/console-input-test.exe'),[String(e.consolePid),'send',path.join(f.root,'unused.txt'),'20 22\n'],{windowsHide:true}),1600);});
  await f.runner.start(f.ws,{...request,file:'main.c',execution:'console',stdin:'999 999\n'},{...defaults,timeoutMs:1000});
  const result=await f.done;assert.equal(result.verdict,'finished');assert.equal(result.exitCode,0);
  const consolePid=f.events.find(e=>e.kind==='console')?.consolePid;assert.ok(consolePid);
  const screen=path.join(f.root,'console-screen.txt');
  await execute(path.resolve('native/bin/console-input-test.exe'),[String(consolePid),'read',screen,''],{windowsHide:true});
  const output=await fs.readFile(screen,'utf8');assert.ok(output.startsWith('visible=1'));assert.ok(output.includes('<answer>42</answer>'));assert.ok(output.includes('按任意键关闭'));
  await fs.mkdir('artifacts',{recursive:true});await fs.writeFile('artifacts/external-console-screen.txt',output.replace(/ {2,}/g,'\n').trim()+'\n');
});
test('external console waiting for input is not limited by the sample-test timeout and can be stopped',{timeout:90000},async t=>{
  const f=await fixture(t,examples[0].files,(e,r)=>{if(e.kind==='console')setTimeout(()=>void r.stop(),1600);});
  await f.runner.start(f.ws,{...request,execution:'console'},{...defaults,timeoutMs:1000});
  assert.equal((await f.done).verdict,'stopped');
});
test('sample run with empty input closes stdin and preserves stdout/stderr separately',{timeout:90000},async t=>{
  const f=await fixture(t,{'main.c':'#include <stdio.h>\nint main(){int n;if(scanf("%d",&n)!=1){fprintf(stderr,"no input\\n");return 7;}printf("%d\\n",n);return 0;}'});
  await f.runner.start(f.ws,{...request,file:'main.c',execution:'capture',closeInput:true,stdin:''},defaults);
  const result=await f.done;assert.equal(result.verdict,'runtime-error');assert.equal(result.exitCode,7);assert.equal(allOutput(f.events),'');assert.ok(allOutput(f.events,'stderr').includes('no input'));assert.equal(f.events.some(e=>e.kind==='console'),false);
});

test('batch compiles once, preserves the first mismatch and distinguishes empty expected from no comparison', {timeout:90000},async t=>{
  const f=await fixture(t,{'a.c':'#include <stdio.h>\nint main(void){int n;scanf("%d",&n);if(n)printf("%d",n);return 0;}'});
  const cases=['2','0','9'].map((input,i)=>({caseId:'case'+i,name:'case',input,expected:'',compareExpected:i<2,origin:{kind:'manual' as const}}));
  await f.runner.start(f.ws,{...request,file:'a.c',execution:'capture',closeInput:true,action:'test',cases},defaults);
  const done=await f.done;
  assert.equal(done.verdict,'wrong-answer');
  assert.equal(done.caseId,'case0');
  assert.equal(f.events.filter(e=>e.phase==='compiling').length,1);
  assert.deepEqual(f.events.filter(e=>e.kind==='case').map(e=>e.verdict),['wrong-answer','passed','finished']);
});

test('stopping a batch cancels the current process and leaves later cases unrun',{timeout:90000},async t=>{
  const f=await fixture(t,{'a.c':'int main(void){for(;;){} }'},(event,runner)=>{
    if(event.phase==='running') void runner.stop();
  });
  const cases=['1','2','3'].map(caseId=>({caseId,name:caseId,input:'',expected:'',compareExpected:true,origin:{kind:'manual' as const}}));
  await f.runner.start(f.ws,{...request,file:'a.c',execution:'capture',closeInput:true,action:'test',cases},defaults);
  assert.equal((await f.done).verdict,'stopped');
  assert.deepEqual(f.events.filter(e=>e.phase==='starting').map(e=>e.caseId),['1']);
  assert.equal(f.events.some(e=>e.verdict==='passed'),false);
});
