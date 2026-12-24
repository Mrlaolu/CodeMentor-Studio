import { ojLabel, type OjProblemRef, type OjTutorRef } from '../../../shared/oj';
import type { TutorCodeAttachment, TutorMode, TutorSuggestion, TutorTurn } from '../../../shared/types';
import type { TutorPrompt } from '../../tutorPrompts';

export type PanelMode = Exclude<TutorMode, 'hint'>;

export const MODE_LABEL: Record<Exclude<PanelMode, 'chat' | 'diagnostics'>, string> = {
  concept: '概念讲解',
  selection: '讲解选区',
  revision: '生成修改建议',
};

export interface ProposedEdit {
  queryId: string;
  retryCaseId?: string;
  file: string;
  base: string;
  suggestion: TutorSuggestion;
}

export interface ProblemLookup {
  ref?: OjProblemRef;
  message?: string;
  waiting?: { text: string; prompt?: TutorPrompt };
}

export interface OjTutorDraft {
  problemId?: number | null;
  context: OjTutorRef;
  title: string;
  accepted?: boolean;
  hasSample: boolean;
}

export interface Turn extends TutorTurn {
  runEvidenceId?: string;
  state: 'streaming' | 'done' | 'error' | 'cancelled';
  statusText?: string;
  error?: string;
  edit?: ProposedEdit;
}

export interface ConversationView {
  id?: string;
  turns: Turn[];
}

export const EMPTY_VIEW: ConversationView = { turns: [] };

export interface ArchivedView extends ConversationView {
  context: string;
  cwd: string;
  scopeKey: string;
  problemKey?: string;
  copyFromGuest?: boolean;
}

export interface EditState {
  id: string;
  mode: PanelMode;
  draft: string;
  draftCode?: TutorCodeAttachment;
}

export const codeLabel = (code: TutorCodeAttachment) =>
  code.line === undefined ? `当前代码 · ${code.file}` : `选中代码 · ${code.file}:${code.line}`;

export function archiveProblem(key?: string): OjProblemRef | undefined {
  const problem = /^p(\d+)$/.exec(key ?? '');
  if (problem) return { id: Number(problem[1]) };
  const contest = /^c(\d+)-(\d+)$/.exec(key ?? '');
  return contest ? { contestId: Number(contest[1]), index: Number(contest[2]) } : undefined;
}

export function archiveProblemLabel(key?: string): string {
  const problem = archiveProblem(key);
  if (!problem) return '普通对话';
  return 'id' in problem ? `OJ 题库 #${problem.id}` : `竞赛 #${problem.contestId} · ${ojLabel(problem)} 题`;
}
