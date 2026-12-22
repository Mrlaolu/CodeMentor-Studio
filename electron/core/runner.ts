import { spawn, type ChildProcessWithoutNullStreams, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { CompilerInfo, Diagnostic, RunEvent, RunRequest, RuntimeFailure, Settings } from '../../shared/types';
import { processFailure } from './runtime';
import type { Workspace } from './workspace';
import { checkedCases, normalizeOutput } from '../../shared/sample';
export { normalizeOutput } from '../../shared/sample';

export function parseDiagnostics(text: string, root: string): Diagnostic[] {
  const output: Diagnostic[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(.*?):(\d+):(\d+):\s+(fatal error|error|warning|note):\s+(.*)$/.exec(line);
    if (m) output.push({ file: path.relative(root, path.resolve(root, m[1])).split(path.sep).join('/'), line: Number(m[2]), column: Number(m[3]), severity: m[4].includes('error') ? 'error' : m[4] as 'warning' | 'note', message: m[5] });
    else {
      const location = /^(.*?):(\d+):\s+(fatal error|error|warning|note):\s+(.*)$/.exec(line);
      if(location) output.push({file:path.relative(root,path.resolve(root,location[1])).split(path.sep).join('/'),line:Number(location[2]),column:1,severity:location[3].includes('error')?'error':location[3] as 'warning'|'note',message:location[4]});
      else if(/(?:fatal error|error|warning):|undefined reference to|multiple definition of|cannot find /i.test(line)) output.push({file:'',line:0,column:0,severity:/\bwarning:/.test(line)?'warning':'error',message:line.trim()});
    }
  }
  return output;
}
function capture(command: string, args: string[], timeout = 5000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('编译器检测超时。')); }, timeout);
    child.stdout.on('data', data => { stdout += data; if (stdout.length > 65536) child.kill(); });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}
async function compiler(configured: string, command: string) {
  try {
    let executable = configured;
    if (!executable) {
      const search = await capture(process.platform === 'win32' ? 'where.exe' : 'which', [command]);
      executable = search.stdout.trim().split(/\r?\n/)[0];
    }
    if (!executable || !path.isAbsolute(executable)) return null;
    const result = await capture(executable, ['--version']);
    if (result.code !== 0) return null;
    return { path: executable, version: result.stdout.trim().split(/\r?\n/)[0] };
  } catch { return null; }
}
export async function detectCompilers(settings: Pick<Settings, 'compilerCpp' | 'compilerC'>): Promise<CompilerInfo> {
  const [cpp, c] = await Promise.all([compiler(settings.compilerCpp, 'g++'), compiler(settings.compilerC, 'gcc')]);
  return { cpp, c };
}
export async function detectDebugger(settings: Pick<Settings, 'gdbPath' | 'compilerCpp' | 'compilerC'>, compilerPath?: string) {
  const probe = async (file: string) => {
    const candidate = await compiler(file, 'gdb');
    return candidate && /\bgdb\b/i.test(candidate.version) ? candidate : null;
  };
  if (settings.gdbPath) return probe(settings.gdbPath);
  const selected = compilerPath || settings.compilerCpp || settings.compilerC;
  if (selected) {
    const sibling = path.join(path.dirname(selected), 'gdb.exe');
    if (await fs.stat(sibling).then(stat => stat.isFile(), () => false)) {
      const result = await probe(sibling);
      if (result) return result;
    }
  }
  return probe('');
}
export function decodeCompilerOutput(buffer: Buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return new TextDecoder(process.platform === 'win32' ? 'gb18030' : 'utf-8').decode(buffer); }
}

