import { ALL_VERDICTS } from './files';
import { learningStates, type LearningRecord } from './learning';
import type { RunEvent, RunRequest } from './types';

export const learningUploadPath = '/v1/learning/batches';
export const learningUploadUrl = 'https://learning.mrlaolu.dev' + learningUploadPath;
export const learningBatchSize = 30;
export const learningAckHeader = 'X-CodeMentor-Learning';

export type UploadedLearningRecord =
  | LearningRecord
  | { version: 1; kind: 'edits'; eventId: string; edits: number; inserted: number; deleted: number }
  | { version: 1; kind: 'check'; eventId: string; action: RunRequest['action']; verdict: NonNullable<RunEvent['verdict']> };

export interface LearningUpload {
  operatorId: string;
  capturedAt: string;
  record: UploadedLearningRecord;
}

export const validOperatorId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 80 &&
  value === value.trim() &&
  !/[\x00-\x1f\x7f]/.test(value);

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ACTIONS: readonly string[] = ['build', 'run', 'test', 'debug'];
const VERDICTS: readonly string[] = ALL_VERDICTS;
const METRIC_COUNTS = [
  'edits', 'inserted', 'deleted', 'buildChecks', 'runChecks', 'sampleChecks',
  'failures', 'maxFailureStreak', 'editsAfterFailure', 'failedRechecks', 'successfulRechecks',
] as const;
const METRIC_TIMES = ['firstErrorToEditSec', 'observedSpanSec', 'sinceReplySec'] as const;

const isUuid = (value: unknown) => typeof value === 'string' && UUID_V4_RE.test(value);
const isCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isDuration = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isNullableDuration = (value: unknown) => value === null || isDuration(value);
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

export function validLearningBatch(value: unknown): value is { version: 1; records: LearningUpload[] } {
  return (
    isPlainObject(value) &&
    hasExactKeys(value, ['version', 'records']) &&
    value.version === 1 &&
    Array.isArray(value.records) &&
    value.records.length >= 1 &&
    value.records.length <= learningBatchSize &&
    value.records.every(validLearningUpload)
  );
}

export function validLearningUpload(value: unknown): value is LearningUpload {
  return (
    isPlainObject(value) &&
    hasExactKeys(value, ['operatorId', 'capturedAt', 'record']) &&
    validOperatorId(value.operatorId) &&
    typeof value.capturedAt === 'string' &&
    value.capturedAt.length === 24 &&
    Number.isFinite(Date.parse(value.capturedAt)) &&
    new Date(value.capturedAt).toISOString() === value.capturedAt &&
    validLearningRecord(value.record)
  );
}

export function validLearningRecord(record: unknown): record is UploadedLearningRecord {
  if (!isPlainObject(record) || record.version !== 1) return false;

  switch (record.kind) {
    case 'edits':
      return (
        hasExactKeys(record, ['version', 'kind', 'eventId', 'edits', 'inserted', 'deleted']) &&
        isUuid(record.eventId) &&
        [record.edits, record.inserted, record.deleted].every(isCount)
      );
    case 'check':
      return (
        hasExactKeys(record, ['version', 'kind', 'eventId', 'action', 'verdict']) &&
        isUuid(record.eventId) &&
        typeof record.action === 'string' &&
        ACTIONS.includes(record.action) &&
        typeof record.verdict === 'string' &&
        VERDICTS.includes(record.verdict)
      );
    case 'outcome':
      return (
        hasExactKeys(record, ['version', 'kind', 'sampleId', 'nextAction']) &&
        isUuid(record.sampleId) &&
        typeof record.nextAction === 'string' &&
        ['edit', 'check', 'query'].includes(record.nextAction)
      );
    case 'sample': {
      const { metrics } = record;
      return (
        hasExactKeys(record, ['version', 'kind', 'sampleId', 'sequenceId', 'state', 'metrics', 'lastVerdict']) &&
        isUuid(record.sampleId) &&
        isUuid(record.sequenceId) &&
        typeof record.state === 'string' &&
        Object.hasOwn(learningStates, record.state) &&
        (record.lastVerdict === null || (typeof record.lastVerdict === 'string' && VERDICTS.includes(record.lastVerdict))) &&
        isPlainObject(metrics) &&
        hasExactKeys(metrics, [...METRIC_COUNTS, ...METRIC_TIMES]) &&
        METRIC_COUNTS.every(name => isCount(metrics[name])) &&
        isDuration(metrics.observedSpanSec) &&
        isNullableDuration(metrics.firstErrorToEditSec) &&
        isNullableDuration(metrics.sinceReplySec)
      );
    }
    default:
      return false;
  }
}

export function learningRecordId(record: UploadedLearningRecord): string {
  return 'sampleId' in record ? record.sampleId : record.eventId;
}
