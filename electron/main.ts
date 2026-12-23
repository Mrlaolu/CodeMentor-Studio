import { app, BrowserWindow, dialog, ipcMain, Menu, shell, type IpcMainInvokeEvent } from 'electron';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashText, Workspace } from './core/workspace';
import { StudyLog } from './core/study';
import { conceptRoute } from './core/tutor-policy';
import { Store } from './core/store';
import { activityKey } from './core/learning';
import { checkedCases, type SampleCase } from '../shared/sample';
import { SampleCases, buildKey, caseScope } from './core/sample-cases';
import { Profiles } from './core/learner-profile';
import { Observations } from './core/observations';
import { LearningSession, fingerprint } from './core/learning-session';
import { LearningSync } from './core/learning-sync';
import { learningStates, type LearningRecord } from '../shared/learning';
import { learningUploadPath } from '../shared/learning-upload';
import { detectCompilers, detectDebugger } from './core/runner';
import { evidenceMatches } from './core/runtime';
import { RunnerHost } from './core/runner-host';
import {ClangdService} from './core/clangd';
import { TutorConfigStore } from './core/tutor-config';
import { OjService } from './core/oj';
import type { Tutor, TutorEvidence } from './core/tutor.mjs' with { "resolution-mode": "import" };
import { normalizeLines } from '../shared/tutor';
import { ojProblemKey, type OjProblemRef, type OjReceipt } from '../shared/oj';
import type { Result, RunRequest, Settings, TutorArchiveItem, TutorConfigUpdate, TutorRequest, WorkspaceInfo } from '../shared/types';

let window: BrowserWindow;
let workspace: Workspace | null = null;
let store: Store;
let runner: RunnerHost;
let completion:ClangdService;
let tutor: Tutor | undefined;
let tutorConfig: TutorConfigStore;
let learningSync: LearningSync | undefined;
let learning: LearningSession;
let study: StudyLog;
let samples: SampleCases;
let batch: {scope:string; cases:SampleCase[]; settings:Settings; request:RunRequest; results:Map<string,TutorEvidence>} | undefined;
let observations: Observations;
let accountRevision = 0;
let runRevision = 0;
let observedRun: { key: string; source: string; fingerprint?: string; evidence: string } | undefined;
const oj = new OjService(undefined, account => {
  learning.reset(account);
  accountRevision++;
  if (runner?.busy) void runner.stop();
  samples.reset(); batch = undefined;
  observations.reset();
  observations.profiles.select(account);
  observedRun = undefined;
  latestEvidence = lastCrashEvidence = pendingEvidence = pendingSample = undefined;
  tutor?.cancel();
  if (window && !window.isDestroyed()) window.webContents.send('oj:account-changed', account);
});
let pendingEvidence: Pick<TutorEvidence, 'file' | 'hash' | 'scope' | 'action' | 'sourceHashes'> | undefined;
let pendingSample: TutorEvidence['sample'];
let capturingSample = false;
let runSettings = '';
let latestEvidence: TutorEvidence | undefined;
let lastCrashEvidence: TutorEvidence | undefined;
function recordLearning(record: LearningRecord) {
  const detail = record.kind === 'sample' ? learningStates[record.state].title
    : { edit: '编辑代码', check: '执行本地检查', query: '继续追问' }[record.nextAction];
  void store.event('learning.' + record.kind, detail, undefined, record)
    .catch(error => console.warn('学习记录写入失败', error.code));
}
let dirty = false;
let closing = false;
const devURL = !app.isPackaged && process.env.CODEMENTOR_DEV_URL === 'http://127.0.0.1:5173' ? process.env.CODEMENTOR_DEV_URL : undefined;
const pagePath = path.resolve(__dirname, '../../dist/index.html');
const profilePath = app.commandLine.getSwitchValue('user-data-dir') || (!app.isPackaged ? process.env.CODEMENTOR_DATA_DIR : undefined);
if (profilePath) app.setPath('userData', path.resolve(profilePath));
const learningTestPort = Number(app.commandLine.getSwitchValue('learning-test-port'));
const learningTestEndpoint = profilePath && Number.isInteger(learningTestPort) && learningTestPort > 0 && learningTestPort <= 65535
  ? 'http://127.0.0.1:' + learningTestPort + learningUploadPath : undefined;
