import type { OjAPI, OjProblemRef, OjTutorRef } from './oj';
import type { LearningRecord } from './learning';
import type { ConceptId, LearnerLevel, LearnerProfile } from './profile';
import type { SampleCase } from './sample';

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; code?: string };

export interface FileEntry {
  path: string;
  name: string;
  directory: boolean;
  children?: FileEntry[];
}

export interface FileData {
  path: string;
  content: string;
  hash: string;
}

export interface WorkspaceInfo {
  root: string;
  name: string;
  tree: FileEntry[];
  trusted: boolean;
}

export interface Snapshot {
  id: string;
  time: string;
  hash: string;
  content: string;
}

export interface Settings {
  adaptiveTutor?: boolean;
  classroomSync?: boolean;
  semanticGuardrail?: boolean;
  cStandard?: 'c11' | 'c17';
  compilerCpp: string;
  compilerC: string;
  gdbPath: string;
  autoSave: boolean;
  fontSize: number;
  uiZoom: number;
  uiFontSize: number;
  completionEnabled: boolean;
  clangdPath: string;
  explorerWidth?: number;
  studyWidth?: number;
  compilerHeight?: number;
  theme: 'dark' | 'light';
  timeoutMs: number;
  standard: 'c++17' | 'c++20' | 'c++23';
  recentWorkspaces: string[];
  lastWorkspace?: string;
}

export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'note';
  message: string;
}

export interface RunRequest {
  cases?: SampleCase[];
  caseScope?: string;
  file: string;
  mode: 'file' | 'project';
  action: 'build' | 'run' | 'test' | 'debug';
  stdin: string;
  expected?: string;
  execution?: 'console' | 'capture';
  closeInput?: boolean;
}

export interface RuntimeFrame {
  functionName: string;
  file?: string;
  line?: number;
  column?: number;
}

export interface RuntimeFailure {
  source: 'gdb' | 'process';
  kind: 'signal' | 'exit-code' | 'launch-error';
  message: string;
  signal?: string;
  exitCode: number | null;
  stack: RuntimeFrame[];
}

export interface RunEvent {
  caseId?: string;
  stdout?: string;
  stderr?: string;
  runEvidenceId?: string;
  sampleTooLarge?: boolean;
  kind: 'case' | 'output' | 'phase' | 'console' | 'done';
  stream?: 'stdout' | 'stderr' | 'system';
  text?: string;
  consolePid?: number;
  consoleTitle?: string;
  phase?: 'compiling' | 'starting' | 'running';
  diagnostics?: Diagnostic[];
  exitCode?: number | null;
  runtimeFailure?: RuntimeFailure;
  durationMs?: number;
  verdict?:
    | 'built'
    | 'passed'
    | 'wrong-answer'
    | 'finished'
    | 'compile-error'
    | 'runtime-error'
    | 'timeout'
    | 'stopped'
    | 'output-limit';
}

export interface ToolInfo {
  path: string;
  version: string;
}

export interface CompilerInfo {
  cpp: ToolInfo | null;
  c: ToolInfo | null;
}

export interface CompletionRequest {
  file: string;
  content: string;
  line: number;
  column: number;
}

export interface LiveDiagnostic extends Diagnostic {
  endLine: number;
  endColumn: number;
}

export interface CompletionItem {
  label: string;
  insertText: string;
  detail?: string;
  kind?: number;
  snippet?: boolean;
  sortText?: string;
  range?: {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  };
}

export interface CompletionStatus {
  state: 'disabled' | 'ready' | 'starting' | 'missing' | 'error';
  path: string;
  message: string;
}

export interface LearningEvent {
  time: string;
  type: string;
  file?: string;
  detail: string;
  learning?: LearningRecord;
}

export interface LearningSyncStatus {
  available: boolean;
  signedIn: boolean;
  pending: number;
  retrying: boolean;
  quarantined?: number;
}

export interface Example {
  id: string;
  name: string;
  subtitle: string;
  files: Record<string, string>;
  input: string;
  output: string;
  statement: string;
  skills: string[];
}

