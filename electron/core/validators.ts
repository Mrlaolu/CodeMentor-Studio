/**
 * Shared boundary validation primitives for IPC handlers and persisted configs.
 * Preserves domain-specific error messages while avoiding repetitive inline checks.
 */

export function assertBoolean(value: unknown, message: string): boolean {
  if (typeof value !== 'boolean') throw new Error(message);
  return value;
}

export function assertIntRange(value: unknown, min: number, max: number, message: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(message);
  }
  return value;
}

export function assertBoundedString(
  value: unknown,
  maxLength: number,
  message: string,
  options?: { nonEmpty?: boolean; noControlChars?: boolean },
): string {
  if (typeof value !== 'string' || value.length > maxLength) throw new Error(message);
  if (options?.nonEmpty && !value.trim()) throw new Error(message);
  if (options?.noControlChars && /[\x00-\x1f]/.test(value)) throw new Error(message);
  return value;
}

export function assertOneOf<const T extends readonly string[]>(
  value: unknown,
  allowed: T,
  message: string,
): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) throw new Error(message);
  return value as T[number];
}

export function assertPositiveInt(value: unknown, max: number, message: string): number {
  return assertIntRange(value, 1, max, message);
}