const workbenchBackground = { light: '#ffffff', dark: '#191c23' };
const hasWindowControlsOverlay = process.platform === 'win32' || process.platform === 'linux';
function windowControlsOverlay(settings: Settings) {
  return {
    color: settings.theme === 'dark' ? '#1c2028' : '#f1f3f6',
    symbolColor: settings.theme === 'dark' ? '#e1e5ed' : '#20242b',
    height: Math.round(44 * settings.uiZoom / 100),
  };
}
function validSender(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>) {
  if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return false;
  try { return devURL ? new URL(event.senderFrame.url).origin === devURL : fileURLToPath(event.senderFrame.url) === pagePath; } catch { return false; }
}
function handle(name: string, fn: (...args: any[]) => unknown) {
  ipcMain.handle(name, async (event, ...args): Promise<Result<unknown>> => {
    try { if (!validSender(event)) throw new Error('拒绝未授权的页面请求。'); return { ok: true, value: await fn(...args) }; }
    catch (e) { return { ok: false, error: (e as Error).message }; }
  });
}
function current() { if (!workspace) throw new Error('请先打开一个工程。'); return workspace; }
function idle() { if (runner.busy) throw new Error('请先停止编译或运行任务。'); }
async function info(): Promise<WorkspaceInfo> { const w = current(); return { root: w.root, name: path.basename(w.root), tree: await w.tree(), trusted: store.trusted.has(w.root) }; }
async function activate(root: string) {
  const next = await Workspace.open(root, store.root);
  tutor?.cancel();
  latestEvidence = undefined;
  lastCrashEvidence = undefined;
  completion.stop();
  observations.reset();
  samples.reset();
  workspace = next;
  learning.reset();
  await store.visit(workspace.root);
  await store.event('workspace.open', '打开本地工程');
  return info();
}
const command = (value: string) => window.webContents.send('app:command', value);
function setupIPC() {
  handle('oj:account', () => oj.account());
  handle('oj:login', (username, password) => oj.login(username, password));
  handle('oj:logout', () => oj.logout());
  handle('oj:problems', (page, search) => oj.problems(page, search));
  handle('oj:contests', () => oj.contests());
  handle('oj:contest', async id => {
    const contest = await oj.contest(id);
    await rememberProblemHistory(contest.rows.map(row => row.ref));
    return contest;
  });
  handle('oj:problem', async ref => {
    const problem = await oj.problem(ref);
    await rememberProblemHistory([problem.ref]);
    return problem;
  });
  handle('oj:image', file => oj.image(file));
  handle('oj:prepare', ref => oj.prepare(ref));
  async function trackSubmission(ref: OjProblemRef, request: () => Promise<OjReceipt>) {
    const revision = accountRevision;
    const receipt = await request();
    const row = receipt.submission;
    if (revision === accountRevision && oj.account() && row && !row.pending) {
      let title = '';
      try { title = oj.tutorProblem(ref).title; } catch { /* The statement may have left the cache. */ }
      observations.profiles.submission(row.id, row.accepted, title);
    }
    return receipt;
  }
  handle('oj:submit', (ref, language, source, verification) =>
    trackSubmission(ref, () => oj.submit(ref, language, source, verification)));
  handle('oj:submissions', ref => oj.submissions(ref));
  handle('oj:follow', ref => trackSubmission(ref, () => oj.follow(ref)));
  handle('oj:details', id => oj.details(id));
  handle('oj:workspace', async () => {
    idle();
    if (workspace) return info();
    const root = path.join(store.root, 'OJ 练习');
    await fs.mkdir(root, { recursive: true });
    return workspace ? info() : activate(root);
  });
  handle('app:bootstrap', () => ({ settings: store.value, version: app.getVersion() }));
  handle('app:menu', (label: string, left: number, bottom: number) => {
    const submenu = Menu.getApplicationMenu()?.items.find(item => item.label === label)?.submenu;
    const { width, height } = window.getContentBounds();
    const zoom = window.webContents.getZoomFactor();
    const x = Math.round(left * zoom);
    const y = Math.round(bottom * zoom);
    if (!submenu || !Number.isFinite(left) || !Number.isFinite(bottom) || x < 0 || x >= width || y < 0 || y >= height) {
      throw new Error('无法打开此菜单。');
    }
    return new Promise<void>(resolve => submenu.popup({ window, x, y, callback: resolve }));
  });
  handle('workspace:open', async (recent?: string) => {
    idle();
    if (dirty) throw new Error('请先保存或关闭未保存的文件。');
    if (recent !== undefined) { if (!store.value.recentWorkspaces.includes(recent)) throw new Error('此目录不在已授权的最近工程中。'); return activate(recent); }
    const selected = await dialog.showOpenDialog(window, { title: '打开 C/C++ 工程文件夹', properties: ['openDirectory', 'createDirectory'] });
    return selected.canceled ? null : activate(selected.filePaths[0]);
  });
  handle('workspace:tree', () => current().tree());
  handle('file:read', (p: string) => current().read(p));
  handle('file:save', async (p: string, c: string, h: string) => { const value = await current().save(p,c,h); await store.event('file.save', '保存代码版本', p); return value; });
  handle('file:create', (p: string,d: boolean) => { idle(); return current().create(p, d === true); });
  handle('file:rename', (p: string,t: string) => { idle(); return current().rename(p,t); });
  handle('file:copy', (p: string, directory: string) => { idle(); return current().copy(p, directory); });
  handle('file:trash', async (paths: string[]) => {
    idle();
    if (!Array.isArray(paths) || !paths.length || paths.length > 3000) throw new Error('无效的文件选择。');
    const project = current();
    for (const p of paths) await project.resolve(p);
    const removed: string[] = [];
    const decision = await dialog.showMessageBox(window, {
      type: 'question', title: '移到回收站',
      message: paths.length === 1 ? `将“${paths[0]}”移到回收站？` : `将所选的 ${paths.length} 项移到回收站？`,
      detail: paths.length === 1 ? '' : paths.slice(0, 10).join('\n') + (paths.length > 10 ? '\n…' : ''),
      buttons: ['取消','移到回收站'], defaultId: 0, cancelId: 0,
    });
    if (decision.response !== 1) return { removed };
    for (const p of paths) {
      try {
        idle();
        if (project !== current()) throw new Error('工程已切换。');
        await shell.trashItem(await project.resolve(p));
        removed.push(p);
      } catch (error) {
        return { removed, error: `已移除 ${removed.length} 项，无法移除“${p}”：${(error as Error).message}` };
      }
    }
    return { removed };
  });
  handle('file:history', (p: string) => current().history(p));
  handle('settings', async (s?: Partial<Settings>) => {
    if(!s)return store.value;
    const previous=store.value;const value=await store.update(s);
    if ((previous.classroomSync !== false) !== (value.classroomSync !== false)) {
      // Begin a fresh reporting window on resume so paused activity cannot be uploaded later.
      if (value.classroomSync !== false && oj.account()) learning.reset();
      learningSync?.setEnabled(!study.condition && value.classroomSync !== false);
    }
    window.webContents.setZoomFactor(value.uiZoom/100);
    if (previous.theme !== value.theme) window.setBackgroundColor(workbenchBackground[value.theme]);
    if (hasWindowControlsOverlay && (previous.theme !== value.theme || previous.uiZoom !== value.uiZoom)) {
      window.setTitleBarOverlay(windowControlsOverlay(value));
    }
    if(previous.clangdPath!==value.clangdPath||previous.completionEnabled!==value.completionEnabled||previous.standard!==value.standard||previous.cStandard!==value.cStandard||previous.compilerCpp!==value.compilerCpp||previous.compilerC!==value.compilerC)completion.stop();
    return value;
  });
  handle('completion:request', (input)=>completion.complete(current(),store.value,input));
  handle('completion:status', ()=>completion.getStatus(store.value));
  handle('completion:diagnostics', input => completion.diagnose(current(), store.value, input));
  handle('tutor:config', (input?: TutorConfigUpdate) => input === undefined ? tutorConfig.status() : tutorConfig.update(input));
  const getTutor = async () => {
    const { Tutor } = await import('./core/tutor.mjs');
    return tutor ??= new Tutor();
  };
  const sessionScope = (problem?: OjProblemRef) => ({
    cwd: workspace?.root ?? store.root,
    ...(problem === undefined ? {} : { oj: { problem: ojProblemKey(oj.tutorProblem(problem).ref), account: oj.account() } }),
  });
  const loadSessions = async () => (await import('./core/tutor-sessions.mjs').catch(() => {
    throw new Error('无法加载 Pi 的对话历史，请检查 IDE 安装。');
  })).TutorSessions;
  const rememberProblemHistory = async (problems: OjProblemRef[]) => {
    const cwd = workspace?.root ?? store.root;
    const account = oj.account();
    try {
      const TutorSessions = await loadSessions();
      const accounts = account === null ? [null] : [account, null];
      await Promise.all(problems.flatMap(problem => accounts.map(owner => new TutorSessions(store.root, {
        cwd, oj: { problem: ojProblemKey(problem), account: owner },
      }).remember())));
    } catch { /* A legacy history index does not block opening an OJ problem. */ }
  };
  const getSessions = async (problem?: OjProblemRef) => {
    const scope = sessionScope(problem);
    const TutorSessions = await loadSessions();
    if (JSON.stringify(scope) !== JSON.stringify(sessionScope(problem))) throw new Error('会话已切换，请重试。');
    return new TutorSessions(store.root, scope);
  };
  handle('tutor:history', async (problem?: OjProblemRef) => {
    const scope = JSON.stringify(sessionScope(problem));
    const history = await (await getSessions(problem)).list();
    if (scope !== JSON.stringify(sessionScope(problem))) throw new Error('会话已切换，请重试。');
    return history;
  });
  handle('tutor:open', async (id: string, problem?: OjProblemRef) => (await getSessions(problem)).open(id));
  handle('tutor:archive', async (problem?: OjProblemRef) => {
    const account = oj.account();
    const current = await getSessions(problem).catch(() => undefined);
    const archived = await (await loadSessions()).archive(store.root, account, current);
    if (account !== oj.account()) throw new Error('OJ 账号已切换，请重新打开历史。');
    return archived;
  });
  handle('tutor:archive-open', async (item: Pick<TutorArchiveItem, 'id' | 'scopeKey'>, problem?: OjProblemRef) => {
    const account = oj.account();
    const opened = workspace;
    const current = await getSessions(problem).catch(() => undefined);
    const result = await (await loadSessions()).openArchive(store.root, account, item, current);
    if (account !== oj.account() || opened !== workspace) throw new Error('会话已切换，请重新打开历史。');
    return result;
  });
  handle('tutor:archive-resume', async (item: Pick<TutorArchiveItem, 'id' | 'scopeKey' | 'copyFromGuest'>, ref?: OjProblemRef, fileId?: number) => {
    const opened = workspace;
    const cwd = opened?.root ?? store.root;
    const revision = accountRevision;
    const account = oj.account();
    const checkCurrent = () => {
      if (revision !== accountRevision || opened !== workspace || account !== oj.account()) throw new Error('会话已切换，请重新打开历史。');
    };
    const TutorSessions = await loadSessions();
    checkCurrent();
    const copy = item.copyFromGuest === true;
    if (copy && (!account || !ref)) throw new Error('请登录 OJ 后再复制未登录对话。');
    // Match the exact archive owner and task before loading anything from the OJ.
    const source = new TutorSessions(store.root, {
      cwd, ...(ref ? { oj: { problem: ojProblemKey(ref), account: copy ? null : account } } : {}),
    });
    if (source.key !== item.scopeKey) throw new Error('请切换到上方的原工程，并确认 OJ 登录状态与原对话一致。');
    if (!ref) return { conversation: source.open(item.id) };
    const problem = await oj.restoreTutorProblem(ref);
    checkCurrent();
    if (ojProblemKey(problem.ref) !== ojProblemKey(ref)) throw new Error('原题编号与返回的题面不符。');
    if (fileId && problem.problemId && fileId !== problem.problemId) {
      throw new Error(`当前文件是 #${fileId}，请切换到原题 #${problem.problemId} 的解题文件后继续。`);
    }
    const destination = copy ? new TutorSessions(store.root, sessionScope(problem.ref)) : source;
    const conversation = copy ? destination.copyGuestConversation(item.id, source) : source.open(item.id);
    if (copy) await destination.remember();
    checkCurrent();
    return { conversation, problem: { ref: problem.ref, problemId: problem.problemId, title: problem.title, hasSample: !!problem.samples.length } };
  });
  handle('tutor:clear', async (id: string, problem?: OjProblemRef) => {
    const scope = JSON.stringify(sessionScope(problem));
    const sessions = await getSessions(problem);
    if (tutor?.busy || scope !== JSON.stringify(sessionScope(problem))) throw new Error('请等待当前操作结束。');
    sessions.open(id);
    const decision = await dialog.showMessageBox(window, {
      type: 'warning', title: '清空对话', message: '要清空当前对话吗？',
      detail: '这段对话将从本机历史中删除。', buttons: ['取消', '清空对话'], defaultId: 0, cancelId: 0,
    });
    if (decision.response !== 1) return false;
    if (tutor?.busy || scope !== JSON.stringify(sessionScope(problem))) throw new Error('会话已切换，请重试。');
    sessions.clear(id);
    return true;
  });
  handle('tutor:ask', async (request: TutorRequest) => {
    const connection = tutorConfig.connection();
    const opened = workspace;
    const account = oj.account();
    const revision = accountRevision;
    const service = await getTutor().catch(() => { throw new Error('无法加载 Pi，请检查 IDE 安装。'); });
    if (request?.oj !== undefined && !request.oj?.problem) throw new Error('无效的 OJ 教学上下文。');
    const sessions = await getSessions(request?.oj?.problem);
    if (revision !== accountRevision || opened !== workspace || account !== oj.account()) throw new Error('会话已切换，请重新提问。');
    const problem = request.oj && oj.tutorProblem(request.oj.problem);
    const key = problem ? 'oj:' + (problem.problemId ?? ojProblemKey(problem.ref))
      : activityKey(request.activityFile ?? request.file);
    if (request.mode === 'concept') {
      const route = conceptRoute(request.question, request.activityFile ?? request.file, !!problem || key.startsWith('oj:'));
      if (route === 'reject') throw new Error('请改问具体概念，或去掉 /概念 后使用常规问答或 /修改。');
      if (route === 'chat') {
        if (request.editTurnId) throw new Error('请新发一条题目提问。');
        request = { id:request.id, question:request.question, conversationId:request.conversationId,
          activityFile:request.activityFile ?? request.file, oj:request.oj && {problem:request.oj.problem},
          mode:'chat', guidance:'explore', label: request.question };
      }
    }
    const queryId = randomUUID();
    const trace = request.mode === 'concept' || request.editTurnId ? undefined : learning.tutor(key, request.conversationId,queryId);
    const adaptive = store.value.adaptiveTutor !== false && request.mode !== 'concept';
    const level = adaptive ? observations.profiles.data.level : undefined;
    const query = observations.beginQuery(key, request.mode, queryId, !!request.runEvidenceId, request, level);
    const evidence = request.runEvidenceId && opened && request.file
      ? samples.find(caseScope(account,opened.root,request.file), request.runEvidenceId, store.value) : latestEvidence;
    try {
      await service.ask(request, opened, connection, sessions, event => {
      if (event.kind === 'done') {
        event.queryId = queryId;
        if (event.suggestion) event.retryCaseId = query.retryCaseId;
      }
      query.emit(event);
      if (event.kind === 'done') trace?.reply(event.conversationId);
      if (!window.isDestroyed()) window.webContents.send('tutor:event', event);
    }, request?.includeEvidence === true ? evidence : undefined,
    request?.oj === undefined ? undefined : () => oj.tutorContext(request.oj!), trace,
    hashText(JSON.stringify([account, key, store.value.adaptiveTutor !== false])), {
      adaptive, level, flags: query.flags,
      summary: info => adaptive && revision === accountRevision && store.value.adaptiveTutor !== false
        ? observations.profiles.summary(Date.now(), info) : '',
    });
    } catch (error) {
      query.emit({ kind: 'error', message: '提问未完成', id: request.id });
      throw error;
    }
  });
  handle('tutor:cancel', async (id: string) => {
    if (typeof id === 'string') (await getTutor()).cancel(id);
  });
  handle('completion:browse',async()=>{
    const selected=await dialog.showOpenDialog(window,{title:'选择 clangd.exe',properties:['openFile'],filters:[{name:'clangd',extensions:['exe']}]});
    if(selected.canceled)return null;
    await store.update({clangdPath:selected.filePaths[0]});completion.stop();return selected.filePaths[0];
  });
  handle('compiler:detect', () => detectCompilers(store.value));
  handle('debugger:detect', () => detectDebugger(store.value));
  handle('debugger:browse', async () => {
    const selected = await dialog.showOpenDialog(window, { title: '选择 gdb.exe', properties: ['openFile'], filters: [{ name: 'GDB', extensions: ['exe'] }] });
    if (selected.canceled) return null;
    const gdbPath = selected.filePaths[0];
    if (!await detectDebugger({ ...store.value, gdbPath })) throw new Error('无法启动所选的 GDB。');
    await store.update({ gdbPath });
    return gdbPath;
  });
  handle('compiler:browse', async (kind: string) => {
    if (!['cpp', 'c'].includes(kind)) throw new Error('未知编译器类型。');
    const selected = await dialog.showOpenDialog(window, { title: kind === 'cpp' ? '选择 g++.exe' : '选择 gcc.exe', properties: ['openFile'], filters: [{ name: '编译器', extensions: ['exe'] }] });
    if (selected.canceled) return null;
    await store.update(kind === 'cpp' ? { compilerCpp: selected.filePaths[0] } : { compilerC: selected.filePaths[0] });
    completion.stop();
    return selected.filePaths[0];
  });
  handle('samples:cases', (file: string, save) => {
    if (typeof file !== 'string' || !file || file.length > 1024) throw new Error('用例必须关联文件。');
    return samples.access(caseScope(oj.account(), current().root, file), save);
  });
  handle('run:start', async (request: RunRequest) => {
    idle(); const w = current();
    const account = oj.account();
    const revision = accountRevision;
    const scope = caseScope(account, w.root, request.file);
    if (request.cases !== undefined) {
      if (request.caseScope !== scope) throw new Error('样例已切换，请重新载入。');
      request.cases = checkedCases(request.cases);
    }
    if (!store.trusted.has(w.root)) {
      const trust = await dialog.showMessageBox(window, { type: 'warning', title: '信任此工程以本地运行', message: '本地程序拥有与你相同的文件和网络访问权限。', detail: `${w.root}\n\n仅运行你编写或信任的代码。停止和超时不是安全沙箱；陌生代码应交给后续隔离判题服务。`, buttons: ['取消', '信任此工程并继续'], defaultId: 0, cancelId: 0 });
      if (trust.response !== 1) throw new Error('已取消运行，工程尚未获得信任。');
      await store.trust(w.root);
    }
    const entry = typeof request?.file === 'string' ? await w.read(request.file).catch(() => null) : null;
    let sourceHashes: TutorEvidence['sourceHashes'];
    const sampleRun = request.execution === 'capture' && request.closeInput && ['run', 'test'].includes(request.action);
    if (entry && (request.action === 'debug' || sampleRun) && request.mode === 'project') {
      const sources = await w.sources(request.mode, entry.path);
      const snapshots = await Promise.all(sources.map(async source => {
        const relative = path.relative(w.root, source).split(path.sep).join('/');
        const file = await w.read(relative).catch(() => null);
        return file ? [relative, hashText(normalizeLines(file.content))] as const : undefined;
      }));
      sourceHashes = Object.fromEntries(snapshots.filter(snapshot => snapshot !== undefined));
    }
    if (w !== workspace || revision !== accountRevision) throw new Error('工程或账号已切换，请重新编译。');
    idle();
    latestEvidence = undefined;
    capturingSample = false;
    runRevision = revision;
    runSettings = buildKey(store.value);
    for (const item of request.cases ?? []) samples.invalidate(scope,item.caseId);
    batch = entry && sampleRun && request.cases ? {scope,cases:request.cases,settings:store.value,request,results:new Map()} : undefined;
    pendingSample = entry && sampleRun && !batch ? { id: randomUUID(), stdin: request.stdin,
      expected: request.action === 'test' ? request.expected ?? '' : undefined, stdout: '', stderr: '' } : undefined;
    pendingEvidence = entry ? { file: entry.path, hash: hashText(normalizeLines(entry.content)), scope: request.mode, action: request.action, sourceHashes } : undefined;
    if (entry && account === oj.account()) {
      learning.beginCheck(entry.path, request);
      observedRun = { key: activityKey(entry.path), source: entry.content, fingerprint: fingerprint(entry.path, request, store.value),
        evidence: pendingSample?.id ?? randomUUID() };
    }
    try { await runner.start(w, request, store.value); }
    catch (error) { batch = undefined; observedRun = undefined; pendingEvidence = undefined; pendingSample = undefined; learning.cancelCheck(); throw error; }
    await store.event('run.start', `${request.action} / ${request.mode}`, request.file);
  });
  handle('run:stdin', (text: string, end: boolean) => runner.input(text, end === true));
  handle('run:stop', () => runner.stop());
  handle('run:locate-crash', async (frameIndex?: number) => {
    idle();
    const opened = current();
    const evidence = lastCrashEvidence;
    const failure = evidence?.runtimeFailure;
    const frame = frameIndex === undefined
      ? failure?.stack.find(item => item.file && item.line)
      : Number.isInteger(frameIndex) && frameIndex >= 0 ? failure?.stack[frameIndex] : undefined;
    if (!evidence || !failure || !frame?.file || !frame.line) throw new Error('没有可定位的崩溃位置，请先按 F5 调试运行。');
    if (!await evidenceMatches(opened, evidence)) throw new Error('源码已变化，请重新调试后定位。');
    await opened.resolve(frame.file);
    if (workspace !== opened || lastCrashEvidence !== evidence) throw new Error('调试结果已变化，请重新定位。');
    latestEvidence = { ...evidence, lastOperation: 'locate-crash', locatedFrame: frame };
    void store.event('debug.locate-crash', `${frame.file}:${frame.line}`, frame.file).catch(() => {});
    return { frame, failure };
  });
  handle('learning:level', level => observations.profiles.setLevel(level));
  handle('learning:profile', async (action, id) => {
    const revision = accountRevision;
    if (action === 'clear') {
      const choice = await dialog.showMessageBox(window, { message: '重置当前身份的学习画像？', detail: '保留对话、活动日志和同步队列。', buttons: ['取消','重置画像'], cancelId: 0 });
      if (choice.response === 1 && revision === accountRevision) {
        observations.reset();
        observations.profiles.clear();
        return { ...observations.profiles.data, cleared: true };
      }
    } else if (action === 'dismiss' || action === 'restore') observations.profiles.dismiss(id, action === 'dismiss');
    return observations.profiles.data;
  });
  ipcMain.on('learning:task', (event, file) => {
    if (validSender(event) && typeof file === 'string' && file) observations.switchTask(activityKey(file));
  });
  ipcMain.on('learning:patch', (event, queryId, undo) => {
    if (validSender(event) && typeof queryId === 'string' && typeof undo === 'boolean') observations.patch(queryId, undo);
  });
  handle('study:manage', async (action?: string) => {
    if (action === 'export') {
      const result = await dialog.showSaveDialog(window, { title: '导出本地研究日志', defaultPath: 'study-events.jsonl' });
      if (!result.canceled && result.filePath) await study.exportTo(result.filePath);
    } else if (action === 'clear') {
      const result = await dialog.showMessageBox(window, { message: '清除本机全部研究日志？此操作无法撤销。', buttons: ['取消', '清除'], cancelId: 0 });
      if (result.response === 1) { observations.reset(); study.clear(); }
    }
    return study.condition ?? '';
  });
  handle('events:list', () => store.events(200));
  handle('events:sync-status', () => learningSync?.status(oj.account()) ??
    { available: false, signedIn: Boolean(oj.account()), pending: 0, retrying: false });
  handle('events:clear', async () => {
    const choice = await dialog.showMessageBox(window, {
      type: 'warning', title: '清除学习记录', message: '要清除本机学习记录和当前观察统计吗？',
      detail: '此操作无法撤销。已排队的同步数据、服务器记录与 AI 对话不会删除。',
      buttons: ['取消', '清除本机记录'], defaultId: 0, cancelId: 0,
    });
    if (choice.response !== 1) return false;
    learning.reset();
    observations.reset();
    await store.clearEvents();
    return true;
  });
  handle('events:export', async () => {
    const selected = await dialog.showSaveDialog(window, { title: '导出本地学习记录', defaultPath: 'codementor-events.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (selected.canceled || !selected.filePath) return false;
    await fs.writeFile(selected.filePath, JSON.stringify(await store.events(Infinity), null, 2)); return true;
  });
  ipcMain.on('editor:dirty', (event, value: boolean) => { if (event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame) dirty = value === true; });
  ipcMain.on('learning:edit', (event, root, file, inserted, deleted) => {
    if (!validSender(event) || workspace?.root !== root ||
        typeof file !== 'string' || !/\.(c|cpp|cc|cxx|h|hpp)$/i.test(file) ||
        ![inserted, deleted].every(n => Number.isSafeInteger(n) && n >= 0) || !(inserted || deleted)) return;
    observations.action(activityKey(file), 'edit');
    learning.edit(file, inserted, deleted);
  });
}
function menu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '文件', submenu: [
      { label: '打开工程…', accelerator: 'CmdOrCtrl+O', click: () => command('open') },
      { label: '新建文件…', accelerator: 'CmdOrCtrl+N', click: () => command('new') },
      { type: 'separator' }, { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => command('save') },
      { label: '全部保存', accelerator: 'CmdOrCtrl+Shift+S', click: () => command('save-all') },
      { label: '另存为工程文件…', click: () => command('save-as') },
      { type: 'separator' }, { label: '退出', role: 'quit' },
    ] },
    { label: '编辑', submenu: [{ role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }, { type: 'separator' }, { label: '查找', accelerator: 'CmdOrCtrl+F', click: () => command('find') }, { label: '替换', accelerator: 'CmdOrCtrl+H', click: () => command('replace') }] },
    { label: '视图', submenu: [{label:'放大界面',accelerator:'CmdOrCtrl+=',click:()=>command('zoom-in')},{label:'缩小界面',accelerator:'CmdOrCtrl+-',click:()=>command('zoom-out')},{label:'重置界面缩放',accelerator:'CmdOrCtrl+0',click:()=>command('zoom-reset')},{type:'separator'},{label:'增大编辑器字号',accelerator:'CmdOrCtrl+Alt+=',click:()=>command('font-in')},{label:'减小编辑器字号',accelerator:'CmdOrCtrl+Alt+-',click:()=>command('font-out')},{type:'separator'}, { label: '设置', accelerator: 'CmdOrCtrl+,', click: () => command('settings') }, { label: '全屏', role: 'togglefullscreen' }] },
    { label: '运行', submenu: [
      { label: '调试运行', accelerator: 'F5', registerAccelerator: false, click: () => command('debug') },
      { label: '定位崩溃', accelerator: 'Shift+F5', registerAccelerator: false, click: () => command('locate-crash') },
      { label: '普通运行', accelerator: 'Ctrl+F5', registerAccelerator: false, click: () => command('run') },
      { label: '编译', accelerator: 'F7', registerAccelerator: false, click: () => command('build') },
      { label: '停止运行', accelerator: 'Ctrl+Shift+F5', registerAccelerator: false, click: () => command('stop') },
      { type: 'separator' },
      { label: '查看运行结果', click: () => command('run-details') },
    ] },
    { label: '学习', submenu: [{ label: '教学 AI', click: () => command('tutor') }, { label: '样例测试', click: () => command('sample-input') }, { label: '本地学习记录', click: () => command('events') }, { label: '关于 CodeMentor Studio', click: () => dialog.showMessageBox(window, { title: 'CodeMentor Studio', message: `CodeMentor Studio ${app.getVersion()}`, detail: 'C/C++ 桌面 IDE\n本地工程、Monaco 编辑、编译运行与 Pi 教学 AI。' }) }] },
  ]));
}
app.whenReady().then(async () => {
  store = new Store(app.getPath('userData'), () => {
    if (window && !window.isDestroyed()) window.webContents.send('learning:updated');
  });
  await store.load();
  samples = new SampleCases(store.root);
  study = new StudyLog(store.root, app.commandLine.getSwitchValue('study-condition'));
  observations = new Observations(new Profiles(store.root, () => {
    if (window && !window.isDestroyed()) window.webContents.send('learning:updated');
  }), study);
  setInterval(() => observations.expire(), 1000).unref();
  try { learningSync = new LearningSync(path.join(store.root, 'learning-outbox.sqlite'), learningTestEndpoint, !study.condition && store.value.classroomSync !== false); }
  catch { console.warn('无法打开学习同步队列'); }
  learning = new LearningSession(() => store.value, recordLearning, learningSync);
  tutorConfig = new TutorConfigStore(path.join(store.root, 'tutor-config.json'));
  await tutorConfig.load();
  completion=new ClangdService(app.isPackaged?path.join(process.resourcesPath,'clangd/bin/clangd.exe'):path.resolve(__dirname,'../../vendor/clangd_23.1.0/bin/clangd.exe'));
  window = new BrowserWindow({
    width: 1450, height: 950, minWidth: 900, minHeight: 600,
    title: 'CodeMentor Studio',
    icon: path.resolve(__dirname, '../../assets/icon.png'),
    backgroundColor: workbenchBackground[store.value.theme],
    show: false,
    ...(hasWindowControlsOverlay ? { titleBarStyle: 'hidden', titleBarOverlay: windowControlsOverlay(store.value) } : {}),
    webPreferences: { zoomFactor: store.value.uiZoom / 100, preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  runner = new RunnerHost(path.join(app.getPath('userData'), 'builds'), event => {
    if (runRevision !== accountRevision) {
      if (event.kind === 'done' && !window.isDestroyed()) {
        window.webContents.send('run:event', {kind:'done', verdict:'stopped'});
      }
      return;
    }
    if (batch && pendingEvidence && event.kind === 'case' && event.caseId) {
      const item = batch.cases.find(c => c.caseId === event.caseId);
      if (!item) return;
      const {input:stdin, expected, compareExpected} = item;
      const {stdout='',stderr=''} = event;
      event.sampleTooLarge = Buffer.byteLength(stdin)>8192 || [compareExpected ? expected : '',stdout,stderr].some(s=>s.length>4096);
      const sample = event.sampleTooLarge || event.verdict === 'stopped' ? undefined :
        {id:randomUUID(),stdin,expected:compareExpected?expected:undefined,stdout,stderr};
      const data: TutorEvidence = {...pendingEvidence,action:compareExpected?'test':'run',sample,
        verdict:event.verdict,exitCode:event.exitCode,runtimeFailure:event.runtimeFailure,diagnostics:event.diagnostics??[]};
      batch.results.set(item.caseId,data);
      samples.remember(batch.scope,item.caseId,buildKey(batch.settings),data);
      event.runEvidenceId = sample?.id;
    }
    let observation = event;
    if (batch && event.kind === 'done' && event.caseId && observedRun && event.verdict !== 'stopped') {
      // The batch result describes the first failure. Track a previous repair against its own case.
      const {request, settings, results} = batch;
      const signature = (item:SampleCase) => fingerprint(request.file, {...request,cases:[item]},settings);
      const previous = observations.activeFingerprint;
      const item = (previous && batch.cases.find(c => results.has(c.caseId) && signature(c) === previous))
        || batch.cases.find(c => c.caseId === event.caseId);
      if (item) {
        const result = results.get(item.caseId);
        observedRun.fingerprint = signature(item);
        observedRun.evidence = result?.sample?.id ?? observedRun.evidence;
        if (result) observation = {...event, caseId:item.caseId, verdict:result.verdict, runtimeFailure:result.runtimeFailure};
      }
    }
    learning.onRun(event);
    if (observedRun && event.phase === 'compiling') observations.action(observedRun.key, 'check');
    if (observedRun && event.kind === 'done') {
      const {key, source, evidence, fingerprint} = observedRun;
      observations.check(key, fingerprint, evidence, source, observation);
      observedRun = undefined;
    }
    // Exclude compiler messages and interactive console input. Only the opaque ID crosses IPC.
    if (pendingSample && event.kind === 'phase' && event.phase === 'running') capturingSample = true;
    if (pendingSample && capturingSample && event.kind === 'output' && (event.stream === 'stdout' || event.stream === 'stderr')) {
      const stream = event.stream;
      if (pendingSample[stream].length <= 4096) pendingSample[stream] += (event.text ?? '').slice(0, 4097);
    }
    if (event.kind === 'done') {
      if (pendingSample && capturingSample && event.verdict !== 'stopped') {
        const { stdin, expected, stdout, stderr } = pendingSample;
        if (Buffer.byteLength(stdin) > 8192 || [expected ?? '', stdout, stderr].some(value => value.length > 4096)) {
          event.sampleTooLarge = true;
        } else event.runEvidenceId = pendingSample.id;
      }
      if (pendingEvidence) latestEvidence = {
        sample: event.runEvidenceId ? pendingSample : undefined,
        ...pendingEvidence, diagnostics: event.diagnostics ?? [], verdict: event.verdict, exitCode: event.exitCode, runtimeFailure: event.runtimeFailure,
      };
      if (!batch && latestEvidence?.sample && workspace) {
        samples.remember(caseScope(oj.account(),workspace.root,latestEvidence.file),'single',runSettings,latestEvidence);
      }
      if (batch && event.caseId && latestEvidence) {
        const selected = batch.results.get(event.caseId);
        if (selected) latestEvidence = {...selected,diagnostics:event.diagnostics??[]};
      }
      batch = undefined;
      pendingSample = undefined;
      capturingSample = false;
      if (latestEvidence?.runtimeFailure?.kind === 'signal') lastCrashEvidence = latestEvidence;
      pendingEvidence = undefined;
      void store.event('run.done', `${event.verdict}; exit=${event.exitCode}; ${event.durationMs}ms`).catch(() => {});
    }
    if (!window.isDestroyed()) window.webContents.send('run:event', event);
  },undefined,app.isPackaged?path.join(process.resourcesPath,'console-runner.exe'):path.resolve(__dirname,'../../native/bin/console-runner.exe'));
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) { tutor?.cancel(); learning.reset(); observations.reset(); }
  });
  window.webContents.session.setPermissionRequestHandler((_wc,_permission,callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.on('close', async event => {
    if (closing) return;
    if (dirty || runner.busy) {
      event.preventDefault();
      const result = await dialog.showMessageBox(window, { type: 'warning', message: dirty ? '还有未保存的修改。' : '程序仍在运行。', detail: '退出将丢弃未保存的内容并停止正在运行的程序。', buttons: ['取消', '保存全部并退出', '直接退出'], defaultId: 0, cancelId: 0 });
      if (result.response === 0) return;
      if (result.response === 1) { command('save-and-quit'); return; }
      closing = true; await runner.stop(); window.close();
    }
  });
  handle('app:quit', async () => { if (dirty) throw new Error('文件尚未保存。'); closing = true; await runner.stop(); window.close(); });
  setupIPC(); menu();
  if (hasWindowControlsOverlay) window.setMenuBarVisibility(false);
  if (devURL) await window.loadURL(devURL); else await window.loadFile(pagePath);
  window.setTitle(`CodeMentor Studio ${app.getVersion()}`);
  window.webContents.setZoomFactor(store.value.uiZoom/100);
  window.show();
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { observations?.reset(); learningSync?.close(); });
app.on('before-quit', () => { completion?.stop(); tutor?.cancel(); });
