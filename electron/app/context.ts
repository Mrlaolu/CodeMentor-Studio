import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ojProblemKey, type OjProblemRef } from '../../shared/oj';
import { errorCode, errorMessage } from '../../shared/result';
import type { SampleCase } from '../../shared/sample';
import type { Result, RunRequest, Settings, WorkspaceInfo } from '../../shared/types';
import type { ClangdService } from '../core/clangd';
import type { LearningSession } from '../core/learning-session';
import type { LearningSync } from '../core/learning-sync';
import type { Observations } from '../core/observations';
import type { OjService } from '../core/oj';
import type { RunnerHost } from '../core/runner-host';
import type { SampleCases } from '../core/sample-cases';
import type { Store } from '../core/store';
import type { StudyLog } from '../core/study';
import type { TutorConfigStore } from '../core/tutor-config';
import type { Tutor, TutorEvidence } from '../core/tutor.mjs' with { 'resolution-mode': 'import' };
import { Workspace } from '../core/workspace';

export interface ActiveBatchRun {
  scope: string;
  cases: SampleCase[];
  settings: Settings;
  request: RunRequest;
  results: Map<string, TutorEvidence>;
}

export interface ObservedRun {
  key: string;
  source: string;
  fingerprint?: string;
  evidence: string;
}

export class RunSessionState {
  runRevision = 0;
  batch?: ActiveBatchRun;
  observedRun?: ObservedRun;
  pendingEvidence?: Pick<TutorEvidence, 'file' | 'hash' | 'scope' | 'action' | 'sourceHashes'>;
  pendingSample?: TutorEvidence['sample'];
  capturingSample = false;
  runSettings = '';
  latestEvidence?: TutorEvidence;
  lastCrashEvidence?: TutorEvidence;

  clearPending(): void {
    this.batch = undefined;
    this.observedRun = undefined;
    this.pendingEvidence = undefined;
    this.pendingSample = undefined;
    this.capturingSample = false;
  }

  clearAll(): void {
    this.clearPending();
    this.latestEvidence = undefined;
    this.lastCrashEvidence = undefined;
  }

  clearEvidence(): void {
    this.latestEvidence = undefined;
    this.lastCrashEvidence = undefined;
  }
}

export interface AppPaths {
  devURL?: string;
  pagePath: string;
}

export class AppContext {
  window!: BrowserWindow;
  workspace: Workspace | null = null;
  runner!: RunnerHost;
  tutor?: Tutor;
  accountRevision = 0;
  dirty = false;
  closing = false;
  readonly runState = new RunSessionState();

  constructor(
    readonly paths: AppPaths,
    readonly store: Store,
    readonly samples: SampleCases,
    readonly study: StudyLog,
    readonly observations: Observations,
    readonly learning: LearningSession,
    readonly tutorConfig: TutorConfigStore,
    readonly completion: ClangdService,
    readonly oj: OjService,
    readonly learningSync?: LearningSync,
  ) {}

  validSender(event: Pick<IpcMainInvokeEvent | IpcMainEvent, 'sender' | 'senderFrame'>): boolean {
    if (event.sender !== this.window.webContents || event.senderFrame !== this.window.webContents.mainFrame) {
      return false;
    }
    try {
      return this.paths.devURL
        ? new URL(event.senderFrame.url).origin === this.paths.devURL
        : fileURLToPath(event.senderFrame.url) === this.paths.pagePath;
    } catch {
      return false;
    }
  }

