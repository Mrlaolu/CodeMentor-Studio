import { useEffect, useRef, useState } from 'react';
import { ArrowRight, BookOpen, Check, ChevronDown, ChevronRight, CircleAlert, Code2, Copy, FileCode2, FilePlus2, Files, Folder, FolderOpen, FolderPlus, History, ListChecks, LoaderCircle, PanelRightClose, PanelRightOpen, Play, Plus, RefreshCw, Save, Search, Settings2, ShieldCheck, Square, TerminalSquare, Trash2, X } from 'lucide-react';
import Editor, { disposeModels, type EditorHandle } from './Editor';
import TutorPanel, { type ProposedEdit } from './TutorPanel';
import { normalizeLines, uniqueEdit } from '../shared/tutor';
import { Bot, Diff } from 'lucide-react';
import { examples } from '../shared/examples';
import type { CompilerInfo, CompletionStatus, DesktopAPI, Diagnostic, FileData, FileEntry, LearningEvent, Result, RunEvent, Settings, Snapshot, WorkspaceInfo } from '../shared/types';

const api: DesktopAPI = window.desktop;
const unwrap = <T,>(r: Result<T>): T => { if (!r.ok) throw new Error(r.error); return r.value; };
const initialSettings: Settings = { autoSave: true, compilerCpp: '', compilerC: '', fontSize: 14,uiZoom:100,uiFontSize:13,completionEnabled:true,clangdPath:'', theme: 'dark', timeoutMs: 10000, standard: 'c++17', recentWorkspaces: [] };
type Tab = FileData & { saved: string; blocked?: boolean };
type Modal = { type: 'new' | 'folder' | 'rename' | 'save-as'; value: string; path?: string } | { type: 'close'; path: string } | { type: 'restore'; content: string } | null;
const verdictText: Record<NonNullable<RunEvent['verdict']>, string> = { built: '编译成功', passed: '样例通过', 'wrong-answer': '输出不符', finished: '运行完成', 'compile-error': '编译失败', 'runtime-error': '运行异常', timeout: '已超时停止', stopped: '已停止', 'output-limit': '输出超过上限' };
const flatten = (entries: FileEntry[]): FileEntry[] => entries.flatMap(e => e.directory ? [e, ...flatten(e.children ?? [])] : [e]);

