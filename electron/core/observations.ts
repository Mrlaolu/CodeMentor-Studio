import { randomUUID } from 'node:crypto';
import { rules, type ConceptId, type LearnerLevel } from '../../shared/profile';
import type { StudyEvent } from '../../shared/study';
import type { RunEvent, TeachingContext, TutorEvent, TutorMode, TutorRequest, TutorStage } from '../../shared/types';
import { classify, Profiles } from './learner-profile';
import { inactivityLimitMs, quickFollowupMs } from './learning';
import { isDialogueResponse } from './pedagogy';
import { StudyLog } from './study';
import { hashText } from './workspace';

type TrackedPatch = Extract<StudyEvent, { type: 'study.patch' }> & { appliedAt: number };

interface FailureEpisode {
  id: string;
  key: string;
  fingerprint: string;
  lastAt: number;
  charged: Set<ConceptId>;
  guided: boolean;
  patches: TrackedPatch[];
  caseId?: string;
}

type ActiveTurn = TeachingContext & {
  conversationId?: string;
  key: string;
  queryId: string;
  episodeId?: string;
  at: number;
};

type TrackedSuggestion = ActiveTurn & { conversationId: string; turnId: string };

const TURN_TIMEOUT_MS = 5 * 60_000;

// A reply's first action and the resolution of a failure have different lifetimes.
export class Observations {
  private turn?: ActiveTurn;
  private episode?: FailureEpisode;
  private generation = 0;
  private readonly suggestions = new Map<string, TrackedSuggestion>();
  private readonly patches = new Map<string, TrackedPatch>();
  private readonly pending = new Set<() => void>();

  constructor(
    readonly profiles: Profiles,
    private readonly study: StudyLog,
    private readonly now = Date.now,
  ) {}

  get activeFingerprint(): string | undefined {
    return this.episode?.fingerprint;
  }

  reset(): void {
    for (const cancel of this.pending) cancel();
    this.finishTurn('none', 'reset');
    this.endEpisode('reset');
    this.suggestions.clear();
    this.patches.clear();
    this.generation++;
  }

  expire(): void {
    const current = this.now();
    if (this.turn && current - this.turn.at >= TURN_TIMEOUT_MS) this.finishTurn('none', 'timeout');
    if (this.episode && current - this.episode.lastAt >= inactivityLimitMs) this.endEpisode('timeout');
  }

  switchTask(key: string): void {
    this.expire();
    if (this.episode && this.episode.key !== key) this.endEpisode('switched');
    if (this.turn && this.turn.key !== key) this.finishTurn('none', 'reset');
  }

  action(key: string, action: 'edit' | 'query' | 'check'): void {
    this.switchTask(key);
    if (this.episode) this.episode.lastAt = this.now();
    this.finishTurn(action, action === 'query' ? 'next-query' : 'action');
  }

  private finishTurn(
    action: 'edit' | 'query' | 'check' | 'none',
    endReason: 'reset' | 'timeout' | 'action' | 'next-query',
    request?: TutorRequest,
  ): void {
    const turn = this.turn;
    if (!turn) return;
    this.turn = undefined;

    const delay = Math.max(0, this.now() - turn.at);
    const quickFollowup = action === 'query' && delay <= quickFollowupMs;
    const eligible =
      turn.codeShape === 'partial' &&
      (turn.posture === 'SOCRATIC_GUIDE' || turn.posture === 'PATCH_RECHECK' || turn.posture === 'CONSOLIDATE');
    const excludedFromDependency =
      !eligible ||
      (Boolean(request) &&
        (request!.conversationId !== turn.conversationId ||
          Boolean(request!.editTurnId) ||
          isDialogueResponse(request!, turn.posture)));

    if (action !== 'none') {
      const help = this.profiles.data.helpSeeking;
      const counter =
        action === 'edit' ? 'editFirstOutcomes' : action === 'check' ? 'checkFirstOutcomes' : 'queryFirstOutcomes';
      help[counter]++;
      if (!excludedFromDependency) {
        if (quickFollowup) help.quickFollowupCount++;
        help.recentOutcomes.push({
          queryId: turn.queryId,
          action,
          quickFollowup,
          at: new Date(this.now()).toISOString(),
        });
        if (help.recentOutcomes.length > rules.window) help.recentOutcomes.shift();
      }
      this.profiles.save();
    }

    this.study.append({
      type: 'study.turn_end',
      queryId: turn.queryId,
      episodeId: turn.episodeId,
      firstAction: action,
      firstActionDelayMs: action === 'none' ? null : delay,
      manualEdit: action === 'edit',
      quickFollowup,
      excludedFromDependency,
      endReason,
    });
  }

