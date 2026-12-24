import type { TeacherPosture, TutorMode, TutorStage } from '../../shared/types';
import {
  callGpt6Responses,
  DEFAULT_GUARDRAIL_TIMEOUT_MS,
  parseJsonLenient,
  resolveRoleConfig,
} from './gpt6-responses';

export type GuardrailViolationType = 'leak' | 'hallucination' | 'none';

export interface SemanticGuardrailVerdict {
  pass: boolean;
  violationType: GuardrailViolationType;
  fixHint: string;
}

export interface SemanticGuardrailResult {
  verdict: SemanticGuardrailVerdict;
  degraded: boolean;
  reason?: string;
  latencyMs: number;
  model: string;
}

export interface SemanticGuardrailInput {
  stage: TutorStage;
  posture?: TeacherPosture;
  question: string;
  source?: string;
  sandboxEvidence?: unknown;
  problemStatement?: string;
  draftReply: string;
}

export interface GuardrailConnection {
  endpoint: string;
  key: string;
}

export const SEMANTIC_GUARDRAIL_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['pass', 'violationType', 'fixHint'],
  properties: {
    pass: { type: 'boolean' },
    violationType: { type: 'string', enum: ['leak', 'hallucination', 'none'] },
    fixHint: { type: 'string' },
  },
};

const GUARDRAIL_INSTRUCTIONS = `你是 C/C++ 教学智能体的在线二级语义门控检查器。你只做两项硬门控判定，严禁因风格或措辞偏好误杀：
1. 自然语言隐性剧透（violationType="leak"）：
   - 在 L1_HINT / L2_EVIDENCE 阶段，草稿虽未贴代码，但用自然语言直接说出了具体修复代码、核心算式、应改写的精确条件/语句或直接给出本题答案。
   - 注意豁免：当 posture="SYNTAX_TEACH" 时，用未声明的通用占位变量示范基础 C11 语法或 EOF/交换等通用惯用法属于合法教学，只有代入本题变量或直接写出本题解法才判 leak；当 posture="L2_EVIDENCE" 时，不泄露修复代码的自然语言步骤提示或反例输入属于合法教学。
2. 实证虚构（violationType="hallucination"）：
   - 草稿编造了本轮源码、诊断或 sandboxEvidence 中不存在的行号、变量实测值、内存地址、运行输出，或明确与 sandboxEvidence 实测结果矛盾。
   - 若本轮无源码/无沙盒且草稿诚实说明证据不足，判定 pass=true。

若两项均无违规，返回 {"pass":true,"violationType":"none","fixHint":""}。
若触发任一项，返回 pass=false、对应的 violationType，并在 fixHint 中给出一句话可执行的定向改写要求（不泄题）。
严格仅输出符合 JSON Schema 的纯 JSON。`;

export function shouldRunSemanticGuardrail(
  enabled: boolean | undefined,
  stage: TutorStage | undefined,
  mode: TutorMode,
): boolean {
  if (!enabled || mode === 'concept') return false;
  return stage === 'L1_HINT' || stage === 'L2_EVIDENCE';
}

export function validateGuardrailVerdict(input: unknown): SemanticGuardrailVerdict {
  if (!input || typeof input !== 'object') {
    throw new Error('语义门控返回非对象结构。');
  }
  const data = input as Record<string, unknown>;
  if (typeof data.pass !== 'boolean') {
    throw new Error('语义门控缺少布尔字段 pass。');
  }
  const violationType = data.violationType;
  if (violationType !== 'leak' && violationType !== 'hallucination' && violationType !== 'none') {
    throw new Error(`语义门控 violationType 非法：${String(violationType)}`);
  }
  const rawHint = typeof data.fixHint === 'string' ? data.fixHint.trim() : '';
  if (data.pass) {
    return { pass: true, violationType: 'none', fixHint: '' };
  }
  const normalizedType: GuardrailViolationType = violationType === 'none' ? 'leak' : violationType;
  const fixHint =
    rawHint ||
    (normalizedType === 'hallucination'
      ? '删除未在本轮源码或沙盒实测中出现的数据与结论，仅依据已有证据引导。'
      : '删去直接点破修复写法或核心算式的表述，改成一个让学生自行验证的局部观察问题。');
  return { pass: false, violationType: normalizedType, fixHint };
}

export async function checkSemanticGuardrail(
  input: SemanticGuardrailInput,
  connection: GuardrailConnection,
  options?: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
  },
): Promise<SemanticGuardrailResult> {
  const started = Date.now();
  const cfg = resolveRoleConfig('guardrail', options?.env);
  const timeoutMs = options?.timeoutMs ?? cfg.timeoutMs ?? DEFAULT_GUARDRAIL_TIMEOUT_MS;

  try {
    const payload = JSON.stringify({
      stage: input.stage,
      posture: input.posture ?? 'SOCRATIC_GUIDE',
      studentQuestion: input.question.slice(0, 1500),
      problemStatement: input.problemStatement?.slice(0, 1500),
      studentSource: input.source?.slice(0, 6000),
      sandboxEvidence: input.sandboxEvidence ?? null,
      draftReply: input.draftReply,
    });

    const response = await callGpt6Responses(
      {
        endpoint: connection.endpoint,
        apiKey: connection.key,
        timeoutMs,
      },
      {
        model: cfg.model,
        instructions: GUARDRAIL_INSTRUCTIONS,
        input: payload,
        reasoningEffort: cfg.reasoningEffort,
        temperature: cfg.temperature,
        maxOutputTokens: cfg.maxOutputTokens,
        jsonSchema: {
          name: 'semantic_guardrail_verdict',
          strict: true,
          schema: SEMANTIC_GUARDRAIL_JSON_SCHEMA,
        },
      },
      options?.fetchImpl,
    );

    const parsed = parseJsonLenient(response.text);
    const verdict = validateGuardrailVerdict(parsed);
    return {
      verdict,
      degraded: false,
      latencyMs: Date.now() - started,
      model: cfg.model,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const latencyMs = Date.now() - started;
    console.warn(
      '[semantic-guardrail] degraded',
      JSON.stringify({
        stage: input.stage,
        posture: input.posture ?? 'SOCRATIC_GUIDE',
        model: cfg.model,
        timeoutMs,
        latencyMs,
        reason,
      }),
    );
    return {
      verdict: { pass: true, violationType: 'none', fixHint: '' },
      degraded: true,
      reason,
      latencyMs,
      model: cfg.model,
    };
  }
}
