import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { Check, CircleAlert, ClipboardPaste, Copy, Pencil, Trash2, X } from 'lucide-react';
import { examples } from '../shared/examples';
import {
  isCodeFile,
  isCompilableSource,
  isCppOrHeader,
  isCppSource,
  isFailureVerdict,
} from '../shared/files';
import type { OjProblem, OjSubmission } from '../shared/oj';
import { compilerMinHeight, panelMin, type PanelName } from '../shared/panels';
import { errorMessage, unwrap } from '../shared/result';
import type { SampleCase } from '../shared/sample';
import { normalizeLines, uniqueEdit } from '../shared/tutor';
import type {
  CompilerInfo,
  CompletionStatus,
  DesktopAPI,
  Diagnostic,
  FileEntry,
  LiveDiagnostic,
  RunEvent,
  RunRequest,
  RuntimeFailure,
  Settings,
  Snapshot,
  ToolInfo,
  TutorCodeAttachment,
  WorkspaceInfo,
} from '../shared/types';
import { disposeModels, setEditorTheme, type EditorHandle } from './Editor';
import ExplorerMenu from './ExplorerMenu';
import OjPanel, { type OjView } from './OjPanel';
import PanelDivider from './PanelDivider';
import TutorPanel, { type OjTutorDraft, type ProposedEdit } from './TutorPanel';
import BottomPanel from './components/workbench/BottomPanel';
import EditorArea from './components/workbench/EditorArea';
import FileModal from './components/workbench/FileModal';
import HeaderBar from './components/workbench/HeaderBar';
import SettingsModal from './components/workbench/SettingsModal';
import SidebarPane from './components/workbench/SidebarPane';
import StatusBar from './components/workbench/StatusBar';
import {
  containsPath,
  flattenEntries,
  INITIAL_SETTINGS,
  isDirty,
  parentFolder,
  selectionRoots,
  type CompilerTab,
  type FileMenuState,
  type FileModalState,
  type SidebarView,
  type Tab,
} from './components/workbench/workbenchTypes';
import { useWorkbenchLayout } from './hooks/useWorkbenchLayout';
import { useSampleCases } from './useSampleCases';
import { VERDICT_TEXT } from './utils/verdicts';

export default function App() {
  if (!window.desktop) {
    return (
      <div className="fatal" role="alert">
        请通过桌面应用启动 CodeMentor Studio（npm start）。
      </div>
    );
  }
  return <Workbench api={window.desktop} />;
}

