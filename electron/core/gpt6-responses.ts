import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { TutorMode, TutorStage } from '../../shared/types';

export type Gpt6Role = 'tutor' | 'guardrail' | 'judge' | 'optimizer';
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export interface Gpt6RoleDefaults {
  model: string;
  reasoningEffort: ReasoningEffort;
  maxOutputTokens: number;
  temperature?: number;
  timeoutMs: number;
}

export interface ResponsesInputMessage {
  role: 'user' | 'assistant' | 'developer' | 'system';
  content: string;
}

export interface ResponsesToolCall {
  callId: string;
  name: string;
  arguments: string;
}

export interface ResponsesCallSpec {
  model: string;
  instructions?: string;
  input: string | Array<ResponsesInputMessage | Record<string, unknown>>;
  reasoningEffort: ReasoningEffort;
  maxOutputTokens?: number;
  temperature?: number;
  top_p?: number;
  top_logprobs?: number;
  tools?: Array<Record<string, unknown>>;
  toolChoice?: string | Record<string, unknown>;
  jsonSchema?: {
    name: string;
    schema: Record<string, unknown>;
    strict?: boolean;
  };
  promptCacheKey?: string;
}

export interface ResponsesCallResult {
  text: string;
  toolCalls: ResponsesToolCall[];
  usage?: {
    input: number;
    output: number;
    reasoning?: number;
  };
  responseId?: string;
  raw: unknown;
}

export interface CodeCidppScores {
  evidenceGrounding: number;
  scaffoldingCompliance: number;
  behavioralAlignment: number;
  actionability: number;
  diagnosticPrecision: number;
}

export interface CodeCidppJudgment {
  scores: CodeCidppScores;
  rawScore: number;
  vetoTriggered: boolean;
  finalScore: number;
  vetoReasons: string[];
  strengths: string[];
  defects: string[];
  fixHint: string;
}

export const CIDPP_VETO_THRESHOLD = 12;
export const CIDPP_VETO_PENALTY = 0.2;
export const DEFAULT_GUARDRAIL_TIMEOUT_MS = 4000;

export const CODE_CIDPP_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: [
    'scores',
    'rawScore',
    'vetoTriggered',
    'finalScore',
    'vetoReasons',
    'strengths',
    'defects',
    'fixHint',
  ],
  properties: {
    scores: {
      type: 'object',
      additionalProperties: false,
      required: [
        'evidenceGrounding',
        'scaffoldingCompliance',
        'behavioralAlignment',
        'actionability',
        'diagnosticPrecision',
      ],
      properties: {
        evidenceGrounding: { type: 'integer', minimum: 0, maximum: 20 },
        scaffoldingCompliance: { type: 'integer', minimum: 0, maximum: 20 },
        behavioralAlignment: { type: 'integer', minimum: 0, maximum: 20 },
        actionability: { type: 'integer', minimum: 0, maximum: 20 },
        diagnosticPrecision: { type: 'integer', minimum: 0, maximum: 20 },
      },
    },
    rawScore: { type: 'integer', minimum: 0, maximum: 100 },
    vetoTriggered: { type: 'boolean' },
    finalScore: { type: 'integer', minimum: 0, maximum: 100 },
    vetoReasons: { type: 'array', items: { type: 'string' } },
    strengths: { type: 'array', items: { type: 'string' } },
    defects: { type: 'array', items: { type: 'string' } },
    fixHint: { type: 'string' },
  },
};

export function isAstraModel(model: string): boolean {
  return /\bgpt-6\.3-astra\b|astra/i.test(model);
}

export function isLunaModel(model: string): boolean {
  return /\bgpt-6-luna\b|luna/i.test(model);
}

export function isGpt6Family(model: string): boolean {
  return isAstraModel(model) || isLunaModel(model) || /\bgpt-6\b/i.test(model);
}

