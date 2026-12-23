import { randomUUID } from 'node:crypto';
import type { LearnerLevel } from '../../shared/profile';
import type { TeachingContext, TutorRequest } from '../../shared/types';
import { isDialogueResponse } from './pedagogy';
import { hashText } from './workspace';
import { rules, type ConceptId } from '../../shared/profile';
import type { RunEvent, TutorEvent, TutorMode, TutorStage } from '../../shared/types';
import type { StudyEvent } from '../../shared/study';
import { inactivityLimitMs } from './learning';
import { classify, Profiles } from './learner-profile';
import { StudyLog } from './study';

type Patch = Extract<StudyEvent,{type:'study.patch'}> & { appliedAt: number };
type Episode = {
  id: string; key: string; fingerprint: string; lastAt: number; charged: Set<ConceptId>;
  guided: boolean; patches: Patch[]; caseId?: string;
};
type Turn = TeachingContext & { conversationId?: string; key: string; queryId: string; episodeId?: string; at: number };
type Suggestion = Turn & { conversationId: string; turnId: string };
const turnMs = 5 * 60_000;

// A reply's first action and the resolution of a failure have different lifetimes.
export class Observations {
  private turn?: Turn;
  private episode?: Episode;
  private generation = 0;
  private suggestions = new Map<string,Suggestion>();
  private patches = new Map<string,Patch>();
  private pending = new Set<() => void>();
  constructor(readonly profiles: Profiles, private study: StudyLog, private now = Date.now) {}

  get activeFingerprint() { return this.episode?.fingerprint; }

