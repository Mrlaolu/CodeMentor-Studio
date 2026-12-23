import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  learningAckHeader,
  learningBatchSize,
  learningUploadUrl,
  validLearningUpload,
  type LearningUpload,
  type UploadedLearningRecord,
} from '../../shared/learning-upload';
import type { LearningSyncStatus } from '../../shared/types';

const BATCH_DELAY_MS = 2_000;
const EDIT_INTERVAL_MS = 5_000;
const MAX_RETRY_DELAY_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 12_000;

interface EditGroup {
  operatorId: string;
  startedAt: string;
  edits: number;
  inserted: number;
  deleted: number;
}

// Project explicitly so local additions can never leak into the v1 wire format.
export function projectV1(record: UploadedLearningRecord): UploadedLearningRecord {
  const { version, kind } = record;
  switch (kind) {
    case 'edits': {
      const { eventId, edits, inserted, deleted } = record;
      return { version, kind, eventId, edits, inserted, deleted };
    }
    case 'check': {
      const { eventId, action, verdict } = record;
      return { version, kind, eventId, action, verdict };
    }
    case 'outcome':
      return { version, kind, sampleId: record.sampleId, nextAction: record.nextAction };
    case 'sample': {
      const { sampleId, sequenceId, state, lastVerdict } = record;
      const {
        edits,
        inserted,
        deleted,
        buildChecks,
        runChecks,
        sampleChecks,
        failures,
        maxFailureStreak,
        editsAfterFailure,
        failedRechecks,
        successfulRechecks,
        firstErrorToEditSec,
        observedSpanSec,
        sinceReplySec,
      } = record.metrics;
      return {
        version,
        kind,
        sampleId,
        sequenceId,
        state,
        lastVerdict,
        metrics: {
          edits,
          inserted,
          deleted,
          buildChecks,
          runChecks,
          sampleChecks,
          failures,
          maxFailureStreak,
          editsAfterFailure,
          failedRechecks,
          successfulRechecks,
          firstErrorToEditSec,
          observedSpanSec,
          sinceReplySec,
        },
      };
    }
  }
}

export class LearningSync {
  private readonly db: DatabaseSync;
  private queuedEdits?: EditGroup;
  private editTimer?: ReturnType<typeof setTimeout>;
  private sendTimer?: ReturnType<typeof setTimeout>;
  private sending = false;
  private waitingToRetry = false;
  private retryMs = BATCH_DELAY_MS;
  private closed = false;
  private enabled = false;
  private inFlight?: AbortController;

  constructor(
    file: string,
    private readonly endpoint = learningUploadUrl,
    enabled = true,
  ) {
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        operator_id TEXT NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS outbox_quarantine (
        id INTEGER PRIMARY KEY,
        operator_id TEXT NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;`);
    this.setEnabled(enabled);
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled) return;
    if (!enabled) {
      this.flushEdits();
      clearTimeout(this.sendTimer);
      this.sendTimer = undefined;
      this.inFlight?.abort();
    }
    this.enabled = enabled;
    if (enabled) this.schedule(0);
  }

  status(operatorId: string | null): LearningSyncStatus {
    if (!operatorId) return { available: true, signedIn: false, pending: 0, retrying: false };
    const row = this.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM outbox WHERE operator_id = ?) AS count,
                (SELECT COUNT(*) FROM outbox_quarantine WHERE operator_id = ?) AS quarantined`,
      )
      .get(operatorId, operatorId)!;
    const pending = Number(row.count) + Number(this.queuedEdits?.operatorId === operatorId);
    return {
      available: true,
      signedIn: true,
      pending,
      quarantined: Number(row.quarantined),
      retrying: pending > 0 && this.waitingToRetry,
    };
  }

