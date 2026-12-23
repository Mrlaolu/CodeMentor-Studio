import { app, BrowserWindow, dialog } from 'electron';
import path from 'node:path';
import { learningStates, type LearningRecord } from '../shared/learning';
import { learningUploadPath } from '../shared/learning-upload';
import { AppContext } from './app/context';
import { registerLearningIPC } from './app/learning-ipc';
import { HAS_WINDOW_CONTROLS_OVERLAY, setupApplicationMenu, windowControlsOverlay, WORKBENCH_BACKGROUND } from './app/menu';
import { registerOjIPC } from './app/oj-ipc';
import { handleRunEvent, registerRunIPC } from './app/run-coordinator';
import { registerTutorIPC } from './app/tutor-ipc';
import { registerWorkspaceIPC } from './app/workspace-ipc';
import { ClangdService } from './core/clangd';
import { Profiles } from './core/learner-profile';
import { LearningSession } from './core/learning-session';
import { LearningSync } from './core/learning-sync';
import { Observations } from './core/observations';
import { OjService } from './core/oj';
import { RunnerHost } from './core/runner-host';
import { SampleCases } from './core/sample-cases';
import { Store } from './core/store';
import { StudyLog } from './core/study';
import { TutorConfigStore } from './core/tutor-config';

const devURL =
  !app.isPackaged && process.env.CODEMENTOR_DEV_URL === 'http://127.0.0.1:5173'
    ? process.env.CODEMENTOR_DEV_URL
    : undefined;
const pagePath = path.resolve(__dirname, '../../dist/index.html');
const profilePath =
  app.commandLine.getSwitchValue('user-data-dir') || (!app.isPackaged ? process.env.CODEMENTOR_DATA_DIR : undefined);
if (profilePath) app.setPath('userData', path.resolve(profilePath));

const learningTestPort = Number(app.commandLine.getSwitchValue('learning-test-port'));
const learningTestEndpoint =
  profilePath && Number.isInteger(learningTestPort) && learningTestPort > 0 && learningTestPort <= 65535
    ? `http://127.0.0.1:${learningTestPort}${learningUploadPath}`
    : undefined;

let ctx: AppContext | undefined;

app.whenReady().then(async () => {
  const notifyLearning = () => ctx?.send('learning:updated');

  const store = new Store(app.getPath('userData'), notifyLearning);
  await store.load();

  const samples = new SampleCases(store.root);
  const study = new StudyLog(store.root, app.commandLine.getSwitchValue('study-condition'));
  const observations = new Observations(new Profiles(store.root, notifyLearning), study);
  setInterval(() => observations.expire(), 1000).unref();

  let learningSync: LearningSync | undefined;
  try {
    learningSync = new LearningSync(
      path.join(store.root, 'learning-outbox.sqlite'),
      learningTestEndpoint,
      !study.condition && store.value.classroomSync !== false,
    );
  } catch (error) {
    console.warn('无法打开学习同步队列', error);
  }

  const recordLearning = (record: LearningRecord) => {
    const detail =
      record.kind === 'sample'
        ? learningStates[record.state].title
        : { edit: '编辑代码', check: '执行本地检查', query: '继续追问' }[record.nextAction];
    void store.event(`learning.${record.kind}`, detail, undefined, record).catch(error => {
      console.warn('学习记录写入失败', error.code);
    });
  };

  const learning = new LearningSession(() => store.value, recordLearning, learningSync);
  const tutorConfig = new TutorConfigStore(path.join(store.root, 'tutor-config.json'));
  await tutorConfig.load();

  const clangdPath = app.isPackaged
    ? path.join(process.resourcesPath, 'clangd/bin/clangd.exe')
    : path.resolve(__dirname, '../../vendor/clangd_23.1.0/bin/clangd.exe');
  const completion = new ClangdService(clangdPath);
  const oj = new OjService(undefined, account => ctx?.onAccountChanged(account));

  const appCtx = new AppContext(
    { devURL, pagePath },
    store,
    samples,
    study,
    observations,
    learning,
    tutorConfig,
    completion,
    oj,
    learningSync,
  );
  ctx = appCtx;

  const win = new BrowserWindow({
    width: 1450,
    height: 950,
    minWidth: 900,
    minHeight: 600,
    title: 'CodeMentor Studio',
    icon: path.resolve(__dirname, '../../assets/icon.png'),
    backgroundColor: WORKBENCH_BACKGROUND[store.value.theme],
    show: false,
    ...(HAS_WINDOW_CONTROLS_OVERLAY
      ? { titleBarStyle: 'hidden', titleBarOverlay: windowControlsOverlay(store.value) }
      : {}),
    webPreferences: {
      zoomFactor: store.value.uiZoom / 100,
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  appCtx.window = win;

  const consoleRunnerPath = app.isPackaged
    ? path.join(process.resourcesPath, 'console-runner.exe')
    : path.resolve(__dirname, '../../native/bin/console-runner.exe');
  appCtx.runner = new RunnerHost(
    path.join(app.getPath('userData'), 'builds'),
    event => handleRunEvent(appCtx, event),
    undefined,
    consoleRunnerPath,
  );

  // Harden renderer navigation and browser permissions.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) {
      appCtx.tutor?.cancel();
      appCtx.learning.reset();
      appCtx.observations.reset();
    }
  });
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  win.webContents.session.setPermissionCheckHandler(() => false);

  win.on('close', async event => {
    if (appCtx.closing) return;
    if (appCtx.dirty || appCtx.runner.busy) {
      event.preventDefault();
      const decision = await dialog.showMessageBox(win, {
        type: 'warning',
        message: appCtx.dirty ? '还有未保存的修改。' : '程序仍在运行。',
        detail: '退出将丢弃未保存的内容并停止正在运行的程序。',
        buttons: ['取消', '保存全部并退出', '直接退出'],
        defaultId: 0,
        cancelId: 0,
      });
      if (decision.response === 0) return;
      if (decision.response === 1) {
        appCtx.command('save-and-quit');
        return;
      }
      appCtx.closing = true;
      await appCtx.runner.stop();
      win.close();
    }
  });

  registerWorkspaceIPC(appCtx);
  registerOjIPC(appCtx);
  registerRunIPC(appCtx);
  registerTutorIPC(appCtx);
  registerLearningIPC(appCtx);
  setupApplicationMenu(appCtx);

  if (HAS_WINDOW_CONTROLS_OVERLAY) win.setMenuBarVisibility(false);
  if (devURL) await win.loadURL(devURL);
  else await win.loadFile(pagePath);

  win.setTitle(`CodeMentor Studio ${app.getVersion()}`);
  win.webContents.setZoomFactor(store.value.uiZoom / 100);
  win.show();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  ctx?.observations.reset();
  ctx?.learningSync?.close();
});
app.on('before-quit', () => {
  ctx?.completion.stop();
  ctx?.tutor?.cancel();
});
