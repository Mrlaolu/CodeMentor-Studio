import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  ChevronRight,
  CircleAlert,
  Code2,
  Copy,
  Diff,
  FileCode2,
  Folder,
  FolderOpen,
  History,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  Diagnostic,
  LiveDiagnostic,
  Settings,
  Snapshot,
  TutorCodeAttachment,
  WorkspaceInfo,
} from '../../../shared/types';
import Editor, { type EditorHandle } from '../../Editor';
import type { ProposedEdit } from '../../TutorPanel';
import type { Tab } from './workbenchTypes';

interface EditorAreaProps {
  workspace: WorkspaceInfo | null;
  tabs: Tab[];
  active?: Tab;
  activePath: string;
  settings: Settings;
  diagnostics: Diagnostic[];
  liveDiagnostics: LiveDiagnostic[];
  evidenceStale: boolean;
  snapshot: Snapshot | null;
  activePreview: ProposedEdit | null;
  proposedCode?: string | null;
  editorRef: MutableRefObject<EditorHandle | null>;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onReload: () => void;
  onForceReload: () => void;
  onSaveAs: () => void;
  onRestoreSnapshot: (content: string) => void;
  onDismissSnapshot: () => void;
  onApplyPreview: () => void;
  onDismissPreview: () => void;
  onChangeContent: (value: string) => void;
  onPosition: (line: number, column: number) => void;
  onPatchUndo: (queryId: string) => void;
  onRecordEdit: (file: string, inserted: number, deleted: number) => void;
  onAttachSelection: (code: TutorCodeAttachment) => void;
  onNewFile: () => void;
  onOpenWorkspace: () => void;
}

