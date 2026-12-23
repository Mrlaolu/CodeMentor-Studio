import type { FixAttribution } from './study';
export type ConceptId =
  | 'init-boundary' | 'io-format' | 'array-index' | 'pointer-memory'
  | 'linked-list' | 'stack-queue' | 'tree-recursion' | 'graph-traversal';


export interface ConceptRecord {
  id: ConceptId;
  exposureCount: number;         // 涉及该概念的任务/检查次数（弱信号仅计此项，不扣掌握度）
  failureEpisodeCount: number;   // 触发高置信失败的不同修复过程（episodeId）数
  unassistedFixes: number;       // 本次过程未观察到 AI 求助即复测通过
  hintGuidedFixes: number;       // 本次过程求助 L1/L2 等提示、未采纳有效补丁即手改复测通过
  patchAssistedFixes: number;    // 本次过程应用（且未撤销）L3 补丁后复测通过
  mastery: number;               // [0.1, 0.95] 区间估计值
  lastUpdatedAt: string;         // 仅在有新有效证据更新掌握度时写入，单纯查看不重设
  dismissedAt?: string;          // 学生点击“已掌握/忽略”的时间戳
}

export interface EpisodicBugNote {
  id: string;
  episodeId?: string;
  conceptId: ConceptId;
  taskKind: 'oj' | 'local';      // 脱敏类别（不存本地绝对路径或自由文件名）
  taskRef?: string;              // 仅 OJ 题号如 "OJ #1004"，普通本地文件省略或写 "本地练习"
  signalCode: string;            // 枚举化客观证据编码（如 "sample-wrong-answer" / "sigsegv" / "compile-format"）
  resolved: boolean;
  fixAttribution?: FixAttribution;
  updatedAt: string;
}

export interface RecentQueryOutcome {
  queryId: string;
  action: 'edit' | 'check' | 'query';
  quickFollowup: boolean;        // 回复后 30 秒内直接追问且期间无同任务编辑/检查
  at: string;
}

export interface HelpSeekingProfile {
  totalQueries: number;
  conceptQueries: number;
  quickFollowupCount: number;
  editFirstOutcomes: number;
  checkFirstOutcomes: number;
  queryFirstOutcomes: number;
  patchAppliedCount: number;
  patchUndoneCount: number;
  patchRecheckedCount: number;
  patchRecheckedPassCount: number;
  recentOutcomes: RecentQueryOutcome[]; // 滑动窗口：仅保留最近 20 条有可观察首个动作的有效题目回复（排除概念/失败/取消）
}

export const learnerLevels = { beginner: '入门练习', developing: '常规练习', independent: '自主刷题' } as const;
export type LearnerLevel = keyof typeof learnerLevels;
export interface FoundationSignals {
  basicIoBuilt: number;
  basicIoPassed: number;
  basicLoopBuilt: number;
  basicLoopPassed: number;
}
export interface LearnerProfile {
  level?: LearnerLevel;
  foundation?: FoundationSignals;
  version: 1;
  ruleVersion: 1;
  updatedAt: string;
  concepts: Record<ConceptId, ConceptRecord>;
  seenEvidenceKeys: string[];    // 固定上限 100 条的 FIFO 已处理证据去重索引（防止 A->B->A 非相邻重复）
  recentEpisodes: EpisodicBugNote[]; // 最多保留最近 12 条，FIFO 淘汰
  helpSeeking: HelpSeekingProfile;
  oj?: { submissions: number; accepted: number };
}

export const conceptNames: Record<ConceptId,string> = {
  'init-boundary':'初始化与边界', 'io-format':'输入输出格式', 'array-index':'下标与循环',
  'pointer-memory':'指针与内存', 'linked-list':'链表', 'stack-queue':'栈与队列',
  'tree-recursion':'树与递归', 'graph-traversal':'图遍历',
};
export const conceptIds = Object.keys(conceptNames) as ConceptId[];
export const rules = {
  version: 1, initial: 0.5, min: 0.1, max: 0.95, halfLifeDays: 14,
  failure: -0.12, unassisted: 0.15, 'hint-guided': 0.10, 'patch-assisted': 0.04,
  weak: 0.45, minFailures: 2, window: 20, minOutcomes: 4, quickRatio: 0.4, seen: 100, notes: 12,
} as const;
export function effectiveMastery(record: ConceptRecord, now = Date.now()) {
  const days = Math.max(0, now - Date.parse(record.lastUpdatedAt)) / 86400000;
  return rules.initial + (record.mastery - rules.initial) * Math.pow(0.5, days / rules.halfLifeDays);
}
