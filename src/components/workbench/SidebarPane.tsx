import type { MouseEvent } from 'react';
import {
  ChevronDown,
  FilePlus2,
  Files,
  Folder,
  FolderPlus,
  History,
  ListChecks,
  RefreshCw,
  Search,
  Trophy,
} from 'lucide-react';
import type { DesktopAPI, FileEntry, Settings, Snapshot, WorkspaceInfo } from '../../../shared/types';
import FileTree from '../../FileTree';
import LearningPanel from '../../LearningPanel';
import type { SidebarView } from './workbenchTypes';

interface SidebarPaneProps {
  api: DesktopAPI;
  sidebar: SidebarView;
  workspace: WorkspaceInfo | null;
  settings: Settings;
  treeEntries: FileEntry[];
  activePath: string;
  selected: string[];
  filter: string;
  busy: boolean;
  history: Snapshot[];
  snapshot: Snapshot | null;
  studyCondition: string;
  eventRevision: number;
  ojAccountRevision: number;
  onSelectSidebar: (next: SidebarView) => void;
  onOjNavigatorRef: (node: HTMLElement | null) => void;
  onRefresh: () => void;
  onFilterChange: (value: string) => void;
  onSelectEntries: (paths: string[]) => void;
  onShowFileMenu: (event: MouseEvent<HTMLElement>, entry?: FileEntry) => void;
  onOpenFile: (path: string) => void;
  onOpenWorkspace: (recent: string) => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  onCopy: () => void;
  onPaste: (entry?: FileEntry) => void;
  onDelete: () => void;
  onSelectSnapshot: (snapshot: Snapshot) => void;
  notify: (message: string, error?: boolean) => void;
}

const HEADING_LABEL: Record<Exclude<SidebarView, 'oj'>, string> = {
  files: '资源管理器',
  history: '版本历史',
  events: '学习记录',
};

export default function SidebarPane({
  api,
  sidebar,
  workspace,
  settings,
  treeEntries,
  activePath,
  selected,
  filter,
  busy,
  history,
  snapshot,
  studyCondition,
  eventRevision,
  ojAccountRevision,
  onSelectSidebar,
  onOjNavigatorRef,
  onRefresh,
  onFilterChange,
  onSelectEntries,
  onShowFileMenu,
  onOpenFile,
  onOpenWorkspace,
  onNewFile,
  onNewFolder,
  onCopy,
  onPaste,
  onDelete,
  onSelectSnapshot,
  notify,
}: SidebarPaneProps) {
  return (
    <>
      <nav className="activity-rail" aria-label="工作区导航">
        <button
          type="button"
          className={sidebar === 'files' ? 'active' : ''}
          aria-label="工程文件"
          title="工程文件"
          onClick={() => onSelectSidebar('files')}
        >
          <Files size={18} strokeWidth={1.85} />
        </button>
        <button
          type="button"
          className={sidebar === 'oj' ? 'active' : ''}
          aria-label="校内 OJ"
          title="校内 OJ"
          onClick={() => onSelectSidebar('oj')}
        >
          <Trophy size={18} strokeWidth={1.85} />
        </button>
        <button
          type="button"
          className={sidebar === 'history' ? 'active' : ''}
          aria-label="版本历史"
          title="版本历史"
          onClick={() => onSelectSidebar('history')}
        >
          <History size={18} strokeWidth={1.85} />
        </button>
        <button
          type="button"
          className={sidebar === 'events' ? 'active' : ''}
          aria-label="学习记录"
          title="学习记录"
          onClick={() => onSelectSidebar('events')}
        >
          <ListChecks size={18} strokeWidth={1.85} />
        </button>
      </nav>

      <aside className="explorer" id="workbench-explorer">
        {sidebar === 'oj' ? (
          <div className="oj-navigator" ref={onOjNavigatorRef} />
        ) : (
          <div className="panel-heading">
            <span>{HEADING_LABEL[sidebar]}</span>
            <button type="button" className="icon-button" aria-label="刷新面板" onClick={onRefresh}>
              <RefreshCw size={13} />
            </button>
          </div>
        )}

        {sidebar === 'files' && (
          <>
            {workspace ? (
              <>
                <div className="project-caption" onContextMenu={event => onShowFileMenu(event)}>
                  <ChevronDown size={13} />
                  <span title={workspace.root}>{workspace.name}</span>
                  <span className="spacer" />
                  <button
                    type="button"
                    aria-label="新建文件"
                    title="新建文件"
                    disabled={busy}
                    onClick={onNewFile}
                  >
                    <FilePlus2 size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="新建文件夹"
                    title="新建文件夹"
                    disabled={busy}
                    onClick={onNewFolder}
                  >
                    <FolderPlus size={14} />
                  </button>
                </div>
                <div className="tree-filter">
                  <Search size={13} />
                  <input
                    aria-label="筛选工程文件"
                    placeholder="筛选文件…"
                    value={filter}
                    onChange={event => onFilterChange(event.target.value)}
                  />
                </div>
                <FileTree
                  key={workspace.root}
                  entries={treeEntries}
                  active={activePath}
                  selected={selected}
                  filtered={Boolean(filter)}
                  onSelect={onSelectEntries}
                  onMenu={onShowFileMenu}
                  onOpen={onOpenFile}
                  onCopy={onCopy}
                  onPaste={onPaste}
                  onDelete={onDelete}
                />
              </>
            ) : (
              settings.recentWorkspaces.length > 0 && (
                <div className="explorer-recent" role="group" aria-label="最近工程">
                  {settings.recentWorkspaces.map(recentPath => (
                    <button
                      type="button"
                      className="recent-project"
                      key={recentPath}
                      title={recentPath}
                      onClick={() => onOpenWorkspace(recentPath)}
                    >
                      <Folder size={14} />
                      {recentPath.split(/[\\/]/).at(-1)}
                    </button>
                  ))}
                </div>
              )
            )}
          </>
        )}

        {sidebar === 'history' && (
          <div className="sidebar-scroll">
            <p className="empty-note">
              {activePath || '先打开一个文件'}
              <br />
              每个文件保留最近 30 个保存版本。
            </p>
            {history.length ? (
              history.map((item, index) => (
                <button
                  type="button"
                  key={item.id}
                  className={`history-item ${snapshot?.id === item.id ? 'selected' : ''}`}
                  onClick={() => onSelectSnapshot(item)}
                >
                  <History size={14} />
                  <span>
                    {new Date(item.time).toLocaleString('zh-CN')}
                    <small>
                      {item.hash.slice(0, 8)} {index === 0 ? '· 最近保存' : ''}
                    </small>
                  </span>
                </button>
              ))
            ) : (
              <div className="empty-note">保存代码修改后，可在此对比历史版本。</div>
            )}
          </div>
        )}

        {sidebar === 'events' && (
          <LearningPanel
            api={api}
            syncing={settings.classroomSync !== false}
            condition={studyCondition}
            notify={notify}
            revision={eventRevision}
            accountRevision={ojAccountRevision}
          />
        )}
      </aside>
    </>
  );
}
