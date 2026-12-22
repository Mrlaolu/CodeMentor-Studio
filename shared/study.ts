import type { TutorMode, TutorStage } from './types';

export type StudyCondition = 'A' | 'B' | 'control';
export type FixAttribution = 'unassisted' | 'hint-guided' | 'patch-assisted' | 'unknown';
type QueryLink = { queryId: string; episodeId?: string };
export type StudyEvent =
  | QueryLink & { type: 'study.query'; behaviorIncluded: boolean; profileIncluded: boolean; tutorMode: TutorMode;
      stage?: TutorStage; hasLocalSample: boolean; profileRuleVersion: number; replyStatus: 'done' | 'error' | 'cancelled';
      sentAt?: string; repliedAt: string; conversationId?: string; turnId?: string }
  | QueryLink & { type: 'study.turn_end'; firstAction: 'edit' | 'check' | 'query' | 'none'; firstActionDelayMs: number | null;
      manualEdit: boolean; quickFollowup: boolean; endReason: 'action' | 'next-query' | 'timeout' | 'reset' }
  | QueryLink & { type: 'study.patch'; patchApplied: boolean; patchUndone: boolean; sameCheckRetried: boolean;
      conversationId?: string; turnId?: string; taskId?: string; sameCheckPassed: boolean; timeToPassMs?: number }
  | { type: 'study.episode_end'; episodeId: string; fixAttribution: FixAttribution;
      endReason: 'passed' | 'switched' | 'timeout' | 'reset' };