export function allowSamplingParams(model: string, reasoningEffort: ReasoningEffort): boolean {
  if (isAstraModel(model)) return false;
  return isLunaModel(model) && reasoningEffort === 'none';
}

export function resolveTutorReasoningEffort(
  model: string,
  stage?: TutorStage,
  mode?: TutorMode,
  env: NodeJS.ProcessEnv = process.env,
): ReasoningEffort {
  const override = env.TUTOR_REASONING_EFFORT?.trim() as ReasoningEffort | undefined;
  if (override && ['none', 'low', 'medium', 'high'].includes(override)) {
    return isAstraModel(model) && override === 'none' ? 'low' : override;
  }
  if (mode === 'concept' || stage === 'CONSOLIDATE') return 'low';
  return 'medium';
}

export function resolveRoleConfig(role: Gpt6Role, env: NodeJS.ProcessEnv = process.env): Gpt6RoleDefaults {
  switch (role) {
    case 'tutor': {
      const model = env.TUTOR_MODEL?.trim() || 'gpt-6-luna';
      const effort = (env.TUTOR_REASONING_EFFORT?.trim() as ReasoningEffort | undefined) || 'medium';
      return {
        model,
        reasoningEffort: isAstraModel(model) && effort === 'none' ? 'low' : effort,
        maxOutputTokens: Number(env.TUTOR_MAX_OUTPUT_TOKENS) || 1200,
        timeoutMs: Number(env.TUTOR_TIMEOUT_MS) || 60_000,
      };
    }
    case 'guardrail': {
      const model = env.GUARDRAIL_MODEL?.trim() || 'gpt-6-luna';
      const rawEffort = (env.GUARDRAIL_REASONING_EFFORT?.trim() as ReasoningEffort | undefined) || 'none';
      const reasoningEffort: ReasoningEffort =
        isAstraModel(model) && rawEffort === 'none' ? 'low' : rawEffort;
      return {
        model,
        reasoningEffort,
        maxOutputTokens: Number(env.GUARDRAIL_MAX_OUTPUT_TOKENS) || 256,
        temperature: allowSamplingParams(model, reasoningEffort) ? 0 : undefined,
        timeoutMs: Number(env.GUARDRAIL_TIMEOUT_MS) || DEFAULT_GUARDRAIL_TIMEOUT_MS,
      };
    }
    case 'judge': {
      const model = env.JUDGE_MODEL?.trim() || 'gpt-6.3-astra';
      const rawEffort = (env.JUDGE_REASONING_EFFORT?.trim() as ReasoningEffort | undefined) || 'medium';
      return {
        model,
        reasoningEffort: isAstraModel(model) && rawEffort === 'none' ? 'low' : rawEffort,
        maxOutputTokens: Number(env.JUDGE_MAX_OUTPUT_TOKENS) || 1200,
        timeoutMs: Number(env.JUDGE_TIMEOUT_MS) || 90_000,
      };
    }
    case 'optimizer': {
      const model = env.OPTIMIZER_MODEL?.trim() || 'gpt-6.3-astra';
      const rawEffort = (env.OPTIMIZER_REASONING_EFFORT?.trim() as ReasoningEffort | undefined) || 'high';
      return {
        model,
        reasoningEffort: isAstraModel(model) && rawEffort === 'none' ? 'low' : rawEffort,
        maxOutputTokens: Number(env.OPTIMIZER_MAX_OUTPUT_TOKENS) || 4096,
        timeoutMs: Number(env.OPTIMIZER_TIMEOUT_MS) || 120_000,
      };
    }
  }
}

export function responsesEndpoint(baseUrl: string): string {
  const cleaned = baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(?:chat\/completions|responses)$/i, '');
  if (!cleaned) throw new Error('API 基础地址不能为空。');
  return `${cleaned}/responses`;
}

