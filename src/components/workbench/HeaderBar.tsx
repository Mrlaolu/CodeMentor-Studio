import { Bot, Bug, Code2, FolderOpen, Hammer, Play, Save, Settings2, Square } from 'lucide-react';
import type { RunRequest, WorkspaceInfo } from '../../../shared/types';

const MENU_LABELS = ['文件', '编辑', '视图', '运行', '学习'] as const;

interface HeaderBarProps {
  workspace: WorkspaceInfo | null;
  hasActiveTab: boolean;
  saving: boolean;
  busy: boolean;
  mode: 'file' | 'project';
  showTutor: boolean;
  openMenuLabel: string;
  onOpenMenu: (label: string, button: HTMLButtonElement) => void;
  onOpenWorkspace: () => void;
  onSaveActive: () => void;
  onModeChange: (mode: 'file' | 'project') => void;
  onRun: (action: RunRequest['action']) => void;
  onStop: () => void;
  onToggleTutor: () => void;
  onOpenSettings: () => void;
}

export default function HeaderBar({
  workspace,
  hasActiveTab,
  saving,
  busy,
  mode,
  showTutor,
  openMenuLabel,
  onOpenMenu,
  onOpenWorkspace,
  onSaveActive,
  onModeChange,
  onRun,
  onStop,
  onToggleTutor,
  onOpenSettings,
}: HeaderBarProps) {
  return (
    <header className="app-header">
      <div className="header-brand" title="CodeMentor Studio">
        <span className="brand-mark" aria-hidden="true">
          <Code2 size={14} strokeWidth={2.2} />
        </span>
        <span className="brand">CodeMentor Studio</span>
      </div>

      <nav className="header-menu" aria-label="应用菜单">
        {MENU_LABELS.map(label => (
          <button
            key={label}
            type="button"
            aria-haspopup="menu"
            aria-expanded={openMenuLabel === label}
            onMouseDown={event => {
              if (event.button === 0) event.preventDefault();
            }}
            onClick={event => onOpenMenu(label, event.currentTarget)}
          >
            {label}
          </button>
        ))}
      </nav>

      <div className="header-group file-tools">
        <button
          type="button"
          className="tool"
          aria-label="打开工程"
          title="打开工程 (Ctrl+O)"
          onClick={onOpenWorkspace}
          disabled={busy}
        >
          <FolderOpen size={16} />
          <span>打开工程</span>
        </button>
        <button
          type="button"
          className="tool"
          aria-label="保存"
          title="保存 (Ctrl+S)"
          disabled={!hasActiveTab || saving}
          onClick={onSaveActive}
        >
          <Save size={16} />
          <span>保存</span>
        </button>
      </div>

      <div className="header-context">
        {workspace && (
          <span className="header-project" title={workspace.root}>
            {workspace.name}
          </span>
        )}
      </div>

      <div className="header-group run-tools">
        <select
          aria-label="编译范围"
          value={mode}
          onChange={event => onModeChange(event.target.value as 'file' | 'project')}
          disabled={busy}
        >
          <option value="file">当前文件</option>
          <option value="project">整个工程</option>
        </select>
        <button
          type="button"
          className="tool build-tool"
          aria-label="编译"
          title="编译 (F7)"
          disabled={!hasActiveTab || busy}
          onClick={() => onRun('build')}
        >
          <Hammer size={15} />
          <span>编译</span>
        </button>
        <button
          type="button"
          className="icon-button run-tool"
          aria-label="普通运行"
          title="普通运行 (Ctrl+F5)"
          disabled={!hasActiveTab || busy}
          onClick={() => onRun('run')}
        >
          <Play size={14} fill="currentColor" />
        </button>
        <button
          type="button"
          className="run-button"
          aria-label="调试运行 F5"
          title="用 GDB 运行并捕获崩溃 (F5)，Shift+F5 定位崩溃行"
          disabled={!hasActiveTab || busy}
          onClick={() => onRun('debug')}
        >
          <Bug size={14} />
          <span>崩溃调试</span>
          <kbd>F5</kbd>
        </button>
        {busy && (
          <button
            type="button"
            className="icon-button stop-button"
            aria-label="停止运行"
            title="停止运行 (Ctrl+Shift+F5)"
            onClick={onStop}
          >
            <Square size={13} fill="currentColor" />
          </button>
        )}
      </div>

      <div className="header-group panel-tools">
        <button
          type="button"
          className={showTutor ? 'tutor-toggle on' : 'tutor-toggle'}
          aria-expanded={showTutor}
          aria-label="教学 AI"
          title="教学 AI"
          onClick={onToggleTutor}
        >
          <Bot size={16} />
          <span>教学 AI</span>
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="打开设置"
          title="设置 (Ctrl+,)"
          onClick={onOpenSettings}
        >
          <Settings2 size={17} />
        </button>
      </div>
    </header>
  );
}
