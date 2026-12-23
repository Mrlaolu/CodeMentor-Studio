import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { Bot, Bug, Check, ChevronDown, ChevronRight, CircleAlert, ClipboardPaste, Code2, Copy, Diff, FileCode2, FilePlus2, Files, Folder, FolderOpen, FolderPlus, History, ListChecks, LoaderCircle, PanelBottomClose, PanelBottomOpen, Pencil, Play, Plus, RefreshCw, Save, Search, Settings2, Square, Trophy, Trash2, X } from 'lucide-react';
import Editor, { disposeModels, setEditorTheme, type EditorHandle } from './Editor';
import ExplorerMenu from './ExplorerMenu';
import FileTree from './FileTree';
import OjPanel, { type OjView } from './OjPanel';
import PanelDivider from './PanelDivider';
import LearningPanel from './LearningPanel';
import { useSampleCases } from './useSampleCases';
import type { SampleCase } from '../shared/sample';
import SampleOutput from './SampleOutput';
import TutorPanel, { type OjTutorDraft, type ProposedEdit } from './TutorPanel';
import { ojVerdict, type OjSubmission } from '../shared/oj';
import { compilerMinHeight, panelLayout, panelMin, type PanelName } from '../shared/panels';
import { normalizeLines, uniqueEdit } from '../shared/tutor';
import { examples } from '../shared/examples';
import type { CompilerInfo, CompletionStatus, DesktopAPI, Diagnostic, FileData, FileEntry, LiveDiagnostic, Result, RunEvent, RunRequest, RuntimeFailure, Settings, Snapshot, ToolInfo, TutorCodeAttachment, WorkspaceInfo } from '../shared/types';

const api: DesktopAPI = window.desktop;
const unwrap = <T,>(r: Result<T>): T => { if (!r.ok) throw new Error(r.error); return r.value; };
const initialSettings: Settings = { adaptiveTutor: true, classroomSync: true, autoSave: true, compilerCpp: '', compilerC: '', gdbPath: '', fontSize: 14,uiZoom:100,uiFontSize:13,completionEnabled:true,clangdPath:'', theme: 'light', timeoutMs: 10000, standard: 'c++17', recentWorkspaces: [] };
type Tab = FileData & { saved: string; blocked?: boolean };
const isDirty = (tab: Tab) => tab.content !== tab.saved;
type CompilerTab = 'log' | 'input' | 'diagnostics' | 'live' | 'runtime';
type Modal = { type: 'new' | 'folder' | 'rename' | 'save-as'; value: string; path?: string } | { type: 'close'; path: string } | { type: 'restore'; content: string } | null;
const verdictText: Record<NonNullable<RunEvent['verdict']>, string> = { built: '编译成功', passed: '样例通过', 'wrong-answer': '输出不符', finished: '运行完成', 'compile-error': '编译失败', 'runtime-error': '运行异常', timeout: '已超时停止', stopped: '已停止', 'output-limit': '输出超过上限' };
const flatten = (entries: FileEntry[]): FileEntry[] => entries.flatMap(e => e.directory ? [e, ...flatten(e.children ?? [])] : [e]);
const containsPath = (root: string, path: string) => path === root || path.startsWith(root + '/');
const parentFolder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
type FileMenu = { x: number; y: number; trigger: HTMLElement; entry?: FileEntry };

