import type { FileData, FileEntry, Settings } from '../../../shared/types';

export type Tab = FileData & { saved: string; blocked?: boolean };
export type CompilerTab = 'log' | 'input' | 'diagnostics' | 'live' | 'runtime';
export type SidebarView = 'files' | 'history' | 'events' | 'oj';

export type FileModalState =
  | { type: 'new' | 'folder' | 'rename' | 'save-as'; value: string; path?: string }
  | { type: 'close'; path: string }
  | { type: 'restore'; content: string };

export interface FileMenuState {
  x: number;
  y: number;
  trigger: HTMLElement;
  entry?: FileEntry;
}

export const INITIAL_SETTINGS: Settings = {
  adaptiveTutor: true,
  classroomSync: true,
  autoSave: true,
  compilerCpp: '',
  compilerC: '',
  gdbPath: '',
  fontSize: 14,
  uiZoom: 100,
  uiFontSize: 13,
  completionEnabled: true,
  clangdPath: '',
  theme: 'light',
  timeoutMs: 10000,
  standard: 'c++17',
  recentWorkspaces: [],
};

export const isDirty = (tab: Tab) => tab.content !== tab.saved;

export const flattenEntries = (entries: FileEntry[]): FileEntry[] =>
  entries.flatMap(entry => (entry.directory ? [entry, ...flattenEntries(entry.children ?? [])] : [entry]));

export const containsPath = (root: string, target: string) => target === root || target.startsWith(`${root}/`);

export const parentFolder = (target: string) => target.slice(0, Math.max(0, target.lastIndexOf('/')));

// Folder operations already include their descendants.
export function selectionRoots(paths: string[]): string[] {
  const selected = new Set(paths);
  return paths.filter(target => {
    for (let parent = parentFolder(target); parent; parent = parentFolder(parent)) {
      if (selected.has(parent)) return false;
    }
    return true;
  });
}
