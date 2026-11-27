import path from 'node:path';
import { promises as fs } from 'node:fs';
import { GDBDebugSession } from 'cdt-gdb-adapter';
import type { AttachRequestArguments, LaunchRequestArguments, IGDBProcessManager } from 'cdt-gdb-adapter';
import { GDBBackendFactory } from 'cdt-gdb-adapter/dist/desktop/factories/GDBBackendFactory';
import type { RequestArgRun } from 'cdt-gdb-adapter/dist/types/session';
import type { DebugProtocol } from '@vscode/debugprotocol';
import type { RuntimeFailure, RuntimeFrame } from '../../shared/types';
import { processFailure } from './runtime';
import type { Workspace } from './workspace';
import { holdDebugConsole } from './debug-console';

type Fields = Record<string, unknown>;
type DebugResult = { code: number | null; durationMs: number; runtimeFailure?: RuntimeFailure };

const signalNames: Record<string, string> = {
  SIGSEGV: '访问无效内存',
  SIGABRT: '程序主动中止',
  SIGFPE: '算术异常',
  SIGILL: '非法指令',
  SIGBUS: '内存访问异常',
  SIGTRAP: '触发调试陷阱',
};

function parseExitCode(value: unknown) {
  if (typeof value !== 'string' || !/^(?:0x[\da-f]+|\d+)$/i.test(value)) return null;
  return /^0[0-7]+$/.test(value) ? parseInt(value, 8) : Number(value);
}

async function projectFrame(workspace: Workspace, frame: DebugProtocol.StackFrame): Promise<RuntimeFrame> {
  const info: RuntimeFrame = { functionName: typeof frame.name === 'string' ? frame.name.slice(0, 240) : '未知函数' };
  const raw = frame.source?.path;
  if (!raw || !Number.isInteger(frame.line) || frame.line < 1) return info;

  const candidates = [raw];
  // Some Windows GDB builds report each escaped pathname byte as a Latin-1 character.
  if (/[^\x00-\x7f]/.test(raw) && !/[^\x00-\xff]/.test(raw)) {
    const bytes = Buffer.from(raw, 'latin1');
    for (const encoding of ['utf-8', 'gb18030']) {
      try { candidates.push(new TextDecoder(encoding, { fatal: true }).decode(bytes)); }
      catch { /* Try the next encoding. */ }
    }
  }
  for (const candidate of new Set(candidates)) {
    const relative = path.relative(workspace.root, path.resolve(workspace.root, candidate)).split(path.sep).join('/');
    if (!relative || relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) continue;
    const valid = await workspace.resolve(relative).then(target => fs.stat(target)).then(stat => stat.isFile()).catch(() => false);
    if (valid) return { ...info, file: relative, line: frame.line, column: Math.max(1, frame.column || 1) };
  }
  return info;
}

class LocalDebugSession extends GDBDebugSession {
  private handlers = new Map<number, (message: DebugProtocol.Response) => void>();
  private sequence = 0;
  private exitCode: number | null = null;
  private manager?: IGDBProcessManager;
  private disconnecting = false;
  private entry?: () => void;
  private readonly listener: { dispose(): void };

  constructor(private readonly events: {
    started: (pid: number) => void;
    stopped: (data: Fields) => void;
    exited: (code: number | null) => void;
    failed: (error: Error) => void;
  }) {
    const factory = new GDBBackendFactory();
    super({
      createGDBManager: async (...args) => {
        this.manager = await factory.createGDBManager(...args);
        return this.manager;
      },
      createBackend: (...args) => factory.createBackend(...args),
    });
    this.listener = this.onDidSendMessage(message => {
      const response = message as DebugProtocol.Response;
      if (response.type === 'response') this.handlers.get(response.request_seq)?.(response);
    });
  }

