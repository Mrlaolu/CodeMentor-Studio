import { normalizeLines } from '../../shared/tutor';

export interface MarkdownLineInfo {
  /** Raw line without trailing newline. */
  line: string;
  /** True when this line opens or closes a fenced block. */
  isFenceMarker: boolean;
  /** True when this line is inside a fenced block (excluding the opening/closing markers). */
  inFence: boolean;
  /** Trimmed info string of the active fence (e.g. "c", "text", ""), empty outside fences. */
  fenceInfo: string;
  /** True on the line that opened a fence. */
  openedFence: boolean;
}

export interface MarkdownScanResult {
  lines: MarkdownLineInfo[];
  /** True if an opening fence was never closed before EOF. */
  unclosedFence: boolean;
}

const FENCE_LINE_RE = /^\s*(`{3,}|~{3,})(.*)$/;

/**
 * Single canonical Markdown code-fence scanner shared by all policy checks
 * and teaching-tail extractors. Handles backtick and tilde fences of length >= 3,
 * including nested shorter fences inside longer ones (e.g. ``` inside ````).
 */
export function scanMarkdownLines(text: string): MarkdownScanResult {
  const rawLines = normalizeLines(text).split('\n');
  const lines: MarkdownLineInfo[] = [];
  let fence = '';
  let fenceInfo = '';

  for (const line of rawLines) {
    const match = FENCE_LINE_RE.exec(line);
    if (match) {
      const marker = match[1];
      const rest = match[2];
      if (!fence) {
        fence = marker;
        fenceInfo = rest.trim();
        lines.push({ line, isFenceMarker: true, inFence: false, fenceInfo, openedFence: true });
        continue;
      }
      if (marker.startsWith(fence) && !rest.trim()) {
        lines.push({ line, isFenceMarker: true, inFence: false, fenceInfo, openedFence: false });
        fence = '';
        fenceInfo = '';
        continue;
      }
    }
    lines.push({ line, isFenceMarker: false, inFence: Boolean(fence), fenceInfo, openedFence: false });
  }

  return { lines, unclosedFence: Boolean(fence) };
}

/**
 * Returns the substring starting immediately after the last closed fence (or the whole string
 * if there are no fences). Returns an empty string if an unclosed fence reaches EOF.
 */
export function tailAfterLastFence(reply: string): { offset: number; tail: string } {
  let fence = '';
  let lastFenceEnd = 0;
  let offset = 0;

  for (const line of reply.split('\n')) {
    const match = FENCE_LINE_RE.exec(line);
    offset += line.length + 1;
    if (!match) continue;
    if (!fence) {
      fence = match[1];
    } else if (match[1].startsWith(fence) && !match[2].trim()) {
      fence = '';
      lastFenceEnd = offset;
    }
  }

  if (fence) return { offset: reply.length, tail: '' };
  return { offset: lastFenceEnd, tail: reply.slice(lastFenceEnd) };
}
