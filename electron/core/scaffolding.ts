import type { teachingIntent } from './pedagogy';
import type { CodeInfo } from './code-readiness';
import type { LearningSample, LearningState } from '../../shared/learning';
import type { OjTutorContext } from '../../shared/oj';
import type { RunEvent, SandboxCheck, TutorRequest, TutorStage } from '../../shared/types';
import { normalizeLines } from '../../shared/tutor';
import { hashText } from './workspace';

// Private to the current Pi branch. Neither the account nor the check input is stored here.
export interface ScaffoldState {
  key: string;
  stage: TutorStage;
  sameBugTurns: number;
  consecutiveFailures: number;
  lastErrorType?: string;
  lastCodeHash?: string;
  lastSubmissionId?: number;
  repeated: boolean;
}

type Outcome = Pick<RunEvent, 'verdict' | 'diagnostics' | 'runtimeFailure'>;
export function errorType(run?: Outcome) {
  if (!run || run.runtimeFailure?.kind === 'launch-error') return;
  if (run.runtimeFailure?.signal) return run.runtimeFailure.signal;
  const diagnostic = run.diagnostics?.find(item => item.severity === 'error');
  if (diagnostic) return 'compiler:' + hashText(diagnostic.message.trim()).slice(0, 16);
  if (run.verdict && !['stopped', 'passed', 'finished', 'built'].includes(run.verdict)) return run.verdict;
}

export interface FailureSeries { type: string; count: number }
interface Observation {
  key: string;
  request: TutorRequest;
  run?: Outcome;
  submission?: OjTutorContext['submission'];
  sample?: LearningSample;
  series?: FailureSeries;
  info?: CodeInfo;
  intent?: ReturnType<typeof teachingIntent>;
}

export function sourceHash(source?: string) {
  return source === undefined ? undefined : hashText(normalizeLines(source));
}

export function advanceScaffold(previous: ScaffoldState | undefined, observation: Observation): ScaffoldState {
  const { key, request, run, sample, submission, series } = observation;
  const prior = previous?.key === key ? previous : undefined;
  const codeHash = sourceHash(request.source);
  const changed = prior?.lastCodeHash !== codeHash;
  const { info, intent } = observation;
  const starting = info?.codeShape === 'empty' || info?.codeShape === 'skeleton';
  const success = !starting && (submission ? submission.accepted : sample?.state === 'rechecked');
  const cleared = submission ? submission.accepted : success || ['built', 'finished', 'passed'].includes(run?.verdict ?? sample?.lastVerdict ?? '');
  const observed = submission?.accepted ? undefined : submission ? 'oj:' + submission.verdict.replace(/^\s*\*\s*|-\d+$/g, '')
    : errorType(run) ?? (sample?.metrics.failures ? series?.type ?? errorType({ verdict: sample.lastVerdict ?? undefined }) : undefined);
  const tag = cleared ? undefined : observed ?? (!changed ? prior?.lastErrorType : undefined);
  const same = !!tag && tag === prior?.lastErrorType;
  const fresh = prior?.stage === 'CONSOLIDATE' || !!prior?.lastErrorType && !same;
  const sameBugTurns = same ? prior.sameBugTurns + 1 : tag ? 1 : 0;

  // A selected OJ verdict is a single observation, even when explained several times.
  const lastSubmissionId = Math.max(prior?.lastSubmissionId ?? 0, submission?.id ?? 0) || undefined;
  const newVerdict = submission && submission.id > (prior?.lastSubmissionId ?? 0);
  let consecutiveFailures = same ? prior.consecutiveFailures : 0;
  if (submission) {
    if (newVerdict && !submission.accepted) consecutiveFailures++;
  } else if (sample && series && series.type === tag) {
    consecutiveFailures = series.count;
  } else if (observed && tag) {
    // A snapshot alone cannot prove a new attempt or that checks were comparable.
    consecutiveFailures = Math.max(consecutiveFailures, 1);
  }
  const repeated = !!tag && (submission ? !!newVerdict && same : sample?.state === 'repeated-failure');
  let stage: TutorStage = 'L1_HINT';
  if (request.mode === 'revision') stage = 'L3_PATCH';
  else if (success) stage = 'CONSOLIDATE';
  else if (intent?.deadlockEscape) stage = prior?.stage === 'L2_EVIDENCE' ? 'L2_EVIDENCE' : 'L1_HINT';
  else if (intent?.diagnose || intent?.topic || intent?.solution) stage = 'L1_HINT';
  // A student answering a prompt is not necessarily asking for stronger help.
  else if (request.guidance === 'verify') stage = 'L2_EVIDENCE';
  else if (request.guidance === 'respond' && prior?.stage === 'L2_EVIDENCE' && !fresh) stage = 'L2_EVIDENCE';
  else if (request.guidance || intent?.response || request.mode === 'selection') stage = 'L1_HINT';
  else if (!fresh) {
    const hintsOnly = /只(?:想要|要|给|需)(?:一点)?提示|(?:别|不要|不用|禁止|无需).{0,8}(?:代写|代码|改法|答案|修改)/.test(request.question);
    if (prior?.stage === 'L2_EVIDENCE' && prior.repeated && repeated && same &&
        consecutiveFailures >= 3 && request.source?.trim() && !hintsOnly) stage = 'L3_PATCH';
    else if (sample?.state === 'quick-followup' || sample?.state === 'repeated-failure' ||
        sameBugTurns >= 2) stage = 'L2_EVIDENCE';
  }
  return { key, stage, sameBugTurns, consecutiveFailures, lastErrorType: tag,
    lastCodeHash: codeHash, lastSubmissionId, repeated };
}