export type TutorMode = 'concept' | 'chat' | 'selection' | 'diagnostics' | 'hint' | 'revision';
export type TutorStage = 'L1_HINT' | 'L2_EVIDENCE' | 'L3_PATCH' | 'CONSOLIDATE';
export type TutorGuidance = 'explore' | 'respond' | 'verify';
export type HintLevel = 1 | 2 | 3;
export type TutorProtocol = 'openai-completions' | 'openai-responses';

export interface TutorConfig {
  endpoint: string;
  model: string;
  protocol: TutorProtocol;
  hasKey: boolean;
}

export interface TutorConfigUpdate {
  endpoint: string;
  model: string;
  protocol?: TutorProtocol;
  key?: string;
  clearKey?: boolean;
}

export interface TutorMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface TutorConversationInfo {
  id: string;
  title: string;
  updatedAt: string;
}

export interface TutorArchiveItem extends TutorConversationInfo {
  scopeKey: string;
  context: string;
  cwd: string;
  problemKey?: string;
  copyFromGuest?: boolean;
}

export interface TutorResume {
  conversation: TutorConversation;
  problem?: { ref: OjProblemRef; problemId: number | null; title: string; hasSample: boolean };
}

export interface TutorCodeAttachment {
  file: string;
  text: string;
  line?: number;
}

export interface SandboxCheck {
  mode: 'compile' | 'run' | 'debug';
  stdin: string;
  code?: string;
  line?: number;
  replyOffset?: number;
  result?: string;
  inputOrigin?: 'question' | 'sample' | 'local' | 'trial' | 'empty';
  hiddenTest?: boolean;
}

export interface TutorUsage {
  input: number;
  output: number;
  reasoning?: number;
  tokensPerSecond?: number;
}

export type CodeShape = 'absent' | 'selection' | 'empty' | 'skeleton' | 'partial';
export type EvidenceState = 'none' | 'local-fail' | 'local-pass' | 'oj-fail' | 'oj-pass';
export type TeacherPosture = 'DIAGNOSE' | 'SYNTAX_TEACH' | 'SOCRATIC_GUIDE' | 'PATCH_RECHECK' | 'CONSOLIDATE';

export interface TeachingContext {
  deadlockEscape?: boolean;
  posture?: TeacherPosture;
  codeShape?: CodeShape;
  evidenceState?: EvidenceState;
}

export interface TutorTurn extends TeachingContext {
  id: string;
  label: string;
  question: string;
  mode: TutorMode;
  reply: string;
  thinking?: string;
  usage?: TutorUsage;
  code?: TutorCodeAttachment;
  checks?: SandboxCheck[];
  stage?: TutorStage;
  observation?: string;
  suggestedInput?: string;
  profileIncluded?: boolean;
  profileRuleVersion?: number;
  choices?: string[];
  submissionId?: number;
}

export interface TutorConversation {
  id: string;
  turns: TutorTurn[];
}

export interface TutorRequest {
  refreshProblem?: boolean;
  guidance?: TutorGuidance;
  activityFile?: string;
  id: string;
  mode: TutorMode;
  question: string;
  label?: string;
  conversationId?: string;
  editTurnId?: string;
  file?: string;
  source?: string;
  selection?: { text: string; line: number };
  exampleId?: string;
  level?: HintLevel;
  includeEvidence?: boolean;
  runEvidenceId?: string;
  oj?: OjTutorRef;
}

export interface TutorSuggestion {
  before: string;
  replacement: string;
  explanation: string;
}

export type TutorEvent =
  | ({ id: string; kind: 'stage'; stage: TutorStage; observation?: string } & TeachingContext)
  | { id: string; kind: 'status'; phase: 'sandbox' | 'generating' | 'checking' | 'rewriting'; text: string }
  | { id: string; kind: 'sandbox'; checks: SandboxCheck[] }
  | { id: string; kind: 'thinking'; text: string }
  | { id: string; kind: 'delta'; text: string }
  | {
      id: string;
      kind: 'done';
      queryId?: string;
      retryCaseId?: string;
      conversationId: string;
      turnId: string;
      suggestion?: TutorSuggestion;
      usage?: TutorUsage;
      choices?: string[];
      suggestedInput?: string;
    }
  | { id: string; kind: 'error'; message: string; usage?: TutorUsage }
  | { id: string; kind: 'cancelled' };

