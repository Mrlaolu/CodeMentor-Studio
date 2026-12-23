import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { isCppSource, isSuccessVerdict } from '../../shared/files';
import { checkedCases, normalizeOutput } from '../../shared/sample';
import type { CompilerInfo, Diagnostic, RunEvent, RunRequest, RuntimeFailure, Settings, ToolInfo } from '../../shared/types';
import { killProcessTree } from './process-tree';
import { processFailure } from './runtime';
import type { Workspace } from './workspace';

export { normalizeOutput } from '../../shared/sample';

const MAX_STDIN_LEN = 65_536;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const PROBE_TIMEOUT_MS = 5_000;
const COMPILE_TIMEOUT_MS = 45_000;
const CONSOLE_POLL_INTERVAL_MS = 80;

const DIAGNOSTIC_LOCATION_RE = /^(.*?):(\d+)(?::(\d+))?:\s+(fatal error|error|warning|note):\s+(.*)$/;
const UNLOCATED_DIAGNOSTIC_RE = /(?:fatal error|error|warning):|undefined reference to|multiple definition of|cannot find /i;

export function parseDiagnostics(text: string, root: string): Diagnostic[] {
  const output: Diagnostic[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = DIAGNOSTIC_LOCATION_RE.exec(line);
    if (match) {
      const file = path.relative(root, path.resolve(root, match[1])).split(path.sep).join('/');
      const severity = match[4].includes('error') ? 'error' : (match[4] as 'warning' | 'note');
      output.push({
        file,
        line: Number(match[2]),
        column: match[3] ? Number(match[3]) : 1,
        severity,
        message: match[5],
      });
    } else if (UNLOCATED_DIAGNOSTIC_RE.test(line)) {
      output.push({
        file: '',
        line: 0,
        column: 0,
        severity: /\bwarning:/.test(line) ? 'warning' : 'error',
        message: line.trim(),
      });
    }
  }
  return output;
}

function captureCommand(
  command: string,
  args: string[],
  timeout = PROBE_TIMEOUT_MS,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('编译器检测超时。'));
    }, timeout);

    child.stdout.on('data', data => {
      stdout += data;
      if (stdout.length > MAX_STDIN_LEN) child.kill();
    });
    child.stderr.on('data', data => {
      stderr += data;
    });
    child.on('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function probeCompiler(configured: string, command: string): Promise<ToolInfo | null> {
  try {
    let executable = configured;
    if (!executable) {
      const search = await captureCommand(process.platform === 'win32' ? 'where.exe' : 'which', [command]);
      executable = search.stdout.trim().split(/\r?\n/)[0];
    }
    if (!executable || !path.isAbsolute(executable)) return null;
    const result = await captureCommand(executable, ['--version']);
    if (result.code !== 0) return null;
    return { path: executable, version: result.stdout.trim().split(/\r?\n/)[0] };
  } catch {
    return null;
  }
}

export async function detectCompilers(settings: Pick<Settings, 'compilerCpp' | 'compilerC'>): Promise<CompilerInfo> {
  const [cpp, c] = await Promise.all([probeCompiler(settings.compilerCpp, 'g++'), probeCompiler(settings.compilerC, 'gcc')]);
  return { cpp, c };
}

