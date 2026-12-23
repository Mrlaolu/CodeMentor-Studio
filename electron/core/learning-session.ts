import { randomUUID } from 'node:crypto';
import type { LearningRecord, LearningSample } from '../../shared/learning';
import type { RunEvent, RunRequest, Settings } from '../../shared/types';
import { activityKey, inactivityLimitMs, TaskActivity } from './learning';
import type { LearningSync } from './learning-sync';
import { buildSettingsTuple } from './sample-cases';
import { hashText } from './workspace';

type ActiveCheck = {
  task: TaskActivity;
  key: string;
  action: RunRequest['action'];
  fingerprint?: string;
  retry?: boolean;
};

// Interactive console input is unknown. Only compare builds and closed, captured runs.
export function fingerprint(file: string, request: RunRequest, settings: Settings): string | undefined {
  if (request.action !== 'build' && !(request.execution === 'capture' && request.closeInput)) return;
  const inputs = request.cases?.map(c => [c.input, c.compareExpected ? c.expected : null]) ?? [
    [request.stdin, request.action === 'test' ? request.expected : null],
  ];
  return hashText(
    JSON.stringify([
      file,
      request.mode,
      request.execution,
      request.action === 'build',
      inputs,
      ...buildSettingsTuple(settings),
    ]),
  );
}

export class LearningSession {
  private readonly tasks = new Map<string, TaskActivity>();
  private check?: ActiveCheck;
  private account: string | null = null;

  constructor(
    private readonly settings: () => Settings,
    private readonly save: (record: LearningRecord) => void,
    private readonly sync?: Pick<LearningSync, 'record' | 'edit' | 'flushEdits'>,
  ) {}

  reset(account = this.account): void {
    this.sync?.flushEdits();
    this.account = account;
    this.tasks.clear();
    this.check = undefined;
  }

  private record(record: LearningRecord): void {
    if (this.account) this.sync?.record(this.account, record);
    this.save(record);
  }

  private task(key: string): TaskActivity {
    const now = Date.now();
    let task = this.tasks.get(key);
    if (!task || now - task.lastAt >= inactivityLimitMs) {
      task = new TaskActivity(now, outcome => this.record(outcome));
      this.tasks.set(key, task);
    }
    return task;
  }

  edit(file: string, inserted: number, deleted: number): void {
    if (this.account) this.sync?.edit(this.account, inserted, deleted);
    // Keep the current task window in memory even before the student enables AI guidance.
    this.task(activityKey(file)).edit(Date.now(), inserted, deleted);
  }

  beginCheck(file: string, request: RunRequest): void {
    const settings = this.settings();
    const key = activityKey(file);
    this.check = {
      key,
      task: this.task(key),
      action: request.action,
      fingerprint: fingerprint(file, request, settings),
    };
  }

  cancelCheck(): void {
    this.check = undefined;
  }

  onRun(event: RunEvent): void {
    const check = this.check;
    if (!check) return;
    const { key, task, action, fingerprint: fp, retry } = check;
    if (event.kind === 'phase' && event.phase === 'compiling' && retry === undefined) {
      check.retry = task.startCheck(Date.now(), fp);
    }
    if (event.kind !== 'done') return;
    this.cancelCheck();
    if (retry === undefined || !event.verdict) return;

    if (this.account) {
      this.sync?.record(this.account, {
        version: 1,
        kind: 'check',
        eventId: randomUUID(),
        action,
        verdict: event.verdict,
      });
    }
    if (this.tasks.get(key) === task && event.runtimeFailure?.kind !== 'launch-error') {
      task.finishCheck(Date.now(), action, fp, retry, event.verdict, event);
    }
  }

  tutor(key: string, conversationId?: string, queryId?: string) {
    const includeInPrompt = this.settings().adaptiveTutor !== false;
    if (!includeInPrompt && (!this.account || this.settings().classroomSync === false)) return;
    const task = this.task(key);
    // Guard against callbacks arriving after logout, workspace switch, or session expiry.
    const isCurrent = () => this.tasks.get(key) === task;
    let sampleId: string | undefined;

    return {
      includeInPrompt,
      failureSeries: () => (isCurrent() && includeInPrompt ? task.failureSeries() : undefined),
      observe: () => {
        if (!isCurrent()) return;
        const sample = task.snapshot(Date.now(), conversationId);
        if (queryId) sample.sampleId = queryId;
        return sample;
      },
      sent: (sample: LearningSample) => {
        if (!isCurrent()) return;
        sampleId = sample.sampleId;
        task.query(Date.now(), conversationId);
        this.record(sample);
      },
      reply: (id: string) => {
        if (sampleId && isCurrent()) task.reply(Date.now(), id, sampleId);
      },
    };
  }
}