  edit(operatorId: string, inserted: number, deleted: number): void {
    if (!this.enabled) return;
    if (this.queuedEdits && this.queuedEdits.operatorId !== operatorId) this.flushEdits();
    if (!this.queuedEdits) {
      this.queuedEdits = { operatorId, startedAt: new Date().toISOString(), edits: 0, inserted: 0, deleted: 0 };
      this.editTimer = setTimeout(() => this.flushEdits(), EDIT_INTERVAL_MS);
    }
    this.queuedEdits.edits++;
    this.queuedEdits.inserted += inserted;
    this.queuedEdits.deleted += deleted;
  }

  flushEdits(): void {
    clearTimeout(this.editTimer);
    this.editTimer = undefined;
    if (!this.queuedEdits) return;
    const { operatorId, startedAt, edits, inserted, deleted } = this.queuedEdits;
    this.queuedEdits = undefined;
    this.record(operatorId, { version: 1, kind: 'edits', eventId: randomUUID(), edits, inserted, deleted }, startedAt);
  }

  record(operatorId: string, record: UploadedLearningRecord, capturedAt = new Date().toISOString()): void {
    if (!this.enabled) return;
    const upload: LearningUpload = { operatorId, capturedAt, record: projectV1(record) };
    if (!validLearningUpload(upload)) return;
    try {
      this.db.prepare('INSERT INTO outbox (operator_id, payload) VALUES (?, ?)').run(operatorId, JSON.stringify(upload));
      this.schedule();
    } catch (error) {
      console.warn('学习同步队列写入失败', (error as NodeJS.ErrnoException).code ?? error);
    }
  }

  private schedule(delay = BATCH_DELAY_MS): void {
    if (!this.enabled || this.closed || this.sending || this.sendTimer) return;
    this.sendTimer = setTimeout(() => {
      this.sendTimer = undefined;
      void this.send();
    }, delay);
  }

  private readBatch() {
    const rows = this.db.prepare('SELECT id, operator_id, payload FROM outbox ORDER BY id LIMIT ?').all(learningBatchSize);
    const ids: number[] = [];
    const records: LearningUpload[] = [];
    const invalid: number[] = [];

    for (const row of rows) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(String(row.payload));
      } catch {
        parsed = null;
      }
      if (validLearningUpload(parsed) && parsed.operatorId === row.operator_id) {
        ids.push(Number(row.id));
        records.push(parsed);
      } else {
        invalid.push(Number(row.id));
      }
    }

    // Quarantine unreadable rows locally without letting them block later batches.
    if (invalid.length) {
      const where = `WHERE id IN (${invalid.map(() => '?').join(',')})`;
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.prepare(`INSERT INTO outbox_quarantine SELECT id, operator_id, payload FROM outbox ${where}`).run(...invalid);
        this.db.prepare(`DELETE FROM outbox ${where}`).run(...invalid);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }

    return { ids, records, hasMore: rows.length === learningBatchSize };
  }

  private async send(): Promise<void> {
    this.sending = true;
    let nextDelay: number | undefined;
    try {
      const { ids, records, hasMore } = this.readBatch();
      if (!records.length) {
        if (hasMore) nextDelay = 0;
        return;
      }

      this.inFlight = new AbortController();
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1, records }),
        redirect: 'error',
        signal: AbortSignal.any([this.inFlight.signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)]),
      });
      await response.body?.cancel();
      if (response.status !== 204 || response.headers.get(learningAckHeader) !== '1') {
        throw new Error('Upload not acknowledged');
      }
      if (this.closed) return;

      this.db.prepare(`DELETE FROM outbox WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
      this.waitingToRetry = false;
      this.retryMs = BATCH_DELAY_MS;
      nextDelay = 0;
    } catch {
      this.waitingToRetry = true;
      this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_DELAY_MS);
      nextDelay = this.retryMs;
    } finally {
      this.inFlight = undefined;
      this.sending = false;
      if (nextDelay !== undefined) this.schedule(nextDelay);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.flushEdits();
    clearTimeout(this.sendTimer);
    this.sendTimer = undefined;
    this.inFlight?.abort();
    this.db.close();
  }
}
