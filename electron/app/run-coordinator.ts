import { dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { checkedCases, type SampleCase } from '../../shared/sample';
import { normalizeLines } from '../../shared/tutor';
import type { RunEvent, RunRequest } from '../../shared/types';
import { activityKey } from '../core/learning';
import { fingerprint } from '../core/learning-session';
import { detectCompilers, detectDebugger } from '../core/runner';
import { evidenceMatches } from '../core/runtime';
import { buildKey, caseScope } from '../core/sample-cases';
import type { TutorEvidence } from '../core/tutor.mjs' with { 'resolution-mode': 'import' };
import { hashText } from '../core/workspace';
import type { AppContext } from './context';

const MAX_SAMPLE_STDIN_BYTES = 8_192;
const MAX_SAMPLE_STREAM_CHARS = 4_096;

function isSampleTooLarge(stdin: string, expected: string | undefined, stdout: string, stderr: string): boolean {
  return (
    Buffer.byteLength(stdin) > MAX_SAMPLE_STDIN_BYTES ||
    [expected ?? '', stdout, stderr].some(value => value.length > MAX_SAMPLE_STREAM_CHARS)
  );
}

export function handleRunEvent(ctx: AppContext, event: RunEvent): void {
  const state = ctx.runState;
  if (state.runRevision !== ctx.accountRevision) {
    if (event.kind === 'done') ctx.send('run:event', { kind: 'done', verdict: 'stopped' });
    return;
  }

  if (state.batch && state.pendingEvidence && event.kind === 'case' && event.caseId) {
    const item = state.batch.cases.find(c => c.caseId === event.caseId);
    if (!item) return;
    const { input: stdin, expected, compareExpected } = item;
    const { stdout = '', stderr = '' } = event;
    event.sampleTooLarge = isSampleTooLarge(stdin, compareExpected ? expected : undefined, stdout, stderr);
    const sample =
      event.sampleTooLarge || event.verdict === 'stopped'
        ? undefined
        : { id: randomUUID(), stdin, expected: compareExpected ? expected : undefined, stdout, stderr };

    const data: TutorEvidence = {
      ...state.pendingEvidence,
      action: compareExpected ? 'test' : 'run',
      sample,
      verdict: event.verdict,
      exitCode: event.exitCode,
      runtimeFailure: event.runtimeFailure,
      diagnostics: event.diagnostics ?? [],
    };
    state.batch.results.set(item.caseId, data);
    ctx.samples.remember(state.batch.scope, item.caseId, buildKey(state.batch.settings), data);
    event.runEvidenceId = sample?.id;
  }

  let observationEvent = event;
  if (state.batch && event.kind === 'done' && event.caseId && state.observedRun && event.verdict !== 'stopped') {
    // The batch result describes the first failure. Track a previous repair against its own case.
    const { request, settings, results } = state.batch;
    const signature = (item: SampleCase) => fingerprint(request.file, { ...request, cases: [item] }, settings);
    const previousFp = ctx.observations.activeFingerprint;
    const matchedItem =
      (previousFp && state.batch.cases.find(c => results.has(c.caseId) && signature(c) === previousFp)) ||
      state.batch.cases.find(c => c.caseId === event.caseId);

    if (matchedItem) {
      const result = results.get(matchedItem.caseId);
      state.observedRun.fingerprint = signature(matchedItem);
      state.observedRun.evidence = result?.sample?.id ?? state.observedRun.evidence;
      if (result) {
        observationEvent = {
          ...event,
          caseId: matchedItem.caseId,
          verdict: result.verdict,
          runtimeFailure: result.runtimeFailure,
        };
      }
    }
  }

  ctx.learning.onRun(event);
  if (state.observedRun && event.phase === 'compiling') {
    ctx.observations.action(state.observedRun.key, 'check');
  }
  if (state.observedRun && event.kind === 'done') {
    const { key, source, evidence, fingerprint: fp } = state.observedRun;
    ctx.observations.check(key, fp, evidence, source, observationEvent);
    state.observedRun = undefined;
  }

  // Exclude compiler messages and interactive console input; only the opaque ID crosses IPC.
  if (state.pendingSample && event.kind === 'phase' && event.phase === 'running') {
    state.capturingSample = true;
  }
  if (state.pendingSample && state.capturingSample && event.kind === 'output' && (event.stream === 'stdout' || event.stream === 'stderr')) {
    const stream = event.stream;
    if (state.pendingSample[stream].length <= MAX_SAMPLE_STREAM_CHARS) {
      state.pendingSample[stream] += (event.text ?? '').slice(0, MAX_SAMPLE_STREAM_CHARS + 1);
    }
  }

  if (event.kind === 'done') {
    if (state.pendingSample && state.capturingSample && event.verdict !== 'stopped') {
      const { stdin, expected, stdout, stderr } = state.pendingSample;
      if (isSampleTooLarge(stdin, expected, stdout, stderr)) event.sampleTooLarge = true;
      else event.runEvidenceId = state.pendingSample.id;
    }

    if (state.pendingEvidence) {
      state.latestEvidence = {
        sample: event.runEvidenceId ? state.pendingSample : undefined,
        ...state.pendingEvidence,
        diagnostics: event.diagnostics ?? [],
        verdict: event.verdict,
        exitCode: event.exitCode,
        runtimeFailure: event.runtimeFailure,
      };
    }

    if (!state.batch && state.latestEvidence?.sample && ctx.workspace) {
      ctx.samples.remember(
        caseScope(ctx.oj.account(), ctx.workspace.root, state.latestEvidence.file),
        'single',
        state.runSettings,
        state.latestEvidence,
      );
    }
    if (state.batch && event.caseId && state.latestEvidence) {
      const selected = state.batch.results.get(event.caseId);
      if (selected) state.latestEvidence = { ...selected, diagnostics: event.diagnostics ?? [] };
    }
    if (state.latestEvidence?.runtimeFailure?.kind === 'signal') {
      state.lastCrashEvidence = state.latestEvidence;
    }

    state.clearPending();
    void ctx.store.event('run.done', `${event.verdict}; exit=${event.exitCode}; ${event.durationMs}ms`).catch(() => {});
  }

  ctx.send('run:event', event);
}

export function registerRunIPC(ctx: AppContext): void {
  ctx.handle('compiler:detect', () => detectCompilers(ctx.store.value));
  ctx.handle('debugger:detect', () => detectDebugger(ctx.store.value));

  ctx.handle('debugger:browse', async () => {
    const selected = await dialog.showOpenDialog(ctx.window, {
      title: '选择 gdb.exe',
      properties: ['openFile'],
      filters: [{ name: 'GDB', extensions: ['exe'] }],
    });
    if (selected.canceled) return null;
    const gdbPath = selected.filePaths[0];
    if (!(await detectDebugger({ ...ctx.store.value, gdbPath }))) {
      throw new Error('无法启动所选的 GDB。');
    }
    await ctx.store.update({ gdbPath });
    return gdbPath;
  });

  ctx.handle('compiler:browse', async (kind: string) => {
    if (kind !== 'cpp' && kind !== 'c') throw new Error('未知编译器类型。');
    const selected = await dialog.showOpenDialog(ctx.window, {
      title: kind === 'cpp' ? '选择 g++.exe' : '选择 gcc.exe',
      properties: ['openFile'],
      filters: [{ name: '编译器', extensions: ['exe'] }],
    });
    if (selected.canceled) return null;
    await ctx.store.update(kind === 'cpp' ? { compilerCpp: selected.filePaths[0] } : { compilerC: selected.filePaths[0] });
    ctx.completion.stop();
    return selected.filePaths[0];
  });

  ctx.handle('samples:cases', (file: string, save) => {
    if (typeof file !== 'string' || !file || file.length > 1024) throw new Error('用例必须关联文件。');
    return ctx.samples.access(caseScope(ctx.oj.account(), ctx.currentWorkspace().root, file), save);
  });

  ctx.handle('run:start', async (request: RunRequest) => {
    ctx.assertIdle();
    const workspace = ctx.currentWorkspace();
    const guard = ctx.captureSessionGuard();
    const scope = caseScope(guard.account, workspace.root, request.file);

    if (request.cases !== undefined) {
      if (request.caseScope !== scope) throw new Error('样例已切换，请重新载入。');
      request.cases = checkedCases(request.cases);
    }

    if (!ctx.store.trusted.has(workspace.root)) {
      const trust = await dialog.showMessageBox(ctx.window, {
        type: 'warning',
        title: '信任此工程以本地运行',
        message: '本地程序拥有与你相同的文件和网络访问权限。',
        detail: `${workspace.root}\n\n仅运行你编写或信任的代码。停止和超时不是安全沙箱；陌生代码应交给后续隔离判题服务。`,
        buttons: ['取消', '信任此工程并继续'],
        defaultId: 0,
        cancelId: 0,
      });
      if (trust.response !== 1) throw new Error('已取消运行，工程尚未获得信任。');
      await ctx.store.trust(workspace.root);
    }

    const entry = typeof request?.file === 'string' ? await workspace.read(request.file).catch(() => null) : null;
    let sourceHashes: TutorEvidence['sourceHashes'];
    const isSampleRun = request.execution === 'capture' && request.closeInput && ['run', 'test'].includes(request.action);

    if (entry && (request.action === 'debug' || isSampleRun) && request.mode === 'project') {
      const sources = await workspace.sources(request.mode, entry.path);
      const snapshots = await Promise.all(
        sources.map(async source => {
          const relative = path.relative(workspace.root, source).split(path.sep).join('/');
          const file = await workspace.read(relative).catch(() => null);
          return file ? ([relative, hashText(normalizeLines(file.content))] as const) : undefined;
        }),
      );
      sourceHashes = Object.fromEntries(snapshots.filter(snapshot => snapshot !== undefined));
    }

    guard.assertCurrent('工程或账号已切换，请重新编译。');
    ctx.assertIdle();

    const state = ctx.runState;
    state.latestEvidence = undefined;
    state.capturingSample = false;
    state.runRevision = guard.revision;
    state.runSettings = buildKey(ctx.store.value);

    for (const item of request.cases ?? []) ctx.samples.invalidate(scope, item.caseId);

    state.batch =
      entry && isSampleRun && request.cases
        ? { scope, cases: request.cases, settings: ctx.store.value, request, results: new Map() }
        : undefined;
    state.pendingSample =
      entry && isSampleRun && !state.batch
        ? { id: randomUUID(), stdin: request.stdin, expected: request.action === 'test' ? request.expected ?? '' : undefined, stdout: '', stderr: '' }
        : undefined;
    state.pendingEvidence = entry
      ? { file: entry.path, hash: hashText(normalizeLines(entry.content)), scope: request.mode, action: request.action, sourceHashes }
      : undefined;

    if (entry) {
      ctx.learning.beginCheck(entry.path, request);
      state.observedRun = {
        key: activityKey(entry.path),
        source: entry.content,
        fingerprint: fingerprint(entry.path, request, ctx.store.value),
        evidence: state.pendingSample?.id ?? randomUUID(),
      };
    }

    try {
      await ctx.runner.start(workspace, request, ctx.store.value);
    } catch (error) {
      state.clearPending();
      ctx.learning.cancelCheck();
      throw error;
    }
    await ctx.store.event('run.start', `${request.action} / ${request.mode}`, request.file);
  });

  ctx.handle('run:stdin', (text: string, end: boolean) => ctx.runner.input(text, end === true));
  ctx.handle('run:stop', () => ctx.runner.stop());

  ctx.handle('run:locate-crash', async (frameIndex?: number) => {
    ctx.assertIdle();
    const opened = ctx.currentWorkspace();
    const evidence = ctx.runState.lastCrashEvidence;
    const failure = evidence?.runtimeFailure;
    const frame =
      frameIndex === undefined
        ? failure?.stack.find(item => item.file && item.line)
        : Number.isInteger(frameIndex) && frameIndex >= 0
          ? failure?.stack[frameIndex]
          : undefined;

    if (!evidence || !failure || !frame?.file || !frame.line) {
      throw new Error('没有可定位的崩溃位置，请先按 F5 调试运行。');
    }
    if (!(await evidenceMatches(opened, evidence))) {
      throw new Error('源码已变化，请重新调试后定位。');
    }
    await opened.resolve(frame.file);
    if (ctx.workspace !== opened || ctx.runState.lastCrashEvidence !== evidence) {
      throw new Error('调试结果已变化，请重新定位。');
    }

    ctx.runState.latestEvidence = { ...evidence, lastOperation: 'locate-crash', locatedFrame: frame };
    void ctx.store.event('debug.locate-crash', `${frame.file}:${frame.line}`, frame.file).catch(() => {});
    return { frame, failure };
  });
}
