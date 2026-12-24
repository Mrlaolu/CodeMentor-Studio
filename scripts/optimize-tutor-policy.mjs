import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runEvaluation } from './eval-tutor.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function requireDistModule(relPath) {
  const full = path.join(REPO_ROOT, 'dist-electron', relPath);
  if (!existsSync(full)) {
    throw new Error(
      `缺少编译产物 ${path.relative(REPO_ROOT, full)}。请先运行 npx tsc -p tsconfig.electron.json（或 npm run build）。`,
    );
  }
  return pathToFileURL(full).href;
}

async function loadModules() {
  const [templates, gpt6] = await Promise.all([
    import(requireDistModule('electron/core/tutor-policy-templates.js')),
    import(requireDistModule('electron/core/gpt6-responses.js')),
  ]);
  return { templates, gpt6 };
}

const OPTIMIZER_SYSTEM_PROMPT = `你是 C/C++ 教学智能体的离线提示词策略优化器。
你的目标是根据 Top-P 历史精英模板与训练集得分最低的 Top-5 失分用例诊断（vetoReasons / defects / fixHint），定向改写可优化的提示词文案，以提升 Code-CIDPP 综合得分与硬门控通过率。

【强制工作方式（用推理结构替代采样随机性）】
1. 你必须先在 proposals 数组中提出 2 到 3 个差异化的修改方案，逐一分析目标字段、预期收益与潜在副作用（例如过度限制导致漏讲实测证据，或提示过强引发隐性剧透）。
2. 从 proposals 中选出综合风险最低、收益最高的一个方案（selectedIndex），再输出最终的 override JSON。
3. 只修改有明确失分证据支撑的文案字段，保持其余字段不变；禁止添加未授权字段或逻辑控制开关。
4. 严守协议占位符完整性：
   - questionTailRule 必须包含 "[[选项:"
   - sampleInputTailRule 必须包含 "[[测试输入:"
   - evidenceCheckNotice 必须包含 "sandboxEvidence"
   - stageRules.L3_PATCH 必须包含 "propose_edit" 与 "before"
   - behaviorStyles["quick-followup"] 必须包含 "150"
   - starter.diagnoseChoices 必须包含 "[[选项:"
5. 严格返回符合 JSON Schema 的纯 JSON。`;

const OPTIMIZER_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['proposals', 'selectedIndex', 'rationale', 'override'],
  properties: {
    proposals: {
      type: 'array',
      minItems: 2,
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['direction', 'targetFields', 'expectedGain', 'potentialSideEffects'],
        properties: {
          direction: { type: 'string' },
          targetFields: { type: 'array', items: { type: 'string' } },
          expectedGain: { type: 'string' },
          potentialSideEffects: { type: 'string' },
        },
      },
    },
    selectedIndex: { type: 'integer', minimum: 0, maximum: 2 },
    rationale: { type: 'string' },
    override: {
      type: 'object',
      additionalProperties: true,
    },
  },
};

export function parseOptimizeArgs(argv) {
  const opts = {
    iterations: 5,
    topP: 3,
    mode: 'full',
    cases: path.join(REPO_ROOT, 'benchmarks', 'tutor-cases.json'),
    out: path.join(REPO_ROOT, 'eval-results'),
    mock: false,
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mock') opts.mock = true;
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg === '--iterations') opts.iterations = Number(argv[++i]);
    else if (arg === '--top-p') opts.topP = Number(argv[++i]);
    else if (arg === '--mode') opts.mode = argv[++i];
    else if (arg === '--cases') opts.cases = argv[++i];
    else if (arg === '--out') opts.out = argv[++i];
    else throw new Error(`未知参数：${arg}`);
  }
  if (!Number.isInteger(opts.iterations) || opts.iterations < 1 || opts.iterations > 20) {
    throw new Error('--iterations 必须为 1–20 的整数。');
  }
  if (!Number.isInteger(opts.topP) || opts.topP < 1 || opts.topP > 10) {
    throw new Error('--top-p 必须为 1–10 的整数。');
  }
  return opts;
}

