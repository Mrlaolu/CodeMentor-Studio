import type { RunEvent } from './types';
export type LearningState = 'repeated-failure' | 'debugging' | 'rechecked' | 'quick-followup' | 'testing' | 'editing' | 'insufficient';

export const learningStates: Record<LearningState, { title: string; guidance: string }> = {
  'repeated-failure': { title: '修改后仍遇到失败', guidance: '结合当前证据缩小到一个可能原因，给一个最小复现实例或具体检查步骤。' },
  debugging: { title: '正在排查失败', guidance: '联系最近失败的检查，说明下一步应观察哪个变量、诊断或输出。' },
  rechecked: { title: '修改后复测成功', guidance: '结合刚通过的检查解释原因，并给一个边界用例让学生验证。' },
  'quick-followup': { title: '回复后直接追问', guidance: '先正面回答追问，换一个小例子说明，再给一个可以马上尝试的步骤。' },
  testing: { title: '已做本地检查', guidance: '结合已经执行的检查解释结果，建议一个有区别的测试。' },
  editing: { title: '已编辑代码', guidance: '围绕当前实现挑一个小输入，让学生先预测一个关键变量的变化。' },
  insufficient: { title: '观察信息较少', guidance: '按问题本身回答，必要时询问预期行为。' },
};

export interface LearningMetrics {
  edits: number;
  inserted: number;
  deleted: number;
  buildChecks: number;
  runChecks: number;
  sampleChecks: number;
  failures: number;
  maxFailureStreak: number;
  editsAfterFailure: number;
  failedRechecks: number;
  successfulRechecks: number;
  firstErrorToEditSec: number | null;
  observedSpanSec: number;
  sinceReplySec: number | null;
}
export interface LearningSample {
  kind: 'sample';
  version: 1;
  sequenceId: string;
  sampleId: string;
  state: LearningState;
  lastVerdict: NonNullable<RunEvent['verdict']> | null;
  metrics: LearningMetrics;
}
export interface LearningOutcome {
  kind: 'outcome';
  version: 1;
  sampleId: string;
  nextAction: 'edit' | 'check' | 'query';
}
export type LearningRecord = LearningSample | LearningOutcome;