export interface DesktopAPI {
  profile(action?: 'dismiss' | 'restore' | 'clear', id?: ConceptId): Promise<Result<LearnerProfile & { cleared?: boolean }>>;
  setLearnerLevel(level: LearnerLevel): Promise<Result<void>>;
  trackTask(file: string): void;
  patch(queryId: string, undo: boolean): void;
  cases(
    file: string,
    save?: { scope: string; cases: SampleCase[] },
  ): Promise<Result<{ scope: string; cases: SampleCase[]; recovered?: boolean }>>;
  study(action?: 'export' | 'clear'): Promise<Result<string>>;
  oj: OjAPI;
  openOjWorkspace(): Promise<Result<WorkspaceInfo>>;
  bootstrap(): Promise<Result<{ settings: Settings; version: string }>>;
  openMenu(label: string, left: number, bottom: number): Promise<Result<void>>;
  openWorkspace(recent?: string): Promise<Result<WorkspaceInfo | null>>;
  tree(): Promise<Result<FileEntry[]>>;
  readFile(path: string): Promise<Result<FileData>>;
  saveFile(path: string, content: string, expectedHash: string): Promise<Result<FileData>>;
  createEntry(path: string, directory: boolean): Promise<Result<void>>;
  renameEntry(path: string, target: string): Promise<Result<void>>;
  copyEntry(path: string, directory: string): Promise<Result<string>>;
  trashEntries(paths: string[]): Promise<Result<{ removed: string[]; error?: string }>>;
  history(path: string): Promise<Result<Snapshot[]>>;
  settings(value?: Partial<Settings>): Promise<Result<Settings>>;
  compiler(): Promise<Result<CompilerInfo>>;
  completion(request: CompletionRequest): Promise<Result<CompletionItem[]>>;
  completionStatus(): Promise<Result<CompletionStatus>>;
  liveDiagnostics(request: Pick<CompletionRequest, 'file' | 'content'>): Promise<Result<LiveDiagnostic[]>>;
  browseClangd(): Promise<Result<string | null>>;
  tutorConfig(value?: TutorConfigUpdate): Promise<Result<TutorConfig>>;
  tutorAsk(request: TutorRequest): Promise<Result<void>>;
  tutorCancel(id: string): Promise<Result<void>>;
  tutorHistory(problem?: OjProblemRef): Promise<Result<TutorConversationInfo[]>>;
  tutorOpen(id: string, problem?: OjProblemRef): Promise<Result<TutorConversation>>;
  tutorArchive(problem?: OjProblemRef): Promise<Result<TutorArchiveItem[]>>;
  tutorArchiveOpen(
    item: Pick<TutorArchiveItem, 'id' | 'scopeKey'>,
    problem?: OjProblemRef,
  ): Promise<Result<{ conversation: TutorConversation; active: boolean }>>;
  tutorArchiveResume(
    item: Pick<TutorArchiveItem, 'id' | 'scopeKey' | 'copyFromGuest'>,
    problem?: OjProblemRef,
    fileId?: number,
  ): Promise<Result<TutorResume>>;
  tutorClear(id: string, problem?: OjProblemRef): Promise<Result<boolean>>;
  onTutor(listener: (event: TutorEvent) => void): () => void;
  browseCompiler(kind: 'cpp' | 'c'): Promise<Result<string | null>>;
  debuggerInfo(): Promise<Result<ToolInfo | null>>;
  browseDebugger(): Promise<Result<string | null>>;
  run(request: RunRequest): Promise<Result<void>>;
  locateCrash(frameIndex?: number): Promise<Result<{ frame: RuntimeFrame; failure: RuntimeFailure }>>;
  stdin(text: string, end?: boolean): Promise<Result<void>>;
  stop(): Promise<Result<void>>;
  events(): Promise<Result<LearningEvent[]>>;
  learningSyncStatus(): Promise<Result<LearningSyncStatus>>;
  recordEdit(root: string, file: string, inserted: number, deleted: number): void;
  onLearningRecord(listener: () => void): () => void;
  onAccountChanged(listener: (account: string | null) => void): () => void;
  exportEvents(): Promise<Result<boolean>>;
  clearEvents(): Promise<Result<boolean>>;
  quit(): Promise<Result<void>>;
  setDirty(dirty: boolean): void;
  onRun(listener: (event: RunEvent) => void): () => void;
  onCommand(listener: (command: string) => void): () => void;
}