export async function detectDebugger(
  settings: Pick<Settings, 'gdbPath' | 'compilerCpp' | 'compilerC'>,
  compilerPath?: string,
): Promise<ToolInfo | null> {
  const probe = async (file: string) => {
    const candidate = await probeCompiler(file, 'gdb');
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

export function decodeCompilerOutput(buffer: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder(process.platform === 'win32' ? 'gb18030' : 'utf-8').decode(buffer);
  }
}

function validateRunRequest(request: RunRequest): void {
  if (
    !['file', 'project'].includes(request.mode) ||
    !['build', 'run', 'test', 'debug'].includes(request.action) ||
    typeof request.stdin !== 'string' ||
    request.stdin.length > MAX_STDIN_LEN ||
    (request.expected !== undefined && (typeof request.expected !== 'string' || request.expected.length > MAX_STDIN_LEN))
  ) {
    throw new Error('无效的运行参数（输入上限 64 KB）。');
  }
  if (request.cases !== undefined) {
    if (request.execution !== 'capture' || !request.closeInput || !['test', 'run'].includes(request.action)) {
      throw new Error('多组用例仅支持样例测试。');
    }
    request.cases = checkedCases(request.cases);
  }
  if (request.execution !== undefined && !['console', 'capture'].includes(request.execution)) {
    throw new Error('未知的运行方式。');
  }
  if (request.closeInput !== undefined && typeof request.closeInput !== 'boolean') {
    throw new Error('输入流设置无效。');
  }
  if (request.execution === 'console' && request.action !== 'run' && request.action !== 'debug') {
    throw new Error('样例测试使用独立的输入和输出面板。');
  }
  if (request.action === 'debug' && (process.platform !== 'win32' || request.execution === 'capture')) {
    throw new Error('GDB 调试运行使用 Windows 独立控制台。');
  }
}

export class Runner {
  private child: ChildProcessWithoutNullStreams | null = null;
  private consoleChild: ChildProcess | null = null;
  private active = false;
  private stopReason: RunEvent['verdict'] | undefined;
  private stopPromise?: Promise<void>;

  constructor(
    private readonly buildRoot: string,
    private readonly emit: (event: RunEvent) => void,
    private readonly consoleRunner?: string,
  ) {}

  get busy(): boolean {
    return this.active;
  }

  async start(workspace: Workspace, request: RunRequest, settings: Settings): Promise<void> {
    if (this.active) throw new Error('已有编译或运行任务，请先停止。');
    validateRunRequest(request);

    this.active = true;
    this.stopReason = undefined;
    this.stopPromise = undefined;

    // Resolve preflight errors synchronously to the caller; process lifecycle is streamed.
    try {
      const sources = await workspace.sources(request.mode, request.file);
      const compilers = await detectCompilers(settings);
      const isCpp = sources.some(isCppSource);
      const selected = isCpp ? compilers.cpp : compilers.c;
      if (!selected) throw new Error(`未找到 ${isCpp ? 'G++' : 'GCC'}。请在设置中选择编译器。`);

      let gdb: string | undefined;
      if (request.action === 'debug') {
        gdb = (await detectDebugger(settings, selected.path))?.path;
        if (!gdb) throw new Error('未找到 GDB。请在设置中选择 gdb.exe，或将其加入 PATH。');
      }

      if (request.execution === 'console' || request.action === 'debug') {
        if (process.platform !== 'win32' || !this.consoleRunner) {
          throw new Error('当前环境不支持独立控制台运行。');
        }
        await fs.access(this.consoleRunner).catch(() => {
          throw new Error('缺少独立控制台运行器，请重新构建或安装 IDE。');
        });
      }

      if (this.stopReason) {
        this.active = false;
        this.emit({ kind: 'done', verdict: 'stopped', exitCode: null, durationMs: 0, diagnostics: [] });
        return;
      }

      await fs.mkdir(this.buildRoot, { recursive: true });
      const buildDir = await fs.mkdtemp(path.join(this.buildRoot, 'run-'));
      const executable = path.join(buildDir, process.platform === 'win32' ? 'program.exe' : 'program');

      void this.execute(workspace, request, settings, selected.path, sources, executable, isCpp, gdb).finally(async () => {
        await fs.rm(buildDir, { force: true, recursive: true }).catch(() => {});
      });
    } catch (error) {
      this.active = false;
      throw error;
    }
  }

  private async execute(
    workspace: Workspace,
    request: RunRequest,
    settings: Settings,
    compilerPath: string,
    sources: string[],
    executable: string,
    cpp: boolean,
    gdb?: string,
  ): Promise<void> {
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

      const args = [
        `-std=${standard}`,
        '-Wall',
        '-Wextra',
        '-g',
        '-O0',
        '-fdiagnostics-color=never',
        '-finput-charset=UTF-8',
        '-fexec-charset=UTF-8',
        '-I',
        workspace.root,
        ...sources,
        '-o',
        executable,
      ];
      const env = { ...process.env, PATH: path.dirname(compilerPath) + path.delimiter + process.env.PATH, LC_ALL: 'C', LANG: 'C' };
      const compiled = await this.runProcess(compilerPath, args, workspace.root, env, COMPILE_TIMEOUT_MS, '', true, true);
      diagnostics = parseDiagnostics(compiled.stderr, workspace.root);
      if (compiled.code !== 0 && !diagnostics.length && !this.stopReason) {
        diagnostics.push({
          file: '',
          line: 0,
          column: 0,
          severity: 'error',
          message: compiled.stderr.trim() || `编译器异常退出（${compiled.code ?? '未知退出码'}），请查看编译日志。`,
        });
      }

      exitCode = compiled.code;
      if (this.stopReason) {
        verdict = this.stopReason;
      } else if (compiled.code !== 0) {
        verdict = 'compile-error';
      } else if (request.action === 'build') {
        verdict = 'built';
      } else if (request.cases) {
        const summary = await this.runBatchCases(request.cases, executable, workspace.root, env, settings.timeoutMs, diagnostics);
        caseId = summary.caseId;
        verdict = summary.verdict;
        exitCode = summary.exitCode;
        runtimeFailure = summary.runtimeFailure;
      } else {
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
          const closeInput = request.closeInput === true || request.action === 'test' || request.stdin.length > 0;
          const result =
            request.execution === 'console'
              ? await this.runExternalConsole(executable, workspace.root, env, request.file)
              : await this.runProcess(executable, [], workspace.root, env, settings.timeoutMs, request.stdin, closeInput);
          exitCode = result.code;
          if (this.stopReason) {
            verdict = this.stopReason;
          } else if (result.code !== 0) {
            verdict = 'runtime-error';
            runtimeFailure = processFailure(result.code, 'process');
          } else if (request.action === 'test') {
            verdict = normalizeOutput(result.stdout) === normalizeOutput(request.expected ?? '') ? 'passed' : 'wrong-answer';
          } else {
            verdict = 'finished';
          }
        }
      }
    } catch (error) {
      const message = (error as Error).message;
      this.emit({ kind: 'output', stream: 'stderr', text: `${message}\n` });
      verdict = this.stopReason ?? 'runtime-error';
      if (!this.stopReason) {
        runtimeFailure = {
          source: gdb ? 'gdb' : 'process',
          kind: 'launch-error',
          message: message.slice(0, 1500),
          exitCode,
          stack: [],
        };
      }
    } finally {
      this.active = false;
      this.child = null;
      this.consoleChild = null;
      this.emit({
        kind: 'done',
        caseId,
        verdict,
        exitCode,
        diagnostics,
        runtimeFailure,
        durationMs: debugDuration ?? Date.now() - start,
      });
    }
  }

  private async runBatchCases(
    cases: NonNullable<RunRequest['cases']>,
    executable: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    timeoutMs: number,
    diagnostics: Diagnostic[],
  ) {
    // Preserve the first failure even when later cases pass. Run each in a fresh process.
    let selected: RunEvent | undefined;
    for (const item of cases) {
      if (this.stopReason) break;
      const caseId = item.caseId;
      this.emit({ kind: 'phase', phase: 'starting', diagnostics, caseId });
      const output = await this.runProcess(executable, [], cwd, env, timeoutMs, item.input, true);
      await this.stopPromise;

      const caseVerdict: RunEvent['verdict'] =
        this.stopReason ??
        (output.code !== 0
          ? 'runtime-error'
          : !item.compareExpected
            ? 'finished'
            : normalizeOutput(output.stdout) === normalizeOutput(item.expected)
              ? 'passed'
              : 'wrong-answer');

      const result: RunEvent = {
        kind: 'case',
        caseId,
        diagnostics,
        stdout: output.stdout,
        stderr: output.stderr,
        exitCode: output.code,
        verdict: caseVerdict,
        ...(caseVerdict === 'runtime-error' ? { runtimeFailure: processFailure(output.code, 'process') } : {}),
      };
      this.emit(result);

      if (result.verdict === 'stopped') {
        selected = result;
        break;
      }
      if (!selected || (isSuccessVerdict(selected.verdict) && result.verdict !== 'passed')) {
        selected = result;
      }
      this.stopReason = undefined;
      this.stopPromise = undefined;
    }

    return {
      caseId: selected?.caseId,
      verdict: selected?.verdict ?? ('stopped' as const),
      exitCode: selected?.exitCode ?? null,
      runtimeFailure: selected?.runtimeFailure,
    };
  }

  private runExternalConsole(
    executable: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    file: string,
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    if (this.stopReason) return Promise.resolve({ code: null, stdout: '', stderr: '' });
    const reportPath = path.join(path.dirname(executable), 'console-result.json');
    const title = `CodeMentor Studio - ${path.basename(file)}`;

    return new Promise((resolve, reject) => {
      const child = spawn(this.consoleRunner!, [executable, cwd, reportPath, title], {
        cwd,
        env,
        windowsHide: false,
        detached: true,
        shell: false,
        stdio: 'ignore',
      });
      this.consoleChild = child;

      let finished = false;
      let announced = false;
      let polling = false;
      let exited = false;

      const finish = (code: number | null, error?: Error) => {
        if (finished) return;
        finished = true;
        clearInterval(timer);
        this.consoleChild = null;
        child.unref();
        if (error) reject(error);
        else resolve({ code, stdout: '', stderr: '' });
      };

      const poll = async () => {
        if (polling || finished) return;
        polling = true;
        try {
          const data = JSON.parse(await fs.readFile(reportPath, 'utf8')) as {
            state: string;
            exitCode: number;
            consolePid: number;
          };
          if (!announced && (data.state === 'running' || data.state === 'done')) {
            announced = true;
            this.emit({ kind: 'phase', phase: 'running' });
            this.emit({ kind: 'console', consolePid: data.consolePid, consoleTitle: title });
            this.emit({ kind: 'output', stream: 'system', text: '[运行] 程序已在独立控制台启动，请在弹出窗口中输入。\n' });
          }
          if (data.state === 'done') finish(data.exitCode);
          else if (data.state === 'failed') finish(null, new Error(`无法打开独立控制台（Windows 错误 ${data.exitCode}）。`));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') finish(null, error as Error);
        } finally {
          polling = false;
          if (exited && !finished) {
            this.stopReason ??= 'stopped';
            finish(null);
          }
        }
      };

      const timer = setInterval(() => void poll(), CONSOLE_POLL_INTERVAL_MS);
      child.on('error', error => finish(null, error));
      child.on('exit', () => {
        exited = true;
        void poll();
      });
    });
  }

  private runProcess(
    command: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    timeout: number,
    input: string,
    closeInput: boolean,
    compilerOutput = false,
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    if (this.stopReason) return Promise.resolve({ code: null, stdout: '', stderr: '' });

    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd, env, windowsHide: true, shell: false, stdio: 'pipe' });
      this.child = child;

      if (!compilerOutput) {
        this.emit({ kind: 'phase', phase: 'running' });
        this.emit({ kind: 'output', stream: 'system', text: '[运行] 本地进程已就绪\n' });
      }

      let stdout = '';
      let stderr = '';
      let size = 0;
      const compilerStdout: Buffer[] = [];
      const compilerStderr: Buffer[] = [];
      const outDecoder = new StringDecoder('utf8');
      const errDecoder = new StringDecoder('utf8');
      const timer = setTimeout(() => {
        void this.stop('timeout');
      }, timeout);

      const handleChunk = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
        size += chunk.length;
        if (size > MAX_OUTPUT_BYTES) {
          void this.stop('output-limit');
          return;
        }
        if (compilerOutput) {
          (stream === 'stdout' ? compilerStdout : compilerStderr).push(chunk);
          return;
        }
        const text = (stream === 'stdout' ? outDecoder : errDecoder).write(chunk);
        if (stream === 'stdout') stdout += text;
        else stderr += text;
        this.emit({ kind: 'output', stream, text });
      };

      child.stdout.on('data', (data: Buffer) => handleChunk(data, 'stdout'));
      child.stderr.on('data', (data: Buffer) => handleChunk(data, 'stderr'));
      child.stdin.on('error', () => {});
      child.on('error', error => {
        clearTimeout(timer);
        this.child = null;
        reject(error);
      });
      child.on('close', code => {
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        if (compilerOutput) {
          stdout = decodeCompilerOutput(Buffer.concat(compilerStdout));
          stderr = decodeCompilerOutput(Buffer.concat(compilerStderr));
          if (stdout) this.emit({ kind: 'output', stream: 'stdout', text: stdout });
          if (stderr) this.emit({ kind: 'output', stream: 'stderr', text: stderr });
        }
        resolve({ code, stdout: stdout + outDecoder.end(), stderr: stderr + errDecoder.end() });
      });

      if (closeInput) child.stdin.end(input);
      else if (input) child.stdin.write(input);
    });
  }

  input(text: string, end = false): void {
    if (typeof text !== 'string' || text.length > MAX_STDIN_LEN) throw new Error('输入过长。');
    if (!this.child || this.child.stdin.destroyed || this.child.stdin.writableEnded) {
      throw new Error('当前程序没有等待交互输入。');
    }
    if (end) this.child.stdin.end(text);
    else this.child.stdin.write(text);
  }

  async stop(reason: RunEvent['verdict'] = 'stopped'): Promise<void> {
    if (!this.active) return;
    this.stopReason ??= reason;
    const child = this.consoleChild ?? this.child;
    if (!child?.pid) return;
    this.stopPromise ??= killProcessTree(child);
    await this.stopPromise;
  }
}
