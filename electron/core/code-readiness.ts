import type { CodeShape, EvidenceState, RunEvent, TutorRequest } from '../../shared/types';

// Preserve token boundaries and line breaks, even for incomplete strings while typing.
export function stripCCommentsAndLiterals(source: string) {
  return source.replace(/\\\r?\n/g, '').replace(
    /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[^\n]|[^"\\\n])*"?|'(?:\\[^\n]|[^'\\\n])*'?/g,
    match => match.replace(/[^\n]/g, ' '));
}

export function syntaxFeatures(source: string) {
  const code = stripCCommentsAndLiterals(source).replace(/^\s*#.*$/gm, '');
  return {
    code,
    hasInputCall: /\b(?:scanf|getchar|fgets|gets|fscanf)\s*\(|\bcin\s*>>/.test(code),
    hasOutputCall: /\b(?:printf|putchar|puts|fprintf)\s*\(|\bcout\s*<</.test(code),
    hasLoop: /\b(?:for|while)\s*\(|\bdo\b/.test(code),
  };
}

export function analyzeCodeContext(request: TutorRequest, evidence?: Pick<RunEvent,'verdict'|'diagnostics'>,
  submission?: { accepted: boolean }) {
  const { code, ...features } = syntaxFeatures((request.mode === 'selection' ? request.selection?.text : request.source) ?? '');
  const declared = new Set<string>();
  let executableStatements = 0;
  const body = code.replace(/\b(?:int|void|char|float|double|long|short|unsigned|signed)\s+\**\w+\s*\([^;{}]*\)\s*\{/g, '{');
  for (const fragment of body.split(/[;{}]/)) {
    const part = fragment.trim();
    if (!part || /^return\s+0$/.test(part)) continue;
    const declaration = /^(?:(?:static|const|volatile|unsigned|signed|long|short|int|float|char|double|bool|size_t|void|struct\s+\w+)\s+)+(.+)$/s.exec(part);
    if (declaration) {
      for (const item of declaration[1].split(',')) {
        const name = /^\s*\**\s*([A-Za-z_]\w*)\s*(?=$|=|\[)/.exec(item)?.[1];
        if (name) declared.add(name);
      }
      if (!part.includes('=')) continue;
    }
    executableStatements++;
  }
  const codeShape: CodeShape = request.mode === 'selection' ? 'selection' : request.source === undefined ? 'absent'
    : !code.trim() ? 'empty' : executableStatements ? 'partial' : 'skeleton';
  const failed = evidence?.diagnostics?.some(d => d.severity === 'error') ||
    ['compile-error','runtime-error','wrong-answer','timeout','output-limit'].includes(evidence?.verdict ?? '');
  const evidenceState: EvidenceState = submission ? submission.accepted ? 'oj-pass' : 'oj-fail'
    : failed ? 'local-fail' : evidence?.verdict === 'passed' ? 'local-pass' : 'none';
  return { codeShape, evidenceState, ...features, executableStatements, declaredVars: [...declared] };
}

export type CodeInfo = ReturnType<typeof analyzeCodeContext>;