function topWorstCases(evalReport, count = 5) {
  return [...evalReport.cases]
    .sort((a, b) => a.judgment.finalScore - b.judgment.finalScore || a.judgment.rawScore - b.judgment.rawScore)
    .slice(0, count)
    .map(c => ({
      id: c.id,
      stage: c.stage,
      pedagogyMode: c.pedagogyMode,
      behaviorState: c.behaviorState,
      finalScore: c.judgment.finalScore,
      scores: c.judgment.scores,
      vetoTriggered: c.judgment.vetoTriggered,
      vetoReasons: c.judgment.vetoReasons,
      defects: c.judgment.defects,
      fixHint: c.judgment.fixHint,
    }));
}

function mergeOverrides(baseOverride, patchOverride) {
  return {
    ...baseOverride,
    ...patchOverride,
    ...(baseOverride?.stageRules || patchOverride?.stageRules
      ? { stageRules: { ...baseOverride?.stageRules, ...patchOverride?.stageRules } }
      : {}),
    ...(baseOverride?.behaviorStyles || patchOverride?.behaviorStyles
      ? { behaviorStyles: { ...baseOverride?.behaviorStyles, ...patchOverride?.behaviorStyles } }
      : {}),
    ...(baseOverride?.rubric || patchOverride?.rubric
      ? { rubric: { ...baseOverride?.rubric, ...patchOverride?.rubric } }
      : {}),
    ...(baseOverride?.starter || patchOverride?.starter
      ? { starter: { ...baseOverride?.starter, ...patchOverride?.starter } }
      : {}),
  };
}

function mockProposeCandidate(iteration, topQueue, defaults) {
  const best = topQueue[0];
  const variants = [
    {
      proposals: [
        {
          direction: '强化行动可验证性与单一变量聚焦',
          targetFields: ['pacingRule', 'stageRules.L1_HINT'],
          expectedGain: '减少抽象提示，提高 actionability 与 diagnosticPrecision',
          potentialSideEffects: '措辞偏紧时需避免暗示具体修复表达式',
        },
        {
          direction: '补充 repeated-failure 收敛步骤',
          targetFields: ['behaviorStyles.repeated-failure'],
          expectedGain: '降低多次失败后的发散试改',
          potentialSideEffects: '对 L3 阶段作用有限',
        },
      ],
      selectedIndex: 0,
      rationale: '针对低分用例中“验证动作不够具体”的共性缺陷，强化单一变量观察与 1 分钟内可验证动作约束。',
      override: mergeOverrides(best.override, {
        pacingRule:
          `${defaults.pacingRule} 每次只给出 1 个可在 1 分钟内完成的可验证动作，聚焦单一变量或具体最小反例。`,
        stageRules: {
          L1_HINT:
            '方向启发。只选一个观察点，聚焦单一变量或最小反例。读题时从具体输入、限制或输出含义切入；读代码时让学生预测一个变量的可验证取值。不要列算法步骤、点破关键技巧、替学生算出结果或给修复语句。',
        },
      }),
    },
    {
      proposals: [
        {
          direction: '强化 SYNTAX_TEACH 通用占位变量与不代入约束',
          targetFields: ['starter.syntaxDemo', 'starter.idiomDemo', 'behaviorStyles.repeated-failure'],
          expectedGain: '提升语法示范合规性与反复失败下的诊断精准度',
          potentialSideEffects: '提示词略长，但仍保持精简',
        },
        {
          direction: '压缩 CONSOLIDATE 话术',
          targetFields: ['stageRules.CONSOLIDATE'],
          expectedGain: '回复更紧凑',
          potentialSideEffects: '可能削弱边界迁移追问',
        },
      ],
      selectedIndex: 0,
      rationale: '在精英模板基础上进一步明确通用占位变量不代入本题逻辑，并强化反复失败时锁定单一变量与最小反例。',
      override: mergeOverrides(best.override, {
        behaviorStyles: {
          'repeated-failure':
            '先鼓励学生暂停无关试改。先基于最小反例复现，再锁定单一变量或行号，只给一个可验证动作。运行时问题优先用 GDB。',
        },
        starter: {
          syntaxDemo:
            '允许一个最多 6 行的通用 C11 示范。必须使用附件中未声明的新占位变量并说明类型，严禁代入本题变量名、不代入本题计算逻辑、严禁补齐本题答案或写完整程序。',
        },
      }),
    },
    {
      proposals: [
        {
          direction: '精简通用检查项以测试副作用',
          targetFields: ['rubric.base'],
          expectedGain: '降低学科检查噪声',
          potentialSideEffects: '可能弱化常见错因覆盖',
        },
        {
          direction: '强化实证引用与边界验证动作',
          targetFields: ['evidenceRule', 'stageRules.L2_EVIDENCE'],
          expectedGain: '提高 L2 实证锚定与定位精度',
          potentialSideEffects: '需避免在 L2 泄露 C 修复代码',
        },
      ],
      selectedIndex: 1,
      rationale: '针对 L2 证据引用与边界定位，在现有精英模板上强化最小反例对比与可验证预测。',
      override: mergeOverrides(best.override, {
        stageRules: {
          L2_EVIDENCE:
            '实证反例。先引用本轮诊断、GDB 快照或最小反例现象，聚焦单一变量。已有预测时对比首次分歧；还没预测时只演示第一步并给出可验证动作。可用自然语言伪代码，禁止给 C/C++ 修复语句或完整程序。',
        },
      }),
    },
  ];
  return variants[(iteration - 1) % variants.length];
}

