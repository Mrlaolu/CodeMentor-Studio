import type { Result } from './types';

export class CodedError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'CodedError';
  }
}

export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) {
    throw result.code ? new CodedError(result.error, result.code) : new Error(result.error);
  }
  return result.value;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorCode(error: unknown): string | undefined {
  return error instanceof CodedError ? error.code : undefined;
}
