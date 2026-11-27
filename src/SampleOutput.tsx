import { useMemo } from 'react';
import { diffArrays } from 'diff';
import { normalizeOutput } from '../shared/sample';

function compare(output: string, expected: string) {
  const split = (text: string) => text ? text.split('\n') : [];
  const actual = split(normalizeOutput(output));
  const wanted = split(normalizeOutput(expected));
  const raw = split(output.replace(/\r\n/g, '\n').replace(/\n$/, ''));
  const parts = diffArrays(wanted, actual, { maxEditLength: 240, timeout: 40 });
  const rows: { text: string; changed?: boolean; missing?: boolean }[] = [];
  let index = 0;
  const addRows = (count: number, changed = false) => {
    for (let end = index + count; index < end; index++) rows.push({ text: raw[index] ?? '', changed });
  };
  const missing = (count: number) => {
    if (count > 0) rows.push({ text: `缺少 ${count} 行预期输出`, changed: true, missing: true });
  };
  if (parts) {
    let removed = 0;
    for (const part of parts) {
      if (part.removed) { removed += part.count; continue; }
      if (part.added) {
        addRows(part.count, true);
        missing(removed - part.count);
      } else {
        missing(removed);
        addRows(part.count);
      }
      removed = 0;
    }
    missing(removed);
  } else {
    actual.forEach((line, offset) => addRows(1, line !== wanted[offset]));
    missing(wanted.length - actual.length);
  }
  addRows(Math.max(0, raw.length - index));
  return rows;
}

export default function SampleOutput({ output, expected }: { output: string; expected?: string }) {
  const rows = useMemo(() => expected === undefined ? undefined : compare(output, expected), [output, expected]);
  if (!rows) return <textarea aria-label="程序输出" readOnly value={output} />;
  return <pre className="sample-output-diff" aria-label="程序输出" role="textbox" aria-readonly="true" aria-multiline="true" tabIndex={0}>
    {rows.map((row, index) => <span key={index} className={row.changed ? 'sample-line-different' : undefined}
      data-missing={row.missing || undefined}>{row.text || '\u00A0'}</span>)}
  </pre>;
}