  request<T>(command: string, args?: object, timeout = 8000): Promise<T> {
    const seq = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.handlers.delete(seq);
        reject(new Error(`GDB 响应超时（${command}）。`));
      }, timeout);
      this.handlers.set(seq, response => {
        this.handlers.delete(seq);
        clearTimeout(timer);
        if (response.success) resolve(response.body as T);
        else reject(new Error(response.message || `GDB 请求失败（${command}）。`));
      });
      this.handleMessage({ seq, type: 'request', command, arguments: args } as DebugProtocol.Request);
    });
  }

  protected override async setupCommonLoggerAndBackends(args: LaunchRequestArguments | AttachRequestArguments) {
    await super.setupCommonLoggerAndBackends(args);
    this.gdb.once('exit', () => {
      if (!this.disconnecting) this.events.failed(new Error('GDB 在返回调试结果前退出。'));
    });
  }

  protected override handleGDBNotify(kind: string, data: Fields) {
    super.handleGDBNotify(kind, data);
    if (kind === 'thread-group-started') {
      const pid = Number(data.pid);
      if (Number.isSafeInteger(pid) && pid > 0) this.events.started(pid);
    }
    if (kind === 'thread-group-exited') this.exitCode = parseExitCode(data['exit-code']);
  }

  protected override handleGDBStopped(data: Fields) {
    super.handleGDBStopped(data);
    if (this.entry && (data.reason === 'end-stepping-range' || data.reason === 'breakpoint-hit' ||
        data.reason === 'signal-received' && ['0', 'SIGTRAP'].includes(String(data['signal-name'])))) {
      const ready = this.entry;
      this.entry = undefined;
      ready();
      return;
    }
    if (data.reason === 'exited-normally') this.events.exited(0);
    else if (data.reason === 'exited') this.events.exited(parseExitCode(data['exit-code']) ?? this.exitCode);
    else if (data.reason === 'signal-received' || data.reason === 'exited-signalled') this.events.stopped(data);
    else this.events.failed(new Error('GDB 在程序结束前意外暂停。'));
  }

  async startAtEntry() {
    const ready = new Promise<void>(resolve => { this.entry = resolve; });
    try { await this.gdb.sendCommand('-interpreter-exec console "starti"'); }
    catch (error) {
      if (!/undefined command.*starti/i.test((error as Error).message)) throw error;
      await this.gdb.sendCommand('-break-insert -t main');
      await this.gdb.sendCommand('-exec-run');
    }
    await ready;
  }

  resumeProgram() { return this.gdb.sendCommand('-exec-continue'); }

  async close() {
    this.disconnecting = true;
    try {
      if (this.gdb?.isActive()) await this.request('disconnect', { terminateDebuggee: true }, 2000);
    } catch {
      await this.manager?.stop().catch(() => {});
    } finally {
      this.listener.dispose();
      this.dispose();
    }
  }
}

export async function debugProgram(workspace: Workspace, program: string, gdb: string, env: NodeJS.ProcessEnv,
  consoleRunner: string, title: string, started: (pid: number) => void): Promise<DebugResult> {
  let complete!: (result: DebugResult) => void;
  let fail!: (error: Error) => void;
  const outcome = new Promise<DebugResult>((resolve, reject) => { complete = resolve; fail = reject; });
  // The debugger can exit before returning its launch response.
  void outcome.catch(() => {});
  let pid = 0;
  let clock = performance.now();
  const duration = () => Math.max(0, Math.round(performance.now() - clock));
  let keeper: Awaited<ReturnType<typeof holdDebugConsole>> | undefined;
  let result: DebugResult | undefined;
  const session = new LocalDebugSession({
    started: value => { pid = value; },
    exited: code => complete({ code, durationMs: duration(), runtimeFailure: code === 0 ? undefined : processFailure(code, 'gdb') }),
    failed: fail,
    stopped: data => {
      const durationMs = duration();
      void (async () => {
        const signal = typeof data['signal-name'] === 'string' ? data['signal-name'].slice(0, 40) : 'signal';
        const thread = Number(data['thread-id']);
        let stack: RuntimeFrame[] = [];
        if (data.reason === 'signal-received' && Number.isSafeInteger(thread) && thread > 0) {
          const response = await session.request<DebugProtocol.StackTraceResponse['body']>('stackTrace', {
            threadId: thread, startFrame: 0, levels: 16,
          }, 4000).catch(() => undefined);
          if (Array.isArray(response?.stackFrames)) {
            stack = await Promise.all(response.stackFrames.slice(0, 16).map(frame => projectFrame(workspace, frame))).catch(() => []);
          }
        }
        const top = data.frame as Fields | undefined;
        if (!stack.some(frame => frame.file) && top && typeof top.fullname === 'string') {
          const frame = await projectFrame(workspace, {
            id: 0, name: typeof top.func === 'string' ? top.func : '未知函数',
            line: Number(top.line), column: 1, source: { path: top.fullname },
          }).catch(() => undefined);
          if (frame?.file) stack.unshift(frame);
        }
        const meaning = signalNames[signal] ?? (typeof data['signal-meaning'] === 'string' ? data['signal-meaning'].slice(0, 200) : '程序收到异常信号');
        return { code: null, durationMs, runtimeFailure: { source: 'gdb', kind: 'signal', message: `${signal} · ${meaning}`, signal, exitCode: null, stack } } satisfies DebugResult;
      })().then(complete, fail);
    },
  });
  try {
    await session.request('initialize', { adapterID: 'gdb', linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path' });
    await session.request('launch', {
      program, gdb, cwd: workspace.root,
      environment: { PATH: env.PATH ?? env.Path ?? '', LC_ALL: 'C', LANG: 'C' },
      run: 'preserve' as RequestArgRun,
      gdbArguments: ['--nx', '-iex', 'set auto-load off', '-iex', 'set new-console on', '-iex', 'set confirm off'],
    } satisfies LaunchRequestArguments, 20000);
    await session.request('configurationDone', {}, 12000);
    const entered = await Promise.race([session.startAtEntry().then(() => true), outcome.then(() => false)]);
    if (entered) {
      if (!pid) throw new Error('GDB 未报告调试进程编号。');
      keeper = await holdDebugConsole(consoleRunner, pid, title);
      clock = performance.now();
      started(keeper.pid);
      await session.resumeProgram();
    }
    result = await outcome;
    return result;
  } finally {
    try { await session.close(); }
    finally { keeper?.finish(result?.code ?? null, result?.durationMs ?? duration(), result?.runtimeFailure?.signal); }
  }
}