export class Runner {
  private child: ChildProcessWithoutNullStreams | null = null;
  private active = false;
  private stopReason: RunEvent['verdict'] | undefined;
  private stopPromise?: Promise<void>;
  private consoleChild: ChildProcess | null = null;
  constructor(private readonly buildRoot: string, private readonly emit: (event: RunEvent) => void, private readonly consoleRunner?: string) {}
  get busy() { return this.active; }
  async start(workspace: Workspace, request: RunRequest, settings: Settings) {
    if (this.active) throw new Error('已有编译或运行任务，请先停止。');
    if (!['file', 'project'].includes(request.mode) || !['build', 'run', 'test', 'debug'].includes(request.action) || typeof request.stdin !== 'string' || request.stdin.length > 65536 || (request.expected !== undefined && (typeof request.expected !== 'string' || request.expected.length > 65536))) throw new Error('无效的运行参数（输入上限 64 KB）。');
    if (request.cases !== undefined) {
      if (request.execution !== 'capture' || !request.closeInput || !['test','run'].includes(request.action)) throw new Error('多组用例仅支持样例测试。');
      request.cases = checkedCases(request.cases);
    }
    if(request.execution!==undefined&&!['console','capture'].includes(request.execution))throw new Error('未知的运行方式。');
    if(request.closeInput!==undefined&&typeof request.closeInput!=='boolean')throw new Error('输入流设置无效。');
    if (request.execution === 'console' && request.action !== 'run' && request.action !== 'debug') throw new Error('样例测试使用独立的输入和输出面板。');
    if (request.action === 'debug' && (process.platform !== 'win32' || request.execution === 'capture')) throw new Error('GDB 调试运行使用 Windows 独立控制台。');
    this.active = true;
    this.stopReason = undefined;
    this.stopPromise = undefined;
    // Resolve preflight errors synchronously to the caller; process lifecycle is streamed.
    try {
      const sources = await workspace.sources(request.mode, request.file);
      const compilers = await detectCompilers(settings);
      const isCpp = sources.some(s => /\.(cpp|cc|cxx)$/i.test(s));
      const selected = isCpp ? compilers.cpp : compilers.c;
      if (!selected) throw new Error(`未找到 ${isCpp ? 'G++' : 'GCC'}。请在设置中选择编译器。`);
      let gdb: string | undefined;
      if (request.action === 'debug') {
        gdb = (await detectDebugger(settings, selected.path))?.path;
        if (!gdb) throw new Error('未找到 GDB。请在设置中选择 gdb.exe，或将其加入 PATH。');
      }
      if(request.execution==='console' || request.action === 'debug') {
        if(process.platform!=='win32'||!this.consoleRunner)throw new Error('当前环境不支持独立控制台运行。');
        await fs.access(this.consoleRunner).catch(()=>{throw new Error('缺少独立控制台运行器，请重新构建或安装 IDE。');});
      }
      if (this.stopReason) { this.active = false; this.emit({ kind: 'done', verdict: 'stopped', exitCode: null, durationMs: 0, diagnostics: [] }); return; }
      await fs.mkdir(this.buildRoot, { recursive: true });
      const build = await fs.mkdtemp(path.join(this.buildRoot, 'run-'));
      const executable = path.join(build, process.platform === 'win32' ? 'program.exe' : 'program');
      void this.execute(workspace, request, settings, selected.path, sources, executable, isCpp, gdb).finally(async () => { await fs.rm(build, { force: true, recursive: true }).catch(() => {}); });
    } catch (error) { this.active = false; throw error; }
  }
  private async execute(workspace: Workspace, request: RunRequest, settings: Settings, compilerPath: string, sources: string[], executable: string, cpp: boolean, gdb?: string) {
    const start = Date.now();
    let diagnostics: Diagnostic[] = [];
    let verdict: RunEvent['verdict'] = 'runtime-error';
    let exitCode: number | null = null;
    let runtimeFailure: RuntimeFailure | undefined;
    let caseId: string | undefined;
    let debugDuration: number | undefined;
    try {
      this.emit({ kind: 'phase', phase: 'compiling' });
      const standard = cpp ? settings.standard : settings.cStandard ?? 'c11';
      this.emit({ kind: 'output', stream: 'system', text: `[编译] ${path.basename(compilerPath)} · ${sources.length} 个源文件 · ${standard}\n` });
      const args = ['-std=' + standard, '-Wall', '-Wextra', '-g', '-O0', '-fdiagnostics-color=never', '-finput-charset=UTF-8', '-fexec-charset=UTF-8', '-I', workspace.root, ...sources, '-o', executable];
      const env = { ...process.env, PATH: path.dirname(compilerPath) + path.delimiter + process.env.PATH, LC_ALL: 'C', LANG: 'C' };
      const compiled = await this.process(compilerPath, args, workspace.root, env, 45000, '', true, true);
      diagnostics = parseDiagnostics(compiled.stderr, workspace.root);
      if(compiled.code!==0&&!diagnostics.length&&!this.stopReason)diagnostics.push({file:'',line:0,column:0,severity:'error',message:compiled.stderr.trim()||`编译器异常退出（${compiled.code ?? '未知退出码'}），请查看编译日志。`});
      exitCode = compiled.code;
      if (this.stopReason) verdict = this.stopReason;
      else if (compiled.code !== 0) verdict = 'compile-error';
      else if (request.action === 'build') verdict = 'built';
      else if (request.cases) {
        // Preserve the first failure even when later cases pass. Run each in a new process.
        let selected: RunEvent | undefined;
        for (const item of request.cases) {
          if (this.stopReason) break;
          caseId = item.caseId;
          this.emit({kind:'phase',phase:'starting',diagnostics,caseId});
          const output = await this.process(executable, [], workspace.root, env, settings.timeoutMs, item.input, true);
          await this.stopPromise;
          const result: RunEvent = {kind:'case', caseId, diagnostics, stdout:output.stdout, stderr:output.stderr, exitCode:output.code,
            verdict:this.stopReason ?? (output.code !== 0 ? 'runtime-error' : !item.compareExpected ? 'finished'
              : normalizeOutput(output.stdout) === normalizeOutput(item.expected) ? 'passed' : 'wrong-answer')};
          if (result.verdict === 'runtime-error') result.runtimeFailure = processFailure(output.code, 'process');
          this.emit(result);
          if (result.verdict === 'stopped') { selected = result; break; }
          if (!selected || (['passed','finished'].includes(selected.verdict!) && result.verdict !== 'passed')) selected = result;
          this.stopReason = undefined;
          this.stopPromise = undefined;
        }
        caseId = selected?.caseId;
        verdict = selected?.verdict ?? 'stopped';
        exitCode = selected?.exitCode ?? null;
        runtimeFailure = selected?.runtimeFailure;
      }
      else {
        exitCode = null;
        this.emit({ kind: 'phase', phase: 'starting', diagnostics });
        this.emit({ kind: 'output', stream: 'system', text: '[启动] 正在等待本地进程准备就绪…\n' });
        if (gdb) {
          const { debugProgram } = await import('./gdb.js');
          const title = `GDB · ${path.basename(request.file)}`;
          const run = await debugProgram(workspace, executable, gdb, env, this.consoleRunner!, title, pid => {
            this.emit({ kind: 'phase', phase: 'running' });
            this.emit({ kind: 'console', consolePid: pid, consoleTitle: title });
            this.emit({ kind: 'output', stream: 'system', text: '[GDB] 程序已在独立控制台启动，请在弹出窗口中输入。\n' });
          });
          debugDuration = run.durationMs;
          exitCode = run.code;
          runtimeFailure = run.runtimeFailure;
          verdict = this.stopReason ?? (runtimeFailure ? 'runtime-error' : 'finished');
        } else {
          const result = request.execution === 'console'
            ? await this.externalConsole(executable, workspace.root, env, request.file)
            : await this.process(executable, [], workspace.root, env, settings.timeoutMs, request.stdin, request.closeInput === true || request.action === 'test' || request.stdin.length > 0);
          exitCode = result.code;
          if (this.stopReason) verdict = this.stopReason;
          else if (result.code !== 0) {
            verdict = 'runtime-error';
            runtimeFailure = processFailure(result.code, 'process');
          } else if (request.action === 'test') verdict = normalizeOutput(result.stdout) === normalizeOutput(request.expected ?? '') ? 'passed' : 'wrong-answer';
          else verdict = 'finished';
        }
      }
    } catch (e) {
      const message = (e as Error).message;
      this.emit({ kind: 'output', stream: 'stderr', text: message + '\n' });
      verdict = this.stopReason ?? 'runtime-error';
      if (!this.stopReason) runtimeFailure = { source: gdb ? 'gdb' : 'process', kind: 'launch-error', message: message.slice(0, 1500), exitCode, stack: [] };
    } finally {
      this.active = false;
      this.child = null;
      this.consoleChild = null;
      this.emit({ kind: 'done', caseId, verdict, exitCode, diagnostics, runtimeFailure, durationMs: debugDuration ?? Date.now() - start });
    }
  }
  private externalConsole(executable:string,cwd:string,env:NodeJS.ProcessEnv,file:string):Promise<{code:number|null;stdout:string;stderr:string}> {
    if(this.stopReason)return Promise.resolve({code:null,stdout:'',stderr:''});
    const report=path.join(path.dirname(executable),'console-result.json');
    const title=`CodeMentor Studio - ${path.basename(file)}`;
    return new Promise((resolve,reject)=>{
      const child=spawn(this.consoleRunner!,[executable,cwd,report,title],{cwd,env,windowsHide:false,detached:true,shell:false,stdio:'ignore'});
      this.consoleChild=child;
      let finished=false,announced=false,polling=false,exited=false;
      const finish=(code:number|null,error?:Error)=>{if(finished)return;finished=true;clearInterval(timer);this.consoleChild=null;child.unref();if(error)reject(error);else resolve({code,stdout:'',stderr:''});};
      const poll=async()=>{
        if(polling||finished)return;polling=true;
        try {
          const data=JSON.parse(await fs.readFile(report,'utf8')) as {state:string;exitCode:number;consolePid:number};
          if(!announced&&(data.state==='running'||data.state==='done')){announced=true;this.emit({kind:'phase',phase:'running'});this.emit({kind:'console',consolePid:data.consolePid,consoleTitle:title});this.emit({kind:'output',stream:'system',text:'[运行] 程序已在独立控制台启动，请在弹出窗口中输入。\n'});}
          if(data.state==='done')finish(data.exitCode);
          else if(data.state==='failed')finish(null,new Error(`无法打开独立控制台（Windows 错误 ${data.exitCode}）。`));
        } catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT')finish(null,error as Error); }
        finally { polling=false;if(exited&&!finished){this.stopReason??='stopped';finish(null);} }
      };
      const timer=setInterval(()=>void poll(),80);
      child.on('error',error=>finish(null,error));
      child.on('exit',()=>{exited=true;void poll();});
    });
  }
  private process(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number, input: string, closeInput: boolean, compilerOutput = false): Promise<{ code: number | null; stdout: string; stderr: string }> {
    if (this.stopReason) return Promise.resolve({ code: null, stdout: '', stderr: '' });
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd, env, windowsHide: true, shell: false, stdio: 'pipe' });
      this.child = child;
      if (!compilerOutput) { this.emit({ kind: 'phase', phase: 'running' }); this.emit({ kind: 'output', stream: 'system', text: '[运行] 本地进程已就绪\n' }); }
      let stdout = '', stderr = '', size = 0;
      const compilerStdout: Buffer[] = [], compilerStderr: Buffer[] = [];
      const outDecoder = new StringDecoder('utf8'), errDecoder = new StringDecoder('utf8');
      const timer = setTimeout(() => { void this.stop('timeout'); }, timeout);
      const output = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
        size += chunk.length;
        if (size > 1024 * 1024) { void this.stop('output-limit'); return; }
        if (compilerOutput) { (stream === 'stdout' ? compilerStdout : compilerStderr).push(chunk); return; }
        const text = (stream === 'stdout' ? outDecoder : errDecoder).write(chunk);
        if (stream === 'stdout') stdout += text; else stderr += text;
        this.emit({ kind: 'output', stream, text });
      };
      child.stdout.on('data', (data: Buffer) => output(data, 'stdout'));
      child.stderr.on('data', (data: Buffer) => output(data, 'stderr'));
      child.stdin.on('error', () => {});
      child.on('error', error => { clearTimeout(timer); this.child = null; reject(error); });
      child.on('close', code => {
        clearTimeout(timer); if (this.child === child) this.child = null;
        if (compilerOutput) {
          stdout = decodeCompilerOutput(Buffer.concat(compilerStdout)); stderr = decodeCompilerOutput(Buffer.concat(compilerStderr));
          if (stdout) this.emit({ kind: 'output', stream: 'stdout', text: stdout });
          if (stderr) this.emit({ kind: 'output', stream: 'stderr', text: stderr });
        }
        resolve({ code, stdout: stdout + outDecoder.end(), stderr: stderr + errDecoder.end() });
      });
      if (closeInput) child.stdin.end(input); else if (input) child.stdin.write(input);
    });
  }
  input(text: string, end = false) {
    if (typeof text !== 'string' || text.length > 65536) throw new Error('输入过长。');
    if (!this.child || this.child.stdin.destroyed || this.child.stdin.writableEnded) throw new Error('当前程序没有等待交互输入。');
    if (end) this.child.stdin.end(text); else this.child.stdin.write(text);
  }
  async stop(reason: RunEvent['verdict'] = 'stopped') {
    if (!this.active) return;
    this.stopReason ??= reason;
    const child = this.consoleChild ?? this.child;
    if (!child?.pid) return;
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = (async () => {
      if (process.platform === 'win32') {
        try { await capture('taskkill.exe', ['/PID', String(child.pid), '/T', '/F']); } catch { child.kill('SIGKILL'); }
      } else child.kill('SIGKILL');
    })();
    await this.stopPromise;
  }
}
