import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopAPI, RunEvent, TutorEvent } from '../shared/types';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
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
  cases: (file,save) => invoke('samples:cases',file,save),
  study: action => invoke('study:manage', action),
  bootstrap: () => invoke('app:bootstrap'), openWorkspace: recent => invoke('workspace:open', recent),
  openMenu: (label, left, bottom) => invoke('app:menu', label, left, bottom),
  completion: request=>invoke('completion:request',request), completionStatus:()=>invoke('completion:status'), browseClangd:()=>invoke('completion:browse'),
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
  onTutor: listener => {
    const wrapped = (_: unknown, event: TutorEvent) => listener(event);
    ipcRenderer.on('tutor:event', wrapped);
    return () => ipcRenderer.removeListener('tutor:event', wrapped);
  },
  tree: () => invoke('workspace:tree'),
  readFile: p => invoke('file:read', p), saveFile: (p,c,h) => invoke('file:save', p,c,h),
  createEntry: (p,d) => invoke('file:create', p,d), renameEntry: (p,t) => invoke('file:rename', p,t),
  copyEntry: (p, directory) => invoke('file:copy', p, directory),
  trashEntries: paths => invoke('file:trash', paths), history: p => invoke('file:history', p),
  settings: value => invoke('settings', value), compiler: () => invoke('compiler:detect'),
  browseCompiler: kind => invoke('compiler:browse', kind), run: request => invoke('run:start', request),
  debuggerInfo: () => invoke('debugger:detect'), browseDebugger: () => invoke('debugger:browse'),
  locateCrash: frameIndex => invoke('run:locate-crash', frameIndex),
  stdin: (text,end) => invoke('run:stdin', text,end), stop: () => invoke('run:stop'),
  events: () => invoke('events:list'), exportEvents: () => invoke('events:export'), clearEvents: () => invoke('events:clear'),
  learningSyncStatus: () => invoke('events:sync-status'),
  quit: () => invoke('app:quit'),
  setDirty: dirty => ipcRenderer.send('editor:dirty', dirty),
  recordEdit: (root, file, inserted, deleted) => ipcRenderer.send('learning:edit', root, file, inserted, deleted),
  onLearningRecord: listener => {
    const updated = () => listener();
    ipcRenderer.on('learning:updated', updated);
    return () => ipcRenderer.removeListener('learning:updated', updated);
  },
  onAccountChanged: listener => {
    const notify = (_: unknown, account: string | null) => listener(account);
    ipcRenderer.on('oj:account-changed', notify);
    return () => ipcRenderer.removeListener('oj:account-changed', notify);
  },
  onRun: listener => { const wrapped = (_: unknown, e: RunEvent) => listener(e); ipcRenderer.on('run:event', wrapped); return () => ipcRenderer.removeListener('run:event', wrapped); },
  onCommand: listener => { const wrapped = (_: unknown, command: string) => listener(command); ipcRenderer.on('app:command', wrapped); return () => ipcRenderer.removeListener('app:command', wrapped); },
};
contextBridge.exposeInMainWorld('desktop', api);