function Workbench({ api }: { api: DesktopAPI }) {
  const [settings, setSettings] = useState<Settings>(INITIAL_SETTINGS);
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [tabs, setTabsState] = useState<Tab[]>([]);
  const tabsRef = useRef(tabs);
  const setTabs = (change: Tab[] | ((previous: Tab[]) => Tab[])) => {
    const previous = tabsRef.current;
    const next = typeof change === 'function' ? change(previous) : change;
    const dirty = next.some(isDirty);
    if (dirty !== previous.some(isDirty)) api.setDirty(dirty);
    tabsRef.current = next;
    setTabsState(next);
  };

  const [activePath, setActivePath] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [fileMenu, setFileMenu] = useState<FileMenuState | null>(null);
  const [openMenuLabel, setOpenMenuLabel] = useState('');
  const [copiedPaths, setCopiedPaths] = useState<string[]>([]);
  const [sidebar, setSidebar] = useState<SidebarView>('files');
  const [ojNavigator, setOjNavigator] = useState<HTMLElement | null>(null);
  const [ojVerdictRow, setOjVerdictRow] = useState<OjSubmission | null>(null);
  const [ojHistoryRequest, setOjHistoryRequest] = useState(0);
  const [ojView, setOjView] = useState<OjView>(null);
  const [ojDraft, setOjDraft] = useState<OjTutorDraft>();
  const lastAccount = useRef<string | undefined>(undefined);
  const [chatRevision, setChatRevision] = useState(0);
  const [ojAccountRevision, setOjAccountRevision] = useState(0);
  const [codeDraft, setCodeDraft] = useState<{ root: string; code: TutorCodeAttachment }>();
  const [tutorOpen, setTutorOpen] = useState(false);
  const [studyTab, setStudyTab] = useState<'oj' | 'ai'>('oj');

  const showTutor = tutorOpen && (!ojView || studyTab === 'ai');
  const showStudy = Boolean(ojView || tutorOpen);
  const {
    layoutRef,
    panels,
    compilerHeight,
    compilerMaxHeight,
    setPanelPreview,
    setCompilerPreviewHeight,
    resizeClass,
  } = useWorkbenchLayout(settings, showStudy);

  const [retry, setRetry] = useState<{ queryId: string; item: SampleCase }>();
  const [preview, setPreview] = useState<ProposedEdit | null>(null);
  const [bottomOpen, setBottomOpen] = useState(true);
  const [bottomTab, setBottomTab] = useState<CompilerTab>('diagnostics');
  const [mode, setMode] = useState<'file' | 'project'>('file');
  const [sampleDraft, setSampleDraft] = useState<{ id: string }>();
  const runTarget = useRef<'sample' | 'toolbar'>('toolbar');
  const runAction = useRef<RunRequest['action']>('run');
  const startingRun = useRef(false);
  const [sampleId, setSampleId] = useState('');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState('');
  const [externalRun, setExternalRun] = useState(false);
  const [consoleTitle, setConsoleTitle] = useState('');
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [liveDiagnostics, setLiveDiagnostics] = useState<LiveDiagnostic[]>([]);
  const [runtimeFailure, setRuntimeFailure] = useState<RuntimeFailure | null>(null);
  const [result, setResult] = useState<RunEvent | null>(null);
  const [evidenceStale, setEvidenceStale] = useState(false);
  const [position, setPosition] = useState<[number, number]>([1, 1]);
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null);
  const [modal, setModal] = useState<FileModalState | null>(null);
  const [modalError, setModalError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [studyCondition, setStudyCondition] = useState('');
  const [compilers, setCompilers] = useState<CompilerInfo | null>(null);
  const [debuggerInfo, setDebuggerInfo] = useState<ToolInfo | null>(null);
  const [compilerChecking, setCompilerChecking] = useState(false);
  const [completionService, setCompletionInfo] = useState<CompletionStatus>({
    state: 'starting',
    path: '',
    message: '正在检查 clangd',
  });
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [eventRevision, refreshEvents] = useState(0);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('');

  const editor = useRef<EditorHandle | null>(null);
  const saveQueue = useRef(Promise.resolve());
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  const completionInfo: CompletionStatus = settings.completionEnabled
    ? completionService
    : { ...completionService, state: 'disabled' };
  const active = tabs.find(tab => tab.path === activePath);
  const sourceFile = active && isCodeFile(active.path) ? active.path : undefined;
  const usesCpp =
    mode === 'project' && workspace
      ? flattenEntries(workspace.tree).some(entry => !entry.directory && isCppSource(entry.path))
      : isCppOrHeader(activePath);
  const activePreview =
    preview?.file === activePath && active && normalizeLines(preview.base) === normalizeLines(active.content)
      ? preview
      : null;
  const proposedCode =
    activePreview && uniqueEdit(activePreview.base, activePreview.suggestion.before, activePreview.suggestion.replacement);
  const dirtyCount = tabs.filter(isDirty).length;
  const sample = examples.find(example => example.id === sampleId);

  const notify = (message: string, error = false) => setToast({ message, error });
  const attempt = async (task: () => Promise<unknown>) => {
    try {
      await task();
    } catch (caught) {
      notify(errorMessage(caught), true);
    }
  };

  const cases = useSampleCases(
    api,
    workspace?.root,
    sourceFile,
    ojAccountRevision,
    JSON.stringify([
      mode,
      settings.cStandard,
      settings.standard,
      settings.timeoutMs,
      settings.compilerC,
      settings.compilerCpp,
    ]),
    sample,
    notify,
  );
  const outcome = cases.results[cases.current.caseId];
  const sampleResult = outcome?.event;
  const currentSample = !busy && Boolean(sampleResult) && !outcome?.stale;
  const sampleMismatch = currentSample && sampleResult?.verdict === 'wrong-answer';
  const evidenceId = currentSample ? sampleResult?.runEvidenceId : undefined;

  const showCompilerTab = (nextTab: CompilerTab) => {
    setBottomTab(nextTab);
    setBottomOpen(true);
  };

  const showRunDetails = () => {
    if (result?.verdict === 'compile-error' || runAction.current === 'build' || (!busy && !result)) {
      showCompilerTab('diagnostics');
    } else if (runTarget.current === 'sample') {
      showCompilerTab('input');
    } else if (result?.runtimeFailure) {
      showCompilerTab('runtime');
    } else {
      showCompilerTab('log');
    }
  };

  const refreshCompletion = async () => setCompletionInfo(unwrap(await api.completionStatus()));

  const updateSettings = async (value: Partial<Settings>) => {
    setSettings(previous => ({ ...previous, ...value }));
    try {
      const saved = unwrap(await api.settings(value));
      setSettings(saved);
      if (value.completionEnabled !== undefined) await refreshCompletion();
    } catch (error) {
      const current = await api.settings();
      if (current.ok) setSettings(current.value);
      throw error;
    }
  };

  const refreshTree = async () => {
    const root = workspaceRef.current?.root;
    const tree = unwrap(await api.tree());
    if (workspaceRef.current?.root !== root) return;
    const existing = new Set(flattenEntries(tree).map(entry => entry.path));
    setSelected(previous => previous.filter(path => existing.has(path)));
    setWorkspace(current => (current && current.root === root ? { ...current, tree } : current));
  };

  const detectTools = async () => {
    setCompilerChecking(true);
    try {
      const [compilerInfo, gdb] = await Promise.all([api.compiler(), api.debuggerInfo()]);
      setCompilers(unwrap(compilerInfo));
      setDebuggerInfo(unwrap(gdb));
    } finally {
      setCompilerChecking(false);
    }
  };

  useEffect(() => {
    if (sourceFile) api.trackTask(sourceFile);
  }, [sourceFile, api]);

  useEffect(() => {
    void api.oj.account().then(res => {
      if (res.ok && res.value && !lastAccount.current) lastAccount.current = res.value;
    });
    return api.onAccountChanged(name => {
      if (name && lastAccount.current && lastAccount.current !== name) {
        setChatRevision(revision => revision + 1);
        setCodeDraft(undefined);
      }
      if (name) lastAccount.current = name;
      setPreview(null);
      setEvidenceStale(true);
      setResult(null);
      setRuntimeFailure(null);
      setOutput('');
      setDiagnostics([]);
      setOjDraft(undefined);
      setSampleDraft(undefined);
      setOjAccountRevision(revision => revision + 1);
    });
  }, [api]);

  useEffect(() => {
    void attempt(async () => {
      const data = unwrap(await api.bootstrap());
      setSettings(data.settings);
      await detectTools();
    });
    void api.study().then(res => {
      if (res.ok) setStudyCondition(res.value);
    });
    return api.onRun(event => {
      if (event.kind === 'output') {
        setOutput(previous => previous + (event.text ?? ''));
      }
      if (event.kind === 'console') {
        setConsoleTitle(event.consoleTitle ?? 'CodeMentor Studio');
      }
      if (event.kind === 'phase') {
        setPhase(event.phase === 'compiling' ? '正在编译' : event.phase === 'starting' ? '正在启动' : '正在运行');
        if (event.diagnostics) setDiagnostics(event.diagnostics);
      }
      if (event.kind === 'done') {
        setBusy(false);
        setPhase('');
        setResult(event);
        setDiagnostics(event.diagnostics ?? []);
        setRuntimeFailure(event.runtimeFailure ?? null);
        setOutput(
          previous =>
            previous +
            `\n[${event.verdict ? VERDICT_TEXT[event.verdict] : '结束'}] 退出码 ${event.exitCode ?? '—'} · ${event.durationMs ?? 0} ms\n` +
            (event.runtimeFailure ? `${event.runtimeFailure.message}\n` : ''),
        );
        if (event.verdict === 'compile-error') showCompilerTab('diagnostics');
        if (event.runtimeFailure && runTarget.current !== 'sample') showCompilerTab('runtime');
      }
    });
  }, [api]);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    setEditorTheme(settings.theme);
  }, [settings.theme]);

  useEffect(() => {
    document.documentElement.style.setProperty('--ui-font-factor', String(settings.uiFontSize / 13));
    document.documentElement.style.setProperty('--code-font-size', `${settings.fontSize}px`);
  }, [settings.uiFontSize, settings.fontSize]);

  useEffect(() => {
    void attempt(refreshCompletion);
    if (!activePath || !settings.completionEnabled) return;
    const timer = setInterval(() => void refreshCompletion().catch(() => {}), 2500);
    return () => clearInterval(timer);
  }, [activePath, settings.completionEnabled, settings.clangdPath]);

  useEffect(() => {
    setLiveDiagnostics([]);
    if (!sourceFile || !settings.completionEnabled || active?.content === undefined) return;
    const content = active.content;
    let current = true;
    const timer = setTimeout(() => {
      void api.liveDiagnostics({ file: sourceFile, content }).then(response => {
        if (current && response.ok) setLiveDiagnostics(response.value);
      });
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [
    sourceFile,
    active?.content,
    workspace?.root,
    settings.completionEnabled,
    settings.clangdPath,
    settings.standard,
    settings.cStandard,
    settings.compilerCpp,
    settings.compilerC,
    api,
  ]);

  useEffect(() => {
    if (sidebar === 'history' && activePath) {
      void attempt(async () => setHistory(unwrap(await api.history(activePath))));
    }
  }, [sidebar, activePath, saving, result, api]);

  useEffect(() => {
    if (!toast || toast.error) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!settings.autoSave || !dirtyCount) return;
    const timer = setTimeout(() => void attempt(() => saveAll(false)), 1100);
    return () => clearTimeout(timer);
  }, [tabs, settings.autoSave]);

  useEffect(() => {
    setSnapshot(null);
    setPreview(null);
    setRetry(undefined);
  }, [activePath, workspace?.root, ojAccountRevision]);

  async function savePaths(paths: string[], includeBlocked = true) {
    const task = saveQueue.current.then(async () => {
      setSaving(true);
      try {
        for (const filePath of paths) {
          const tab = tabsRef.current.find(t => t.path === filePath);
          if (!tab || tab.content === tab.saved || (!includeBlocked && tab.blocked)) continue;
          try {
            const value = unwrap(await api.saveFile(filePath, tab.content, tab.hash));
            setTabs(previous =>
              previous.map(t =>
                t.path === filePath ? { ...t, saved: value.content, hash: value.hash, blocked: false } : t,
              ),
            );
          } catch (error) {
            setTabs(previous => previous.map(t => (t.path === filePath ? { ...t, blocked: true } : t)));
            throw error;
          }
        }
      } finally {
        setSaving(false);
      }
    });
    saveQueue.current = task.catch(() => {});
    await task;
  }

  async function saveAll(includeBlocked = true) {
    await savePaths(
      tabsRef.current.map(tab => tab.path),
      includeBlocked,
    );
  }

  async function openFile(filePath: string) {
    setSelected([filePath]);
    if (tabsRef.current.some(tab => tab.path === filePath)) {
      setActivePath(filePath);
      return;
    }
    const file = unwrap(await api.readFile(filePath));
    setTabs(previous =>
      previous.some(tab => tab.path === filePath) ? previous : [...previous, { ...file, saved: file.content }],
    );
    setActivePath(filePath);
  }

  async function activateWorkspace(nextWorkspace: WorkspaceInfo | null) {
    if (!nextWorkspace) return;
    setWorkspace(nextWorkspace);
    setTabs([]);
    setActivePath('');
    setSelected([]);
    setFilter('');
    setDiagnostics([]);
    setResult(null);
    setOutput('');
    setSnapshot(null);
    setSidebar('files');
    setSampleId('');
    setMode('file');
    setCodeDraft(undefined);
    setFileMenu(null);
    setCopiedPaths([]);
    setRuntimeFailure(null);
    showCompilerTab('diagnostics');

    // Dispose old editor models after React unmounts the previous editor.
    const allEntries = flattenEntries(nextWorkspace.tree);
    setTimeout(
      () => disposeModels(allEntries.filter(entry => !entry.directory).map(entry => `${nextWorkspace.root}/${entry.path}`)),
      0,
    );

    const first =
      allEntries.find(entry => /^main\.(cpp|c)$/.test(entry.name)) ??
      allEntries.find(entry => isCompilableSource(entry.name));
    if (first) await openFile(first.path);

    if (allEntries.some(entry => entry.path === 'practice.json')) {
      try {
        const config = JSON.parse(unwrap(await api.readFile('practice.json')).content) as { example?: string };
        const matched = examples.find(example => example.id === config.example);
        if (matched) {
          setSampleId(matched.id);
          setMode(matched.id === 'bfs' ? 'project' : 'file');
        }
      } catch {
        // Optional practice descriptor; source editing remains available.
      }
    }
    setSettings(unwrap(await api.settings()));
  }

  async function openWorkspace(recent?: string) {
    await saveAll();
    api.setDirty(false);
    await activateWorkspace(unwrap(await api.openWorkspace(recent)));
  }

  async function openOjSource(problemId: number, kind: 'c' | 'cpp', problem?: OjProblem) {
    if (!workspaceRef.current) {
      await activateWorkspace(unwrap(await api.openOjWorkspace()));
      setSidebar('oj');
    }
    const name = `oj-${problemId}.${kind}`;
    const entries = unwrap(await api.tree());
    if (!entries.some(entry => entry.path === name && !entry.directory)) {
      unwrap(await api.createEntry(name, false));
    }
    await openFile(name);
    await refreshTree();
    if (problem) {
      setOjDraft({
        context: { problem: problem.ref },
        title: problem.title,
        problemId: problem.problemId,
        hasSample: problem.samples.length > 0,
      });
    }
  }

  function loadOjSample(sampleInput: string, sampleOutput: string | undefined, problemId: number | null, sampleIndex: number) {
    setSampleId('');
    cases.insert(
      sampleInput,
      sampleOutput,
      problemId === null ? { kind: 'manual' } : { kind: 'oj', problemId, sampleIndex },
    );
    setMode('file');
    showCompilerTab('input');
  }

  function toggleTutor() {
    if (showTutor) setTutorOpen(false);
    else {
      setTutorOpen(true);
      setStudyTab('ai');
    }
  }

  function showFileMenu(event: MouseEvent<HTMLElement>, entry?: FileEntry) {
    event.preventDefault();
    event.stopPropagation();
    if (entry && !selected.includes(entry.path)) setSelected([entry.path]);
    setFileMenu({ entry, x: event.clientX, y: event.clientY, trigger: event.currentTarget });
  }

  function openPathModal(type: 'new' | 'folder' | 'rename' | 'save-as', target = selected[0] ?? '') {
    setModalError('');
    const entry = workspace ? flattenEntries(workspace.tree).find(item => item.path === target) : null;
    const parent = entry?.directory ? entry.path : parentFolder(target);
    const suffix = sourceFile?.match(/\.(?:c|cc|cpp|cxx|hpp|h)$/i)?.[0] ?? '.c';
    const name =
      type === 'folder'
        ? 'include'
        : type === 'save-as'
          ? `copy${suffix}`
          : `untitled${/^\.h/i.test(suffix) ? (usesCpp ? '.cpp' : '.c') : suffix}`;
    setModal({
      type,
      value: type === 'rename' ? target : parent ? `${parent}/${name}` : name,
      path: type === 'rename' ? target : activePath,
    });
  }

  async function submitModal() {
    if (!modal || modal.type === 'close' || modal.type === 'restore') return;
    try {
      const value = modal.value.trim().replace(/\\/g, '/');
      if (modal.type === 'rename') {
        const source = modal.path!;
        const renamePath = (filePath: string) => (containsPath(source, filePath) ? value + filePath.slice(source.length) : filePath);
        await saveAll();
        unwrap(await api.renameEntry(source, value));
        setTabs(previous =>
          previous.map(tab => {
            const nextPath = renamePath(tab.path);
            return nextPath === tab.path ? tab : { ...tab, path: nextPath };
          }),
        );
        setActivePath(renamePath);
        setCopiedPaths(previous => previous.map(renamePath));
        setSelected([value]);
        const root = workspace!.root;
        setTimeout(() => disposeModels(tabsRef.current.map(tab => `${root}/${tab.path}`)), 0);
        await refreshTree();
      } else {
        unwrap(await api.createEntry(value, modal.type === 'folder'));
        if (modal.type === 'save-as') {
          const tab = tabsRef.current.find(t => t.path === modal.path);
          const file = unwrap(await api.readFile(value));
          if (tab) unwrap(await api.saveFile(value, tab.content, file.hash));
        }
        await refreshTree();
        if (modal.type !== 'folder') await openFile(value);
      }
      setModal(null);
    } catch (caught) {
      setModalError(errorMessage(caught));
    }
  }

  function discardTab(filePath: string) {
    const next = tabsRef.current.filter(tab => tab.path !== filePath);
    setTabs(next);
    if (activePath === filePath) setActivePath(next.at(-1)?.path ?? '');
    setModal(null);
    const root = workspace!.root;
    setTimeout(() => disposeModels(next.map(tab => `${root}/${tab.path}`)), 0);
  }

  function closeTab(filePath: string) {
    const tab = tabsRef.current.find(item => item.path === filePath);
    if (tab && isDirty(tab)) setModal({ type: 'close', path: filePath });
    else discardTab(filePath);
  }

  function copySelection() {
    if (busy || !selected.length) return;
    const paths = selectionRoots(selected);
    setCopiedPaths(paths);
    notify(paths.length === 1 ? `已复制 ${paths[0]}` : `已复制 ${paths.length} 项`);
  }

  async function pasteEntry(entry?: FileEntry) {
    if (busy || !copiedPaths.length || !workspace) return;
    const root = workspace.root;
    const destination = entry?.directory ? entry.path : parentFolder(entry?.path ?? '');
    const pasted: string[] = [];
    try {
      for (const filePath of copiedPaths) {
        if (workspaceRef.current?.root !== root) return;
        pasted.push(unwrap(await api.copyEntry(filePath, destination)));
      }
    } finally {
      if (pasted.length && workspaceRef.current?.root === root) {
        await refreshTree();
        if (workspaceRef.current?.root === root) {
          setFilter('');
          setSelected(pasted);
        }
      }
    }
    notify(pasted.length === 1 ? `已粘贴 ${pasted[0]}` : `已粘贴 ${pasted.length} 项`);
  }

  async function trashSelection() {
    if (busy || !workspace || !selected.length) return;
    const root = workspace.root;
    const paths = selectionRoots(selected);
    if (tabsRef.current.some(tab => isDirty(tab) && paths.some(filePath => containsPath(filePath, tab.path)))) {
      throw new Error('请先保存或关闭待删除文件的修改。');
    }
    const { removed, error } = unwrap(await api.trashEntries(paths));
    if (workspaceRef.current?.root !== root) return;
    if (removed.length) {
      const isDeleted = (filePath: string) => removed.some(parent => containsPath(parent, filePath));
      const remaining = tabsRef.current.filter(tab => !isDeleted(tab.path));
      setTabs(remaining);
      setActivePath(previous => (isDeleted(previous) ? remaining.at(-1)?.path ?? '' : previous));
      setCopiedPaths(previous => previous.filter(filePath => !isDeleted(filePath)));
      setTimeout(() => disposeModels(tabsRef.current.map(tab => `${root}/${tab.path}`)), 0);
      await refreshTree();
    }
    if (error) throw new Error(error);
  }

  async function reloadActive() {
    if (!active) return;
    if (isDirty(active)) {
      throw new Error('请先将当前修改另存为或关闭标签，再重新打开，避免丢失内容。');
    }
    const file = unwrap(await api.readFile(active.path));
    setTabs(previous => previous.map(tab => (tab.path === file.path ? { ...file, saved: file.content, blocked: false } : tab)));
    notify('已从磁盘重新载入');
  }

  async function forceReloadActive() {
    if (!active) return;
    const file = unwrap(await api.readFile(active.path));
    setTabs(previous => previous.map(tab => (tab.path === file.path ? { ...file, saved: file.content, blocked: false } : tab)));
    setEvidenceStale(true);
    notify('已重新载入磁盘最新版本');
  }

  async function runCode(
    action: RunRequest['action'],
    target: 'sample' | 'toolbar' = 'toolbar',
    tests: SampleCase[] = [cases.current],
  ) {
    if (busy || startingRun.current) return;
    if (!active) throw new Error('请先打开 C/C++ 源文件。');
    startingRun.current = true;
    try {
      await saveAll();
      const sampleRun = target === 'sample';
      const consoleRun = !sampleRun && (action === 'run' || action === 'debug');
      runTarget.current = target;
      runAction.current = action;
      if (sampleRun) setRetry(undefined);
      const batch = sampleRun ? cases.start(tests) : undefined;
      showCompilerTab(sampleRun ? 'input' : 'diagnostics');
      setOutput('');
      setDiagnostics([]);
      setResult(null);
      setRuntimeFailure(null);
      setEvidenceStale(false);
      setBusy(true);
      setPhase('准备运行');
      setExternalRun(consoleRun);
      setConsoleTitle('');
      unwrap(
        await api.run({
          file: activePath,
          action,
          mode,
          ...batch,
          stdin: sampleRun ? tests[0].input : '',
          expected: sampleRun ? tests[0].expected : undefined,
          execution: consoleRun ? 'console' : 'capture',
          closeInput: sampleRun,
        }),
      );
      setWorkspace(current => (current ? { ...current, trusted: true } : current));
    } catch (error) {
      cases.cancel();
      setBusy(false);
      setPhase('');
      throw error;
    } finally {
      startingRun.current = false;
    }
  }

  function changeContent(value: string) {
    cases.invalidate();
    setTabs(previous => previous.map(tab => (tab.path === activePath ? { ...tab, content: value } : tab)));
    setEvidenceStale(true);
  }

  function showEditPreview(edit: ProposedEdit) {
    if (edit.file !== activePath || edit.base !== editor.current?.text()) {
      notify('代码已变更，请重新生成修改建议。', true);
      return;
    }
    setSnapshot(null);
    setPreview(edit);
    if (matchMedia('(max-width: 1050px)').matches) setTutorOpen(false);
  }

  async function applyEditPreview() {
    if (!activePreview || proposedCode === undefined || proposedCode === null || !active) return;
    const targetEditor = editor.current;
    const disk = unwrap(await api.readFile(active.path));
    if (editor.current !== targetEditor || !targetEditor) {
      throw new Error('当前编辑器已切换，请重新打开修改预览。');
    }
    if (disk.hash !== tabsRef.current.find(tab => tab.path === active.path)?.hash) {
      throw new Error('文件已在外部修改，请重新载入后再生成建议。');
    }
    if (!targetEditor.apply(activePreview.base, proposedCode, activePreview.queryId)) {
      throw new Error('代码已变更，请重新生成修改建议。');
    }
    api.patch(activePreview.queryId, false);
    setPreview(null);

    const failedCase = [cases.current, ...cases.items].find(item => {
      if (activePreview.retryCaseId && item.caseId !== activePreview.retryCaseId) return false;
      const row = cases.results[item.caseId];
      return !row?.stale && isFailureVerdict(row?.event.verdict);
    });
    if (failedCase) {
      setToast(null);
      setRetry({ queryId: activePreview.queryId, item: failedCase });
      showCompilerTab('input');
    } else {
      notify('已应用修改。请重新编译或运行，检查原问题是否解决。');
    }
  }

  async function jumpToLocation(target: { file?: string; line?: number; column?: number }) {
    if (!target.file || !target.line || target.line < 1) return;
    const { line, column = 1 } = target;
    await openFile(target.file);
    setSnapshot(null);
    setPreview(null);
    setTimeout(() => {
      editor.current?.reveal(line, column);
      setPosition([line, column]);
    }, 80);
  }

  async function locateCrash(frameIndex?: number) {
    if (dirtyCount > 0) throw new Error('请先保存修改，再定位崩溃。');
    const { frame, failure } = unwrap(await api.locateCrash(frameIndex));
    setRuntimeFailure(failure);
    setEvidenceStale(false);
    showCompilerTab('runtime');
    await jumpToLocation(frame);
  }

  const commandRef = useRef<(name: string) => void>(() => {});
  commandRef.current = name =>
    void attempt(async () => {
      if (name === 'open') await openWorkspace();
      else if (name === 'new') {
        if (!workspace) throw new Error('请先打开工程。');
        openPathModal('new');
      } else if (name === 'save') await savePaths([activePath]);
      else if (name === 'save-all') await saveAll();
      else if (name === 'save-as') {
        if (active) openPathModal('save-as');
      } else if (name === 'run' || name === 'build' || name === 'test' || name === 'debug') await runCode(name);
      else if (name === 'locate-crash') await locateCrash();
      else if (name === 'stop') unwrap(await api.stop());
      else if (name === 'settings') {
        setSettingsOpen(true);
        await detectTools();
      } else if (name === 'zoom-in') await updateSettings({ uiZoom: Math.min(150, settings.uiZoom + 10) });
      else if (name === 'zoom-out') await updateSettings({ uiZoom: Math.max(75, settings.uiZoom - 10) });
      else if (name === 'zoom-reset') await updateSettings({ uiZoom: 100 });
      else if (name === 'font-in') await updateSettings({ fontSize: Math.min(32, settings.fontSize + 1) });
      else if (name === 'font-out') await updateSettings({ fontSize: Math.max(11, settings.fontSize - 1) });
      else if (name === 'run-details' || name === 'sample-input') {
        if (!workspace) throw new Error('请先打开工程。');
        if (name === 'sample-input') showCompilerTab('input');
        else showRunDetails();
      } else if (name === 'tutor') toggleTutor();
      else if (name === 'events') setSidebar('events');
      else if (name === 'save-and-quit') {
        await saveAll();
        api.setDirty(false);
        unwrap(await api.quit());
      } else editor.current?.command(name);
    });

  useEffect(() => api.onCommand(name => commandRef.current(name)), [api]);

  useEffect(() => {
    const handleRunShortcut = (event: KeyboardEvent) => {
      const build = event.key === 'F7' && !event.ctrlKey && !event.shiftKey;
      if ((!build && event.key !== 'F5') || event.altKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const command = build
        ? 'build'
        : event.ctrlKey
          ? event.shiftKey
            ? 'stop'
            : 'run'
          : event.shiftKey
            ? 'locate-crash'
            : 'debug';
      commandRef.current(command);
    };
    window.addEventListener('keydown', handleRunShortcut, true);
    return () => window.removeEventListener('keydown', handleRunShortcut, true);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setToast(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  async function openAppMenu(label: string, button: HTMLButtonElement) {
    if (openMenuLabel) return;
    const { left, bottom } = button.getBoundingClientRect();
    setOpenMenuLabel(label);
    try {
      await attempt(async () => unwrap(await api.openMenu(label, left, bottom)));
    } finally {
      setOpenMenuLabel('');
    }
  }

  const renderDivider = (panel: PanelName, label: string, controls: string) => (
    <PanelDivider
      label={label}
      controls={controls}
      width={panels[panel]}
      min={panelMin[panel]}
      max={panel === 'explorerWidth' ? panels.leftLimit : panels.rightLimit}
      direction={panel === 'explorerWidth' ? 1 : -1}
      onPreview={width => setPanelPreview(width === undefined ? undefined : { panel, width })}
      onCommit={width => void attempt(() => updateSettings({ [panel]: width }))}
    />
  );

  const treeEntries = !filter
    ? workspace?.tree ?? []
    : flattenEntries(workspace?.tree ?? [])
        .filter(entry => !entry.directory && entry.path.toLowerCase().includes(filter.toLowerCase()))
        .map(entry => ({ ...entry, name: entry.path }));

  const menuEntry = fileMenu?.entry;

  return (
    <div
      className="app-shell"
      style={{ '--explorer-width': `${panels.explorerWidth}px`, '--study-width': `${panels.studyWidth}px` } as CSSProperties}
    >
      <HeaderBar
        workspace={workspace}
        hasActiveTab={Boolean(active)}
        saving={saving}
        busy={busy}
        mode={mode}
        showTutor={showTutor}
        openMenuLabel={openMenuLabel}
        onOpenMenu={(label, button) => void openAppMenu(label, button)}
        onOpenWorkspace={() => void attempt(() => openWorkspace())}
        onSaveActive={() => void attempt(() => savePaths([activePath]))}
        onModeChange={setMode}
        onRun={action => void attempt(() => runCode(action))}
        onStop={() => void attempt(async () => unwrap(await api.stop()))}
        onToggleTutor={toggleTutor}
        onOpenSettings={() => commandRef.current('settings')}
      />

      <div ref={layoutRef} className={`workspace-layout${resizeClass}`}>
        <SidebarPane
          api={api}
          sidebar={sidebar}
          workspace={workspace}
          settings={settings}
          treeEntries={treeEntries}
          activePath={activePath}
          selected={selected}
          filter={filter}
          busy={busy}
          history={history}
          snapshot={snapshot}
          studyCondition={studyCondition}
          eventRevision={eventRevision}
          ojAccountRevision={ojAccountRevision}
          onSelectSidebar={next => {
            setSidebar(next);
            if (next === 'oj') setStudyTab('oj');
          }}
          onOjNavigatorRef={setOjNavigator}
          onRefresh={() =>
            void attempt(async () => {
              if (sidebar === 'files' && workspace) await refreshTree();
              if (sidebar === 'history' && activePath) setHistory(unwrap(await api.history(activePath)));
              if (sidebar === 'events') refreshEvents(n => n + 1);
            })
          }
          onFilterChange={value => {
            setFilter(value);
            setSelected([]);
          }}
          onSelectEntries={setSelected}
          onShowFileMenu={showFileMenu}
          onOpenFile={filePath => void attempt(() => openFile(filePath))}
          onOpenWorkspace={recentPath => void attempt(() => openWorkspace(recentPath))}
          onNewFile={() => openPathModal('new')}
          onNewFolder={() => openPathModal('folder')}
          onCopy={copySelection}
          onPaste={entry => void attempt(() => pasteEntry(entry))}
          onDelete={() => void attempt(trashSelection)}
          onSelectSnapshot={setSnapshot}
          notify={notify}
        />

        {renderDivider('explorerWidth', '调整左侧栏宽度', 'workbench-explorer')}

        <main className="main-workbench">
          <EditorArea
            workspace={workspace}
            tabs={tabs}
            active={active}
            activePath={activePath}
            settings={settings}
            diagnostics={diagnostics}
            liveDiagnostics={liveDiagnostics}
            evidenceStale={evidenceStale}
            snapshot={snapshot}
            activePreview={activePreview}
            proposedCode={proposedCode}
            editorRef={editor}
            onSelectTab={filePath => {
              setActivePath(filePath);
              setSelected([filePath]);
            }}
            onCloseTab={closeTab}
            onReload={() => void attempt(reloadActive)}
            onForceReload={() => void attempt(forceReloadActive)}
            onSaveAs={() => openPathModal('save-as')}
            onRestoreSnapshot={content => setModal({ type: 'restore', content })}
            onDismissSnapshot={() => setSnapshot(null)}
            onApplyPreview={() => void attempt(applyEditPreview)}
            onDismissPreview={() => setPreview(null)}
            onChangeContent={changeContent}
            onPosition={(line, column) => setPosition([line, column])}
            onPatchUndo={id => {
              api.patch(id, true);
              setRetry(prev => (prev?.queryId === id ? undefined : prev));
            }}
            onRecordEdit={(filePath, inserted, deleted) => api.recordEdit(workspace!.root, filePath, inserted, deleted)}
            onAttachSelection={code => {
              setCodeDraft({ root: workspace!.root, code });
              setTutorOpen(true);
              setStudyTab('ai');
            }}
            onNewFile={() => openPathModal('new')}
            onOpenWorkspace={() => void attempt(() => openWorkspace())}
          />

          {workspace && bottomOpen && (
            <PanelDivider
              label="调整底部面板高度"
              controls="compiler-panel"
              horizontal
              width={compilerHeight}
              min={compilerMinHeight}
              max={compilerMaxHeight}
              direction={-1}
              onPreview={setCompilerPreviewHeight}
              onCommit={height => void attempt(() => updateSettings({ compilerHeight: height }))}
            />
          )}

          {workspace && (
            <BottomPanel
              open={bottomOpen}
              tab={bottomTab}
              height={compilerHeight}
              hasActiveTab={Boolean(active)}
              busy={busy}
              completionEnabled={settings.completionEnabled}
              externalRun={externalRun}
              consoleTitle={consoleTitle}
              lastRunAction={runAction.current}
              diagnostics={diagnostics}
              liveDiagnostics={liveDiagnostics}
              runtimeFailure={runtimeFailure}
              result={result}
              evidenceStale={evidenceStale}
              output={output}
              cases={cases}
              sample={sample}
              retry={retry}
              onSelectTab={showCompilerTab}
              onToggleOpen={() => setBottomOpen(open => !open)}
              onClearOutput={() => setOutput('')}
              onJump={target => void attempt(() => jumpToLocation(target))}
              onLocateCrash={frameIndex => void attempt(() => locateCrash(frameIndex))}
              onRunSample={(action, tests) => void attempt(() => runCode(action, 'sample', tests))}
              onDiscussSample={id => {
                setSampleDraft({ id });
                setTutorOpen(true);
                setStudyTab('ai');
              }}
            />
          )}
        </main>

        {showStudy && renderDivider('studyWidth', '调整右侧栏宽度', 'workbench-study')}

        <div className="study-dock" id="workbench-study" hidden={!showStudy}>
          {ojView && tutorOpen && (
            <nav className="study-switcher" aria-label="右侧面板">
              <button type="button" aria-pressed={!showTutor} onClick={() => setStudyTab('oj')}>
                {ojView === 'problem' ? '题面' : '提交记录'}
              </button>
              <button type="button" aria-pressed={showTutor} onClick={() => setStudyTab('ai')}>
                教学 AI
              </button>
            </nav>
          )}
          <OjPanel
            api={api.oj}
            navigator={ojNavigator}
            visible={sidebar === 'oj'}
            panelVisible={!showTutor}
            view={ojView}
            onView={next => {
              setOjView(next);
              if (next) setStudyTab('oj');
            }}
            source={active}
            running={busy}
            historyRequest={ojHistoryRequest}
            onOpenSource={openOjSource}
            onSample={loadOjSample}
            onVerdict={setOjVerdictRow}
            onAsk={draft => {
              setOjDraft(draft);
              setTutorOpen(true);
              setStudyTab('ai');
            }}
          />
          <TutorPanel
            key={JSON.stringify([workspace?.root, chatRevision])}
            api={api}
            open={showTutor}
            theme={settings.theme}
            file={sourceFile}
            ojDraft={ojDraft}
            ojAccountRevision={ojAccountRevision}
            attachment={codeDraft && codeDraft.root === workspace?.root ? codeDraft.code : undefined}
            exampleId={sample?.id}
            hasCurrentRun={!busy && !evidenceStale && (result !== null || runtimeFailure !== null)}
            runEvidenceId={evidenceId}
            sampleDraft={sampleDraft}
            sampleMismatch={sampleMismatch}
            adaptive={settings.adaptiveTutor !== false}
            onLearning={() => {
              if (settings.adaptiveTutor !== false) setSidebar('events');
              else commandRef.current('settings');
            }}
            canExplain={!busy && !evidenceStale && (diagnostics.length > 0 || runtimeFailure !== null || sampleMismatch)}
            diagnosticLabel={
              sampleMismatch
                ? '解释样例不符'
                : runtimeFailure?.kind === 'signal'
                  ? '解释崩溃'
                  : runtimeFailure
                    ? '解释运行异常'
                    : '解释报错'
            }
            getSource={() => (sourceFile ? editor.current?.text() ?? active?.content : undefined)}
            onSwitchFile={filePath => void attempt(() => openFile(filePath))}
            onAddInput={value => {
              if (busy) return notify('请等待当前运行结束。', true);
              cases.insert(value, undefined, { kind: 'ai' });
              showCompilerTab('input');
            }}
            onClose={() => setTutorOpen(false)}
            onPreview={showEditPreview}
          />
        </div>
      </div>

      {fileMenu && (
        <ExplorerMenu
          x={fileMenu.x}
          y={fileMenu.y}
          trigger={fileMenu.trigger}
          onDismiss={() => setFileMenu(null)}
          items={[
            ...(menuEntry ? [{ label: '复制', icon: <Copy size={15} />, disabled: busy, run: copySelection }] : []),
            {
              label: '粘贴',
              icon: <ClipboardPaste size={15} />,
              disabled: busy || !copiedPaths.length,
              run: () => void attempt(() => pasteEntry(menuEntry)),
            },
            ...(menuEntry
              ? [
                  {
                    label: '重命名',
                    icon: <Pencil size={15} />,
                    disabled: busy || selected.length !== 1,
                    run: () => openPathModal('rename', menuEntry.path),
                  },
                  {
                    label: '删除',
                    icon: <Trash2 size={15} />,
                    disabled: busy,
                    danger: true,
                    run: () => void attempt(trashSelection),
                  },
                ]
              : []),
          ]}
        />
      )}

      <StatusBar
        workspace={workspace}
        active={active}
        busy={busy}
        phase={phase}
        result={result}
        evidenceStale={evidenceStale}
        usesCpp={usesCpp}
        compilers={compilers}
        settings={settings}
        ojVerdictRow={ojVerdictRow}
        saving={saving}
        dirtyCount={dirtyCount}
        position={position}
        onShowRunDetails={showRunDetails}
        onShowOjHistory={() => {
          setSidebar('oj');
          setOjHistoryRequest(value => value + 1);
        }}
        onCommand={command => commandRef.current(command)}
      />

      {toast && (
        <div role={toast.error ? 'alert' : 'status'} className={`toast ${toast.error ? 'error-toast' : ''}`}>
          {toast.error ? <CircleAlert size={17} /> : <Check size={17} />}
          <span>{toast.message}</span>
          <button type="button" aria-label="关闭通知" onClick={() => setToast(null)}>
            <X size={16} />
          </button>
        </div>
      )}

      {modal && (
        <FileModal
          modal={modal}
          error={modalError}
          onValueChange={value => {
            if (modal.type !== 'close' && modal.type !== 'restore') {
              setModal({ ...modal, value });
              setModalError('');
            }
          }}
          onClose={() => setModal(null)}
          onSubmitPath={() => void submitModal()}
          onDiscardTab={discardTab}
          onSaveAndCloseTab={filePath =>
            void attempt(async () => {
              await savePaths([filePath]);
              discardTab(filePath);
            })
          }
          onConfirmRestore={content => {
            changeContent(content);
            setSnapshot(null);
            setModal(null);
          }}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          compilers={compilers}
          debuggerInfo={debuggerInfo}
          compilerChecking={compilerChecking}
          completionInfo={completionInfo}
          studyCondition={studyCondition}
          onUpdateSettings={patch => void attempt(() => updateSettings(patch))}
          onBrowseCompiler={kind =>
            void attempt(async () => {
              unwrap(await api.browseCompiler(kind));
              setSettings(unwrap(await api.settings()));
              await detectTools();
            })
          }
          onBrowseDebugger={() =>
            void attempt(async () => {
              if (unwrap(await api.browseDebugger())) {
                setSettings(unwrap(await api.settings()));
                await detectTools();
              }
            })
          }
          onResetDebugger={() =>
            void attempt(async () => {
              await updateSettings({ gdbPath: '' });
              await detectTools();
            })
          }
          onDetectTools={() => void attempt(detectTools)}
          onBrowseClangd={() =>
            void attempt(async () => {
              unwrap(await api.browseClangd());
              setSettings(unwrap(await api.settings()));
              await refreshCompletion();
            })
          }
          onResetClangd={() =>
            void attempt(async () => {
              await updateSettings({ clangdPath: '' });
              await refreshCompletion();
            })
          }
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </div>
  );
}
