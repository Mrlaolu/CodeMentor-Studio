import type { TutorCodeAttachment, TutorRequest } from './types';

export const maxTutorSource = 24_000;
export const normalizeLines = (text: string) => text.replace(/\r\n/g, '\n');

export function tutorCode(request: Pick<TutorRequest, 'file' | 'mode' | 'source' | 'selection'>): TutorCodeAttachment | undefined {
  const { file, mode, source, selection } = request;
  if (!file) return;
  if (mode === 'selection' && selection) return { file, text: selection.text, line: selection.line };
  if (mode !== 'selection' && source?.trim()) return { file, text: source };
}

export function uniqueEdit(source: string, before: string, replacement: string) {
  const text = normalizeLines(source);
  before = normalizeLines(before);
  replacement = normalizeLines(replacement);
  if (!before || before === replacement || replacement.includes('\0')) return undefined;
  const start = text.indexOf(before);
  if (start < 0 || text.indexOf(before, start + 1) >= 0) return undefined;
  const next = text.slice(0, start) + replacement + text.slice(start + before.length);
  return source.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next;
}
