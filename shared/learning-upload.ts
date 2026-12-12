import { learningStates, type LearningRecord } from './learning';
import type { RunEvent, RunRequest } from './types';

export const learningUploadPath = '/v1/learning/batches';
export const learningUploadUrl = 'https://learning.mrlaolu.dev' + learningUploadPath;
export const learningBatchSize = 30;
export const learningAckHeader = 'X-CodeMentor-Learning';

export type UploadedLearningRecord = LearningRecord |
  { version: 1; kind: 'edits'; eventId: string; edits: number; inserted: number; deleted: number } |
  { version: 1; kind: 'check'; eventId: string; action: RunRequest['action']; verdict: NonNullable<RunEvent['verdict']> };

export interface LearningUpload {
  operatorId: string;
  capturedAt: string;
  record: UploadedLearningRecord;
}

export const validOperatorId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 80 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
const uuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const duration = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const nullableDuration = (value: unknown) => value === null || duration(value);
const verdicts = ['built', 'passed', 'wrong-answer', 'finished', 'compile-error', 'runtime-error', 'timeout', 'stopped', 'output-limit'];
const metricCounts = ['edits', 'inserted', 'deleted', 'buildChecks', 'runChecks', 'sampleChecks',
  'failures', 'maxFailureStreak', 'editsAfterFailure', 'failedRechecks', 'successfulRechecks'];
const metricTimes = ['firstErrorToEditSec', 'observedSpanSec', 'sinceReplySec'];
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const ownKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

export function validLearningBatch(value: unknown): value is { version: 1; records: LearningUpload[] } {
  return object(value) && ownKeys(value, ['version', 'records']) && value.version === 1 &&
    Array.isArray(value.records) && value.records.length >= 1 && value.records.length <= learningBatchSize &&
    value.records.every(validLearningUpload);
}

export function validLearningUpload(value: unknown): value is LearningUpload {
  return object(value) && ownKeys(value, ['operatorId', 'capturedAt', 'record']) && validOperatorId(value.operatorId) &&
    typeof value.capturedAt === 'string' && value.capturedAt.length === 24 && Number.isFinite(Date.parse(value.capturedAt)) &&
    new Date(value.capturedAt).toISOString() === value.capturedAt && validLearningRecord(value.record);
}

export function validLearningRecord(record: unknown): record is UploadedLearningRecord {
  if (!object(record) || record.version !== 1) return false;
  switch (record.kind) {
    case 'edits':
      return ownKeys(record, ['version', 'kind', 'eventId', 'edits', 'inserted', 'deleted']) &&
        uuid(record.eventId) && [record.edits, record.inserted, record.deleted].every(count);
    case 'check':
      return ownKeys(record, ['version', 'kind', 'eventId', 'action', 'verdict']) && uuid(record.eventId) &&
        typeof record.action === 'string' && ['build', 'run', 'test', 'debug'].includes(record.action) &&
        typeof record.verdict === 'string' && verdicts.includes(record.verdict);
    case 'outcome':
      return ownKeys(record, ['version', 'kind', 'sampleId', 'nextAction']) &&
        uuid(record.sampleId) && typeof record.nextAction === 'string' && ['edit', 'check', 'query'].includes(record.nextAction);
    case 'sample': {
      const { metrics } = record;
      return ownKeys(record, ['version', 'kind', 'sampleId', 'sequenceId', 'state', 'metrics', 'lastVerdict']) &&
        uuid(record.sampleId) && uuid(record.sequenceId) && typeof record.state === 'string' && Object.hasOwn(learningStates, record.state) &&
        (record.lastVerdict === null || typeof record.lastVerdict === 'string' && verdicts.includes(record.lastVerdict)) &&
        object(metrics) && ownKeys(metrics, [...metricCounts, ...metricTimes]) && metricCounts.every(name => count(metrics[name])) &&
        duration(metrics.observedSpanSec) && nullableDuration(metrics.firstErrorToEditSec) && nullableDuration(metrics.sinceReplySec);
    }
    default: return false;
  }
}

export function learningRecordId(record: UploadedLearningRecord) {
  return 'sampleId' in record ? record.sampleId : record.eventId;
}
