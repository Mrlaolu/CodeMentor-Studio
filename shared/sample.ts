export function normalizeOutput(text: string) {
  return text.replace(/\r\n/g, '\n').split('\n').map(line => line.trimEnd()).join('\n').trimEnd();
}

export interface SampleCase {
  caseId: string;
  name: string;
  input: string;
  expected: string;
  compareExpected: boolean;
  origin: { kind:'oj'; problemId:number; sampleIndex:number } | { kind:'ai'|'manual' };
  modified?: boolean;
}

export function checkedCases(value: unknown): SampleCase[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) throw new Error('仅支持 1 至 12 组用例');
  const ids = new Set<string>();
  return value.map(c => {
    if (!c || typeof c.caseId !== 'string' || !/^[\w-]{1,80}$/.test(c.caseId) || ids.has(c.caseId) ||
        typeof c.name !== 'string' || c.name.length > 60 || typeof c.input !== 'string' || c.input.length > 65536 ||
        typeof c.expected !== 'string' || c.expected.length > 65536 || typeof c.compareExpected !== 'boolean' ||
        !['manual','ai','oj'].includes(c.origin?.kind)) throw new Error('用例格式无效或超过 64 K 字符');
    ids.add(c.caseId);
    const {caseId,name,input,expected,compareExpected,origin} = c as SampleCase;
    if (origin.kind === 'oj' && (!Number.isSafeInteger(origin.problemId) || !Number.isSafeInteger(origin.sampleIndex))) throw new Error('无效的公开样例');
    return {caseId,name,input,expected,compareExpected,modified:!!c.modified,origin:origin.kind === 'oj'
      ? {kind:'oj',problemId:origin.problemId,sampleIndex:origin.sampleIndex} : {kind:origin.kind}};
  });
}
