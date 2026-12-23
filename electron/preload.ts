import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopAPI, RunEvent, TutorEvent } from '../shared/types';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

function subscribe<T extends unknown[]>(channel: string, listener: (...args: T) => void): () => void {
  const wrapped = (_event: unknown, ...args: unknown[]) => listener(...(args as T));
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

const api: DesktopAPI = {
  oj: {
    account: () => invoke('oj:account'),
    login: (username, password) => invoke('oj:login', username, password),
    logout: () => invoke('oj:logout'),
    problems: (page, search) => invoke('oj:problems', page, search),
    contests: () => invoke('oj:contests'),
    contest: id => invoke('oj:contest', id),
    problem: ref => invoke('oj:problem', ref),
    image: path => invoke('oj:image', path),
    prepare: ref => invoke('oj:prepare', ref),
    submit: (ref, language, source, verification) => invoke('oj:submit', ref, language, source, verification),
    submissions: ref => invoke('oj:submissions', ref),
    follow: ref => invoke('oj:follow', ref),
    details: id => invoke('oj:details', id),
  },
  openOjWorkspace: () => invoke('oj:workspace'),
  setLearnerLevel: level => invoke('learning:level', level),
  profile: (action, id) => invoke('learning:profile', action, id),
  trackTask: file => ipcRenderer.send('learning:task', file),
  patch: (id, undo) => ipcRenderer.send('learning:patch', id, undo),
  cases: (file, save) => invoke('samples:cases', file, save),
  study: action => invoke('study:manage', action),
  bootstrap: () => invoke('app:bootstrap'),
  openWorkspace: recent => invoke('workspace:open', recent),
  openMenu: (label, left, bottom) => invoke('app:menu', label, left, bottom),
  completion: request => invoke('completion:request', request),
  completionStatus: () => invoke('completion:status'),
  browseClangd: () => invoke('completion:browse'),
  liveDiagnostics: request => invoke('completion:diagnostics', request),
  tutorConfig: value => invoke('tutor:config', value),
  tutorAsk: request => invoke('tutor:ask', request),
  tutorCancel: id => invoke('tutor:cancel', id),
  tutorHistory: problem => invoke('tutor:history', problem),
  tutorOpen: (id, problem) => invoke('tutor:open', id, problem),
  tutorArchive: problem => invoke('tutor:archive', problem),
  tutorArchiveOpen: (item, problem) => invoke('tutor:archive-open', item, problem),
  tutorArchiveResume: (item, problem, fileId) => invoke('tutor:archive-resume', item, problem, fileId),
  tutorClear: (id, problem) => invoke('tutor:clear', id, problem),
  onTutor: listener => subscribe<[TutorEvent]>('tutor:event', listener),
  tree: () => invoke('workspace:tree'),
  readFile: filePath => invoke('file:read', filePath),
  saveFile: (filePath, content, hash) => invoke('file:save', filePath, content, hash),
  createEntry: (filePath, directory) => invoke('file:create', filePath, directory),
  renameEntry: (filePath, target) => invoke('file:rename', filePath, target),
  copyEntry: (filePath, directory) => invoke('file:copy', filePath, directory),
  trashEntries: paths => invoke('file:trash', paths),
  history: filePath => invoke('file:history', filePath),
  settings: value => invoke('settings', value),
  compiler: () => invoke('compiler:detect'),
  browseCompiler: kind => invoke('compiler:browse', kind),
  run: request => invoke('run:start', request),
  debuggerInfo: () => invoke('debugger:detect'),
  browseDebugger: () => invoke('debugger:browse'),
  locateCrash: frameIndex => invoke('run:locate-crash', frameIndex),
  stdin: (text, end) => invoke('run:stdin', text, end),
  stop: () => invoke('run:stop'),
  events: () => invoke('events:list'),
  exportEvents: () => invoke('events:export'),
  clearEvents: () => invoke('events:clear'),
  learningSyncStatus: () => invoke('events:sync-status'),
  quit: () => invoke('app:quit'),
  setDirty: dirty => ipcRenderer.send('editor:dirty', dirty),
  recordEdit: (root, file, inserted, deleted) => ipcRenderer.send('learning:edit', root, file, inserted, deleted),
  onLearningRecord: listener => subscribe<[]>('learning:updated', listener),
  onAccountChanged: listener => subscribe<[string | null]>('oj:account-changed', listener),
  onRun: listener => subscribe<[RunEvent]>('run:event', listener),
  onCommand: listener => subscribe<[string]>('app:command', listener),
};

contextBridge.exposeInMainWorld('desktop', api);