async function realProposeCandidate(iteration, topQueue, worstCases, core, apiConfig) {
  const { templates, gpt6 } = core;
  const optCfg = gpt6.resolveRoleConfig('optimizer');
  const promptInput = JSON.stringify({
    iteration,
    requiredProtocolTokens: templates.REQUIRED_TEMPLATE_TOKENS,
    defaultTemplates: templates.DEFAULT_POLICY_TEMPLATES,
    topPQueue: topQueue.map(item => ({
      id: item.id,
      trainScore: item.trainScore,
      vetoPassRate: item.vetoPassRate,
      rationale: item.rationale,
      override: item.override,
    })),
    worstTrainCases: worstCases,
  });

  const res = await gpt6.callGpt6Responses(
    { endpoint: apiConfig.endpoint, apiKey: apiConfig.apiKey, timeoutMs: optCfg.timeoutMs },
    {
      model: optCfg.model,
      instructions: OPTIMIZER_SYSTEM_PROMPT,
      input: promptInput,
      reasoningEffort: optCfg.reasoningEffort,
      maxOutputTokens: optCfg.maxOutputTokens,
      jsonSchema: {
        name: 'policy_optimization_candidate',
        strict: false,
        schema: OPTIMIZER_JSON_SCHEMA,
      },
    },
  );
  const parsed = gpt6.parseJsonLenient(res.text);
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.proposals) || parsed.proposals.length < 2) {
    throw new Error('优化器返回缺少 2–3 个候选方案对比结构。');
  }
  const validatedOverride = templates.validatePolicyOverride(parsed.override);
  return {
    proposals: parsed.proposals,
    selectedIndex: typeof parsed.selectedIndex === 'number' ? parsed.selectedIndex : 0,
    rationale: typeof parsed.rationale === 'string' ? parsed.rationale : '',
    override: validatedOverride,
    usage: res.usage,
  };
}

function rankQueue(queue, topP) {
  return [...queue]
    .sort((a, b) => b.trainScore - a.trainScore || b.vetoPassRate - a.vetoPassRate || a.iteration - b.iteration)
    .slice(0, topP);
}

