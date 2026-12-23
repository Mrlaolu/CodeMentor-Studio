import { randomUUID } from 'node:crypto';
import { isSuccessVerdict } from '../../shared/files';
import type { LearningMetrics, LearningOutcome, LearningSample, LearningState } from '../../shared/learning';
import type { RunEvent, RunRequest } from '../../shared/types';
import { errorType, type FailureSeries } from './scaffolding';

const freshMetrics = (): LearningMetrics => ({
  edits: 0,
  inserted: 0,
  deleted: 0,
  buildChecks: 0,
  runChecks: 0,
  sampleChecks: 0,
  failures: 0,
  maxFailureStreak: 0,
  editsAfterFailure: 0,
  failedRechecks: 0,
  successfulRechecks: 0,
  firstErrorToEditSec: null,
  observedSpanSec: 0,
  sinceReplySec: null,
});

export const inactivityLimitMs = 30 * 60_000;
export const quickFollowupMs = 30_000;

export function activityKey(file?: string): string {
  const name = file?.replaceAll('\\', '/').toLowerCase();
  const oj = /^oj-(\d+)\.(?:c|cpp)$/.exec(name ?? '');
  return oj ? `oj:${oj[1]}` : name ? `file:${name}` : 'chat';
}

export class TaskActivity {
  readonly sequenceId = randomUUID();
  private metrics = freshMetrics();
  private firstAt?: number;
  private lastVerdict: LearningSample['lastVerdict'] = null;
  private failure?: { check?: string; at: number; edited: boolean; retry: boolean };
  private streak = 0;
  // This streak spans reply windows but never enters the v1 learning sample.
  private series?: FailureSeries & { check?: string };
  private previous?: { conversation: string; at: number };
  private pendingOutcome?: string;

  constructor(
    public lastAt: number,
    private readonly record: (outcome: LearningOutcome) => void,
  ) {}

  failureSeries(): FailureSeries | undefined {
    return this.series && { type: this.series.type, count: this.series.count };
  }

  private touch(now: number): void {
    this.lastAt = now;
    this.firstAt ??= now;
  }

  private next(action: LearningOutcome['nextAction']): void {
    if (!this.pendingOutcome) return;
    this.record({ version: 1, kind: 'outcome', sampleId: this.pendingOutcome, nextAction: action });
    this.pendingOutcome = undefined;
  }

  edit(now: number, inserted: number, deleted: number): void {
    this.touch(now);
    this.next('edit');
    this.metrics.edits++;
    this.metrics.inserted += inserted;
    this.metrics.deleted += deleted;
    if (this.failure) {
      this.metrics.editsAfterFailure++;
      if (this.metrics.failures) {
        this.metrics.firstErrorToEditSec ??= Math.max(0, (now - this.failure.at) / 1000);
      }
      this.failure.edited = true;
    }
  }

  startCheck(now: number, check: string | undefined): boolean {
    this.touch(now);
    this.next('check');
    return check !== undefined && this.failure?.check === check && this.failure.edited;
  }

  finishCheck(
    now: number,
    action: RunRequest['action'],
    check: string | undefined,
    retry: boolean,
    verdict: RunEvent['verdict'],
    event?: RunEvent,
  ): void {
    if (!verdict || verdict === 'stopped') return;
    this.touch(now);
    this.lastVerdict = verdict;
    if (action === 'build') this.metrics.buildChecks++;
    else if (action === 'test') this.metrics.sampleChecks++;
    else this.metrics.runChecks++;

    if (isSuccessVerdict(verdict)) {
      this.streak = 0;
      this.series = undefined;
      if (this.failure?.check === check) {
        if (retry) this.metrics.successfulRechecks++;
        this.failure = undefined;
      }
      return;
    }

    const type = errorType(event ?? { verdict }) ?? verdict;
    const comparable = check !== undefined && this.series?.check === check && this.series.type === type;
    this.series = { check, type, count: comparable ? this.series!.count + 1 : 1 };
    this.metrics.failures++;
    if (retry) this.metrics.failedRechecks++;
    this.metrics.maxFailureStreak = Math.max(this.metrics.maxFailureStreak, ++this.streak);
    this.failure = { check, at: now, edited: false, retry };
  }

  snapshot(now: number, conversation?: string): LearningSample {
    const same = this.previous && this.previous.conversation === conversation;
    const elapsed = same ? Math.max(0, now - this.previous!.at) : null;
    const metrics: LearningMetrics = {
      ...this.metrics,
      sinceReplySec: elapsed === null ? null : elapsed / 1000,
      observedSpanSec: this.firstAt === undefined ? 0 : Math.max(0, now - this.firstAt) / 1000,
    };
    const checks = metrics.buildChecks + metrics.sampleChecks + metrics.runChecks;
    let state: LearningState = 'insufficient';
    if (elapsed !== null && elapsed <= quickFollowupMs && this.firstAt === undefined) state = 'quick-followup';
    else if (this.failure?.retry && metrics.failedRechecks) state = 'repeated-failure';
    else if (this.failure && (metrics.failures || metrics.editsAfterFailure)) state = 'debugging';
    else if (metrics.successfulRechecks) state = 'rechecked';
    else if (checks) state = 'testing';
    else if (metrics.edits) state = 'editing';

    return {
      version: 1,
      kind: 'sample',
      sampleId: randomUUID(),
      sequenceId: this.sequenceId,
      state,
      metrics,
      lastVerdict: this.lastVerdict,
    };
  }

  query(now: number, conversation?: string): void {
    this.lastAt = now;
    if (this.previous?.conversation === conversation) this.next('query');
    this.pendingOutcome = undefined;
  }

  reply(now: number, conversation: string, sampleId: string): void {
    this.lastAt = now;
    this.metrics = freshMetrics();
    this.lastVerdict = null;
    this.firstAt = undefined;
    this.streak = 0;
    if (this.failure) this.failure.edited = false;
    this.previous = { conversation, at: now };
    this.pendingOutcome = sampleId;
  }
}
