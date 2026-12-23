import type { RunEvent } from './types';

export const C_SOURCE_RE = /\.c$/i;
export const CPP_SOURCE_RE = /\.(?:cpp|cc|cxx)$/i;
export const CPP_OR_HEADER_RE = /\.(?:cpp|cc|cxx|hpp)$/i;
export const COMPILABLE_SOURCE_RE = /\.(?:c|cc|cpp|cxx)$/i;
export const CODE_FILE_RE = /\.(?:c|cpp|cc|cxx|h|hpp)$/i;
export const HEADER_FILE_RE = /\.h(?:pp)?$/i;
export const OJ_SUBMIT_SOURCE_RE = /\.(?:c|cpp|cc|cxx|c\+\+)$/i;

export const isCSource = (filePath: string) => C_SOURCE_RE.test(filePath);
export const isCppSource = (filePath: string) => CPP_SOURCE_RE.test(filePath);
export const isCppOrHeader = (filePath: string) => CPP_OR_HEADER_RE.test(filePath);
export const isCompilableSource = (filePath: string) => COMPILABLE_SOURCE_RE.test(filePath);
export const isCodeFile = (filePath: string) => CODE_FILE_RE.test(filePath);
export const isHeaderFile = (filePath: string) => HEADER_FILE_RE.test(filePath);
export const isOjSubmitSource = (filePath: string) => OJ_SUBMIT_SOURCE_RE.test(filePath);

export type RunVerdict = NonNullable<RunEvent['verdict']>;

export const ALL_VERDICTS: readonly RunVerdict[] = [
  'built',
  'passed',
  'wrong-answer',
  'finished',
  'compile-error',
  'runtime-error',
  'timeout',
  'stopped',
  'output-limit',
] as const;

export const SUCCESS_VERDICTS: ReadonlySet<RunVerdict> = new Set([
  'built',
  'passed',
  'finished',
]);

export const FAILURE_VERDICTS: ReadonlySet<RunVerdict> = new Set([
  'compile-error',
  'runtime-error',
  'wrong-answer',
  'timeout',
  'output-limit',
]);

export const isSuccessVerdict = (verdict?: RunVerdict | null): boolean =>
  verdict != null && SUCCESS_VERDICTS.has(verdict);

export const isFailureVerdict = (verdict?: RunVerdict | null): boolean =>
  verdict != null && FAILURE_VERDICTS.has(verdict);