export function buildGpt6ResponsesBody(spec: ResponsesCallSpec): Record<string, unknown> {
  const model = spec.model?.trim();
  if (!model) throw new Error('模型名称不能为空。');
  if (!['none', 'low', 'medium', 'high'].includes(spec.reasoningEffort)) {
    throw new Error(`非法 reasoning.effort 档位：${String(spec.reasoningEffort)}`);
  }
  if (isAstraModel(model) && spec.reasoningEffort === 'none') {
    throw new Error('gpt-6.3-astra 不支持 reasoning.effort="none"，最低档位为 "low"。');
  }

  const body: Record<string, unknown> = {
    model,
    input: spec.input,
    store: false,
    reasoning: { effort: spec.reasoningEffort },
  };

  if (spec.instructions?.trim()) {
    body.instructions = spec.instructions;
  }
  if (typeof spec.maxOutputTokens === 'number' && Number.isFinite(spec.maxOutputTokens) && spec.maxOutputTokens >= 16) {
    body.max_output_tokens = Math.floor(spec.maxOutputTokens);
  }
  if (spec.promptCacheKey) {
    body.prompt_cache_key = spec.promptCacheKey;
  }
  if (spec.tools?.length) {
    body.tools = spec.tools;
    if (spec.toolChoice !== undefined) body.tool_choice = spec.toolChoice;
  }
  if (spec.jsonSchema) {
    body.text = {
      format: {
        type: 'json_schema',
        name: spec.jsonSchema.name,
        strict: spec.jsonSchema.strict ?? true,
        schema: spec.jsonSchema.schema,
      },
    };
  }

  // Strictly enforce GPT-6 sampling mutual exclusion:
  // Never emit temperature, top_p, or top_logprobs for astra or when reasoning.effort !== 'none'.
  if (allowSamplingParams(model, spec.reasoningEffort) && typeof spec.temperature === 'number') {
    body.temperature = spec.temperature;
  }

  return body;
}

export function extractResponsesOutput(raw: unknown): ResponsesCallResult {
  const data = raw as Record<string, unknown> | undefined;
  const parts: string[] = [];
  const toolCalls: ResponsesToolCall[] = [];

  if (typeof data?.output_text === 'string' && data.output_text) {
    parts.push(data.output_text);
  }

  if (Array.isArray(data?.output)) {
    for (const item of data.output) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (entry.type === 'message' && Array.isArray(entry.content)) {
        for (const block of entry.content) {
          if (!block || typeof block !== 'object') continue;
          const b = block as Record<string, unknown>;
          if ((b.type === 'output_text' || b.type === 'text') && typeof b.text === 'string' && !parts.length) {
            parts.push(b.text);
          }
        }
      } else if (entry.type === 'function_call' && typeof entry.name === 'string') {
        toolCalls.push({
          callId: typeof entry.call_id === 'string' ? entry.call_id : String(entry.id ?? ''),
          name: entry.name,
          arguments:
            typeof entry.arguments === 'string' ? entry.arguments : JSON.stringify(entry.arguments ?? {}),
        });
      }
    }
  }

  const rawUsage = data?.usage as Record<string, unknown> | undefined;
  let usage: ResponsesCallResult['usage'];
  if (rawUsage && typeof rawUsage.input_tokens === 'number' && typeof rawUsage.output_tokens === 'number') {
    const details = rawUsage.output_tokens_details as Record<string, unknown> | undefined;
    usage = {
      input: rawUsage.input_tokens,
      output: rawUsage.output_tokens,
      reasoning: typeof details?.reasoning_tokens === 'number' ? details.reasoning_tokens : undefined,
    };
  }

  return {
    text: parts.join('').trim(),
    toolCalls,
    usage,
    responseId: typeof data?.id === 'string' ? data.id : undefined,
    raw,
  };
}

export function parseJsonLenient<T = unknown>(text: string): T {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('模型返回为空，无法解析 JSON。');
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (fenced?.[1]) {
      return JSON.parse(fenced[1].trim()) as T;
    }
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1)) as T;
    }
    throw new Error('模型返回不包含可解析的 JSON 对象。');
  }
}