function FileTree({ entries, active, selected, onOpen, onSelect, depth = 0 }: { entries: FileEntry[]; active: string; selected: string; onOpen: (path: string) => void; onSelect: (path: string) => void; depth?: number }) {
  const [collapsed, setCollapsed] = useState<string[]>([]);
  return <>{entries.map(entry => <div key={entry.path}>
    <button className={`tree-row ${selected === entry.path ? 'selected' : ''} ${active === entry.path ? 'active' : ''}`} style={{ paddingLeft: 12 + depth * 15 }} title={entry.path} onClick={() => { onSelect(entry.path); if (entry.directory) setCollapsed(old => old.includes(entry.path) ? old.filter(p => p !== entry.path) : [...old, entry.path]); else onOpen(entry.path); }}>
      {entry.directory ? <>{collapsed.includes(entry.path) ? <ChevronRight size={12} /> : <ChevronDown size={12} />}<Folder size={15} className="folder-icon" /></> : <><span className="tree-spacer" /><FileCode2 size={15} className={/\.h(pp)?$/.test(entry.name) ? 'header-icon' : 'code-icon'} /></>}
      <span>{entry.name}</span>
    </button>
    {entry.directory && !collapsed.includes(entry.path) && <FileTree entries={entry.children ?? []} active={active} selected={selected} onOpen={onOpen} onSelect={onSelect} depth={depth + 1} />}
  </div>)}</>;
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(initialSettings);
  const [version, setVersion] = useState('');
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [tabs, setTabsState] = useState<Tab[]>([]);
  const tabsRef = useRef(tabs);
  const setTabs = (change: Tab[] | ((previous: Tab[]) => Tab[])) => setTabsState(previous => { const next = typeof change === 'function' ? change(previous) : change; tabsRef.current = next; return next; });
  const [activePath, setActivePath] = useState('');
  const [selected, setSelected] = useState('');
  const [sidebar, setSidebar] = useState<'files' | 'history' | 'events'>('files');
  const [rightOpen, setRightOpen] = useState(true);
  const [tutorOpen, setTutorOpen] = useState(false);
  const [preview, setPreview] = useState<ProposedEdit | null>(null);
  const [bottomTab, setBottomTab] = useState<'log' | 'input' | 'diagnostics'>('diagnostics');
  const [mode, setMode] = useState<'file' | 'project'>('file');
  const [input, setInput] = useState('');
  const [expected, setExpected] = useState('');
  const [sampleStdout,setSampleStdout]=useState('');
  const [sampleStderr,setSampleStderr]=useState('');
  const [sampleResult,setSampleResult]=useState<RunEvent|null>(null);
  const [compareExpected,setCompareExpected]=useState(false);
  const runTarget=useRef<'sample'|'toolbar'>('toolbar');
  const executionPhase=useRef('');
  const [sampleId, setSampleId] = useState('');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState('');
  const [externalRun, setExternalRun] = useState(false);
  const [consoleTitle, setConsoleTitle] = useState('');
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [result, setResult] = useState<RunEvent | null>(null);
  const [evidenceStale, setEvidenceStale] = useState(false);
  const [position, setPosition] = useState([1, 1]);
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [modalError, setModalError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [compilers, setCompilers] = useState<CompilerInfo | null>(null);
  const [compilerChecking, setCompilerChecking] = useState(false);
  const [completionInfo,setCompletionInfo]=useState<CompletionStatus>({state:'starting',path:'',message:'正在检查 clangd'});
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [events, setEvents] = useState<LearningEvent[]>([]);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('');
  const editor = useRef<EditorHandle | null>(null);
  const saveQueue = useRef(Promise.resolve());
  const workspaceRef = useRef(workspace); workspaceRef.current = workspace;
  const active = tabs.find(t => t.path === activePath);
  const sourceFile = active && /\.(c|cpp|cc|cxx|h|hpp)$/i.test(active.path) ? active.path : undefined;
  const activePreview = preview?.file === activePath && active && normalizeLines(preview.base) === normalizeLines(active.content) ? preview : null;
  const proposedCode = activePreview && uniqueEdit(activePreview.base, activePreview.suggestion.before, activePreview.suggestion.replacement);
  const dirtyCount = tabs.filter(t => t.content !== t.saved).length;
  const sample = examples.find(e => e.id === sampleId);
  const notify = (message: string, error = false) => setToast({ message, error });
  const attempt = async (task: () => Promise<unknown>) => { try { await task(); } catch (e) { notify((e as Error).message, true); } };
  const updateSettings = async (value: Partial<Settings>) => {
    setSettings(previous => ({ ...previous, ...value }));
    try { unwrap(await api.settings(value)); }
    catch (error) { setSettings(unwrap(await api.settings())); throw error; }
  };
  const refreshTree = async () => { const tree = unwrap(await api.tree()); setWorkspace(w => w ? { ...w, tree } : w); };
  const loadEvents = async () => setEvents(unwrap(await api.events()));
  const detect = async () => { setCompilerChecking(true); try { setCompilers(unwrap(await api.compiler())); } finally { setCompilerChecking(false); } };
  const refreshCompletion=async()=>setCompletionInfo(unwrap(await api.completionStatus()));

  useEffect(() => {
    if (!api) { notify('请通过桌面应用启动 CodeMentor Studio（npm start）。', true); return; }
    void attempt(async () => { const data = unwrap(await api.bootstrap()); setSettings(data.settings); setVersion(data.version); await detect(); });
    return api.onRun(event => {
      if (event.kind === 'output') {
        setOutput(previous => previous + (event.text ?? ''));
        if(runTarget.current==='sample'&&executionPhase.current==='running'){
          if(event.stream==='stdout')setSampleStdout(previous=>previous+(event.text??''));
          if(event.stream==='stderr')setSampleStderr(previous=>previous+(event.text??''));
        }
      }
      if (event.kind === 'console') setConsoleTitle(event.consoleTitle ?? 'CodeMentor Studio');
      if (event.kind === 'phase') { executionPhase.current=event.phase??'';setPhase(event.phase === 'compiling' ? '正在编译' : event.phase === 'starting' ? '正在启动' : '正在运行'); if (event.diagnostics) setDiagnostics(event.diagnostics); }
      if (event.kind === 'done') {
        setBusy(false); setPhase(''); setResult(event); setDiagnostics(event.diagnostics ?? []);
        if(runTarget.current==='sample')setSampleResult(event);
        setOutput(previous => previous + `\n[${event.verdict ? verdictText[event.verdict] : '结束'}] 退出码 ${event.exitCode ?? '—'} · ${event.durationMs ?? 0} ms\n`);
        if (event.verdict === 'compile-error') setBottomTab('diagnostics');
      }
    });
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = settings.theme; }, [settings.theme]);
  useEffect(()=>{document.documentElement.style.setProperty('--ui-font-factor',String(settings.uiFontSize/13));document.documentElement.style.setProperty('--code-font-size',settings.fontSize+'px');},[settings.uiFontSize,settings.fontSize]);
  useEffect(()=>{
    if(!api)return;void attempt(refreshCompletion);
    if(!activePath||!settings.completionEnabled)return;
    const timer=setInterval(()=>void refreshCompletion().catch(()=>{}),2500);return()=>clearInterval(timer);
  },[activePath,settings.completionEnabled,settings.clangdPath]);
  useEffect(() => { api?.setDirty(dirtyCount > 0); }, [dirtyCount]);
  useEffect(() => { if (sidebar === 'history' && activePath) void attempt(async () => setHistory(unwrap(await api.history(activePath)))); if (sidebar === 'events') void attempt(loadEvents); }, [sidebar, activePath, saving, result]);
  useEffect(() => { if (toast && !toast.error) { const timer = setTimeout(() => setToast(null), 4000); return () => clearTimeout(timer); } }, [toast]);
  useEffect(() => { if (settings.autoSave && dirtyCount) { const timer = setTimeout(() => void attempt(() => saveAll(false)), 1100); return () => clearTimeout(timer); } }, [tabs, settings.autoSave]);
  useEffect(() => { setSnapshot(null); setPreview(null); }, [activePath, workspace?.root]);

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
    if (tabsRef.current.some(t => t.path === p)) { setActivePath(p); setSelected(p); return; }
    const file = unwrap(await api.readFile(p));
    setTabs(previous => previous.some(t => t.path === p) ? previous : [...previous, { ...file, saved: file.content }]);
    setActivePath(p); setSelected(p);
  }
  async function activate(w: WorkspaceInfo | null) {
    if (!w) return;
    setWorkspace(w); setTabs([]); setActivePath(''); setSelected(''); setDiagnostics([]); setResult(null); setOutput(''); setSnapshot(null); setSidebar('files'); setSampleId(''); setInput(''); setExpected(''); setMode('file');
    setSampleStdout('');setSampleStderr('');setSampleResult(null);setCompareExpected(false);
    // Dispose old editor models after React unmounts the previous editor.
    setTimeout(() => disposeModels(flatten(w.tree).filter(e => !e.directory).map(e => w.root + '/' + e.path)), 0);
    const all = flatten(w.tree);
    const first = all.find(e => /^main\.(cpp|c)$/.test(e.name)) ?? all.find(e => /\.(cpp|c|cc|cxx)$/.test(e.name));
    if (first) await openFile(first.path);
    if (all.some(e => e.path === 'practice.json')) {
      try { const config = JSON.parse(unwrap(await api.readFile('practice.json')).content); const ex = examples.find(e => e.id === config.example); if (ex) { setSampleId(ex.id); setInput(ex.input); setExpected(ex.output); setMode(ex.id === 'bfs' ? 'project' : 'file'); } } catch { /* A practice description is optional; source editing remains available. */ }
    }
    setSettings(unwrap(await api.settings()));
  }
  async function openWorkspace(recent?: string) { await saveAll(); api.setDirty(false); await activate(unwrap(await api.openWorkspace(recent))); }
  async function createProject(id: string) { await saveAll(); api.setDirty(false); await activate(unwrap(await api.createProject(id))); }
  function newModal(type: 'new' | 'folder' | 'rename' | 'save-as') {
    setModalError('');
    const entry = workspace ? flatten(workspace.tree).find(e => e.path === selected) : null;
    const parent = entry?.directory ? entry.path + '/' : selected.includes('/') ? selected.slice(0, selected.lastIndexOf('/') + 1) : '';
    setModal({ type, value: type === 'rename' ? selected : parent + (type === 'folder' ? 'include' : type === 'save-as' ? 'copy.cpp' : 'untitled.cpp'), path: type === 'rename' ? selected : activePath });
  }
  async function submitModal() {
    if (!modal || modal.type === 'close' || modal.type === 'restore') return;
    try {
      const value = modal.value.trim();
      if (modal.type === 'rename') {
        await saveAll(); unwrap(await api.renameEntry(modal.path!, value));
        setTabs(previous => previous.filter(t => t.path !== modal.path && !t.path.startsWith(modal.path! + '/')));
        if (activePath === modal.path || activePath.startsWith(modal.path! + '/')) setActivePath('');
        await refreshTree(); if (!flatten(workspace!.tree).find(e => e.path === modal.path)?.directory) await openFile(value); setSelected(value);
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
  async function trash() {
    if (!selected) return;
    if (tabsRef.current.some(t => (t.path === selected || t.path.startsWith(selected + '/')) && t.content !== t.saved)) throw new Error('请先保存或关闭待删除文件的修改。');
    if (unwrap(await api.trashEntry(selected))) { const removed = tabsRef.current.filter(t => t.path === selected || t.path.startsWith(selected + '/')); for (const t of removed) discardTab(t.path); setSelected(''); await refreshTree(); }
  }
  async function reload() {
    if (!active) return;
    if (active.content !== active.saved) throw new Error('请先将当前修改另存为或关闭标签，再重新打开，避免丢失内容。');
    const file = unwrap(await api.readFile(active.path)); setTabs(previous => previous.map(t => t.path === file.path ? { ...file, saved: file.content } : t)); notify('已从磁盘重新载入');
  }
  async function run(action: 'run' | 'build' | 'test',target:'sample'|'toolbar'='toolbar') {
    if (busy) return;
    if (!active) throw new Error('请先打开 C/C++ 源文件。');
    await saveAll();
    const sampleRun=target==='sample';runTarget.current=target;executionPhase.current='';
    if(sampleRun){setSampleStdout('');setSampleStderr('');setSampleResult(null);}
    setOutput(''); setDiagnostics([]); setResult(null); setEvidenceStale(false); setBottomTab(sampleRun?'input':'diagnostics'); setBusy(true); setPhase('准备运行');setExternalRun(action==='run'&&!sampleRun);setConsoleTitle('');
    try { unwrap(await api.run({ file: activePath, action, mode, stdin: sampleRun?input:'', expected:sampleRun?expected:undefined, execution:action==='run'&&!sampleRun?'console':'capture',closeInput:sampleRun })); setWorkspace(w => w ? { ...w, trusted: true } : w); }
    catch (e) { setBusy(false); setPhase(''); throw e; }
  }
  function changeContent(value: string) { setTabs(previous => previous.map(t => t.path === activePath ? { ...t, content: value } : t)); setEvidenceStale(true); }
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
    if (!targetEditor.apply(activePreview.base, proposedCode)) throw new Error('代码已变更，请重新生成修改建议。');
    setPreview(null);
    notify('修改已应用到编辑器，可用 Ctrl+Z 撤销。');
  }
  async function jump(d: Diagnostic) { if(!d.file||d.line<1)return;await openFile(d.file); setSnapshot(null); setTimeout(() => editor.current?.reveal(d.line, d.column), 80); }
  const commandRef = useRef<(name: string) => void>(() => {});
  commandRef.current = name => void attempt(async () => {
    if (name === 'open') await openWorkspace();
    else if (name === 'new') { if (!workspace) throw new Error('请先打开工程。'); newModal('new'); }
    else if (name === 'save') await savePaths([activePath]);
    else if (name === 'save-all') await saveAll();
    else if (name === 'save-as') { if (active) newModal('save-as'); }
    else if (['run','build','test'].includes(name)) await run(name as 'run' | 'build' | 'test');
    else if (name === 'stop') unwrap(await api.stop());
    else if (name === 'settings') { setSettingsOpen(true); await detect(); }
    else if(name==='zoom-in')await updateSettings({uiZoom:Math.min(150,settings.uiZoom+10)});
    else if(name==='zoom-out')await updateSettings({uiZoom:Math.max(75,settings.uiZoom-10)});
    else if(name==='zoom-reset')await updateSettings({uiZoom:100});
    else if(name==='font-in')await updateSettings({fontSize:Math.min(32,settings.fontSize+1)});
    else if(name==='font-out')await updateSettings({fontSize:Math.max(11,settings.fontSize-1)});
    else if (name === 'learning') { if (tutorOpen) { setTutorOpen(false); setRightOpen(true); } else setRightOpen(p => !p); }
    else if (name === 'tutor') setTutorOpen(open => !open);
    else if (name === 'events') setSidebar('events');
    else if (name === 'save-and-quit') { await saveAll(); api.setDirty(false); unwrap(await api.quit()); }
    else editor.current?.command(name);
  });
  useEffect(() => api?.onCommand(name => commandRef.current(name)), []);
  useEffect(() => { const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') { setModal(null); setSettingsOpen(false); setToast(null); } }; window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler); }, []);
  const treeEntries = !filter ? workspace?.tree ?? [] : flatten(workspace?.tree ?? []).filter(e => !e.directory && e.path.toLowerCase().includes(filter.toLowerCase())).map(e => ({ ...e, name: e.path }));

  return <div className="app-shell">
    <header className="app-header">
      <div className="brand-mark"><Code2 size={20} strokeWidth={2.5} /></div><span className="brand">CodeMentor <span>STUDIO</span></span>
      <span className="header-separator" /><span className="header-project">{workspace?.name ?? '你的编程学习工作台'}</span>
      <span className="spacer" /><div className="zoom-controls"><button aria-label="缩小界面" title="Ctrl+-" disabled={settings.uiZoom<=75} onClick={()=>commandRef.current('zoom-out')}>−</button><button aria-label="重置界面缩放" title="Ctrl+0" onClick={()=>commandRef.current('zoom-reset')}>{settings.uiZoom}%</button><button aria-label="放大界面" title="Ctrl++" disabled={settings.uiZoom>=150} onClick={()=>commandRef.current('zoom-in')}>+</button></div><span className="local-badge"><span /> 本地工作区</span><button className="icon-button" aria-label="打开设置" title="设置 Ctrl+," onClick={() => commandRef.current('settings')}><Settings2 size={17} /></button>
      <button className={tutorOpen ? 'tutor-toggle on' : 'tutor-toggle'} aria-expanded={tutorOpen} aria-label="教学 AI" onClick={() => setTutorOpen(open => !open)}><Bot size={16} /><span>教学 AI</span></button>
    </header>
    <div className="toolbar">
      <button className="tool" onClick={() => void attempt(() => openWorkspace())} disabled={busy}><FolderOpen size={16} />打开工程</button>
      <button className="tool" disabled={!active || saving} onClick={() => void attempt(() => savePaths([activePath]))}><Save size={16} />保存<span className="shortcut">Ctrl S</span></button>
      <span className="toolbar-divider" />
      <select aria-label="编译范围" value={mode} onChange={e => setMode(e.target.value as 'file' | 'project')} disabled={busy}><option value="file">当前文件</option><option value="project">整个工程</option></select>
      <button className="tool" aria-label="编译" disabled={!active || busy} onClick={() => void attempt(() => run('build'))}><Code2 size={16} />编译<span className="shortcut">F7</span></button>
      <button className="run-button" disabled={!active || busy} onClick={() => void attempt(() => run('run'))}><Play size={14} fill="currentColor" />编译运行<span>F5</span></button>
      {busy && <button className="stop-button" aria-label="停止运行" onClick={() => void attempt(async () => unwrap(await api.stop()))}><Square size={14} fill="currentColor" />停止</button>}
      <span className="spacer" /><span className="save-status">{saving ? '正在保存…' : dirtyCount ? `${dirtyCount} 个文件未保存` : active ? '所有更改已保存' : ''}</span>
      <div className="font-controls"><button aria-label="减小编辑器字号" disabled={settings.fontSize<=11} onClick={()=>commandRef.current('font-out')}>A−</button><span>{settings.fontSize}</span><button aria-label="增大编辑器字号" disabled={settings.fontSize>=32} onClick={()=>commandRef.current('font-in')}>A+</button></div>
      <button className={`icon-button ${rightOpen && !tutorOpen ? 'on' : ''}`} aria-label="切换学习面板" onClick={() => commandRef.current('learning')}>{rightOpen && !tutorOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}</button>
    </div>
    <div className="workspace-layout">
      <nav className="activity-rail" aria-label="工作区导航">
        <button className={sidebar === 'files' ? 'active' : ''} aria-label="工程文件" title="工程文件" onClick={() => setSidebar('files')}><Files size={21} /></button>
        <button className={sidebar === 'history' ? 'active' : ''} aria-label="版本历史" title="版本历史" onClick={() => setSidebar('history')}><History size={21} /></button>
        <button className={sidebar === 'events' ? 'active' : ''} aria-label="学习记录" title="学习记录" onClick={() => setSidebar('events')}><ListChecks size={21} /></button>
        <span className="spacer" /><button aria-label="设置" onClick={() => commandRef.current('settings')}><Settings2 size={20} /></button>
        <div className="avatar">CM</div>
      </nav>
      <aside className="explorer">
        <div className="panel-heading"><span>{sidebar === 'files' ? '资源管理器' : sidebar === 'history' ? '版本历史' : '学习记录'}</span><button className="icon-button" aria-label="刷新面板" onClick={() => void attempt(async () => { if (sidebar === 'files' && workspace) await refreshTree(); if (sidebar === 'history' && activePath) setHistory(unwrap(await api.history(activePath))); if (sidebar === 'events') await loadEvents(); })}><RefreshCw size={13} /></button></div>
        {sidebar === 'files' && <>
          {workspace ? <>
            <div className="project-caption"><ChevronDown size={13} /><span title={workspace.root}>{workspace.name}</span><span className="spacer" /><button aria-label="新建文件" title="新建文件" disabled={busy} onClick={() => newModal('new')}><FilePlus2 size={14} /></button><button aria-label="新建文件夹" title="新建文件夹" disabled={busy} onClick={() => newModal('folder')}><FolderPlus size={14} /></button></div>
            <div className="tree-filter"><Search size={13} /><input aria-label="筛选工程文件" placeholder="筛选文件…" value={filter} onChange={e => setFilter(e.target.value)} /></div>
            <div className="file-tree"><FileTree key={workspace.root} entries={treeEntries} active={activePath} selected={selected} onSelect={setSelected} onOpen={p => void attempt(() => openFile(p))} />{!treeEntries.length && <p className="empty-note">{filter ? '没有匹配的文件' : '工程还是空的，创建第一个源文件。'}</p>}</div>
            <div className="file-actions"><button disabled={!selected || busy} onClick={() => newModal('rename')}>重命名</button><button disabled={!selected || busy} title="移到回收站" aria-label="删除选中文件" onClick={() => void attempt(trash)}><Trash2 size={14} /></button></div>
            <div className="workspace-note"><ShieldCheck size={14} /><span>{workspace.trusted ? '已信任 · 本地执行' : '运行前需确认工程信任'}</span></div>
          </> : <div className="explorer-empty"><FolderOpen size={30} /><p>打开一个工程<br /><span>从你的本地代码开始</span></p><button className="secondary" onClick={() => void attempt(() => openWorkspace())}>选择文件夹</button><div className="recent-label">最近打开</div>{settings.recentWorkspaces.length ? settings.recentWorkspaces.map(p => <button className="recent-project" key={p} title={p} onClick={() => void attempt(() => openWorkspace(p))}><Folder size={14} />{p.split(/[\\/]/).at(-1)}</button>) : <p className="muted small">最近工程将显示在这里</p>}</div>}
        </>}
        {sidebar === 'history' && <div className="sidebar-scroll"><p className="empty-note">{activePath || '先打开一个文件'}<br />每个文件保留最近 30 个保存版本。</p>{history.length ? history.map((s,i) => <button key={s.id} className={`history-item ${snapshot?.id === s.id ? 'selected' : ''}`} onClick={() => setSnapshot(s)}><History size={14} /><span>{new Date(s.time).toLocaleString('zh-CN')}<small>{s.hash.slice(0,8)} {i === 0 ? '· 最近保存' : ''}</small></span></button>) : <div className="empty-note">保存代码修改后，可在此对比历史版本。</div>}</div>}
        {sidebar === 'events' && <div className="sidebar-scroll"><p className="empty-note">仅记录本机操作元数据，可导出或清除。不会上传代码。</p><div className="event-actions"><button className="secondary" onClick={() => void attempt(async () => { if (unwrap(await api.exportEvents())) notify('学习记录已导出'); })}>导出 JSON</button><button onClick={() => void attempt(async () => { unwrap(await api.clearEvents()); await loadEvents(); notify('本地学习记录已清除'); })}>清除</button></div>{events.map((e,i) => <div className="event-item" key={i}><small>{new Date(e.time).toLocaleTimeString('zh-CN')}</small><strong>{e.type}</strong><span>{e.detail}</span>{e.file && <code>{e.file}</code>}</div>)}{!events.length && <p className="empty-note">尚无学习记录</p>}</div>}
      </aside>
      <main className="main-workbench">
        <div className="editor-pane">
          {tabs.length > 0 && <div className="tab-bar" role="tablist" aria-label="已打开文件">{tabs.map(tab => <div className={`file-tab ${activePath === tab.path ? 'active' : ''}`} key={tab.path}><button role="tab" aria-selected={activePath === tab.path} onClick={() => setActivePath(tab.path)} title={tab.path}><FileCode2 size={14} /><span>{tab.path.split('/').at(-1)}</span>{tab.content !== tab.saved && <span className="dirty-dot" title="未保存" />}</button><button className="close-tab" aria-label={`关闭 ${tab.path}`} onClick={() => closeTab(tab.path)}><X size={13} /></button></div>)}</div>}
          {active ? <>
            <div className="breadcrumbs"><Folder size={12} /><span>{workspace?.name}</span><ChevronRight size={12} /><span>{active.path}</span><span className="spacer" /><button title="从磁盘重新载入" aria-label="重新载入当前文件" onClick={() => void attempt(reload)}><RefreshCw size={12} /></button><button title="另存为" aria-label="另存为" onClick={() => newModal('save-as')}><Copy size={12} /></button></div>
            {active.blocked && <div className="conflict-banner"><CircleAlert size={14} />保存被阻止：磁盘内容已改变。请另存修改，关闭此标签后重新打开。<button onClick={() => newModal('save-as')}>另存为</button></div>}
            {snapshot && <div className="diff-banner"><History size={14} /><span>左：{new Date(snapshot.time).toLocaleString('zh-CN')}　右：当前代码</span><span className="spacer" /><button onClick={() => setModal({ type: 'restore', content: snapshot.content })}>还原到编辑器</button><button aria-label="关闭版本对比" onClick={() => setSnapshot(null)}><X size={14} /></button></div>}
            {activePreview && <div className="diff-banner tutor-preview"><Diff size={15} /><span>左侧为当前代码，右侧为修改建议</span><span className="spacer" /><button onClick={() => void attempt(applyEdit)}>应用到编辑器</button><button onClick={() => setPreview(null)}>取消预览</button></div>}
            <Editor id={workspace!.root + '/' + active.path} path={active.path} value={active.content} settings={settings} diagnostics={diagnostics} original={snapshot?.content} proposal={proposedCode ?? undefined} onChange={changeContent} onPosition={(line,column) => setPosition([line,column])} handle={editor} />
          </> : <div className="welcome">
            <div className="welcome-eyebrow"><span /> 从一次运行开始</div><h1>把想法，<br />写成能运行的代码<span>。</span></h1><p>一个专注 C / C++ 的编程工作台。<br />编辑、运行、理解错误，再前进一步。</p>
            <div className="welcome-actions"><button className="primary" onClick={() => void attempt(() => openWorkspace())}><FolderOpen size={17} />打开本地工程<ArrowRight size={15} /></button>{workspace && <button className="secondary" onClick={() => newModal('new')}><Plus size={15} />新建文件</button>}<span>Ctrl + O</span></div>
            <div className="starter-heading"><span>从一个练习开始</span><span>自带可运行代码与公开样例</span></div>
            <div className="starter-grid">{examples.map((ex,i) => <button key={ex.id} className="starter-card" onClick={() => void attempt(() => createProject(ex.id))}><span className="starter-number">0{i + 1}</span><Code2 size={21} /><strong>{ex.name}</strong><small>{ex.subtitle}</small><ArrowRight size={16} className="starter-arrow" /></button>)}</div>
            <div className="welcome-footer"><ShieldCheck size={14} />代码保存在你的电脑 · UTF-8 · C17 / C++17+</div>
          </div>}
        </div>
        <section className="bottom-panel compiler-panel" aria-label="编译信息">
          <div className="bottom-heading">
            <button className={bottomTab==='diagnostics'?'active':''} onClick={()=>setBottomTab('diagnostics')}><ListChecks size={14}/>编译结果<span className={`count ${diagnostics.some(d=>d.severity==='error')?'error':''}`}>{diagnostics.length}</span></button>
            <button className={bottomTab==='log'?'active':''} onClick={()=>setBottomTab('log')}>编译日志</button>
            <button className={bottomTab==='input'?'active':''} onClick={()=>setBottomTab('input')}>样例测试</button>
            <span className="spacer"/>
            {busy?<span className="execution-state"><LoaderCircle className="spin" size={13}/>{phase}</span>:result?.verdict?<span className={`execution-state ${['finished','built','passed'].includes(result.verdict)?'success':'warning'}`}>{verdictText[result.verdict]} · {result.durationMs} ms</span>:<span className="muted small">等待编译</span>}
            <button className="icon-button" aria-label="清空编译日志" title="清空编译日志" onClick={()=>setOutput('')}><Trash2 size={13}/></button>
          </div>
          {bottomTab==='diagnostics'&&<>
            <div className="compile-summary" data-testid="compile-summary">
              <span className={diagnostics.some(d=>d.severity==='error')?'text-error':''}>{diagnostics.filter(d=>d.severity==='error').length} 个错误</span>
              <span className={diagnostics.some(d=>d.severity==='warning')?'text-warning':''}>{diagnostics.filter(d=>d.severity==='warning').length} 个警告</span>
              <span className="spacer"/>
              <span>{externalRun&&consoleTitle?(busy?'请在独立控制台中输入，等待输入不限时。':'程序输出保留在独立控制台，按任意键关闭。'):'点击有行号的错误可直接定位代码。'}</span>
            </div>
            <div className="diagnostic-list">
              <table className="diagnostic-table"><colgroup><col style={{width:'22%'}}/><col style={{width:46}}/><col style={{width:46}}/><col style={{width:66}}/><col/></colgroup>
                <thead><tr><th>文件</th><th>行</th><th>列</th><th>类型</th><th>信息</th></tr></thead>
                <tbody>{diagnostics.map((d,i)=><tr key={i} className={`diagnostic ${d.severity}`} tabIndex={0} onClick={()=>void attempt(()=>jump(d))} onKeyDown={e=>{if(e.key==='Enter')void attempt(()=>jump(d));}}>
                  <td title={d.file}>{d.file||'编译器 / 链接器'}</td><td>{d.line||'—'}</td><td>{d.column||'—'}</td>
                  <td><span className={`severity-badge ${d.severity}`}>{d.severity==='error'?'错误':d.severity==='warning'?'警告':'提示'}</span></td><td>{d.message}</td>
                </tr>)}</tbody>
              </table>
              {!diagnostics.length&&<div className="empty-diagnostics"><Check size={17}/><span>{busy?(externalRun&&consoleTitle?'已打开独立控制台，请在弹出的窗口中输入。':'正在编译，请稍候…'):result?.verdict==='compile-error'?'请在编译日志中查看编译器的完整信息。':result?'编译完成，没有错误。':'编译后将在这里显示错误、警告和具体位置。'}</span></div>}
            </div>
          </>}
          {bottomTab==='log'&&<pre className="compile-log" data-testid="compile-log">{output||'尚无编译日志。F7 编译，F5 编译并打开独立控制台运行。'}</pre>}
          {bottomTab==='input'&&<div className="sample-panel">
            <div className="sample-input-group"><label>样例输入<span>仅右侧按钮使用这里的输入</span><textarea aria-label="标准输入" placeholder="填写输入；留空会发送 EOF…" value={input} onChange={e=>setInput(e.target.value)} disabled={busy}/></label>{compareExpected&&<label>预期输出<textarea aria-label="预期输出" placeholder="填写预期输出…" value={expected} onChange={e=>setExpected(e.target.value)} disabled={busy}/></label>}</div>
            <div className="sample-output-group"><label>程序输出<span>{sampleResult?`${sampleResult.verdict?verdictText[sampleResult.verdict]:''} · 退出码 ${sampleResult.exitCode??'—'}`:'stdout · 运行后在此显示'}</span><textarea aria-label="程序输出" readOnly value={sampleStdout} placeholder="点击右侧“编译运行”查看程序输出"/></label>{sampleStderr&&<pre className="sample-stderr" aria-label="标准错误">{sampleStderr}</pre>}</div>
            <div className="sample-actions"><button className="primary" aria-label="样例编译运行" disabled={!active||busy} onClick={()=>void attempt(()=>run(compareExpected?'test':'run','sample'))}><Play size={13} fill="currentColor"/>编译运行</button><label className="sample-compare"><input type="checkbox" aria-label="比较预期输出" checked={compareExpected} onChange={e=>setCompareExpected(e.target.checked)} disabled={busy}/>比较预期输出</label><button onClick={()=>{setSampleStdout('');setSampleStderr('');setSampleResult(null);}}>清空输出</button>{sample&&<button onClick={()=>{setInput(sample.input);setExpected(sample.output);}}>恢复练习样例</button>}</div>
          </div>}
        </section>
      </main>
      {rightOpen && !tutorOpen && <aside className="learning-panel">
        <div className="panel-heading"><span><BookOpen size={15} />学习工作台</span><span className="small muted">本地</span></div>
        <div className="learning-scroll">
          <div className="learning-label">当前练习</div>
          <select className="practice-select" aria-label="练习说明" value={sampleId} onChange={e => { setSampleId(e.target.value); const ex = examples.find(x => x.id === e.target.value); if (ex) { setInput(ex.input); setExpected(ex.output); } }}><option value="">自由编程</option>{examples.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
          <p className="practice-description">{sample?.statement ?? '从本地工程开始练习。每次编译和运行都会留下可核对的反馈，帮助你逐步定位问题。'}</p>
          {sample && <><div className="skill-tags">{sample.skills.map(s => <span key={s}>{s}</span>)}</div><button className="sample-link" onClick={() => setBottomTab('input')}>查看测试样例<ArrowRight size={13} /></button></>}
          <div className="learning-divider" />
          <div className="learning-label">运行证据 <span className="label-dot" /></div>
          {result ? <div className="evidence-card"><span className={`evidence-result ${result.verdict && ['finished','built','passed'].includes(result.verdict) ? 'success' : 'warning'}`}>{result.verdict && verdictText[result.verdict]}</span><div><span>退出码</span><code>{result.exitCode ?? '—'}</code></div><div><span>总用时（含编译）</span><code>{result.durationMs} ms</code></div><div><span>诊断条目</span><code>{diagnostics.length}</code></div>{evidenceStale && <p className="stale-evidence">代码已修改，请重新运行以更新证据。</p>}</div> : <div className="evidence-empty"><TerminalSquare size={22} /><p>运行一次，让代码给出反馈。</p><small>这里显示真实的编译与执行结果。</small></div>}
          <div className="learning-label next-step">下一步</div><p className="next-step-text">{busy ? '程序正在执行。普通运行请在弹出的独立控制台中输入和查看输出；也可以随时停止。' : evidenceStale && result ? '当前反馈对应上一次运行。先保存并重新运行，再判断修改是否有效。' : result?.verdict === 'compile-error' ? '先处理第一条编译错误。点击下方编译结果跳到对应行，检查它和上一行的语法。' : result?.verdict === 'wrong-answer' ? '对照实际输出与预期输出，检查边界条件和输出格式。此结果只针对当前公开样例。' : result?.verdict === 'timeout' ? '检查循环条件是否推进，以及程序是否仍在等待输入。可在“样例测试”中提供完整数据。' : result?.verdict === 'passed' ? '当前样例通过了。再试试空边界、极值或不同结构的数据，验证程序的适用范围。' : 'F5 编译后打开独立控制台，在新窗口直接输入；F7 只编译。点击下方错误可定位源码。'}</p>
          <button className="secondary" onClick={() => setTutorOpen(true)}><Bot size={15} />打开教学 AI</button>
        </div>
        <div className="learning-footnote">公开样例自测 · 非在线判题成绩</div>
      </aside>}
      <TutorPanel key={workspace?.root ?? ''} api={api} open={tutorOpen} file={sourceFile}
        exampleId={sample?.id} hasCurrentRun={!busy && !evidenceStale && result !== null}
        canExplain={!busy && !evidenceStale && diagnostics.length > 0}
        getSource={() => sourceFile ? editor.current?.text() : undefined}
        getSelection={() => sourceFile ? editor.current?.selection() : undefined}
        onClose={() => setTutorOpen(false)} onPreview={showEdit} />
    </div>
    <footer className="status-bar"><span><span className={`status-dot ${busy ? 'working' : ''}`} />{busy ? phase : '就绪'}</span><span>{compilers?.cpp ? 'G++ 已连接' : '配置编译器'}</span><span className="spacer" />{active && <><span>行 {position[0]}，列 {position[1]}</span><span>UTF-8</span><span>{active.path.endsWith('.c') ? 'C' : /\.(cpp|cc|cxx|h|hpp)$/.test(active.path) ? 'C++' : '文本'}</span></>}<span>v{version}</span></footer>
    {toast && <div role="alert" className={`toast ${toast.error ? 'error-toast' : ''}`}>{toast.error ? <CircleAlert size={17} /> : <Check size={17} />}<span>{toast.message}</span><button aria-label="关闭通知" onClick={() => setToast(null)}><X size={16} /></button></div>}
    {modal && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setModal(null); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div className="modal-heading"><h2 id="modal-title">{modal.type === 'new' ? '新建文件' : modal.type === 'folder' ? '新建文件夹' : modal.type === 'rename' ? '重命名' : modal.type === 'save-as' ? '另存为工程文件' : modal.type === 'restore' ? '还原历史版本' : '保存修改？'}</h2><button aria-label="关闭对话框" onClick={() => setModal(null)}><X size={18} /></button></div>
      {modal.type === 'close' ? <><p>“{modal.path}”包含未保存的修改。</p><div className="modal-actions"><button className="secondary" onClick={() => setModal(null)}>取消</button><button className="secondary danger" onClick={() => discardTab(modal.path)}>放弃修改</button><button className="primary" onClick={() => void attempt(async () => { await savePaths([modal.path]); discardTab(modal.path); })}>保存并关闭</button></div></> : modal.type === 'restore' ? <><p>将历史内容放回当前编辑器。自动保存开启时会写入磁盘，并保留修改前的历史。</p><div className="modal-actions"><button className="secondary" onClick={() => setModal(null)}>取消</button><button className="primary" onClick={() => { changeContent(modal.content); setSnapshot(null); setModal(null); }}>确认还原</button></div></> : <form onSubmit={e => { e.preventDefault(); void submitModal(); }}><label>相对于工程根目录的路径<input autoFocus aria-label="文件路径" value={modal.value} onChange={e => { setModal({ ...modal, value: e.target.value }); setModalError(''); }} onFocus={e => e.target.select()} /></label><p className="muted small">父目录需已存在，例如 src/main.cpp。已有文件不会被覆盖。</p>{modalError && <p role="alert" className="form-error">{modalError}</p>}<div className="modal-actions"><button type="button" className="secondary" onClick={() => setModal(null)}>取消</button><button className="primary" type="submit">确定</button></div></form>}
    </div></div>}
    {settingsOpen && <div className="modal-backdrop"><div className="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title"><div className="modal-heading"><h2 id="settings-title"><Settings2 size={19} />工作台设置</h2><button aria-label="关闭设置" onClick={() => setSettingsOpen(false)}><X size={18} /></button></div>
      <div className="settings-section"><h3>编译工具链</h3><p>自动从系统 PATH 检测 GCC / G++，也可选择已安装的 MinGW-w64 编译器。</p>{(['cpp','c'] as const).map(kind => <div className="compiler-setting" key={kind}><label>{kind === 'cpp' ? 'C++ · g++.exe' : 'C · gcc.exe'}<span title={compilers?.[kind]?.path}>{compilers?.[kind]?.path ?? '未检测到编译器'}</span><small>{compilers?.[kind]?.version ?? '选择编译器后即可编译本地工程'}</small></label><button className="secondary" onClick={() => void attempt(async () => { unwrap(await api.browseCompiler(kind)); setSettings(unwrap(await api.settings())); await detect(); })}>选择…</button></div>)}<button className="text-button" onClick={() => void attempt(detect)}>{compilerChecking ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />}重新检测</button></div>
      <div className="settings-grid"><label>C++ 标准<select value={settings.standard} onChange={e => void attempt(() => updateSettings({ standard: e.target.value as Settings['standard'] }))}><option value="c++17">C++17</option><option value="c++20">C++20</option><option value="c++23">C++23（需编译器支持）</option></select></label><label>样例测试时限<select value={settings.timeoutMs} onChange={e => void attempt(() => updateSettings({ timeoutMs: Number(e.target.value) }))}>{[1000,5000,10000,30000,60000].map(v => <option key={v} value={v}>{v / 1000} 秒</option>)}</select></label><label>编辑器字号<select value={settings.fontSize} onChange={e => void attempt(() => updateSettings({ fontSize: Number(e.target.value) }))}>{Array.from({length:22},(_,i)=>i+11).map(v => <option key={v}>{v}</option>)}</select></label><label>界面主题<select value={settings.theme} onChange={e => void attempt(() => updateSettings({ theme: e.target.value as Settings['theme'] }))}><option value="dark">深色</option><option value="light">浅色</option></select></label></div>
      <div className="settings-grid display-settings"><label>界面缩放 · {settings.uiZoom}%<input aria-label="界面缩放" type="range" min="75" max="150" step="5" value={settings.uiZoom} onChange={e=>void attempt(()=>updateSettings({uiZoom:Number(e.target.value)}))}/></label><label>界面字号<select aria-label="界面字号" value={settings.uiFontSize} onChange={e=>void attempt(()=>updateSettings({uiFontSize:Number(e.target.value)}))}>{[11,12,13,14,15,16,17,18].map(v=><option key={v}>{v}</option>)}</select></label></div>
      <section className="completion-settings"><div className="completion-heading"><strong>代码补全模块</strong><span className={`plugin-state ${completionInfo.state}`} data-testid="completion-status">{completionInfo.state==='ready'?'就绪':completionInfo.state==='disabled'?'已关闭':completionInfo.state==='missing'?'缺少程序':completionInfo.state==='error'?'异常':'按需启动'}</span></div><label className="checkbox-setting"><input type="checkbox" aria-label="启用代码补全" checked={settings.completionEnabled} onChange={e=>void attempt(()=>updateSettings({completionEnabled:e.target.checked}))}/><span>clangd 语义补全 + 基础代码片段<small>开源 LLVM clangd 23.1.0，本机运行。支持类型、结构体成员和标准库补全；Ctrl+Space 手动触发。</small></span></label><p>{completionInfo.message}</p><code title={completionInfo.path}>{completionInfo.path}</code><div className="completion-actions"><button className="secondary" onClick={()=>void attempt(async()=>{unwrap(await api.browseClangd());setSettings(unwrap(await api.settings()));await refreshCompletion();})}>选择 clangd…</button><button onClick={()=>void attempt(async()=>{await updateSettings({clangdPath:''});await refreshCompletion();})}>使用内置版本</button></div></section>
      <label className="checkbox-setting"><input type="checkbox" aria-label="自动保存" checked={settings.autoSave} onChange={e => void attempt(() => updateSettings({ autoSave: e.target.checked }))} /><span>编辑停止 1.1 秒后自动保存<small>检测到外部修改时暂停保存；保存前后保留版本历史。</small></span></label>
      <div className="settings-notice"><ShieldCheck size={18} /><p>本地运行拥有当前用户权限。时间和输出限制用于控制运行过程，不提供安全隔离。只信任自己编写或审核过的工程。</p></div><div className="modal-actions"><button className="primary" onClick={() => setSettingsOpen(false)}>完成</button></div>
    </div></div>}
  </div>;
}