  beginQuery(
    key: string,
    mode: TutorMode,
    queryId: string,
    hasLocalSample: boolean,
    request?: TutorRequest,
    learnerLevel?: LearnerLevel,
  ) {
    const generation = this.generation;
    const sentAt = new Date(this.now()).toISOString();
    const isConcept = mode === 'concept';
    if (!isConcept) {
      this.switchTask(key);
      if (this.episode) this.episode.lastAt = this.now();
      this.finishTurn('query', 'next-query', request);
    }

    const context: TeachingContext = {};
    const episode = isConcept ? undefined : this.episode;
    const episodeId = episode?.id;
    let stage: TutorStage | undefined;
    let finished = false;
    const flags: Partial<Extract<StudyEvent, { type: 'study.query' }>> & {
      behaviorIncluded: boolean;
      profileIncluded: boolean;
    } = { behaviorIncluded: false, profileIncluded: false };

    const emit = (event: TutorEvent) => {
      if (finished || generation !== this.generation) return;
      if (event.kind === 'stage') {
        stage = event.stage;
        context.posture = event.posture;
        context.deadlockEscape = event.deadlockEscape;
        context.codeShape = event.codeShape;
        context.evidenceState = event.evidenceState;
      }
      if (event.kind !== 'done' && event.kind !== 'cancelled' && event.kind !== 'error') return;

      finished = true;
      this.pending.delete(cancel);
      const at = this.now();
      const saved = event.kind === 'done' ? { conversationId: event.conversationId, turnId: event.turnId } : undefined;
      this.study.append({
        type: 'study.query',
        queryId,
        episodeId,
        sentAt,
        tutorMode: mode,
        ...flags,
        stage,
        hasLocalSample,
        teacherPosture: context.posture,
        deadlockEscape: context.deadlockEscape,
        codeShape: context.codeShape,
        evidenceState: context.evidenceState,
        learnerLevel,
        profileRuleVersion: rules.version,
        replyStatus: event.kind,
        repliedAt: new Date(at).toISOString(),
        ...saved,
      });

      if (event.kind !== 'done') return;
      const help = this.profiles.data.helpSeeking;
      if (isConcept) {
        help.conceptQueries++;
      } else {
        help.totalQueries++;
        if (episode && this.episode === episode) {
          episode.guided = true;
          episode.lastAt = at;
        }
        this.turn = { key, queryId, episodeId, at, ...context, conversationId: saved?.conversationId };
        if (event.suggestion) {
          this.suggestions.set(queryId, { ...this.turn, ...saved! });
        }
      }
      this.profiles.save();
    };

    const cancel = () => emit({ kind: 'cancelled', id: queryId });
    this.pending.add(cancel);
    return { flags, emit, retryCaseId: episode?.caseId };
  }

  patch(queryId: string, undo: boolean): void {
    this.expire();
    const help = this.profiles.data.helpSeeking;
    if (undo) {
      const existing = this.patches.get(queryId);
      if (!existing || existing.patchUndone) return;
      existing.patchUndone = true;
      help.patchUndoneCount++;
      this.logPatch(existing);
    } else {
      const suggestion = this.suggestions.get(queryId);
      if (!suggestion || this.patches.has(queryId)) return;
      const active = this.episode?.id === suggestion.episodeId ? this.episode : undefined;
      const record: TrackedPatch = {
        type: 'study.patch',
        queryId,
        episodeId: active?.id,
        patchApplied: true,
        patchUndone: false,
        conversationId: suggestion.conversationId,
        turnId: suggestion.turnId,
        taskId: hashText(suggestion.key),
        sameCheckRetried: false,
        sameCheckPassed: false,
        appliedAt: this.now(),
      };
      if (active) {
        active.lastAt = this.now();
        active.patches.push(record);
      }
      this.patches.set(queryId, record);
      this.suggestions.delete(queryId);
      help.patchAppliedCount++;
      this.logPatch(record);
    }
    this.profiles.save();
  }

  private logPatch({ appliedAt: _appliedAt, ...event }: TrackedPatch): void {
    this.study.append(event);
  }

  check(key: string, fingerprint: string | undefined, evidence: string, source: string, run: RunEvent): void {
    if (
      !run.verdict ||
      run.verdict === 'stopped' ||
      run.runtimeFailure?.kind === 'launch-error' ||
      this.profiles.data.seenEvidenceKeys.includes(evidence)
    ) {
      return;
    }

    this.switchTask(key);
    if (this.episode && this.episode.fingerprint !== fingerprint) this.endEpisode('switched');

    const signals = classify(source, run);
    // GCC can produce a binary while still flagging a concrete bug; keep verdict intact,
    // but only resolve a build episode once strong warnings clear.
    const success = run.verdict === 'passed' || (run.verdict === 'built' && signals.strong.size === 0);
    if (!success && fingerprint && run.verdict !== 'finished') {
      this.episode ??= {
        id: randomUUID(),
        key,
        fingerprint,
        lastAt: this.now(),
        charged: new Set(),
        guided: false,
        patches: [],
      };
    }

    const episode = this.episode;
    if (episode) {
      episode.lastAt = this.now();
      episode.caseId = run.caseId;
      for (const patch of episode.patches) {
        if (patch.patchUndone) continue;
        const help = this.profiles.data.helpSeeking;
        if (!patch.sameCheckRetried) help.patchRecheckedCount++;
        patch.sameCheckRetried = true;
        if (success) {
          patch.sameCheckPassed = true;
          patch.timeToPassMs = this.now() - patch.appliedAt;
          help.patchRecheckedPassCount++;
        }
        this.logPatch(patch);
      }
    }

    // Defer disk save when endEpisode() will immediately save in the same tick.
    const willEndEpisode = Boolean(success && this.episode);
    this.profiles.observe(evidence, key, source, run, success ? undefined : episode, this.now(), signals, !willEndEpisode);
    if (success) this.endEpisode('passed');
  }

  private endEpisode(endReason: 'switched' | 'reset' | 'passed' | 'timeout'): void {
    const episode = this.episode;
    if (!episode) return;
    this.episode = undefined;

    const fixAttribution =
      endReason !== 'passed'
        ? 'unknown'
        : episode.patches.some(p => !p.patchUndone)
          ? 'patch-assisted'
          : episode.guided
            ? 'hint-guided'
            : 'unassisted';

    this.profiles.finish(episode, fixAttribution, this.now());
    this.study.append({ type: 'study.episode_end', episodeId: episode.id, fixAttribution, endReason });
  }
}