  reset() {
    for (const cancel of this.pending) cancel();
    this.finishTurn('none', 'reset');
    this.end('reset');
    this.suggestions.clear();
    this.patches.clear();
    this.generation++;
  }
  expire() {
    if (this.turn && this.now() - this.turn.at >= turnMs) this.finishTurn('none', 'timeout');
    if (this.episode && this.now() - this.episode.lastAt >= inactivityLimitMs) this.end('timeout');
  }
  switchTask(key: string) {
    this.expire();
    if (this.episode && this.episode.key !== key) this.end('switched');
    if (this.turn && this.turn.key !== key) this.finishTurn('none', 'reset');
  }
  action(key: string, action: 'edit' | 'query' | 'check') {
    this.switchTask(key);
    if (this.episode) this.episode.lastAt = this.now();
    this.finishTurn(action, action === 'query' ? 'next-query' : 'action');
  }
  private finishTurn(action: 'edit' | 'query' | 'check' | 'none', endReason: 'reset'|'timeout'|'action'|'next-query', request?: TutorRequest) {
    const turn = this.turn;
    if (!turn) return;
    this.turn = undefined;
    const delay = Math.max(0, this.now() - turn.at);
    const quickFollowup = action === 'query' && delay <= 30000;
    const eligible = turn.codeShape === 'partial' && (turn.posture === 'SOCRATIC_GUIDE' ||
      turn.posture === 'PATCH_RECHECK' || turn.posture === 'CONSOLIDATE');
    const excludedFromDependency = !eligible ||
      !!request && (request.conversationId !== turn.conversationId || !!request.editTurnId || isDialogueResponse(request, turn.posture));
    if (action !== 'none') {
      const h = this.profiles.data.helpSeeking;
      h[action === 'edit' ? 'editFirstOutcomes' : action === 'check' ? 'checkFirstOutcomes' : 'queryFirstOutcomes']++;
      if (!excludedFromDependency) {
        if (quickFollowup) h.quickFollowupCount++;
        h.recentOutcomes.push({ queryId: turn.queryId, action, quickFollowup, at: new Date(this.now()).toISOString() });
        if (h.recentOutcomes.length > rules.window) h.recentOutcomes.shift();
      }
      this.profiles.save();
    }
    this.study.append({ type:'study.turn_end', queryId: turn.queryId, episodeId: turn.episodeId, firstAction: action,
      firstActionDelayMs: action === 'none' ? null : delay, manualEdit: action === 'edit', quickFollowup, excludedFromDependency, endReason });
  }
  beginQuery(key: string, mode: TutorMode, queryId: string, hasLocalSample: boolean, request?: TutorRequest, learnerLevel?: LearnerLevel) {
    const generation = this.generation;
    const sentAt = new Date(this.now()).toISOString();
    const concept = mode === 'concept';
    if (!concept) {
      this.switchTask(key);
      if (this.episode) this.episode.lastAt = this.now();
      this.finishTurn('query', 'next-query', request);
    }
    const context: TeachingContext = {};
    const episode = concept ? undefined : this.episode;
    const episodeId = episode?.id;
    let stage: TutorStage | undefined, finished = false;
    const flags = { behaviorIncluded: false, profileIncluded: false };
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
      this.study.append({ type:'study.query', queryId, episodeId, sentAt, tutorMode: mode, ...flags, stage, hasLocalSample,
        teacherPosture: context.posture, deadlockEscape: context.deadlockEscape, codeShape: context.codeShape, evidenceState: context.evidenceState, learnerLevel,
        profileRuleVersion: rules.version, replyStatus: event.kind, repliedAt: new Date(at).toISOString(), ...saved });
      if (event.kind !== 'done') return;
      const h = this.profiles.data.helpSeeking;
      if (concept) h.conceptQueries++;
      else {
        h.totalQueries++;
        if (episode && this.episode === episode) { episode.guided = true; episode.lastAt = at; }
        this.turn = { key, queryId, episodeId, at, ...context, conversationId: saved?.conversationId };
        if (event.suggestion) this.suggestions.set(queryId, { ...this.turn, ...saved! });
      }
      this.profiles.save();
    };
    const cancel = () => emit({kind:'cancelled', id:queryId});
    this.pending.add(cancel);
    return { flags, emit, retryCaseId: episode?.caseId };
  }
  patch(queryId: string, undo: boolean) {
    this.expire();
    const h = this.profiles.data.helpSeeking;
    if (undo) {
      const patch = this.patches.get(queryId);
      if (!patch || patch.patchUndone) return;
      patch.patchUndone = true;
      h.patchUndoneCount++;
      this.logPatch(patch);
    } else {
      const suggestion = this.suggestions.get(queryId);
      if (!suggestion || this.patches.has(queryId)) return;
      const active = this.episode?.id === suggestion.episodeId ? this.episode : undefined;
      const patch: Patch = { type:'study.patch', queryId, episodeId: active?.id, patchApplied:true, patchUndone:false,
        conversationId:suggestion.conversationId, turnId:suggestion.turnId, taskId:hashText(suggestion.key),
        sameCheckRetried:false, sameCheckPassed:false, appliedAt:this.now() };
      if (active) { active.lastAt = this.now(); active.patches.push(patch); }
      this.patches.set(queryId, patch);
      this.suggestions.delete(queryId);
      h.patchAppliedCount++;
      this.logPatch(patch);
    }
    this.profiles.save();
  }
  private logPatch({appliedAt, ...event}: Patch) { this.study.append(event); }

  check(key: string, fingerprint: string | undefined, evidence: string, source: string, run: RunEvent) {
    if (!run.verdict || run.verdict === 'stopped' || run.runtimeFailure?.kind === 'launch-error' ||
        this.profiles.data.seenEvidenceKeys.includes(evidence)) return;
    this.switchTask(key);
    if (this.episode && this.episode.fingerprint !== fingerprint) this.end('switched');
    const signals = classify(source, run);
    // GCC can produce a binary while still flagging a concrete bug. Keep its
    // verdict intact, but resolve a build episode only after that risk clears.
    const success = run.verdict === 'passed' || (run.verdict === 'built' && signals.strong.size === 0);
    if (!success && fingerprint && run.verdict !== 'finished') {
      this.episode ??= { id: randomUUID(), key, fingerprint, lastAt: this.now(), charged: new Set(), guided: false, patches: [] };
    }
    const episode = this.episode;
    if (episode) {
      episode.lastAt = this.now();
      episode.caseId = run.caseId;
      for (const patch of episode.patches) {
        if (patch.patchUndone) continue;
        const h = this.profiles.data.helpSeeking;
        if (!patch.sameCheckRetried) h.patchRecheckedCount++;
        patch.sameCheckRetried = true;
        if (success) {
          patch.sameCheckPassed = true;
          patch.timeToPassMs = this.now() - patch.appliedAt;
          h.patchRecheckedPassCount++;
        }
        this.logPatch(patch);
      }
    }
    this.profiles.observe(evidence, key, source, run, success ? undefined : episode, this.now(), signals);
    if (success) this.end('passed');
  }
  private end(endReason: 'switched'|'reset'|'passed'|'timeout') {
    const episode = this.episode;
    if (!episode) return;
    this.episode = undefined;
    const fixAttribution = endReason !== 'passed' ? 'unknown' :
      episode.patches.some(p => !p.patchUndone) ? 'patch-assisted' : episode.guided ? 'hint-guided' : 'unassisted';
    this.profiles.finish(episode, fixAttribution, this.now());
    this.study.append({ type:'study.episode_end', episodeId: episode.id, fixAttribution, endReason });
  }
}