  send(channel: string, ...args: unknown[]): void {
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send(channel, ...args);
    }
  }

  command(name: string): void {
    this.send('app:command', name);
  }

  handle(channel: string, fn: (...args: any[]) => unknown): void {
    ipcMain.handle(channel, async (event, ...args): Promise<Result<unknown>> => {
      try {
        if (!this.validSender(event)) throw new Error('拒绝未授权的页面请求。');
        return { ok: true, value: await fn(...args) };
      } catch (error) {
        const code = errorCode(error);
        return { ok: false, error: errorMessage(error), ...(code ? { code } : {}) };
      }
    });
  }

  listen(channel: string, fn: (...args: any[]) => void): void {
    ipcMain.on(channel, (event, ...args) => {
      if (!this.validSender(event)) return;
      fn(...args);
    });
  }

  currentWorkspace(): Workspace {
    if (!this.workspace) throw new Error('请先打开一个工程。');
    return this.workspace;
  }

  assertIdle(): void {
    if (this.runner.busy) throw new Error('请先停止编译或运行任务。');
  }

  async workspaceInfo(): Promise<WorkspaceInfo> {
    const workspace = this.currentWorkspace();
    return {
      root: workspace.root,
      name: path.basename(workspace.root),
      tree: await workspace.tree(),
      trusted: this.store.trusted.has(workspace.root),
    };
  }

  async activateWorkspace(root: string): Promise<WorkspaceInfo> {
    const next = await Workspace.open(root, this.store.root);
    this.tutor?.cancel();
    this.runState.clearEvidence();
    this.completion.stop();
    this.observations.reset();
    this.samples.reset();
    this.workspace = next;
    this.learning.reset();
    await this.store.visit(next.root);
    await this.store.event('workspace.open', '打开本地工程');
    return this.workspaceInfo();
  }

  onAccountChanged(account: string | null): void {
    this.learning.reset(account);
    this.accountRevision++;
    if (this.runner?.busy) void this.runner.stop();
    this.samples.reset();
    this.observations.reset();
    this.observations.profiles.select(account);
    this.runState.clearAll();
    this.tutor?.cancel();
    this.send('oj:account-changed', account);
  }

  /**
   * Captures current account/workspace (and optional OJ problem scope) before awaits,
   * allowing handlers to verify nothing switched mid-flight in one call.
   */
  captureSessionGuard(problem?: OjProblemRef) {
    const revision = this.accountRevision;
    const opened = this.workspace;
    const account = this.oj.account();
    const scopeJson = problem !== undefined ? JSON.stringify(this.sessionScope(problem)) : undefined;

    return {
      revision,
      opened,
      account,
      isCurrent: () =>
        revision === this.accountRevision &&
        opened === this.workspace &&
        account === this.oj.account() &&
        (scopeJson === undefined || scopeJson === JSON.stringify(this.sessionScope(problem))),
      assertCurrent: (message = '会话已切换，请重试。') => {
        if (
          revision !== this.accountRevision ||
          opened !== this.workspace ||
          account !== this.oj.account() ||
          (scopeJson !== undefined && scopeJson !== JSON.stringify(this.sessionScope(problem)))
        ) {
          throw new Error(message);
        }
      },
    };
  }

  async getTutor(): Promise<Tutor> {
    const { Tutor } = await import('../core/tutor.mjs');
    return (this.tutor ??= new Tutor());
  }

  async loadTutorSessions() {
    const mod = await import('../core/tutor-sessions.mjs').catch(() => {
      throw new Error('无法加载 Pi 的对话历史，请检查 IDE 安装。');
    });
    return mod.TutorSessions;
  }

  sessionScope(problem?: OjProblemRef) {
    return {
      cwd: this.workspace?.root ?? this.store.root,
      ...(problem === undefined
        ? {}
        : { oj: { problem: ojProblemKey(this.oj.tutorProblem(problem).ref), account: this.oj.account() } }),
    };
  }

  async getTutorSessions(problem?: OjProblemRef) {
    const guard = this.captureSessionGuard(problem);
    const scope = this.sessionScope(problem);
    const TutorSessions = await this.loadTutorSessions();
    guard.assertCurrent('会话已切换，请重试。');
    return new TutorSessions(this.store.root, scope);
  }

  async rememberProblemHistory(problems: OjProblemRef[]): Promise<void> {
    const cwd = this.workspace?.root ?? this.store.root;
    const account = this.oj.account();
    try {
      const TutorSessions = await this.loadTutorSessions();
      const accounts = account === null ? [null] : [account, null];
      await Promise.all(
        problems.flatMap(problem =>
          accounts.map(owner =>
            new TutorSessions(this.store.root, {
              cwd,
              oj: { problem: ojProblemKey(problem), account: owner },
            }).remember(),
          ),
        ),
      );
    } catch {
      // A legacy history index does not block opening an OJ problem.
    }
  }
}