export function allowSandboxTool(request: TutorRequest, stage?: TutorStage, behavior?: LearningState) {
  if (request.guidance && request.guidance !== 'verify') return false;
  if (!['chat', 'diagnostics'].includes(request.mode) || stage === 'L3_PATCH') return false;
  if (!stage) return true;
  const explicit = /沙盒|运行|调试|断点|编译|实测|\b(?:run|debug|compile|gdb|gcc)\b/i.test(request.question);
  if (explicit) return true;
  if (stage === 'CONSOLIDATE' || !request.source) return false;
  return stage === 'L2_EVIDENCE' || (behavior !== 'insufficient' && behavior !== 'editing');
}

// Use only inputs already sent to the tutor. Never copy the IDE's private console input.
function exampleInput(question: string, source: string, sample?: string, local?: string): Pick<SandboxCheck, 'stdin' | 'inputOrigin'> {
  const explicit = /(?:输入|stdin|input)\s*(?:为|是)?\s*[:：=]?\s*(?:["“`]([^"”`]+)["”`]|([-+]?\d+(?:[ \t]+[-+]?\d+)*))/i.exec(question);
  const value = explicit?.[1]?.replaceAll('\\n', '\n') ?? explicit?.[2];
  if (value && Buffer.byteLength(value) <= 8192) return { stdin: value, inputOrigin: 'question' };
  if (local !== undefined) return { stdin: local, inputOrigin: 'local' };
  if (sample && Buffer.byteLength(sample) <= 8192) return { stdin: sample, inputOrigin: 'sample' };
  if (/\b(?:scanf|getchar|fgets|fscanf|getc|gets)\s*\(/.test(source)) {
    return { stdin: '2\n1 2\n', inputOrigin: 'trial' };
  }
  return { stdin: '', inputOrigin: 'empty' };
}

export function evidenceCheck(state: ScaffoldState, request: TutorRequest, sample?: string, local?: string): SandboxCheck | undefined {
  if (request.guidance && request.guidance !== 'verify') return;
  const source = request.source;
  if (!(state.stage === 'L2_EVIDENCE' || state.stage === 'L3_PATCH' && request.mode !== 'revision') ||
      !source || !request.file?.toLowerCase().endsWith('.c') || !/\bmain\s*\(/.test(source) ||
      /^\s*#\s*include\s*"/m.test(source)) return;
  const debug = state.repeated || /断点|调试|\bgdb\b/i.test(request.question);
  let line: number | undefined;
  if (debug) {
    const specified = /第\s*(\d+)\s*行/.exec(request.question);
    const lines = normalizeLines(source).split('\n');
    if (specified && +specified[1] > 0 && +specified[1] <= lines.length) line = +specified[1];
    else if (state.lastErrorType === 'wrong-answer') {
      const output = lines.findIndex(text => /\b(?:printf|puts|putchar)\s*\(/.test(text));
      if (output >= 0) line = output + 1;
    }
  }
  return { mode: debug ? 'debug' : 'run', line, ...exampleInput(request.question, source, sample, local), replyOffset: 0 };
}
