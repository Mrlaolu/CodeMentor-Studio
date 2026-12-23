export function normalizeOutput(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();
}

export type SampleOrigin =
  | { kind: 'oj'; problemId: number; sampleIndex: number }
  | { kind: 'ai' | 'manual' };

export interface SampleCase {
  caseId: string;
  name: string;
  input: string;
  expected: string;
  compareExpected: boolean;
  origin: SampleOrigin;
  modified?: boolean;
}

const CASE_ID_RE = /^[\w-]{1,80}$/;
const MAX_SAMPLE_FIELD_LEN = 65536;

export function checkedCases(value: unknown): SampleCase[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) {
    throw new Error('仅支持 1 至 12 组用例');
  }

  const seenIds = new Set<string>();
  return value.map(raw => {
    const item = raw as Record<string, unknown> | null;
    const origin = item?.origin as Record<string, unknown> | undefined;

    if (
      !item ||
      typeof item.caseId !== 'string' ||
      !CASE_ID_RE.test(item.caseId) ||
      seenIds.has(item.caseId) ||
      typeof item.name !== 'string' ||
      item.name.length > 60 ||
      typeof item.input !== 'string' ||
      item.input.length > MAX_SAMPLE_FIELD_LEN ||
      typeof item.expected !== 'string' ||
      item.expected.length > MAX_SAMPLE_FIELD_LEN ||
      typeof item.compareExpected !== 'boolean' ||
      !origin ||
      typeof origin.kind !== 'string' ||
      !['manual', 'ai', 'oj'].includes(origin.kind)
    ) {
      throw new Error('用例格式无效或超过 64 K 字符');
    }

    seenIds.add(item.caseId);

    let normalizedOrigin: SampleOrigin;
    if (origin.kind === 'oj') {
      if (!Number.isSafeInteger(origin.problemId) || !Number.isSafeInteger(origin.sampleIndex)) {
        throw new Error('无效的公开样例');
      }
      normalizedOrigin = {
        kind: 'oj',
        problemId: origin.problemId as number,
        sampleIndex: origin.sampleIndex as number,
      };
    } else {
      normalizedOrigin = { kind: origin.kind as 'ai' | 'manual' };
    }

    return {
      caseId: item.caseId,
      name: item.name,
      input: item.input,
      expected: item.expected,
      compareExpected: item.compareExpected,
      modified: Boolean(item.modified),
      origin: normalizedOrigin,
    };
  });
}
