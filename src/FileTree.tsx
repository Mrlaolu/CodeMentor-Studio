import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { ChevronDown, ChevronRight, FileCode2, Folder } from 'lucide-react';
import { isHeaderFile } from '../shared/files';
import type { FileEntry } from '../shared/types';

function visibleRows(entries: FileEntry[], collapsed: Set<string>, depth = 0) {
  const rows: { entry: FileEntry; depth: number }[] = [];
  for (const entry of entries) {
    rows.push({ entry, depth });
    if (entry.children && !collapsed.has(entry.path)) {
      rows.push(...visibleRows(entry.children, collapsed, depth + 1));
    }
  }
  return rows;
}

interface FileTreeProps {
  entries: FileEntry[];
  active: string;
  selected: string[];
  filtered: boolean;
  onOpen: (path: string) => void;
  onSelect: (paths: string[]) => void;
  onMenu: (event: MouseEvent<HTMLElement>, entry?: FileEntry) => void;
  onCopy: () => void;
  onPaste: (entry?: FileEntry) => void;
  onDelete: () => void;
}

export default function FileTree({
  entries,
  active,
  selected,
  filtered,
  onOpen,
  onSelect,
  onMenu,
  onCopy,
  onPaste,
  onDelete,
}: FileTreeProps) {
  const [collapsed, setCollapsed] = useState(() => new Set<string>());
  const rows = useMemo(() => visibleRows(entries, collapsed), [entries, collapsed]);
  const selection = useMemo(() => new Set(selected), [selected]);
  const anchor = useRef('');

  function handleClick(event: MouseEvent, entry: FileEntry, index: number) {
    const additive = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      const start = selection.has(anchor.current) ? anchor.current : selected[0];
      const from = rows.findIndex(row => row.entry.path === start);
      if (from >= 0) {
        anchor.current = start;
        const range = rows.slice(Math.min(from, index), Math.max(from, index) + 1).map(row => row.entry.path);
        onSelect(additive ? [...new Set([...selected, ...range])] : range);
        return;
      }
    }
    anchor.current = entry.path;
    if (additive) {
      onSelect(selection.has(entry.path) ? selected.filter(p => p !== entry.path) : [...selected, entry.path]);
      return;
    }
    onSelect([entry.path]);
    if (event.shiftKey) return;
    if (!entry.directory) return onOpen(entry.path);

    const next = new Set(collapsed);
    if (!next.delete(entry.path)) next.add(entry.path);
    setCollapsed(next);
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (key === 'a') {
        anchor.current = rows[0]?.entry.path ?? '';
        onSelect(rows.map(row => row.entry.path));
      } else if (key === 'c' && selected.length) {
        onCopy();
      } else if (key === 'v') {
        onPaste(rows.find(row => row.entry.path === selected[0])?.entry);
      } else {
        return;
      }
    } else if (key === 'escape') {
      onSelect([]);
    } else if (key === 'delete' && selected.length) {
      if (!event.repeat) onDelete();
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div
      className="file-tree"
      tabIndex={0}
      role="group"
      aria-label="工程文件列表"
      onKeyDown={handleKeyDown}
      onClick={event => {
        if (event.target === event.currentTarget) onSelect([]);
      }}
      onContextMenu={event => onMenu(event)}
    >
      {rows.map(({ entry, depth }, index) => (
        <button
          type="button"
          key={entry.path}
          className={`tree-row ${selection.has(entry.path) ? 'selected' : ''} ${active === entry.path ? 'active' : ''}`}
          style={{ paddingLeft: 12 + depth * 15 }}
          title={entry.path}
          aria-haspopup="menu"
          aria-pressed={selection.has(entry.path)}
          aria-expanded={entry.directory ? !collapsed.has(entry.path) : undefined}
          onContextMenu={event => onMenu(event, entry)}
          onClick={event => handleClick(event, entry, index)}
        >
          {entry.directory ? (
            <>
              {collapsed.has(entry.path) ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
              <Folder size={15} className="folder-icon" />
            </>
          ) : (
            <>
              <span className="tree-spacer" />
              <FileCode2 size={15} className={isHeaderFile(entry.name) ? 'header-icon' : 'code-icon'} />
            </>
          )}
          <span>{entry.name}</span>
        </button>
      ))}
      {!rows.length && (
        <p className="empty-note">{filtered ? '没有匹配的文件' : '工程还是空的，创建第一个源文件。'}</p>
      )}
    </div>
  );
}