// Folder operations already include their descendants.
function selectionRoots(paths: string[]) {
  const selected = new Set(paths);
  return paths.filter(path => {
    for (let parent = parentFolder(path); parent; parent = parentFolder(parent)) {
      if (selected.has(parent)) return false;
    }
    return true;
  });
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [version, setVersion] = useState('');
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [tabs, setTabsState] = useState<Tab[]>([]);
  const tabsRef = useRef(tabs);
  const setTabs = (change: Tab[] | ((previous: Tab[]) => Tab[])) => {
    const previous = tabsRef.current;
    const next = typeof change === 'function' ? change(previous) : change;
    const dirty = next.some(isDirty);
    if (dirty !== previous.some(isDirty)) api?.setDirty(dirty);
    tabsRef.current = next;
    setTabsState(next);
  };
  const [activePath, setActivePath] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [fileMenu, setFileMenu] = useState<FileMenu | null>(null);
  const [openMenuLabel, setOpenMenuLabel] = useState('');
  const [copiedPaths, setCopiedPaths] = useState<string[]>([]);
  const [sidebar, setSidebar] = useState<'files' | 'history' | 'events' | 'oj'>('files');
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
  const layout = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(window.innerWidth);
  const [layoutHeight, setLayoutHeight] = useState(window.innerHeight);
  const [compilerPreviewHeight, setCompilerPreviewHeight] = useState<number>();
  const compilerMaxHeight = Math.max(compilerMinHeight, Math.floor(layoutHeight - 120));
  const compilerHeight = Math.min(compilerMaxHeight, compilerPreviewHeight ?? (settings.compilerHeight || Math.max(148, Math.min(244, Math.round(layoutHeight * .26)))));
  const [panelPreview, setPanelPreview] = useState<{ panel: PanelName; width: number }>();
  const panels = panelLayout(layoutWidth, showStudy, panelPreview?.panel === 'explorerWidth' ? panelPreview.width : settings.explorerWidth,
    panelPreview?.panel === 'studyWidth' ? panelPreview.width : settings.studyWidth);
  const [retry,setRetry] = useState<{queryId:string; item:SampleCase}>();
  const [preview, setPreview] = useState<ProposedEdit | null>(null);
  const [bottomOpen, setBottomOpen] = useState(true);
  const [bottomTab, setBottomTab] = useState<CompilerTab>('diagnostics');
  const [mode, setMode] = useState<'file' | 'project'>('file');
  const [sampleDraft, setSampleDraft] = useState<{ id: string }>();
  const runTarget=useRef<'sample'|'toolbar'>('toolbar');
  const runAction = useRef<RunRequest['action']>('run');
  const startingRun = useRef(false);
  const executionPhase=useRef('');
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
  const [position, setPosition] = useState([1, 1]);
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [modalError, setModalError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [studyCondition, setStudyCondition] = useState('');
  const [compilers, setCompilers] = useState<CompilerInfo | null>(null);
  const [debuggerInfo, setDebuggerInfo] = useState<ToolInfo | null>(null);
  const [compilerChecking, setCompilerChecking] = useState(false);
  const [completionService,setCompletionInfo]=useState<CompletionStatus>({state:'starting',path:'',message:'正在检查 clangd'});
  const completionInfo: CompletionStatus = settings.completionEnabled ? completionService
    : { ...completionService, state: 'disabled' };
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [eventRevision, refreshEvents] = useState(0);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('');
  const editor = useRef<EditorHandle | null>(null);
  const saveQueue = useRef(Promise.resolve());
  const workspaceRef = useRef(workspace); workspaceRef.current = workspace;
  const active = tabs.find(t => t.path === activePath);
  const sourceFile = active && /\.(c|cpp|cc|cxx|h|hpp)$/i.test(active.path) ? active.path : undefined;
  useEffect(() => { if (sourceFile) api.trackTask(sourceFile); }, [sourceFile, api]);
  const usesCpp = mode === 'project' && workspace
    ? flatten(workspace.tree).some(entry => !entry.directory && /\.(cpp|cc|cxx)$/i.test(entry.path))
    : /\.(cpp|cc|cxx|hpp)$/i.test(activePath);
  const activePreview = preview?.file === activePath && active && normalizeLines(preview.base) === normalizeLines(active.content) ? preview : null;
  const proposedCode = activePreview && uniqueEdit(activePreview.base, activePreview.suggestion.before, activePreview.suggestion.replacement);
  const dirtyCount = tabs.filter(isDirty).length;
  const sample = examples.find(e => e.id === sampleId);
  const verdict = result?.verdict;
  const runStatus = busy ? phase : verdict ? verdictText[verdict] : '就绪';
  const runMetrics = result ? `${result.durationMs ?? '—'} ms · 退出码 ${result.exitCode ?? '—'}` : '';
  const staleRun = Boolean(result && evidenceStale);
  const notify = (message: string, error = false) => setToast({ message, error });
  const cases = useSampleCases(api, workspace?.root, sourceFile, ojAccountRevision,
    JSON.stringify([mode,settings.cStandard,settings.standard,settings.timeoutMs,settings.compilerC,settings.compilerCpp]),sample,notify);
  const {input,expected,compareExpected,caseId} = cases.current;
  const outcome = cases.results[caseId];
  const sampleResult = outcome?.event;
  const sampleStdout = sampleResult?.stdout ?? '', sampleStderr = sampleResult?.stderr ?? '';
  const currentSample = !busy && !!sampleResult && !outcome.stale;
  const sampleMismatch = currentSample && sampleResult.verdict === 'wrong-answer';
  const evidenceId = currentSample ? sampleResult.runEvidenceId : undefined;
  const runStatusDetails = [runStatus, runMetrics, staleRun && '代码已修改，请重新运行', '点击查看详情'].filter(Boolean).join(' · ');
  const runStatusColor = verdict === 'compile-error' || verdict === 'runtime-error' ? 'error'
    : busy || (verdict && !['built', 'passed', 'finished'].includes(verdict)) ? 'working' : '';
  const showCompilerTab = (tab: CompilerTab) => { setBottomTab(tab); setBottomOpen(true); };
  const showRunDetails = () => {
    if (verdict === 'compile-error' || runAction.current === 'build' || (!busy && !result)) showCompilerTab('diagnostics');
    else if (runTarget.current === 'sample') showCompilerTab('input');
    else if (result?.runtimeFailure) showCompilerTab('runtime');
    else showCompilerTab('log');
  };

  const attempt = async (task: () => Promise<unknown>) => { try { await task(); } catch (e) { notify((e as Error).message, true); } };
  const updateSettings = async (value: Partial<Settings>) => {
    setSettings(previous => ({ ...previous, ...value }));
    try {
      unwrap(await api.settings(value));
      if (value.completionEnabled !== undefined) await refreshCompletion();
    }
    catch (error) { setSettings(unwrap(await api.settings())); throw error; }
  };
  const divider = (panel: PanelName, label: string, controls: string) =>
    <PanelDivider label={label} controls={controls} width={panels[panel]} min={panelMin[panel]}
      max={panel === 'explorerWidth' ? panels.leftLimit : panels.rightLimit} direction={panel === 'explorerWidth' ? 1 : -1}
      onPreview={width => setPanelPreview(width === undefined ? undefined : { panel, width })}
      onCommit={width => void attempt(() => updateSettings({ [panel]: width }))} />;
  const refreshTree = async () => {
    const root = workspaceRef.current?.root;
    const tree = unwrap(await api.tree());
    if (workspaceRef.current?.root !== root) return;
    const existing = new Set(flatten(tree).map(entry => entry.path));
    setSelected(previous => previous.filter(path => existing.has(path)));
    setWorkspace(current => current && current.root === root ? { ...current, tree } : current);
  };
  const detect = async () => {
    setCompilerChecking(true);
    try {
      const [compilerInfo, gdb] = await Promise.all([api.compiler(), api.debuggerInfo()]);
      setCompilers(unwrap(compilerInfo));
      setDebuggerInfo(unwrap(gdb));
    } finally { setCompilerChecking(false); }
  };
  const refreshCompletion=async()=>setCompletionInfo(unwrap(await api.completionStatus()));

  useEffect(() => {
    if (!api) return;
    void api.oj.account().then(result => {
      if (result.ok && result.value && !lastAccount.current) lastAccount.current = result.value;
    });
    return api.onAccountChanged(name => {
      if (name && lastAccount.current && lastAccount.current !== name) {
        setChatRevision(r => r + 1);
        setCodeDraft(undefined);
      }
      if (name) lastAccount.current = name;
      setPreview(null);
      setEvidenceStale(true); setResult(null); setRuntimeFailure(null); setOutput(''); setDiagnostics([]);
      setOjDraft(undefined); setSampleDraft(undefined);
      setOjAccountRevision(value => value + 1);
    });
  }, [api]);

  useEffect(() => {
    if (!api) { notify('请通过桌面应用启动 CodeMentor Studio（npm start）。', true); return; }
    void attempt(async () => { const data = unwrap(await api.bootstrap()); setSettings(data.settings); setVersion(data.version); await detect(); });
    void api.study().then(result => { if (result.ok) setStudyCondition(result.value); });
    return api.onRun(event => {
      if (event.kind === 'output') {
        setOutput(previous => previous + (event.text ?? ''));

      }
      if (event.kind === 'console') setConsoleTitle(event.consoleTitle ?? 'CodeMentor Studio');
      if (event.kind === 'phase') { executionPhase.current=event.phase??'';setPhase(event.phase === 'compiling' ? '正在编译' : event.phase === 'starting' ? '正在启动' : '正在运行'); if (event.diagnostics) setDiagnostics(event.diagnostics); }
      if (event.kind === 'done') {
        setBusy(false); setPhase(''); setResult(event); setDiagnostics(event.diagnostics ?? []);
        setRuntimeFailure(event.runtimeFailure ?? null);

        setOutput(previous => previous + `\n[${event.verdict ? verdictText[event.verdict] : '结束'}] 退出码 ${event.exitCode ?? '—'} · ${event.durationMs ?? 0} ms\n` +
          (event.runtimeFailure ? event.runtimeFailure.message + '\n' : ''));
        if (event.verdict === 'compile-error') showCompilerTab('diagnostics');
        if (event.runtimeFailure && runTarget.current !== 'sample') showCompilerTab('runtime');
      }
    });
  }, []);
  useLayoutEffect(() => { document.documentElement.dataset.theme = settings.theme; setEditorTheme(settings.theme); }, [settings.theme]);
  useEffect(() => {
    const element = layout.current;
    if (!element) return;
    const measure = () => { setLayoutWidth(element.clientWidth); setLayoutHeight(element.clientHeight); };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  useEffect(()=>{document.documentElement.style.setProperty('--ui-font-factor',String(settings.uiFontSize/13));document.documentElement.style.setProperty('--code-font-size',settings.fontSize+'px');},[settings.uiFontSize,settings.fontSize]);
  useEffect(()=>{
    if(!api)return;void attempt(refreshCompletion);
    if(!activePath||!settings.completionEnabled)return;
    const timer=setInterval(()=>void refreshCompletion().catch(()=>{}),2500);return()=>clearInterval(timer);
  },[activePath,settings.completionEnabled,settings.clangdPath]);
  useEffect(() => {
    setLiveDiagnostics([]);
    if (!api || !sourceFile || !settings.completionEnabled || active?.content === undefined) return;
    const content = active.content;
    let current = true;
    const timer = setTimeout(() => {
      void api.liveDiagnostics({ file: sourceFile, content }).then(response => {
        if (current && response.ok) setLiveDiagnostics(response.value);
      }).catch(() => {});
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [sourceFile, active?.content, workspace?.root, settings.completionEnabled, settings.clangdPath, settings.standard, settings.cStandard, settings.compilerCpp, settings.compilerC]);
  useEffect(() => { if (sidebar === 'history' && activePath) void attempt(async () => setHistory(unwrap(await api.history(activePath)))); }, [sidebar, activePath, saving, result]);
  useEffect(() => { if (toast && !toast.error) { const timer = setTimeout(() => setToast(null), 4000); return () => clearTimeout(timer); } }, [toast]);
  useEffect(() => { if (settings.autoSave && dirtyCount) { const timer = setTimeout(() => void attempt(() => saveAll(false)), 1100); return () => clearTimeout(timer); } }, [tabs, settings.autoSave]);
  useEffect(() => { setSnapshot(null); setPreview(null); setRetry(undefined); }, [activePath, workspace?.root,ojAccountRevision]);

  async function savePaths(paths: string[], includeBlocked = true) {
    const task = saveQueue.current.then(async () => {
      setSaving(true);
      try {
        for (const p of paths) {
          const tab = tabsRef.current.find(t => t.path === p);
          if (!tab || tab.content === tab.saved || (!includeBlocked && tab.blocked)) continue;
          try {
            const value = unwrap(await api.saveFile(p, tab.content, tab.hash));
            setTabs(previous => previous.map(t => t.path === p ? { ...t, saved: value.content, hash: value.hash, blocked: false } : t));
          } catch (e) { setTabs(previous => previous.map(t => t.path === p ? { ...t, blocked: true } : t)); throw e; }
        }
      } finally { setSaving(false); }
    });
    saveQueue.current = task.catch(() => {});
    await task;
  }
  async function saveAll(includeBlocked = true) { await savePaths(tabsRef.current.map(t => t.path), includeBlocked); }
  async function openFile(p: string) {
    setSelected([p]);
    if (tabsRef.current.some(t => t.path === p)) { setActivePath(p); return; }
    const file = unwrap(await api.readFile(p));
    setTabs(previous => previous.some(t => t.path === p) ? previous : [...previous, { ...file, saved: file.content }]);
    setActivePath(p);
  }
  async function activate(w: WorkspaceInfo | null) {
    if (!w) return;
    setWorkspace(w); setTabs([]); setActivePath(''); setSelected([]); setFilter(''); setDiagnostics([]); setResult(null); setOutput(''); setSnapshot(null); setSidebar('files'); setSampleId(''); setMode('file'); setCodeDraft(undefined);
    setFileMenu(null); setCopiedPaths([]);
    setRuntimeFailure(null);
    showCompilerTab('diagnostics');

    // Dispose old editor models after React unmounts the previous editor.
    setTimeout(() => disposeModels(flatten(w.tree).filter(e => !e.directory).map(e => w.root + '/' + e.path)), 0);
    const all = flatten(w.tree);
    const first = all.find(e => /^main\.(cpp|c)$/.test(e.name)) ?? all.find(e => /\.(cpp|c|cc|cxx)$/.test(e.name));
    if (first) await openFile(first.path);
    if (all.some(e => e.path === 'practice.json')) {
      try { const config = JSON.parse(unwrap(await api.readFile('practice.json')).content); const ex = examples.find(e => e.id === config.example); if (ex) { setSampleId(ex.id); setMode(ex.id === 'bfs' ? 'project' : 'file'); } } catch { /* A practice description is optional; source editing remains available. */ }
    }
    setSettings(unwrap(await api.settings()));
  }
  async function openWorkspace(recent?: string) { await saveAll(); api.setDirty(false); await activate(unwrap(await api.openWorkspace(recent))); }
  async function openOjSource(problemId: number, kind: 'c' | 'cpp') {
    if (!workspaceRef.current) {
      await activate(unwrap(await api.openOjWorkspace()));
      setSidebar('oj');
    }
    const name = `oj-${problemId}.${kind}`;
    const entries = unwrap(await api.tree());
    if (!entries.some(entry => entry.path === name && !entry.directory)) unwrap(await api.createEntry(name, false));
    await openFile(name);
    await refreshTree();
  }
  function loadOjSample(sampleInput: string, sampleOutput: string|undefined, problemId:number|null, sampleIndex:number) {
    setSampleId('');
    cases.insert(sampleInput, sampleOutput, problemId === null ? {kind:'manual'} : {kind:'oj',problemId,sampleIndex});
    setMode('file');
    showCompilerTab('input');
  }
  function toggleTutor() {
    if (showTutor) setTutorOpen(false);
    else { setTutorOpen(true); setStudyTab('ai'); }
  }
  function showFileMenu(event: MouseEvent<HTMLElement>, entry?: FileEntry) {
    event.preventDefault();
    event.stopPropagation();
    if (entry && !selected.includes(entry.path)) setSelected([entry.path]);
    setFileMenu({ entry, x: event.clientX, y: event.clientY, trigger: event.currentTarget });
  }
  function newModal(type: 'new' | 'folder' | 'rename' | 'save-as', target = selected[0] ?? '') {
    setModalError('');
    const entry = workspace ? flatten(workspace.tree).find(e => e.path === target) : null;
    const parent = entry?.directory ? entry.path : parentFolder(target);
    const suffix = sourceFile?.match(/\.(?:c|cc|cpp|cxx|hpp|h)$/i)?.[0] ?? '.c';
    const name = type === 'folder' ? 'include' : type === 'save-as' ? 'copy' + suffix : 'untitled' + (/^\.h/i.test(suffix) ? (usesCpp ? '.cpp' : '.c') : suffix);
    setModal({ type, value: type === 'rename' ? target : parent ? parent + '/' + name : name, path: type === 'rename' ? target : activePath });
  }
  async function submitModal() {
    if (!modal || modal.type === 'close' || modal.type === 'restore') return;
    try {
      const value = modal.value.trim().replace(/\\/g, '/');
      if (modal.type === 'rename') {
        const source = modal.path!;
        const renamePath = (p: string) => containsPath(source, p) ? value + p.slice(source.length) : p;
        await saveAll();
        unwrap(await api.renameEntry(source, value));
        setTabs(previous => previous.map(tab => {
          const path = renamePath(tab.path);
          return path === tab.path ? tab : { ...tab, path };
        }));
        setActivePath(renamePath);
        setCopiedPaths(previous => previous.map(renamePath));
        setSelected([value]);
        const root = workspace!.root;
        setTimeout(() => disposeModels(tabsRef.current.map(tab => root + '/' + tab.path)), 0);
        await refreshTree();
      } else {
        unwrap(await api.createEntry(value, modal.type === 'folder'));
        if (modal.type === 'save-as') {
          const tab = tabsRef.current.find(t => t.path === modal.path);
          const file = unwrap(await api.readFile(value));
          if (tab) unwrap(await api.saveFile(value, tab.content, file.hash));
        }
        await refreshTree(); if (modal.type !== 'folder') await openFile(value);
      }
      setModal(null);
    } catch (e) { setModalError((e as Error).message); }
  }
  function discardTab(p: string) { const next = tabsRef.current.filter(t => t.path !== p); setTabs(next); if (activePath === p) setActivePath(next.at(-1)?.path ?? ''); setModal(null); setTimeout(() => disposeModels(next.map(t => workspace!.root + '/' + t.path)), 0); }
  function closeTab(p: string) { const tab = tabsRef.current.find(t => t.path === p); if (tab && tab.content !== tab.saved) setModal({ type: 'close', path: p }); else discardTab(p); }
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
      for (const path of copiedPaths) {
        if (workspaceRef.current?.root !== root) return;
        pasted.push(unwrap(await api.copyEntry(path, destination)));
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
    if (tabsRef.current.some(t => isDirty(t) && paths.some(path => containsPath(path, t.path)))) {
      throw new Error('请先保存或关闭待删除文件的修改。');
    }
    const { removed, error } = unwrap(await api.trashEntries(paths));
    if (workspaceRef.current?.root !== root) return;
    if (removed.length) {
      const deleted = (path: string) => removed.some(parent => containsPath(parent, path));
      const remaining = tabsRef.current.filter(t => !deleted(t.path));
      setTabs(remaining);
      setActivePath(previous => deleted(previous) ? remaining.at(-1)?.path ?? '' : previous);
      setCopiedPaths(previous => previous.filter(path => !deleted(path)));
      setTimeout(() => disposeModels(tabsRef.current.map(tab => root + '/' + tab.path)), 0);
      await refreshTree();
    }
    if (error) throw new Error(error);
  }
  async function reload() {
    if (!active) return;
    if (active.content !== active.saved) throw new Error('请先将当前修改另存为或关闭标签，再重新打开，避免丢失内容。');
    const file = unwrap(await api.readFile(active.path)); setTabs(previous => previous.map(t => t.path === file.path ? { ...file, saved: file.content } : t)); notify('已从磁盘重新载入');
  }
  async function run(action: RunRequest['action'], target: 'sample' | 'toolbar' = 'toolbar', tests: SampleCase[] = [cases.current]) {
    if (busy || startingRun.current) return;
    if (!active) throw new Error('请先打开 C/C++ 源文件。');
    startingRun.current = true;
    try {
      await saveAll();
      const sampleRun = target === 'sample';
      const consoleRun = !sampleRun && (action === 'run' || action === 'debug');
      runTarget.current = target;
      runAction.current = action;
      executionPhase.current = '';
      if (sampleRun) setRetry(undefined);
      const batch = sampleRun ? cases.start(tests) : undefined;
      showCompilerTab(sampleRun ? 'input' : 'diagnostics');
      setOutput(''); setDiagnostics([]); setResult(null); setRuntimeFailure(null); setEvidenceStale(false);
      setBusy(true); setPhase('准备运行'); setExternalRun(consoleRun); setConsoleTitle('');
      unwrap(await api.run({
        file: activePath, action, mode, ...batch, stdin: sampleRun ? tests[0].input : '', expected: sampleRun ? tests[0].expected : undefined,
        execution: consoleRun ? 'console' : 'capture', closeInput: sampleRun,
      }));
      setWorkspace(current => current ? { ...current, trusted: true } : current);
    } catch (e) { cases.cancel(); setBusy(false); setPhase(''); throw e; }
    finally { startingRun.current = false; }
  }
  function changeContent(value: string) { cases.invalidate(); setTabs(previous => previous.map(t => t.path === activePath ? { ...t, content: value } : t)); setEvidenceStale(true); }
  function showEdit(edit: ProposedEdit) {
    if (edit.file !== activePath || edit.base !== editor.current?.text()) {
      notify('代码已变更，请重新生成修改建议。', true);
      return;
    }
    setSnapshot(null);
    setPreview(edit);
    if (matchMedia('(max-width: 1050px)').matches) setTutorOpen(false);
  }
  async function applyEdit() {
    if (!activePreview || proposedCode === undefined || proposedCode === null || !active) return;
    const targetEditor = editor.current;
    const disk = unwrap(await api.readFile(active.path));
    if (editor.current !== targetEditor || !targetEditor) throw new Error('当前编辑器已切换，请重新打开修改预览。');
    if (disk.hash !== tabsRef.current.find(tab => tab.path === active.path)?.hash) {
      throw new Error('文件已在外部修改，请重新载入后再生成建议。');
    }
    if (!targetEditor.apply(activePreview.base, proposedCode, activePreview.queryId)) throw new Error('代码已变更，请重新生成修改建议。');
    api.patch(activePreview.queryId,false);
    setPreview(null);
    const failed = [cases.current,...cases.items].find(item=>{
      if (activePreview.retryCaseId && item.caseId !== activePreview.retryCaseId) return false;
      const row=cases.results[item.caseId];
      return !row?.stale && ['wrong-answer','runtime-error','timeout','output-limit','compile-error'].includes(row?.event.verdict??'');
    });
    if (failed) {
      setToast(null);
      setRetry({queryId:activePreview.queryId,item:failed});
      showCompilerTab('input');
    } else {
      notify('已应用修改。请重新编译或运行，检查原问题是否解决。');
    }

  }
  async function jump(d: { file?: string; line?: number; column?: number }) {
    if (!d.file || !d.line || d.line < 1) return;
    const { line, column = 1 } = d;
    await openFile(d.file);
    setSnapshot(null);
    setPreview(null);
    setTimeout(() => { editor.current?.reveal(line, column); setPosition([line, column]); }, 80);
  }
  async function locateCrash(frameIndex?: number) {
    if (dirtyCount > 0) throw new Error('请先保存修改，再定位崩溃。');
    const { frame, failure } = unwrap(await api.locateCrash(frameIndex));
    setRuntimeFailure(failure);
    setEvidenceStale(false);
    showCompilerTab('runtime');
    await jump(frame);
  }
  const commandRef = useRef<(name: string) => void>(() => {});
  commandRef.current = name => void attempt(async () => {
    if (name === 'open') await openWorkspace();
    else if (name === 'new') { if (!workspace) throw new Error('请先打开工程。'); newModal('new'); }
    else if (name === 'save') await savePaths([activePath]);
    else if (name === 'save-all') await saveAll();
    else if (name === 'save-as') { if (active) newModal('save-as'); }
    else if (name === 'run' || name === 'build' || name === 'test' || name === 'debug') await run(name);
    else if (name === 'locate-crash') await locateCrash();
    else if (name === 'stop') unwrap(await api.stop());
    else if (name === 'settings') { setSettingsOpen(true); await detect(); }
    else if(name==='zoom-in')await updateSettings({uiZoom:Math.min(150,settings.uiZoom+10)});
    else if(name==='zoom-out')await updateSettings({uiZoom:Math.max(75,settings.uiZoom-10)});
    else if(name==='zoom-reset')await updateSettings({uiZoom:100});
    else if(name==='font-in')await updateSettings({fontSize:Math.min(32,settings.fontSize+1)});
    else if(name==='font-out')await updateSettings({fontSize:Math.max(11,settings.fontSize-1)});
    else if (name === 'run-details' || name === 'sample-input') {
      if (!workspace) throw new Error('请先打开工程。');
      if (name === 'sample-input') showCompilerTab('input');
      else showRunDetails();
    }
    else if (name === 'tutor') toggleTutor();
    else if (name === 'events') setSidebar('events');
    else if (name === 'save-and-quit') { await saveAll(); api.setDirty(false); unwrap(await api.quit()); }
    else editor.current?.command(name);
  });
  useEffect(() => api?.onCommand(name => commandRef.current(name)), []);
  useEffect(() => {
    const handleRunShortcut = (event: KeyboardEvent) => {
      const build = event.key === 'F7' && !event.ctrlKey && !event.shiftKey;
      if ((!build && event.key !== 'F5') || event.altKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const command = build ? 'build' : event.ctrlKey ? (event.shiftKey ? 'stop' : 'run') : (event.shiftKey ? 'locate-crash' : 'debug');
      commandRef.current(command);
    };
    window.addEventListener('keydown', handleRunShortcut, true);
    return () => window.removeEventListener('keydown', handleRunShortcut, true);
  }, []);
  useEffect(() => { const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') { setModal(null); setSettingsOpen(false); setToast(null); } }; window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler); }, []);
  const treeEntries = !filter ? workspace?.tree ?? [] : flatten(workspace?.tree ?? []).filter(e => !e.directory && e.path.toLowerCase().includes(filter.toLowerCase())).map(e => ({ ...e, name: e.path }));
  const menuEntry = fileMenu?.entry;
  const listedDiagnostics = bottomTab === 'live' ? liveDiagnostics : diagnostics;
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

  return <div className="app-shell" style={{ '--explorer-width': `${panels.explorerWidth}px`, '--study-width': `${panels.studyWidth}px` } as CSSProperties}>
    <header className="app-header">
      <div className="header-brand" title="CodeMentor Studio">
        <span className="brand-mark" aria-hidden="true"><Code2 size={16} strokeWidth={2.25} /></span>
        <span className="brand">CodeMentor Studio</span>
      </div>
      <nav className="header-menu" aria-label="应用菜单">
        {['文件', '编辑', '视图', '运行', '学习'].map(label =>
          <button key={label} type="button" aria-haspopup="menu" aria-expanded={openMenuLabel === label}
            onMouseDown={event => { if (event.button === 0) event.preventDefault(); }}
            onClick={event => void openAppMenu(label, event.currentTarget)}>{label}</button>
        )}
      </nav>
      <div className="header-group file-tools">
        <button className="tool" aria-label="打开工程" title="打开工程 (Ctrl+O)" onClick={() => void attempt(() => openWorkspace())} disabled={busy}><FolderOpen size={16} /><span>打开工程</span></button>
        <button className="tool" aria-label="保存" title="保存 (Ctrl+S)" disabled={!active || saving} onClick={() => void attempt(() => savePaths([activePath]))}><Save size={16} /><span>保存</span></button>
      </div>
      <div className="header-context">
        {workspace && <span className="header-project" title={workspace.root}>{workspace.name}</span>}
      </div>
      <div className="header-group run-tools">
        <select aria-label="编译范围" value={mode} onChange={e => setMode(e.target.value as 'file' | 'project')} disabled={busy}><option value="file">当前文件</option><option value="project">整个工程</option></select>
        <button className="tool build-tool" aria-label="编译" title="编译 (F7)" disabled={!active || busy} onClick={() => void attempt(() => run('build'))}><Code2 size={16} /><span>编译</span></button>
        <button className="icon-button run-tool" aria-label="普通运行" title="普通运行 (Ctrl+F5)" disabled={!active || busy} onClick={() => void attempt(() => run('run'))}><Play size={16} /></button>
        <button className="run-button" aria-label="调试运行 F5" title="用 GDB 运行并捕获崩溃 (F5)，Shift+F5 定位崩溃行" disabled={!active || busy} onClick={() => void attempt(() => run('debug'))}><Bug size={15} /><span>崩溃调试</span><kbd>F5</kbd></button>
        {busy && <button className="icon-button stop-button" aria-label="停止运行" title="停止运行 (Ctrl+Shift+F5)" onClick={() => void attempt(async () => unwrap(await api.stop()))}><Square size={13} fill="currentColor" /></button>}
      </div>
      <div className="header-group panel-tools">
        <button className={showTutor ? 'tutor-toggle on' : 'tutor-toggle'} aria-expanded={showTutor} aria-label="教学 AI" title="教学 AI" onClick={toggleTutor}><Bot size={16} /><span>教学 AI</span></button>
        <button className="icon-button" aria-label="打开设置" title="设置 (Ctrl+,)" onClick={() => commandRef.current('settings')}><Settings2 size={17} /></button>
      </div>
    </header>
    <div ref={layout} className={`workspace-layout${panelPreview ? ' resizing-panels' : ''}`}>
      <nav className="activity-rail" aria-label="工作区导航">
        <button className={sidebar === 'files' ? 'active' : ''} aria-label="工程文件" title="工程文件" onClick={() => setSidebar('files')}><Files size={21} /></button>
        <button className={sidebar === 'oj' ? 'active' : ''} aria-label="校内 OJ" title="校内 OJ" onClick={() => { setSidebar('oj'); setStudyTab('oj'); }}><Trophy size={21} /></button>
        <button className={sidebar === 'history' ? 'active' : ''} aria-label="版本历史" title="版本历史" onClick={() => setSidebar('history')}><History size={21} /></button>
        <button className={sidebar === 'events' ? 'active' : ''} aria-label="学习记录" title="学习记录" onClick={() => setSidebar('events')}><ListChecks size={21} /></button>
      </nav>
      <aside className="explorer" id="workbench-explorer">
        {sidebar === 'oj' ? <div className="oj-navigator" ref={setOjNavigator} /> :
          <div className="panel-heading"><span>{sidebar === 'files' ? '资源管理器' : sidebar === 'history' ? '版本历史' : '学习记录'}</span><button className="icon-button" aria-label="刷新面板" onClick={() => void attempt(async () => { if (sidebar === 'files' && workspace) await refreshTree(); if (sidebar === 'history' && activePath) setHistory(unwrap(await api.history(activePath))); if (sidebar === 'events') refreshEvents(n => n + 1); })}><RefreshCw size={13} /></button></div>}
        {sidebar === 'files' && <>
          {workspace ? <>
            <div className="project-caption" onContextMenu={event => showFileMenu(event)}><ChevronDown size={13} /><span title={workspace.root}>{workspace.name}</span><span className="spacer" /><button aria-label="新建文件" title="新建文件" disabled={busy} onClick={() => newModal('new')}><FilePlus2 size={14} /></button><button aria-label="新建文件夹" title="新建文件夹" disabled={busy} onClick={() => newModal('folder')}><FolderPlus size={14} /></button></div>
            <div className="tree-filter"><Search size={13} /><input aria-label="筛选工程文件" placeholder="筛选文件…" value={filter} onChange={e => { setFilter(e.target.value); setSelected([]); }} /></div>
            <FileTree key={workspace.root} entries={treeEntries} active={activePath} selected={selected} filtered={!!filter}
              onSelect={setSelected} onMenu={showFileMenu} onOpen={p => void attempt(() => openFile(p))}
              onCopy={copySelection} onPaste={entry => void attempt(() => pasteEntry(entry))} onDelete={() => void attempt(trashSelection)} />
          </> : settings.recentWorkspaces.length > 0 && <div className="explorer-recent" role="group" aria-label="最近工程">
            {settings.recentWorkspaces.map(p => <button className="recent-project" key={p} title={p} onClick={() => void attempt(() => openWorkspace(p))}><Folder size={14} />{p.split(/[\\/]/).at(-1)}</button>)}
          </div>}
        </>}
        {sidebar === 'history' && <div className="sidebar-scroll"><p className="empty-note">{activePath || '先打开一个文件'}<br />每个文件保留最近 30 个保存版本。</p>{history.length ? history.map((s,i) => <button key={s.id} className={`history-item ${snapshot?.id === s.id ? 'selected' : ''}`} onClick={() => setSnapshot(s)}><History size={14} /><span>{new Date(s.time).toLocaleString('zh-CN')}<small>{s.hash.slice(0,8)} {i === 0 ? '· 最近保存' : ''}</small></span></button>) : <div className="empty-note">保存代码修改后，可在此对比历史版本。</div>}</div>}
        {sidebar === 'events' && <LearningPanel api={api} syncing={settings.classroomSync !== false} condition={studyCondition}
          notify={notify} revision={eventRevision} accountRevision={ojAccountRevision} />}
      </aside>
      {divider('explorerWidth', '调整左侧栏宽度', 'workbench-explorer')}
      <main className="main-workbench">
        <div className="editor-pane">
          {tabs.length > 0 && <div className="tab-bar" role="tablist" aria-label="已打开文件">{tabs.map(tab => <div className={`file-tab ${activePath === tab.path ? 'active' : ''}`} key={tab.path}><button role="tab" aria-selected={activePath === tab.path} onClick={() => { setActivePath(tab.path); setSelected([tab.path]); }} title={tab.path}><FileCode2 size={14} /><span>{tab.path.split('/').at(-1)}</span>{tab.content !== tab.saved && <span className="dirty-dot" title="未保存" />}</button><button className="close-tab" aria-label={`关闭 ${tab.path}`} onClick={() => closeTab(tab.path)}><X size={13} /></button></div>)}</div>}
          {active ? <>
            <div className="breadcrumbs"><Folder size={12} /><span>{workspace?.name}</span><ChevronRight size={12} /><span>{active.path}</span><span className="spacer" /><button title="从磁盘重新载入" aria-label="重新载入当前文件" onClick={() => void attempt(reload)}><RefreshCw size={12} /></button><button title="另存为" aria-label="另存为" onClick={() => newModal('save-as')}><Copy size={12} /></button></div>
            {active.blocked && <div className="conflict-banner"><CircleAlert size={14} />保存被阻止：磁盘内容已改变。请另存修改，关闭此标签后重新打开。<button onClick={() => newModal('save-as')}>另存为</button></div>}
            {snapshot && <div className="diff-banner"><History size={14} /><span>左：{new Date(snapshot.time).toLocaleString('zh-CN')}　右：当前代码</span><span className="spacer" /><button onClick={() => setModal({ type: 'restore', content: snapshot.content })}>还原到编辑器</button><button aria-label="关闭版本对比" onClick={() => setSnapshot(null)}><X size={14} /></button></div>}
            {activePreview && <div className="diff-banner tutor-preview"><Diff size={15} /><span>左侧为当前代码，右侧为修改建议</span><span className="spacer" /><button onClick={() => void attempt(applyEdit)}>应用到编辑器</button><button onClick={() => setPreview(null)}>取消预览</button></div>}
            <Editor id={workspace!.root + '/' + active.path} path={active.path} value={active.content} settings={settings} diagnostics={evidenceStale ? [] : diagnostics} liveDiagnostics={liveDiagnostics} original={snapshot?.content} proposal={proposedCode ?? undefined} onChange={changeContent} onPosition={(line,column) => setPosition([line,column])} handle={editor}
              onPatchUndo={id=>{ api.patch(id,true); setRetry(prev=>prev?.queryId===id ? undefined : prev); }}
              onEdit={(inserted, deleted) => api.recordEdit(workspace!.root, active.path, inserted, deleted)}
              onAttachSelection={code => { setCodeDraft({ root: workspace!.root, code }); setTutorOpen(true); setStudyTab('ai'); }} />
          </> : <div className="welcome">
            <div className="welcome-action">
              <div className="welcome-icon" aria-hidden="true"><Code2 size={38} strokeWidth={1.4} /></div>
              {workspace
                ? <button className="primary" onClick={() => newModal('new')}><Plus size={17} />新建文件</button>
                : <button className="primary" title="Ctrl+O" onClick={() => void attempt(() => openWorkspace())}><FolderOpen size={17} />打开本地工程</button>}
              <kbd>{workspace ? 'Ctrl+N' : 'Ctrl+O'}</kbd>
            </div>
          </div>}
        </div>
        {workspace && bottomOpen && <PanelDivider label="调整底部面板高度" controls="compiler-panel" horizontal
          width={compilerHeight} min={compilerMinHeight} max={compilerMaxHeight} direction={-1}
          onPreview={setCompilerPreviewHeight} onCommit={height => void attempt(() => updateSettings({ compilerHeight: height }))} />}
        {workspace && <section id="compiler-panel" className={`compiler-panel ${bottomOpen ? '' : 'collapsed'}`} aria-label="编译信息"
          style={bottomOpen ? { height: compilerHeight } : undefined}>
          <div className="bottom-heading">
            <button className={bottomOpen && bottomTab==='diagnostics'?'active':''} onClick={() => showCompilerTab('diagnostics')}>编译结果{diagnostics.length > 0 && <span className={`count ${diagnostics.some(d=>d.severity==='error')?'error':''}`}>{diagnostics.length}</span>}</button>
            <button className={bottomOpen && bottomTab === 'live' ? 'active' : ''} onClick={() => showCompilerTab('live')}>实时问题{liveDiagnostics.length > 0 && <span className={`count ${liveDiagnostics.some(issue => issue.severity === 'error') ? 'error' : ''}`}>{liveDiagnostics.length}</span>}</button>
            {runtimeFailure && <button className={bottomOpen && bottomTab === 'runtime' ? 'active' : ''} onClick={() => showCompilerTab('runtime')}>运行异常</button>}
            <button className={bottomOpen && bottomTab==='log'?'active':''} onClick={() => showCompilerTab('log')}>编译日志</button>
            <button className={bottomOpen && bottomTab==='input'?'active':''} onClick={() => showCompilerTab('input')}>样例测试</button>
            <span className="spacer"/>
            {bottomOpen && bottomTab === 'log' && <button className="icon-button" aria-label="清空编译日志" title="清空编译日志" disabled={!output} onClick={()=>setOutput('')}><Trash2 size={13}/></button>}
            <button className="icon-button" aria-expanded={bottomOpen} aria-label={bottomOpen ? '折叠编译面板' : '展开编译面板'} title={bottomOpen ? '折叠编译面板' : '展开编译面板'} onClick={() => setBottomOpen(open => !open)}>{bottomOpen ? <PanelBottomClose size={15} /> : <PanelBottomOpen size={15} />}</button>
          </div>
          {bottomOpen && (bottomTab === 'diagnostics' || bottomTab === 'live') && <>
            <div className="compile-summary" data-testid={bottomTab === 'live' ? 'live-summary' : 'compile-summary'}>
              <span className={listedDiagnostics.some(d=>d.severity==='error')?'text-error':''}>{listedDiagnostics.filter(d=>d.severity==='error').length} 个错误</span>
              <span className={listedDiagnostics.some(d=>d.severity==='warning')?'text-warning':''}>{listedDiagnostics.filter(d=>d.severity==='warning').length} 个警告</span>
              <span className="spacer"/>
              {bottomTab === 'live' && !settings.completionEnabled && <span>实时诊断已关闭</span>}
              {bottomTab === 'diagnostics' && externalRun && consoleTitle && <span>
                {busy ? '请在独立控制台中输入' : runAction.current !== 'debug' ? '独立控制台保留输出，按任意键关闭' : ''}
              </span>}
            </div>
            <div className="diagnostic-list">
              <table className="diagnostic-table"><colgroup><col style={{width:'22%'}}/><col style={{width:46}}/><col style={{width:46}}/><col style={{width:66}}/><col/></colgroup>
                <thead><tr><th>文件</th><th>行</th><th>列</th><th>类型</th><th>信息</th></tr></thead>
                <tbody>{listedDiagnostics.map((d,i)=><tr key={i} className={`diagnostic ${d.severity}`} tabIndex={0} onClick={()=>void attempt(()=>jump(d))} onKeyDown={e=>{if(e.key==='Enter')void attempt(()=>jump(d));}}>
                  <td title={d.file}>{d.file||'编译器 / 链接器'}</td><td>{d.line||'—'}</td><td>{d.column||'—'}</td>
                  <td><span className={`severity-badge ${d.severity}`}>{d.severity==='error'?'错误':d.severity==='warning'?'警告':'提示'}</span></td><td>{d.message}</td>
                </tr>)}</tbody>
              </table>
              {bottomTab === 'diagnostics' && !diagnostics.length && !busy && result?.verdict === 'compile-error' && <div className="empty-diagnostics">请查看编译日志。</div>}
            </div>
          </>}
          {bottomOpen && bottomTab === 'runtime' && runtimeFailure && <section className="runtime-report" aria-label="运行异常详情">
            <div className="runtime-summary">
              <CircleAlert size={15} /><strong>{runtimeFailure.message}</strong>
              {runtimeFailure.stack.some(frame => frame.file && frame.line) && <button className="secondary" title="Shift+F5" onClick={() => void attempt(locateCrash)}>定位崩溃</button>}
            </div>
            {evidenceStale && <div className="empty-diagnostics">代码已修改，请重新调试。</div>}
            {runtimeFailure.stack.length > 0 && <ol className="runtime-stack" aria-label="调用栈">
              {runtimeFailure.stack.map((frame, index) => <li key={index}>
                {frame.file && frame.line ? <button disabled={evidenceStale} onClick={() => void attempt(() => locateCrash(index))}><code>{frame.functionName}</code><span>{frame.file}:{frame.line}</span></button>
                  : <span><code>{frame.functionName}</code></span>}
              </li>)}
            </ol>}
          </section>}
          {bottomOpen&&bottomTab==='log'&&<pre className="compile-log" data-testid="compile-log">{output}</pre>}
          {bottomOpen&&bottomTab==='input'&&<div className="sample-panel">
            <div className="case-bar">
              <div className="case-tabs">
                {cases.items.map(item=>{
                  const row=cases.results[item.caseId];
                  const state=row?.stale?'previous':row?.event.verdict;
                  return <button key={item.caseId} aria-pressed={caseId===item.caseId} data-state={state} disabled={busy}
                    title={state==='previous'?'需要重跑':state?verdictText[state]:'未运行'}
                    onClick={()=>cases.select(item.caseId)}>{item.name}</button>;
                })}
                <button disabled={busy||!cases.scope} onClick={()=>cases.insert()}>+ 新增</button>
                {cases.items.length>1&&<button disabled={busy} onClick={cases.remove}>删除当前</button>}
              </div>
              {cases.summary && <small role="status">{cases.summary}</small>}
              {cases.items.length>1 && <button className="secondary" disabled={busy||!cases.scope}
                onClick={()=>void attempt(()=>run(cases.items.some(c=>c.compareExpected)?'test':'run','sample',cases.items))}>运行全部</button>}
            </div>
            {sample && <p className="sample-description">{sample.statement}</p>}
            <label>样例输入<textarea aria-label="标准输入" value={input} onChange={e => cases.update({input:e.target.value})} disabled={busy||!cases.scope} maxLength={65536} /></label>
            <label>预期输出<textarea aria-label="预期输出" value={expected} onChange={e => cases.update({expected:e.target.value})} disabled={busy||!cases.scope} maxLength={65536} placeholder={cases.current.origin.kind==='ai'?'先预测这组输入的输出':''} /></label>
            <div className="sample-output-group">
              <span title={sampleResult?.verdict ? `${verdictText[sampleResult.verdict]} · 退出码 ${sampleResult.exitCode ?? '—'}` : undefined}>程序输出
                {sampleResult?.verdict && <strong className="sample-verdict" data-verdict={currentSample ? sampleResult.verdict : 'previous'}>
                  {currentSample ? verdictText[sampleResult.verdict] : '上次结果 · 请重新运行'}
                </strong>}
              </span>
              <SampleOutput output={sampleStdout} expected={sampleResult?.verdict === 'wrong-answer' ? outcome.expected : undefined} />
              {sampleStderr && <pre className="sample-stderr" aria-label="标准错误">{sampleStderr}</pre>}
            </div>
            <div className="sample-actions">
              {retry && cases.items.includes(retry.item) && <div className="sample-retry">
                <span role="status">已应用修改。你预计哪一行输出会变化？</span>
                <button className="secondary" disabled={busy} title={retry.item.name} onClick={()=>{
                    cases.select(retry.item.caseId);
                    void attempt(()=>run(retry.item.compareExpected?'test':'run','sample',[retry.item]));
                  }}>复测原样例</button>
              </div>}
              {evidenceId && <button className="secondary sample-discuss" title="在教学 AI 中预填问题，确认发送后才会附上这组样例"
                onClick={() => { setSampleDraft({ id: evidenceId }); setTutorOpen(true); setStudyTab('ai'); }}>与 AI 讨论样例</button>}
              {currentSample && sampleResult.sampleTooLarge && <span>样例过长，请缩小后再与 AI 讨论</span>}
              <button className="primary" aria-label="样例编译运行" disabled={!active||busy} onClick={()=>void attempt(()=>run(compareExpected?'test':'run','sample'))}><Play size={13} fill="currentColor"/>编译运行</button>
              <label className="sample-compare"><input type="checkbox" aria-label="比较预期输出" checked={compareExpected} onChange={e=>cases.update({compareExpected:e.target.checked})} disabled={busy||!cases.scope}/>比较预期输出</label>
              <button disabled={busy} onClick={cases.clear}>清空输出</button>
              {sample&&<button disabled={busy} onClick={()=>{cases.update({input:sample.input,expected:sample.output});}}>恢复练习样例</button>}
            </div>
          </div>}
        </section>}
      </main>
      {showStudy && divider('studyWidth', '调整右侧栏宽度', 'workbench-study')}
      <div className="study-dock" id="workbench-study" hidden={!showStudy}>
        {ojView && tutorOpen && <nav className="study-switcher" aria-label="右侧面板">
          <button type="button" aria-pressed={!showTutor} onClick={() => setStudyTab('oj')}>{ojView === 'problem' ? '题面' : '提交记录'}</button>
          <button type="button" aria-pressed={showTutor} onClick={() => setStudyTab('ai')}>教学 AI</button>
        </nav>}
        {api?.oj && <OjPanel api={api.oj} navigator={ojNavigator} visible={sidebar === 'oj'} panelVisible={!showTutor}
          view={ojView} onView={next => { setOjView(next); if (next) setStudyTab('oj'); }} source={active} running={busy}
          historyRequest={ojHistoryRequest} onOpenSource={openOjSource} onSample={loadOjSample} onVerdict={setOjVerdictRow}
          onAsk={draft => { setOjDraft(draft); setTutorOpen(true); setStudyTab('ai'); }}
          />}
        <TutorPanel key={JSON.stringify([workspace?.root,chatRevision])} api={api} open={showTutor} theme={settings.theme} file={sourceFile} ojDraft={ojDraft} ojAccountRevision={ojAccountRevision}
          attachment={codeDraft && codeDraft.root === workspace?.root ? codeDraft.code : undefined}
          exampleId={sample?.id} hasCurrentRun={!busy && !evidenceStale && (result !== null || runtimeFailure !== null)}
          runEvidenceId={evidenceId} sampleDraft={sampleDraft} sampleMismatch={sampleMismatch}
          adaptive={settings.adaptiveTutor !== false}
          onLearning={() => { if (settings.adaptiveTutor !== false) setSidebar('events'); else commandRef.current('settings'); }}
          canExplain={!busy && !evidenceStale && (diagnostics.length > 0 || runtimeFailure !== null || sampleMismatch)}
          diagnosticLabel={sampleMismatch ? '解释样例不符' : runtimeFailure?.kind === 'signal' ? '解释崩溃' : runtimeFailure ? '解释运行异常' : '解释报错'}
          getSource={() => sourceFile ? editor.current?.text() ?? active?.content : undefined}
          onAddInput={value=>{ if(busy) return notify('请等待当前运行结束。',true); cases.insert(value,undefined,{kind:'ai'}); showCompilerTab('input'); }}
          onClose={() => setTutorOpen(false)} onPreview={showEdit} />
      </div>
    </div>
    {fileMenu && <ExplorerMenu x={fileMenu.x} y={fileMenu.y} trigger={fileMenu.trigger} onDismiss={() => setFileMenu(null)} items={[
      ...(menuEntry ? [{ label: '复制', icon: <Copy size={15} />, disabled: busy, run: copySelection }] : []),
      { label: '粘贴', icon: <ClipboardPaste size={15} />, disabled: busy || !copiedPaths.length, run: () => void attempt(() => pasteEntry(menuEntry)) },
      ...(menuEntry ? [
        { label: '重命名', icon: <Pencil size={15} />, disabled: busy || selected.length !== 1, run: () => newModal('rename', menuEntry.path) },
        { label: '删除', icon: <Trash2 size={15} />, disabled: busy, danger: true, run: () => void attempt(trashSelection) },
      ] : []),
    ]} />}
    <footer className="status-bar">
      <div className="run-status" aria-live="polite">
        {workspace ? <button type="button" className="execution-state" aria-label={runStatusDetails} title={runStatusDetails} onClick={showRunDetails}>
          <span className={`status-dot ${runStatusColor}`} aria-hidden="true" />
          <span>{runStatus}</span>
          {runMetrics && <span className="run-metrics">· {runMetrics}</span>}
          {staleRun && <span className="run-stale">· 待重跑</span>}
        </button> : <span className="workbench-state"><span className="status-dot" aria-hidden="true" />就绪</span>}
      </div>
      <span className="compiler-state">{usesCpp
        ? compilers?.cpp ? `G++ (${settings.standard.toUpperCase()})` : '配置 G++'
        : compilers?.c ? `GCC (${(settings.cStandard ?? 'c11').toUpperCase()})` : '配置 GCC'}</span>
      {ojVerdictRow && <button type="button" className="oj-status" title={`OJ #${ojVerdictRow.id} · 点击查看提交记录`}
        onClick={() => { setSidebar('oj'); setOjHistoryRequest(value => value + 1); }}>
        <span aria-hidden="true" className={`status-dot ${ojVerdictRow.pending ? 'working' : ojVerdictRow.accepted ? '' : 'error'}`} />OJ {ojVerdict(ojVerdictRow)}
      </button>}
      {(saving || dirtyCount > 0) && <span className="save-status">{saving ? '正在保存…' : `${dirtyCount} 个文件未保存`}</span>}
      <span className="spacer" />
      {active && <><span>行 {position[0]}，列 {position[1]}</span><span className="status-encoding">UTF-8</span><span>{active.path.endsWith('.c') ? 'C' : /\.(cpp|cc|cxx|h|hpp)$/.test(active.path) ? 'C++' : '文本'}</span></>}
      <div className="font-controls"><button aria-label="减小编辑器字号" title="减小编辑器字号" disabled={settings.fontSize<=11} onClick={()=>commandRef.current('font-out')}>A−</button><span>{settings.fontSize}</span><button aria-label="增大编辑器字号" title="增大编辑器字号" disabled={settings.fontSize>=32} onClick={()=>commandRef.current('font-in')}>A+</button></div>
      <div className="zoom-controls"><button aria-label="缩小界面" title="缩小界面 (Ctrl+-)" disabled={settings.uiZoom<=75} onClick={()=>commandRef.current('zoom-out')}>−</button><button aria-label="重置界面缩放" title="重置界面缩放 (Ctrl+0)" onClick={()=>commandRef.current('zoom-reset')}>{settings.uiZoom}%</button><button aria-label="放大界面" title="放大界面 (Ctrl++)" disabled={settings.uiZoom>=150} onClick={()=>commandRef.current('zoom-in')}>+</button></div>
    </footer>
    {toast && <div role="alert" className={`toast ${toast.error ? 'error-toast' : ''}`}>{toast.error ? <CircleAlert size={17} /> : <Check size={17} />}<span>{toast.message}</span><button aria-label="关闭通知" onClick={() => setToast(null)}><X size={16} /></button></div>}
    {modal && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setModal(null); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div className="modal-heading"><h2 id="modal-title">{modal.type === 'new' ? '新建文件' : modal.type === 'folder' ? '新建文件夹' : modal.type === 'rename' ? '重命名' : modal.type === 'save-as' ? '另存为工程文件' : modal.type === 'restore' ? '还原历史版本' : '保存修改？'}</h2><button aria-label="关闭对话框" onClick={() => setModal(null)}><X size={18} /></button></div>
      {modal.type === 'close' ? <><p>“{modal.path}”包含未保存的修改。</p><div className="modal-actions"><button className="secondary" onClick={() => setModal(null)}>取消</button><button className="secondary danger" onClick={() => discardTab(modal.path)}>放弃修改</button><button className="primary" onClick={() => void attempt(async () => { await savePaths([modal.path]); discardTab(modal.path); })}>保存并关闭</button></div></> : modal.type === 'restore' ? <><p>将历史内容放回当前编辑器。自动保存开启时会写入磁盘，并保留修改前的历史。</p><div className="modal-actions"><button className="secondary" onClick={() => setModal(null)}>取消</button><button className="primary" onClick={() => { changeContent(modal.content); setSnapshot(null); setModal(null); }}>确认还原</button></div></> : <form onSubmit={e => { e.preventDefault(); void submitModal(); }}><label>相对于工程根目录的路径<input autoFocus aria-label="文件路径" value={modal.value} onChange={e => { setModal({ ...modal, value: e.target.value }); setModalError(''); }} onFocus={e => e.target.select()} /></label><p className="muted small">父目录需已存在，例如 src/main.cpp。已有文件不会被覆盖。</p>{modalError && <p role="alert" className="form-error">{modalError}</p>}<div className="modal-actions"><button type="button" className="secondary" onClick={() => setModal(null)}>取消</button><button className="primary" type="submit">确定</button></div></form>}
    </div></div>}
    {settingsOpen && <div className="modal-backdrop"><div className="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title"><div className="modal-heading"><h2 id="settings-title"><Settings2 size={19} />工作台设置</h2><button aria-label="关闭设置" onClick={() => setSettingsOpen(false)}><X size={18} /></button></div>
      <div className="settings-section">{(['cpp','c'] as const).map(kind => <div className="compiler-setting" key={kind}><label>{kind === 'cpp' ? 'C++ · g++.exe' : 'C · gcc.exe'}<span title={compilers?.[kind]?.version}>{compilers?.[kind]?.path ?? '未检测到编译器'}</span></label><button className="secondary" onClick={() => void attempt(async () => { unwrap(await api.browseCompiler(kind)); setSettings(unwrap(await api.settings())); await detect(); })}>选择…</button></div>)}
        <div className="compiler-setting"><label>GDB · gdb.exe<span title={debuggerInfo?.version}>{debuggerInfo?.path ?? '未检测到 GDB'}</span></label><button className="secondary" aria-label="选择 GDB" onClick={() => void attempt(async () => {
          if (unwrap(await api.browseDebugger())) {
            setSettings(unwrap(await api.settings()));
            await detect();
          }
        })}>选择…</button>{settings.gdbPath && <button className="secondary" onClick={() => void attempt(async () => { await updateSettings({ gdbPath: '' }); await detect(); })}>自动检测</button>}</div>
        <button className="text-button" onClick={() => void attempt(detect)}>{compilerChecking ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />}重新检测</button>
      </div>
      <div className="settings-grid">
        <label>C 标准<select value={settings.cStandard ?? 'c11'} onChange={e => void attempt(() => updateSettings({ cStandard: e.target.value as Settings['cStandard'] }))}><option value="c11">C11（课程默认）</option><option value="c17">C17</option></select></label>
        <label>C++ 标准<select value={settings.standard} onChange={e => void attempt(() => updateSettings({ standard: e.target.value as Settings['standard'] }))}><option value="c++17">C++17</option><option value="c++20">C++20</option><option value="c++23">C++23（需编译器支持）</option></select></label>
        <label>样例测试时限<select value={settings.timeoutMs} onChange={e => void attempt(() => updateSettings({ timeoutMs: Number(e.target.value) }))}>{[1000,5000,10000,30000,60000].map(v => <option key={v} value={v}>{v / 1000} 秒</option>)}</select></label>
        <label>编辑器字号<select value={settings.fontSize} onChange={e => void attempt(() => updateSettings({ fontSize: Number(e.target.value) }))}>{Array.from({length:22},(_,i)=>i+11).map(v => <option key={v}>{v}</option>)}</select></label>
      </div>
      <div className="settings-grid display-settings">
        <label className="settings-zoom">界面缩放 · {settings.uiZoom}%<input aria-label="界面缩放" type="range" min="75" max="150" step="5" value={settings.uiZoom} onChange={e=>void attempt(()=>updateSettings({uiZoom:Number(e.target.value)}))}/></label>
        <label>界面主题<select value={settings.theme} onChange={e => void attempt(() => updateSettings({ theme: e.target.value as Settings['theme'] }))}><option value="dark">深色</option><option value="light">浅色</option></select></label>
        <label>界面字号<select aria-label="界面字号" value={settings.uiFontSize} onChange={e=>void attempt(()=>updateSettings({uiFontSize:Number(e.target.value)}))}>{[11,12,13,14,15,16,17,18].map(v=><option key={v}>{v}</option>)}</select></label>
      </div>
      <section className="completion-settings"><div className="completion-heading"><strong>代码补全模块</strong><span className={`plugin-state ${completionInfo.state}`} data-testid="completion-status">{completionInfo.state==='ready'?'就绪':completionInfo.state==='disabled'?'已关闭':completionInfo.state==='missing'?'缺少程序':completionInfo.state==='error'?'异常':'按需启动'}</span></div><label className="checkbox-setting"><input type="checkbox" aria-label="启用代码补全" checked={settings.completionEnabled} onChange={e=>void attempt(()=>updateSettings({completionEnabled:e.target.checked}))}/><span title="Ctrl+Space">启用 clangd 补全</span></label>{(completionInfo.state === 'error' || completionInfo.state === 'missing') && <p>{completionInfo.message}</p>}<code title={completionInfo.path}>{completionInfo.path}</code><div className="completion-actions"><button className="secondary" onClick={()=>void attempt(async()=>{unwrap(await api.browseClangd());setSettings(unwrap(await api.settings()));await refreshCompletion();})}>选择 clangd…</button><button onClick={()=>void attempt(async()=>{await updateSettings({clangdPath:''});await refreshCompletion();})}>使用内置版本</button></div></section>
      <section className="learning-settings">
        <div className="completion-heading"><strong>教学辅导与课堂同步</strong></div>
        <label className="checkbox-setting"><input type="checkbox" checked={settings.adaptiveTutor !== false}
          onChange={e => void attempt(() => updateSettings({ adaptiveTutor: e.target.checked }))} /><span>启用行为辅导</span></label>
        <p className="setting-note">画像持续保存在本机，未登录时共用访客空间。开启辅导后会向所选模型发送行为与画像摘要，AI 可在沙盒验证所附的 C 代码。</p>
        <label className="checkbox-setting"><input type="checkbox" disabled={!!studyCondition} checked={settings.classroomSync !== false && !studyCondition}
          onChange={e => void attempt(() => updateSettings({ classroomSync: e.target.checked }))} /><span>参与课堂行为同步</span></label>
        <p className="setting-note">{studyCondition ? '本地实验组 ' + studyCondition + ' · 课堂上传已暂停' : settings.classroomSync !== false ? '登录后按 OJ 账号同步行为统计，含普通工程，不含画像、源码、样例和对话。' :
          '已暂停收集新上传记录及重试。恢复时会继续发送原队列。'}</p>
      </section>
      <label className="checkbox-setting"><input type="checkbox" aria-label="自动保存" checked={settings.autoSave} onChange={e => void attempt(() => updateSettings({ autoSave: e.target.checked }))} /><span>自动保存</span></label>
      <div className="modal-actions"><button className="primary" onClick={() => setSettingsOpen(false)}>完成</button></div>
    </div></div>}
  </div>;
}