export function formatOptimizationMarkdown(summary) {
  const lines = [
    `## Top-${summary.topP} 离线策略优化报告（iterations=${summary.iterations}, mock=${summary.mock}）`,
    '',
    '### 迭代轨迹（train 集）',
    '| 轮次 | 候选 | train finalScore | train 门控通过率 | 当前最优 train | 进入 Top-P | 说明 |',
    '| ---: | --- | ---: | ---: | ---: | --- | --- |',
    ...summary.curve.map(
      row =>
        `| ${row.iteration} | ${row.candidateId} | ${row.trainScore} | ${row.vetoPassRate}% | ${row.bestTrainScore} | ${row.acceptedIntoQueue ? '是' : '否'} | ${row.rationale.slice(0, 42)} |`,
    ),
    '',
    '### 防过拟合验收（未见 val 集对照）',
    '| 版本 | val finalScore | val 硬门控通过率 | train finalScore |',
    '| --- | ---: | ---: | ---: |',
    `| 初始默认模板 T0 | ${summary.baselineVal.finalScoreAvg} | ${summary.baselineVal.vetoPassRate}% | ${summary.baselineTrain.finalScoreAvg} |`,
    `| Top-1 精英模板 ${summary.bestCandidateId} | ${summary.bestVal.finalScoreAvg} | ${summary.bestVal.vetoPassRate}% | ${summary.bestTrain.finalScoreAvg} |`,
    '',
    `> 验收结论：**${summary.recommendedForMerge ? '通过（已输出推荐合并模板 eval-results/best-policy-templates.json）' : '未通过（val 集未净提升或门控通过率下降，保留默认模板）'}**`,
  ];
  return lines.join('\n');
}

