import { fork, type ChildProcess, type ForkOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Diagnostic, RunEvent, RunRequest, Settings } from '../../shared/types';
import { killProcessTree } from './process-tree';
import type { Workspace } from './workspace';

export type HostToWorkerMessage =
  | { type: 'start'; root: string; buildRoot: string; request: RunRequest; settings: Settings; consoleRunner?: string }
  | { type: 'input'; text: string; end: boolean };

export type WorkerToHostMessage =
  | { type: 'accepted' }
  | { type: 'error'; error: string }
  | { type: 'input-error'; error: string }
  | { type: 'event'; event: RunEvent };

const MAX_STDIN_LEN = 65_536;
const STARTUP_WATCHDOG_MS = 45_000;
const COMPILE_WATCHDOG_MS = 50_000;

export class RunnerHost {
  private child: ChildProcess | null = null;
  private active = false;
  private watchdog?: NodeJS.Timeout;
  private finish?: (event: RunEvent) => void;
  private stopping?: Promise<void>;
  private started = 0;
  private diagnostics: Diagnostic[] = [];
  private inputReady = false;

  constructor(
    private readonly buildRoot: string,
    private readonly emit: (event: RunEvent) => void,
    private readonly worker = path.join(__dirname, 'runner-worker.js'),
    private readonly consoleRunner?: string,
  ) {}

  get busy(): boolean {
    return this.active;
  }

  async start(workspace: Workspace, request: RunRequest, settings: Settings): Promise<void> {
    if (this.active) throw new Error('已有编译或运行任务，请先停止。');
    this.active = true;
    this.inputReady = false;
    this.stopping = undefined;
    this.diagnostics = [];
    this.started = Date.now();

    const runRoot = path.join(this.buildRoot, `session-${randomUUID()}`);
    try {
      await fs.mkdir(runRoot, { recursive: true });
    } catch (error) {
      this.active = false;
      throw error;
    }

    const externalConsole = request.execution === 'console' || request.action === 'debug';

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let completed = false;
      const options: ForkOptions & { windowsHide: boolean } = {
        execArgv: [],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      };
      const child = fork(this.worker, [], options);
      this.child = child;

      const armWatchdog = (ms: number) => {
        clearTimeout(this.watchdog);
        this.watchdog = setTimeout(() => void this.stop('timeout'), ms);
      };

      const finish = (event: RunEvent) => {
        if (completed) return;
        completed = true;
        clearTimeout(this.watchdog);
        this.active = false;
        this.inputReady = false;
        if (!settled) {
          settled = true;
          resolve();
        }
        this.emit(event);
      };

      this.finish = finish;
      armWatchdog(STARTUP_WATCHDOG_MS);

      child.on('message', (message: WorkerToHostMessage) => {
        // taskkill can terminate the program before its worker, which may report
        // a crash while the host is still completing an explicit stop.
        if (completed || this.stopping) return;

        if (message.type === 'accepted') {
          if (!settled) {
            settled = true;
            resolve();
          }
          return;
        }
        if (message.type === 'error') {
          clearTimeout(this.watchdog);
          this.active = false;
          completed = true;
          if (!settled) {
            settled = true;
            reject(new Error(message.error));
          }
          return;
        }
        if (message.type === 'input-error') {
          this.emit({ kind: 'output', stream: 'stderr', text: `${message.error}\n` });
          return;
        }
        if (message.type === 'event') {
          const event = message.event;
          if (event.diagnostics) this.diagnostics = event.diagnostics;
          if (event.kind === 'phase') {
            this.inputReady = event.phase === 'running' && !externalConsole;
            if (event.phase === 'running' && externalConsole) clearTimeout(this.watchdog);
            else armWatchdog(event.phase === 'running' ? settings.timeoutMs + 500 : event.phase === 'starting' ? STARTUP_WATCHDOG_MS : COMPILE_WATCHDOG_MS);
          }
          if (event.kind === 'done') finish(event);
          else this.emit(event);
        }
      });

      child.on('error', error => {
        if (!settled) {
          settled = true;
          reject(error);
        }
        finish({
          kind: 'done',
          verdict: 'runtime-error',
          diagnostics: this.diagnostics,
          exitCode: null,
          durationMs: Date.now() - this.started,
        });
      });

      // Let IPC drain before treating a worker shutdown as an abnormal exit.
      child.on('close', () => {
        if (this.child === child) this.child = null;
        if (!completed && !this.stopping) {
          finish({
            kind: 'done',
            verdict: 'runtime-error',
            diagnostics: this.diagnostics,
            exitCode: null,
            durationMs: Date.now() - this.started,
          });
        }
        void fs.rm(runRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
      });

      const payload: HostToWorkerMessage = {
        type: 'start',
        root: workspace.root,
        buildRoot: runRoot,
        request,
        settings,
        consoleRunner: this.consoleRunner,
      };
      child.send(payload);
    });
  }

  input(text: string, end = false): void {
    if (!this.inputReady || !this.child?.connected) throw new Error('程序尚未就绪或已关闭输入。');
    if (typeof text !== 'string' || text.length > MAX_STDIN_LEN) throw new Error('输入过长。');
    const payload: HostToWorkerMessage = { type: 'input', text, end };
    this.child.send(payload);
    if (end) this.inputReady = false;
  }

  async stop(reason: RunEvent['verdict'] = 'stopped'): Promise<void> {
    if (!this.active) return;
    if (this.stopping) return this.stopping;
    clearTimeout(this.watchdog);
    const child = this.child;
    this.stopping = (async () => {
      await killProcessTree(child);
      this.finish?.({
        kind: 'done',
        verdict: reason,
        exitCode: null,
        diagnostics: this.diagnostics,
        durationMs: Date.now() - this.started,
      });
    })();
    return this.stopping;
  }
}