export default function EditorArea({
  workspace,
  tabs,
  active,
  activePath,
  settings,
  diagnostics,
  liveDiagnostics,
  evidenceStale,
  snapshot,
  activePreview,
  proposedCode,
  editorRef,
  onSelectTab,
  onCloseTab,
  onReload,
  onForceReload,
  onSaveAs,
  onRestoreSnapshot,
  onDismissSnapshot,
  onApplyPreview,
  onDismissPreview,
  onChangeContent,
  onPosition,
  onPatchUndo,
  onRecordEdit,
  onAttachSelection,
  onNewFile,
  onOpenWorkspace,
}: EditorAreaProps) {
  const paneRef = useRef<HTMLDivElement>(null);
  const [paneWidth, setPaneWidth] = useState(800);
  const [diffViewMode, setDiffViewMode] = useState<'auto' | 'side-by-side' | 'inline'>('auto');

  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const measure = () => setPaneWidth(el.clientWidth || 800);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setDiffViewMode('auto');
  }, [activePreview, snapshot, activePath]);

  const renderSideBySide =
    diffViewMode === 'side-by-side' ? true : diffViewMode === 'inline' ? false : paneWidth >= 760;

  return (
    <div className="editor-pane" ref={paneRef}>
      {tabs.length > 0 && (
        <div className="tab-bar" role="tablist" aria-label="已打开文件">
          {tabs.map(tab => (
            <div className={`file-tab ${activePath === tab.path ? 'active' : ''}`} key={tab.path}>
              <button
                type="button"
                role="tab"
                aria-selected={activePath === tab.path}
                onClick={() => onSelectTab(tab.path)}
                title={tab.path}
              >
                <FileCode2 size={14} />
                <span>{tab.path.split('/').at(-1)}</span>
                {tab.content !== tab.saved && <span className="dirty-dot" title="未保存" />}
              </button>
              <button
                type="button"
                className="close-tab"
                aria-label={`关闭 ${tab.path}`}
                onClick={() => onCloseTab(tab.path)}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}

      {active && workspace ? (
        <>
          <div className="breadcrumbs">
            <Folder size={12} />
            <span>{workspace.name}</span>
            <ChevronRight size={12} />
            <span>{active.path}</span>
            <span className="spacer" />
            <button type="button" title="从磁盘重新载入" aria-label="重新载入当前文件" onClick={onReload}>
              <RefreshCw size={12} />
            </button>
            <button type="button" title="另存为" aria-label="另存为" onClick={onSaveAs}>
              <Copy size={12} />
            </button>
          </div>

          {active.blocked && (
            <div className="conflict-banner">
              <CircleAlert size={14} />
              保存被阻止：磁盘内容已改变。可另存当前修改，或直接载入磁盘最新版本。
              <button type="button" onClick={onSaveAs}>
                另存为
              </button>
              <button type="button" onClick={onForceReload}>
                重新载入磁盘版本
              </button>
            </div>
          )}

          {snapshot && (
            <div className="diff-banner">
              <History size={14} />
              <span>
                {renderSideBySide
                  ? `左：${new Date(snapshot.time).toLocaleString('zh-CN')}　右：当前代码`
                  : `行内对比：${new Date(snapshot.time).toLocaleString('zh-CN')} 与当前代码`}
              </span>
              <span className="spacer" />
              <button
                type="button"
                onClick={() => setDiffViewMode(renderSideBySide ? 'inline' : 'side-by-side')}
              >
                {renderSideBySide ? '行内对比' : '并排对比'}
              </button>
              <button type="button" onClick={() => onRestoreSnapshot(snapshot.content)}>
                还原到编辑器
              </button>
              <button type="button" aria-label="关闭版本对比" onClick={onDismissSnapshot}>
                <X size={14} />
              </button>
            </div>
          )}

          {activePreview && (
            <div className="diff-banner tutor-preview">
              <Diff size={15} />
              <span>{renderSideBySide ? '左侧为当前代码，右侧为修改建议' : '行内对比当前代码与修改建议'}</span>
              <span className="spacer" />
              <button
                type="button"
                onClick={() => setDiffViewMode(renderSideBySide ? 'inline' : 'side-by-side')}
              >
                {renderSideBySide ? '行内对比' : '并排对比'}
              </button>
              <button type="button" onClick={onApplyPreview}>
                应用到编辑器
              </button>
              <button type="button" onClick={onDismissPreview}>
                取消预览
              </button>
            </div>
          )}

          <Editor
            id={`${workspace.root}/${active.path}`}
            path={active.path}
            value={active.content}
            settings={settings}
            diagnostics={evidenceStale ? [] : diagnostics}
            liveDiagnostics={liveDiagnostics}
            original={snapshot?.content}
            proposal={proposedCode ?? undefined}
            renderSideBySide={renderSideBySide}
            onChange={onChangeContent}
            onPosition={onPosition}
            handle={editorRef}
            onPatchUndo={onPatchUndo}
            onEdit={(inserted, deleted) => onRecordEdit(active.path, inserted, deleted)}
            onAttachSelection={onAttachSelection}
          />
        </>
      ) : (
        <div className="welcome">
          <div className="welcome-action">
            <div className="welcome-icon" aria-hidden="true">
              <Code2 size={28} strokeWidth={1.8} />
            </div>
            <div className="welcome-copy">
              <h1>CodeMentor Studio</h1>
              <p>{workspace ? '当前工程尚未打开文件，新建一个 C/C++ 源文件开始编写' : '面向 C/C++ 编程学习的本地集成开发环境'}</p>
            </div>
            {workspace ? (
              <button type="button" className="primary" onClick={onNewFile}>
                <Plus size={16} />
                新建文件
              </button>
            ) : (
              <button type="button" className="primary" title="Ctrl+O" onClick={onOpenWorkspace}>
                <FolderOpen size={16} />
                打开本地工程
              </button>
            )}
            <div className="welcome-hints" aria-hidden="true">
              <span><kbd>{workspace ? 'Ctrl+N' : 'Ctrl+O'}</kbd>{workspace ? '新建文件' : '打开工程'}</span>
              <span><kbd>F7</kbd>编译</span>
              <span><kbd>F5</kbd>崩溃调试</span>
              <span><kbd>Ctrl+,</kbd>设置</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