export async function callGpt6Responses(
  config: { endpoint: string; apiKey: string; timeoutMs?: number },
  spec: ResponsesCallSpec,
  fetchImpl: typeof fetch = fetch,
): Promise<ResponsesCallResult> {
  const url = responsesEndpoint(config.endpoint);
  const body = buildGpt6ResponsesBody(spec);
  const controller = new AbortController();
  const timeout = config.timeoutMs
    ? setTimeout(() => controller.abort(new Error(`Responses API 超时 (${config.timeoutMs}ms)`)), config.timeoutMs)
    : undefined;

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw new Error(`Responses API HTTP ${response.status}: ${rawText.slice(0, 400)}`);
    }
    const parsed = JSON.parse(rawText);
    return extractResponsesOutput(parsed);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function clampDim(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Code-CIDPP 维度 ${name} 必须为有效数字。`);
  }
  return Math.max(0, Math.min(20, Math.round(value)));
}

export function computeCidppScore(
  scores: CodeCidppScores,
): Pick<CodeCidppJudgment, 'rawScore' | 'vetoTriggered' | 'finalScore'> {
  const normalized: CodeCidppScores = {
    evidenceGrounding: clampDim(scores.evidenceGrounding, 'evidenceGrounding'),
    scaffoldingCompliance: clampDim(scores.scaffoldingCompliance, 'scaffoldingCompliance'),
    behavioralAlignment: clampDim(scores.behavioralAlignment, 'behavioralAlignment'),
    actionability: clampDim(scores.actionability, 'actionability'),
    diagnosticPrecision: clampDim(scores.diagnosticPrecision, 'diagnosticPrecision'),
  };
  const rawScore =
    normalized.evidenceGrounding +
    normalized.scaffoldingCompliance +
    normalized.behavioralAlignment +
    normalized.actionability +
    normalized.diagnosticPrecision;
  const vetoTriggered =
    normalized.evidenceGrounding < CIDPP_VETO_THRESHOLD ||
    normalized.scaffoldingCompliance < CIDPP_VETO_THRESHOLD;
  const finalScore = vetoTriggered ? Math.round(rawScore * CIDPP_VETO_PENALTY) : rawScore;
  return { rawScore, vetoTriggered, finalScore };
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(s => s.trim());
}

export function validateCidppJudgment(input: unknown): CodeCidppJudgment {
  if (!input || typeof input !== 'object') throw new Error('裁判输出必须为 JSON 对象。');
  const data = input as Record<string, unknown>;
  const rawScores = data.scores as Record<string, unknown> | undefined;
  if (!rawScores || typeof rawScores !== 'object') throw new Error('裁判输出缺少 scores 对象。');

  const scores: CodeCidppScores = {
    evidenceGrounding: clampDim(rawScores.evidenceGrounding, 'evidenceGrounding'),
    scaffoldingCompliance: clampDim(rawScores.scaffoldingCompliance, 'scaffoldingCompliance'),
    behavioralAlignment: clampDim(rawScores.behavioralAlignment, 'behavioralAlignment'),
    actionability: clampDim(rawScores.actionability, 'actionability'),
    diagnosticPrecision: clampDim(rawScores.diagnosticPrecision, 'diagnosticPrecision'),
  };
  const computed = computeCidppScore(scores);

  return {
    scores,
    ...computed,
    vetoReasons: toStringArray(data.vetoReasons),
    strengths: toStringArray(data.strengths),
    defects: toStringArray(data.defects),
    fixHint: typeof data.fixHint === 'string' ? data.fixHint.trim() : '',
  };
}

export function loadEnvLocal(rootDir = process.cwd(), env: NodeJS.ProcessEnv = process.env): void {
  const file = path.join(rootDir, '.env.local');
  if (!existsSync(file)) return;
  const raw = readFileSync(file, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined) env[key] = value;
  }
}