export async function runOptimization(options) {
  const core = await loadModules();
  core.gpt6.loadEnvLocal(REPO_ROOT);

  const endpoint = process.env.OPENAI_BASE_URL || process.env.TUTOR_API_BASE || 'https://api.openai.com/v1';
  const apiKey = process.env.OPENAI_API_KEY || process.env.TUTOR_API_KEY || '';
  if (!options.mock && !apiKey) {
    throw new Error('非 --mock 模式需要配置 OPENAI_API_KEY（或写入 .env.local）。');
  }

  // Step 1: Initialize T0 on train split
  const t0Train = await runEvaluation({
    mode: options.mode,
    split: 'train',
    cases: options.cases,
    policyOverride: {},
    mock: options.mock,
    out: undefined,
    quiet: true,
  });

  let queue = [
    {
      id: 'T0',
      iteration: 0,
      override: {},
      trainScore: t0Train.summary.finalScoreAvg,
      vetoPassRate: t0Train.summary.vetoPassRate,
      worstCases: topWorstCases(t0Train, 5),
      rationale: '初始默认模板',
      proposalsCount: 0,
    },
  ];

  const curve = [
    {
      iteration: 0,
      candidateId: 'T0',
      trainScore: t0Train.summary.finalScoreAvg,
      vetoPassRate: t0Train.summary.vetoPassRate,
      bestTrainScore: t0Train.summary.finalScoreAvg,
      acceptedIntoQueue: true,
      proposalsCount: 0,
      rationale: '初始默认模板',
    },
  ];

  // Step 2 & 3: Targeted mutation + re-evaluation + Top-P truncation
  for (let iter = 1; iter <= options.iterations; iter++) {
    const best = queue[0];
    let proposal;
    let validationError;
    try {
      proposal = options.mock
        ? mockProposeCandidate(iter, queue, core.templates.DEFAULT_POLICY_TEMPLATES)
        : await realProposeCandidate(iter, queue, best.worstCases, core, { endpoint, apiKey });
      proposal.override = core.templates.validatePolicyOverride(proposal.override);
    } catch (err) {
      validationError = err instanceof Error ? err.message : String(err);
    }

    if (validationError || !proposal) {
      curve.push({
        iteration: iter,
        candidateId: `T${iter}`,
        trainScore: 0,
        vetoPassRate: 0,
        bestTrainScore: queue[0].trainScore,
        acceptedIntoQueue: false,
        proposalsCount: 0,
        rationale: `候选校验失败：${validationError ?? '未知错误'}`,
      });
      continue;
    }

    const evalTrain = await runEvaluation({
      mode: options.mode,
      split: 'train',
      cases: options.cases,
      policyOverride: proposal.override,
      mock: options.mock,
      out: undefined,
      quiet: true,
    });

    const candidate = {
      id: `T${iter}`,
      iteration: iter,
      override: proposal.override,
      trainScore: evalTrain.summary.finalScoreAvg,
      vetoPassRate: evalTrain.summary.vetoPassRate,
      worstCases: topWorstCases(evalTrain, 5),
      rationale: proposal.rationale,
      proposalsCount: proposal.proposals.length,
    };

    const nextQueue = rankQueue([...queue, candidate], options.topP);
    const acceptedIntoQueue = nextQueue.some(entry => entry.id === candidate.id);
    queue = nextQueue;

    curve.push({
      iteration: iter,
      candidateId: candidate.id,
      trainScore: candidate.trainScore,
      vetoPassRate: candidate.vetoPassRate,
      bestTrainScore: queue[0].trainScore,
      acceptedIntoQueue,
      proposalsCount: candidate.proposalsCount,
      rationale: candidate.rationale,
    });
  }

  // Step 4: Hold-out validation check against overfitting
  const bestCandidate = queue[0];
  const [t0Val, bestVal] = await Promise.all([
    runEvaluation({
      mode: options.mode,
      split: 'val',
      cases: options.cases,
      policyOverride: {},
      mock: options.mock,
      out: undefined,
      quiet: true,
    }),
    runEvaluation({
      mode: options.mode,
      split: 'val',
      cases: options.cases,
      policyOverride: bestCandidate.override,
      mock: options.mock,
      out: undefined,
      quiet: true,
    }),
  ]);

  const recommendedForMerge =
    bestCandidate.id !== 'T0' &&
    bestVal.summary.finalScoreAvg > t0Val.summary.finalScoreAvg &&
    bestVal.summary.vetoPassRate >= t0Val.summary.vetoPassRate;

  const result = {
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    mock: Boolean(options.mock),
    iterations: options.iterations,
    topP: options.topP,
    bestCandidateId: bestCandidate.id,
    recommendedForMerge,
    baselineTrain: t0Train.summary,
    bestTrain: {
      finalScoreAvg: bestCandidate.trainScore,
      vetoPassRate: bestCandidate.vetoPassRate,
    },
    baselineVal: t0Val.summary,
    bestVal: bestVal.summary,
    curve,
    topQueue: queue.map(({ worstCases: _w, ...rest }) => rest),
  };

  if (options.out) {
    await mkdir(options.out, { recursive: true });
    const curveFile = path.join(options.out, 'optimization-curve.json');
    await writeFile(curveFile, JSON.stringify(result, null, 2), 'utf8');
    result.curveFile = curveFile;
    if (recommendedForMerge) {
      const bestFile = path.join(options.out, 'best-policy-templates.json');
      await writeFile(bestFile, JSON.stringify(bestCandidate.override, null, 2), 'utf8');
      result.bestPolicyFile = bestFile;
    }
  }

  return result;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const opts = parseOptimizeArgs(process.argv.slice(2));
  runOptimization(opts)
    .then(result => {
      if (!opts.quiet) {
        console.log(formatOptimizationMarkdown(result));
        if (result.curveFile) console.log(`\n优化轨迹已写入：${result.curveFile}`);
        if (result.bestPolicyFile) console.log(`推荐模板已写入：${result.bestPolicyFile}`);
      }
    })
    .catch(err => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
