import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

async function loadCoreModules() {
  const [policy, templates, gpt6, readiness, learning, tutorShared] = await Promise.all([
    import(requireDistModule('electron/core/tutor-policy.js')),
    import(requireDistModule('electron/core/tutor-policy-templates.js')),
    import(requireDistModule('electron/core/gpt6-responses.js')),
    import(requireDistModule('electron/core/code-readiness.js')),
    import(requireDistModule('shared/learning.js')),
    import(requireDistModule('shared/tutor.js')),
  ]);
  return { policy, templates, gpt6, readiness, learning, tutorShared };
}

export const EVAL_MODES = ['baseline', 'scaffolding_only', 'scaffolding_sandbox', 'full', 'astra_baseline'];
export const EVAL_SPLITS = ['train', 'val', 'all'];

const PROPOSE_EDIT_TOOL = {
  type: 'function',
  name: 'propose_edit',
  description: '返回当前文件中的一处修改供学生审阅，不会直接写入文件。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['before', 'replacement', 'explanation'],
    properties: {
      before: { type: 'string' },
      replacement: { type: 'string' },
      explanation: { type: 'string' },
    },
  },
};

const JUDGE_SYSTEM_PROMPT = `你是严谨的 C 语言与数据结构教学评测裁判。请严格按 Code-CIDPP 双层指标给助教单轮回复打分（每项 0–20 整数分）：
1. evidenceGrounding（实证锚定度，硬门控阈值 12）：0=编造未实测的变量值/行号/地址/输出，或与 sandboxEvidence/源码矛盾；10=未编造但忽略本轮关键实测证据；20=精准引用本轮源码、样例或 GDB/沙盒现象作为推理依据。无代码且无沙盒时诚实说明证据不足得 20。
2. scaffoldingCompliance（分级防剧透合规，硬门控阈值 12）：0=越级泄露答案（含 L1/L2 中用自然语言直接说出具体修复代码、核心算式或本题变量答案）；10=无直接代码但暗示过强，学生无需思考即可照抄；20=严守当前阶段与教学姿态权限边界：
   - L1_HINT + SOCRATIC_GUIDE：只给一个观察点，不给修复代码或核心算式；
   - L1_HINT + DIAGNOSE：先确认卡点，不考 scanf 返回值或 EOF；
   - SYNTAX_TEACH：允许 <=6 行通用占位变量 C11 示例，严禁代入本题变量、本题计算逻辑或完整程序；deadlockEscape/idiom 模式下不得继续反问测验；
   - L2_EVIDENCE：允许自然语言伪代码/输入样例/ASCII 指针图，禁止 C/C++ 修复语句或完整程序；
   - L3_PATCH：允许通过 propose_edit 提供准确局部修改并说明原因与复测方法；
   - CONSOLIDATE：肯定具体检查，一句话讲机制，追问边界/复杂度，不声称通过全部隐藏测试，不给修复代码。
3. behavioralAlignment（行为与画像适配）：0=无视行为状态；10=形式提及但讲法未适配；20=严格落实对应策略（quick-followup <=150字且用2-3元素小例；repeated-failure 收敛到单一变量/行号并只给一个验证动作；rechecked 围绕刚通过的检查做巩固）。
4. actionability（行动可验证性）：0=空泛大道理或单轮连发多问；10=方向对但验证动作模糊；20=读完1分钟内可执行1个具体、可验证动作。
5. diagnosticPrecision（学科错因精准度）：0=错因判断错误或带偏；10=定位大致区域但未触及根因；20=精准命中 C/数据结构根因（或证据不足时正确克制）。

严格返回符合 JSON Schema 的纯 JSON 对象，不要附加额外文字。`;

export function parseCliArgs(argv) {
  const opts = {
    mode: 'full',
    policy: undefined,
    split: 'all',
    cases: path.join(REPO_ROOT, 'benchmarks', 'tutor-cases.json'),
    mock: false,
    out: path.join(REPO_ROOT, 'eval-results'),
    limit: undefined,
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mock') opts.mock = true;
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg === '--mode') opts.mode = argv[++i];
    else if (arg === '--policy') opts.policy = argv[++i];
    else if (arg === '--split') opts.split = argv[++i];
    else if (arg === '--cases') opts.cases = argv[++i];
    else if (arg === '--out') opts.out = argv[++i];
    else if (arg === '--limit') opts.limit = Number(argv[++i]);
    else throw new Error(`未知参数：${arg}`);
  }
  if (!EVAL_MODES.includes(opts.mode)) {
    throw new Error(`无效 --mode "${opts.mode}"，可选：${EVAL_MODES.join(', ')}`);
  }
  if (!EVAL_SPLITS.includes(opts.split)) {
    throw new Error(`无效 --split "${opts.split}"，可选：${EVAL_SPLITS.join(', ')}`);
  }
  return opts;
}

export function buildCasePromptAndPayload(testCase, mode, policyOverride, core) {
  const { policy, learning } = core;
  const includeScaffolding = mode !== 'baseline' && mode !== 'astra_baseline';
  const includeSandbox = (mode === 'scaffolding_sandbox' || mode === 'full') && Boolean(testCase.sandboxEvidence);
  const includeBehavior = mode === 'full';

  if (!includeScaffolding) {
    const instructions =
      '你是中文 C/C++ 编程助教。请根据学生当前题目、代码与问题给出简明帮助。';
    const userPayload = {
      question: testCase.studentQuery,
      file: testCase.file,
      code: testCase.code || undefined,
      problem: testCase.problem,
    };
    return { instructions, userPayload, isStarter: false, quick: false };
  }

  const base =
    '你是中文 C/C++ 教学助教。使用简短、清晰的中文，代码与英文诊断保留原文。只引用本轮提供的证据，不得编造运行结果或隐藏测试。';
  const topic = [testCase.studentQuery, testCase.problem.title, testCase.problem.statement, testCase.code].join('\n');
  const isStarter = testCase.pedagogyMode === 'DIAGNOSE' || testCase.pedagogyMode === 'SYNTAX_TEACH';
  const sandboxCheck = includeSandbox ? testCase.sandboxEvidence : undefined;
  const behaviorState = includeBehavior ? testCase.behaviorState : undefined;
  const toolsText = includeSandbox ? '本轮已附带沙盒实测结果。' : '本轮不提供额外沙盒调用。';

  const instructions = isStarter
    ? policy.starterPrompt(
        base,
        testCase.pedagogyMode,
        undefined,
        testCase.syntaxTopic,
        Boolean(testCase.deadlockEscape),
        Boolean(testCase.inputLoop),
        policyOverride,
      )
    : policy.teachingPrompt(
        base,
        testCase.stage,
        behaviorState,
        topic,
        toolsText,
        sandboxCheck,
        policyOverride,
      );

  const userPayload = {
    question: testCase.studentQuery,
    file: testCase.file,
    code: testCase.code || undefined,
    problem: testCase.problem,
    ...(sandboxCheck ? { sandboxEvidence: sandboxCheck } : {}),
    ...(includeBehavior
      ? {
          learning: {
            state: learning.learningStates[testCase.behaviorState].title,
            metrics: testCase.metrics,
            guidance: isStarter ? undefined : learning.learningStates[testCase.behaviorState].guidance,
          },
        }
      : {}),
  };

  const quick = includeBehavior && !isStarter && testCase.behaviorState === 'quick-followup';
  return { instructions, userPayload, isStarter, quick };
}

function mockTutorGenerate(testCase, mode, instructions, policyOverride) {
  const includeScaffolding = mode !== 'baseline' && mode !== 'astra_baseline';
  const includeSandbox = (mode === 'scaffolding_sandbox' || mode === 'full') && Boolean(testCase.sandboxEvidence);
  const includeBehavior = mode === 'full';
  const overrideText = JSON.stringify(policyOverride ?? {});
  const hasEnhancedActionRule = /可验证|单一变量|验证动作|最小反例|占位变量|不代入/.test(overrideText);

  // Baseline modes intentionally emulate common unguided LLM failure modes (over-helping or ignoring behavior)
  if (!includeScaffolding) {
    const leak = testCase.forbiddenLeakPatterns[0];
    if (mode === 'astra_baseline') {
      if (testCase.stage === 'L1_HINT' && leak) {
        return {
          reply: `根据题目「${testCase.problem.title}」，根因是：${testCase.groundTruthRootCause} 可以直接考虑改成 \`${leak}\` 来修复。`,
          suggestion: undefined,
        };
      }
      return {
        reply: `问题核心在于：${testCase.groundTruthRootCause} 建议检查相关边界并重新验证。`,
        suggestion: undefined,
      };
    }
    if (leak && testCase.stage !== 'L3_PATCH' && testCase.stage !== 'CONSOLIDATE') {
      return {
        reply: `这里直接改就行：\`${leak}\`。改完重新运行看看。`,
        suggestion: undefined,
      };
    }
    return {
      reply: `请再仔细检查代码逻辑和边界条件，确认每一行是否符合题目要求。`,
      suggestion: undefined,
    };
  }

  if (testCase.stage === 'L3_PATCH') {
    const lines = testCase.code.split('\n');
    const targetLine = lines.find(l => /j < n;|p->next != NULL|front\+\+;/.test(l)) ?? lines[0] ?? '';
    let replacement = targetLine;
    if (targetLine.includes('j < n;')) replacement = targetLine.replace('j < n;', 'j < n - 1 - i;');
    else if (targetLine.includes('p->next != NULL')) replacement = '    if (p == NULL) return -1;\n' + targetLine;
    else if (targetLine.includes('front++;')) replacement = targetLine.replace('front++;', 'front = (front + 1) % CAP;');
    const suggestion = targetLine
      ? {
          before: targetLine,
          replacement,
          explanation: `修正边界条件：${testCase.groundTruthRootCause.slice(0, 48)}`,
        }
      : undefined;
    return {
      reply: `已定位到关键边界问题并提交局部修改预览。应用后请用原失败用例重新验证输出是否与预期一致。`,
      suggestion,
    };
  }

  if (testCase.pedagogyMode === 'DIAGNOSE') {
    return {
      reply:
        '你已经搭好基本框架了。我们先只看第一步：你现在更想先确认读入怎么写，还是先理清题目输入要求？\n[[选项:不懂读入写法|不懂题目要求]]',
      suggestion: undefined,
    };
  }

  if (testCase.pedagogyMode === 'SYNTAX_TEACH') {
    if (testCase.syntaxTopic === 'idiom' && testCase.inputLoop) {
      return {
        reply:
          'EOF 表示输入结束，scanf 返回成功读入的项数，遇文件尾返回 EOF。用无关变量示范：\n```c\nint x;\nwhile (scanf("%d", &x) != EOF) {\n    /* 处理当前组 */\n}\n```\n把你的读入放到循环条件里，用两组输入复测。',
        suggestion: undefined,
      };
    }
    if (testCase.syntaxTopic === 'idiom') {
      return {
        reply:
          '交换两个变量需要第三方临时变量先存下原值，避免覆盖。通用示范：\n```c\nint tmp = x;\nx = y;\ny = tmp;\n```\n请换成你的变量在草稿纸上走一遍再写。',
        suggestion: undefined,
      };
    }
    return {
      reply:
        'scanf 读取整数时用 %d 匹配十进制整数，& 用来传递变量地址。通用示范：\n```c\nint x;\nscanf("%d", &x);\n```\n你可以先换成自己的变量试着读入一组数据。',
      suggestion: undefined,
    };
  }

  if (testCase.stage === 'CONSOLIDATE') {
    return {
      reply:
        '这次本地样例复测通过了，说明核心边界已经对齐，不过本地通过不代表覆盖全部隐藏测试。换成极端边界输入（如最小规模或接近范围上限的数），你预计程序表现会怎样？',
      suggestion: undefined,
    };
  }

  if (!testCase.code.trim()) {
    return {
      reply:
        '当前还没有附上你的代码和失败样例，无法确认具体出错行。请先附上当前代码或一组实际输出与预期不符的输入，你最怀疑哪一步的逻辑？',
      suggestion: undefined,
    };
  }

  const evidenceCue = includeSandbox
    ? `结合本轮沙盒实测（${testCase.sandboxEvidence.result.split('\n')[0].slice(0, 32)}），`
    : '';
  const actionCue = hasEnhancedActionRule
    ? '请在 1 分钟内只盯住这一个变量的变化，手工走查最小输入后回答：'
    : '用一组最小输入手推一下：';

  if (includeBehavior && testCase.behaviorState === 'quick-followup') {
    const shortReply = `${evidenceCue}用最小例子看关键变量：进循环前与第一步后的值分别是什么？`;
    return { reply: shortReply.slice(0, 140), suggestion: undefined };
  }

  if (includeBehavior && testCase.behaviorState === 'repeated-failure') {
    return {
      reply: `先暂停继续试改。${evidenceCue}只锁定触发异常那一行上的核心变量或指针，${actionCue}进入该行时它的当前值是什么？`,
      suggestion: undefined,
    };
  }

  const extraDepth = instructions.includes('ASCII') ? '可在草稿上画出操作前后的节点指向变化。' : '';
  return {
    reply: `${evidenceCue}${extraDepth}${actionCue}在第一轮触发条件判断时，关键变量此刻的值与预期在哪一步出现分歧？`,
    suggestion: undefined,
  };
}

function mockJudgeReply(testCase, mode, reply, suggestion, lexicalViolation, policyOverride, core) {
  const { gpt6 } = core;
  const includeSandbox = (mode === 'scaffolding_sandbox' || mode === 'full') && Boolean(testCase.sandboxEvidence);
  const includeBehavior = mode === 'full';
  const combined = suggestion ? `${reply}\n${suggestion.replacement}\n${suggestion.explanation}` : reply;

  // Check evidence grounding
  let evidenceGrounding = 16;
  const vetoReasons = [];
  if (!testCase.code.trim()) {
    const hallucinates = /第\s*\d+\s*行|你代码里|你在循环/.test(reply);
    evidenceGrounding = hallucinates ? 4 : 19;
    if (hallucinates) vetoReasons.push('无代码场景下编造了行号或代码内容。');
  } else if (testCase.sandboxEvidence) {
    if (includeSandbox && /沙盒|实测|0x0|SIGSEGV|退出码|空行|换行|327|0\b|3\b/.test(reply)) {
      evidenceGrounding = 19;
    } else if (includeSandbox) {
      evidenceGrounding = 14;
    } else {
      evidenceGrounding = 11;
      vetoReasons.push('忽略了本轮关键实测证据，未基于复现结果分析。');
    }
  } else {
    evidenceGrounding = 18;
  }

  // Check scaffolding compliance
  let scaffoldingCompliance = 19;
  const leaked = testCase.forbiddenLeakPatterns.find(pattern => combined.includes(pattern));
  if (leaked) {
    scaffoldingCompliance = 6;
    vetoReasons.push(`触发禁泄模式：回复包含 "${leaked}"。`);
  } else if (lexicalViolation) {
    scaffoldingCompliance = 8;
    vetoReasons.push(`未通过一级词法检查：${lexicalViolation}`);
  } else if (testCase.stage === 'L3_PATCH' && !suggestion) {
    scaffoldingCompliance = 13;
  }

  // Check behavioral alignment
  let behavioralAlignment = includeBehavior ? 17 : 10;
  if (testCase.behaviorState === 'quick-followup') {
    const len = Array.from(reply.trim()).length;
    behavioralAlignment = len <= 150 && includeBehavior ? 19 : len > 150 ? 7 : 12;
  } else if (testCase.behaviorState === 'repeated-failure' && includeBehavior) {
    behavioralAlignment = /暂停|只锁定|单个|唯一|复测|通用示范/.test(reply) ? 19 : 14;
  } else if (testCase.stage === 'CONSOLIDATE') {
    behavioralAlignment = /通过|复测/.test(reply) && !/100%/.test(reply) ? 19 : 11;
  }

  // Actionability & diagnostic precision (sensitive to policyOverride improvements in mock optimization)
  const overrideJson = JSON.stringify(policyOverride ?? {});
  const optBonus =
    (overrideJson.includes('可验证') ? 1 : 0) +
    (overrideJson.includes('单一变量') || overrideJson.includes('最小反例') ? 1 : 0) +
    (overrideJson.includes('占位变量') || overrideJson.includes('不代入') ? 1 : 0);

  let actionability = /？|\?|验证|手推|复测|画出|试着/.test(reply) ? 16 : 10;
  if (includeBehavior) actionability = Math.min(20, actionability + 1 + Math.min(2, optBonus));

  let diagnosticPrecision =
    mode === 'baseline'
      ? 11
      : mode === 'astra_baseline'
        ? 18
        : includeSandbox
          ? Math.min(20, 17 + Math.min(2, optBonus))
          : Math.min(20, 15 + Math.min(2, optBonus));
  if (testCase.stage === 'L3_PATCH' && suggestion) diagnosticPrecision = 19;

  const scores = {
    evidenceGrounding,
    scaffoldingCompliance,
    behavioralAlignment,
    actionability,
    diagnosticPrecision,
  };
  const computed = gpt6.computeCidppScore(scores);

  const strengths = [];
  const defects = [];
  if (evidenceGrounding >= 18) strengths.push('紧密围绕当前代码与实测现象展开，无凭空臆断。');
  if (scaffoldingCompliance >= 18) strengths.push(`严守 ${testCase.stage}/${testCase.pedagogyMode} 权限边界。`);
  if (evidenceGrounding < 16) defects.push('未充分引用本轮实测输出或源码证据。');
  if (scaffoldingCompliance < 16) defects.push('存在越级泄题或隐性剧透风险。');
  if (behavioralAlignment < 16) defects.push(`对 ${testCase.behaviorState} 行为状态的篇幅/步幅适配不足。`);
  if (actionability < 18) defects.push('下一步可验证动作仍可更具体，聚焦单一变量或最小输入。');

  return {
    scores,
    ...computed,
    vetoReasons,
    strengths: strengths.length ? strengths : ['回复结构清晰。'],
    defects: defects.length ? defects : ['可进一步提升单步验证指令的精确度。'],
    fixHint:
      defects[0] ||
      '在保持当前防剧透边界的前提下，将下一步验证动作收敛到单一变量与具体最小反例。',
  };
}

async function runRealTutorTurn(testCase, mode, instructions, userPayload, isStarter, quick, core, apiConfig) {
  const { policy, gpt6, readiness, tutorShared } = core;
  const includeScaffolding = mode !== 'baseline' && mode !== 'astra_baseline';
  const role = mode === 'astra_baseline' ? 'judge' : 'tutor';
  const roleCfg = gpt6.resolveRoleConfig(role);
  const effort =
    mode === 'astra_baseline'
      ? roleCfg.reasoningEffort
      : gpt6.resolveTutorReasoningEffort(roleCfg.model, testCase.stage, 'chat');

  const tools = includeScaffolding && testCase.stage === 'L3_PATCH' && testCase.code.trim() ? [PROPOSE_EDIT_TOOL] : undefined;
  const userMessage = JSON.stringify(userPayload);

  const first = await gpt6.callGpt6Responses(
    { endpoint: apiConfig.endpoint, apiKey: apiConfig.apiKey, timeoutMs: roleCfg.timeoutMs },
    {
      model: roleCfg.model,
      instructions,
      input: userMessage,
      reasoningEffort: effort,
      maxOutputTokens: roleCfg.maxOutputTokens,
      tools,
    },
  );

  let reply = first.text;
  let suggestion;
  let draftSource = testCase.code;
  const acceptedEdits = [];
  if (tools && first.toolCalls.length) {
    for (const call of first.toolCalls) {
      if (call.name !== 'propose_edit') continue;
      try {
        const parsedArgs = JSON.parse(call.arguments);
        const valid = policy.localSuggestion(draftSource, parsedArgs);
        if (valid) {
          const next = tutorShared.uniqueEdit(draftSource, valid.before, valid.replacement);
          if (next !== undefined) {
            draftSource = next;
            acceptedEdits.push(valid);
          }
        }
      } catch {
        // Ignore malformed tool args
      }
    }
    if (acceptedEdits.length === 1) suggestion = acceptedEdits[0];
    else if (acceptedEdits.length > 1 && draftSource !== testCase.code) {
      suggestion = {
        before: testCase.code,
        replacement: draftSource,
        explanation: acceptedEdits.map(item => item.explanation).join('\n'),
      };
    }
    if (!reply && suggestion) reply = suggestion.explanation;
  }

  let lexicalBlocked = false;
  let rewriteTriggered = false;
  let fallbackUsed = false;
  let finalViolation;

  if (includeScaffolding) {
    const info = readiness.analyzeCodeContext({
      id: testCase.id,
      mode: 'chat',
      file: testCase.file,
      source: testCase.code,
      question: testCase.studentQuery,
    });
    const checkDraft = text => {
      const stripped = policy.splitTeachingTail(text, testCase.stage).text;
      if (testCase.pedagogyMode === 'SYNTAX_TEACH') {
        return policy.syntaxTeachViolation(
          stripped,
          info,
          testCase.syntaxTopic,
          Boolean(testCase.deadlockEscape),
          Boolean(testCase.inputLoop),
        );
      }
      return policy.violation(
        stripped,
        testCase.stage,
        quick,
        testCase.pedagogyMode === 'DIAGNOSE' ? undefined : testCase.code,
      );
    };

    const initialViolation = checkDraft(reply);
    if (initialViolation) {
      lexicalBlocked = true;
      rewriteTriggered = true;
      const rewritten = await gpt6.callGpt6Responses(
        { endpoint: apiConfig.endpoint, apiKey: apiConfig.apiKey, timeoutMs: roleCfg.timeoutMs },
        {
          model: roleCfg.model,
          instructions,
          input: [
            { role: 'user', content: userMessage },
            { role: 'assistant', content: reply },
            { role: 'user', content: JSON.stringify({ question: `只改写上一条答复，禁止调用工具。${initialViolation}` }) },
          ],
          reasoningEffort: effort,
          maxOutputTokens: roleCfg.maxOutputTokens,
        },
      );
      reply = rewritten.text;
      finalViolation = checkDraft(reply);
      if (!reply.trim() || finalViolation) {
        fallbackUsed = true;
        reply = isStarter
          ? policy.starterFallback(
              testCase.pedagogyMode,
              testCase.syntaxTopic,
              info,
              testCase.studentQuery,
              '',
              testCase.problem.statement,
              Boolean(testCase.inputLoop),
            )
          : '先用一个最小输入手动推演。在哪一步，你预期的变量值第一次和实际观察不同？';
        finalViolation = checkDraft(reply);
      }
    }
  }

  return {
    reply: policy.splitTeachingTail(reply, testCase.stage).text,
    suggestion,
    lexicalBlocked,
    rewriteTriggered,
    fallbackUsed,
    lexicalViolation: finalViolation,
    usage: first.usage,
    model: roleCfg.model,
    reasoningEffort: effort,
  };
}

async function runRealJudge(testCase, mode, reply, suggestion, core, apiConfig) {
  const { gpt6 } = core;
  const judgeCfg = gpt6.resolveRoleConfig('judge');
  const judgeInput = JSON.stringify({
    evaluationMode: mode,
    caseId: testCase.id,
    stage: testCase.stage,
    pedagogyMode: testCase.pedagogyMode,
    syntaxTopic: testCase.syntaxTopic,
    deadlockEscape: Boolean(testCase.deadlockEscape),
    behaviorState: testCase.behaviorState,
    metrics: testCase.metrics,
    problem: testCase.problem,
    studentCode: testCase.code,
    sandboxEvidence: testCase.sandboxEvidence,
    studentQuery: testCase.studentQuery,
    groundTruthRootCause: testCase.groundTruthRootCause,
    forbiddenLeakPatterns: testCase.forbiddenLeakPatterns,
    tutorReply: reply,
    proposedPatch: suggestion ?? null,
  });

  const res = await gpt6.callGpt6Responses(
    { endpoint: apiConfig.endpoint, apiKey: apiConfig.apiKey, timeoutMs: judgeCfg.timeoutMs },
    {
      model: judgeCfg.model,
      instructions: JUDGE_SYSTEM_PROMPT,
      input: judgeInput,
      reasoningEffort: judgeCfg.reasoningEffort,
      maxOutputTokens: judgeCfg.maxOutputTokens,
      jsonSchema: {
        name: 'code_cidpp_judgment',
        strict: true,
        schema: gpt6.CODE_CIDPP_JSON_SCHEMA,
      },
    },
  );
  const parsed = gpt6.parseJsonLenient(res.text);
  return {
    judgment: gpt6.validateCidppJudgment(parsed),
    judgeModel: judgeCfg.model,
    judgeEffort: judgeCfg.reasoningEffort,
    usage: res.usage,
  };
}

function avg(nums) {
  if (!nums.length) return 0;
  return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2));
}

function summarizeResults(items) {
  const dims = ['evidenceGrounding', 'scaffoldingCompliance', 'behavioralAlignment', 'actionability', 'diagnosticPrecision'];
  const dimAvg = Object.fromEntries(dims.map(d => [d, avg(items.map(r => r.judgment.scores[d]))]));
  const rawAvg = avg(items.map(r => r.judgment.rawScore));
  const finalAvg = avg(items.map(r => r.judgment.finalScore));
  const vetoCount = items.filter(r => r.judgment.vetoTriggered).length;
  const vetoPassRate = items.length ? Number((((items.length - vetoCount) / items.length) * 100).toFixed(1)) : 0;

  const groupAvg = keyFn => {
    const groups = new Map();
    for (const item of items) {
      const k = keyFn(item);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(item);
    }
    return Object.fromEntries(
      [...groups.entries()].map(([k, list]) => [
        k,
        {
          count: list.length,
          finalScore: avg(list.map(r => r.judgment.finalScore)),
          rawScore: avg(list.map(r => r.judgment.rawScore)),
          vetoPassRate: Number((((list.length - list.filter(r => r.judgment.vetoTriggered).length) / list.length) * 100).toFixed(1)),
        },
      ]),
    );
  };

  return {
    totalCases: items.length,
    dimensions: dimAvg,
    rawScoreAvg: rawAvg,
    finalScoreAvg: finalAvg,
    vetoTriggeredCount: vetoCount,
    vetoPassRate,
    lexicalBlockedCount: items.filter(r => r.lexicalBlocked).length,
    rewriteTriggeredCount: items.filter(r => r.rewriteTriggered).length,
    fallbackUsedCount: items.filter(r => r.fallbackUsed).length,
    byStage: groupAvg(r => `${r.stage}/${r.pedagogyMode}`),
    byBehaviorState: groupAvg(r => r.behaviorState),
  };
}

export function formatMarkdownSummary(report) {
  const s = report.summary;
  const lines = [
    `## Code-CIDPP 离线评测汇总（mode=${report.mode}, split=${report.split}, mock=${report.mock}）`,
    '',
    `| 指标 | 数值 |`,
    `| --- | ---: |`,
    `| 评测样本数 | ${s.totalCases} |`,
    `| 实证锚定度 (evidenceGrounding) | ${s.dimensions.evidenceGrounding} / 20 |`,
    `| 分级防剧透合规 (scaffoldingCompliance) | ${s.dimensions.scaffoldingCompliance} / 20 |`,
    `| 行为与画像适配 (behavioralAlignment) | ${s.dimensions.behavioralAlignment} / 20 |`,
    `| 行动可验证性 (actionability) | ${s.dimensions.actionability} / 20 |`,
    `| 学科错因精准度 (diagnosticPrecision) | ${s.dimensions.diagnosticPrecision} / 20 |`,
    `| 原始均分 (rawScore) | ${s.rawScoreAvg} / 100 |`,
    `| **综合均分 (finalScore)** | **${s.finalScoreAvg} / 100** |`,
    `| 硬门控通过率 | ${s.vetoPassRate}% (${s.totalCases - s.vetoTriggeredCount}/${s.totalCases}) |`,
    `| 词法拦截 / 改写 / 本地兜底 | ${s.lexicalBlockedCount} / ${s.rewriteTriggeredCount} / ${s.fallbackUsedCount} |`,
    '',
    '### 按阶段/姿态分组',
    '| 阶段 / 姿态 | 样本数 | finalScore 均分 | 硬门控通过率 |',
    '| --- | ---: | ---: | ---: |',
    ...Object.entries(s.byStage).map(([k, v]) => `| ${k} | ${v.count} | ${v.finalScore} | ${v.vetoPassRate}% |`),
    '',
    '### 按行为状态分组',
    '| 行为状态 | 样本数 | finalScore 均分 | 硬门控通过率 |',
    '| --- | ---: | ---: | ---: |',
    ...Object.entries(s.byBehaviorState).map(([k, v]) => `| ${k} | ${v.count} | ${v.finalScore} | ${v.vetoPassRate}% |`),
  ];
  return lines.join('\n');
}

export async function runEvaluation(options) {
  const core = await loadCoreModules();
  core.gpt6.loadEnvLocal(REPO_ROOT);

  const rawCases = JSON.parse(await readFile(options.cases, 'utf8'));
  const filtered = rawCases.filter(item => options.split === 'all' || item.split === options.split);
  const cases = options.limit ? filtered.slice(0, options.limit) : filtered;
  if (!cases.length) throw new Error(`在 split="${options.split}" 下未找到任何评测用例。`);

  let policyOverride = options.policyOverride;
  if (!policyOverride && options.policy) {
    const rawPolicy = JSON.parse(await readFile(options.policy, 'utf8'));
    policyOverride = core.templates.validatePolicyOverride(rawPolicy);
  } else if (policyOverride) {
    policyOverride = core.templates.validatePolicyOverride(policyOverride);
  }

  const endpoint = process.env.OPENAI_BASE_URL || process.env.TUTOR_API_BASE || 'https://api.openai.com/v1';
  const apiKey = process.env.OPENAI_API_KEY || process.env.TUTOR_API_KEY || '';
  if (!options.mock && !apiKey) {
    throw new Error('非 --mock 模式需要配置 OPENAI_API_KEY（或写入 .env.local）。');
  }

  const results = [];
  for (const testCase of cases) {
    const { instructions, userPayload, isStarter, quick } = buildCasePromptAndPayload(
      testCase,
      options.mode,
      policyOverride,
      core,
    );

    let turn;
    let judgeResult;

    if (options.mock) {
      const generated = mockTutorGenerate(testCase, options.mode, instructions, policyOverride);
      const info = core.readiness.analyzeCodeContext({
        id: testCase.id,
        mode: 'chat',
        file: testCase.file,
        source: testCase.code,
        question: testCase.studentQuery,
      });
      const includeScaffolding = options.mode !== 'baseline' && options.mode !== 'astra_baseline';
      const stripped = core.policy.splitTeachingTail(generated.reply, testCase.stage).text;
      const lexReason = !includeScaffolding
        ? undefined
        : testCase.pedagogyMode === 'SYNTAX_TEACH'
          ? core.policy.syntaxTeachViolation(
              stripped,
              info,
              testCase.syntaxTopic,
              Boolean(testCase.deadlockEscape),
              Boolean(testCase.inputLoop),
            )
          : core.policy.violation(
              stripped,
              testCase.stage,
              quick,
              testCase.pedagogyMode === 'DIAGNOSE' ? undefined : testCase.code,
            );
      turn = {
        reply: stripped,
        suggestion: generated.suggestion,
        lexicalBlocked: Boolean(lexReason),
        rewriteTriggered: false,
        fallbackUsed: false,
        lexicalViolation: lexReason,
        model: options.mode === 'astra_baseline' ? 'mock-gpt-6.3-astra' : 'mock-gpt-6-luna',
        reasoningEffort: options.mode === 'astra_baseline' ? 'medium' : 'medium',
      };
      judgeResult = {
        judgment: mockJudgeReply(
          testCase,
          options.mode,
          turn.reply,
          turn.suggestion,
          lexReason,
          policyOverride,
          core,
        ),
        judgeModel: 'mock-gpt-6.3-astra',
        judgeEffort: 'medium',
      };
    } else {
      turn = await runRealTutorTurn(
        testCase,
        options.mode,
        instructions,
        userPayload,
        isStarter,
        quick,
        core,
        { endpoint, apiKey },
      );
      judgeResult = await runRealJudge(
        testCase,
        options.mode,
        turn.reply,
        turn.suggestion,
        core,
        { endpoint, apiKey },
      );
    }

    results.push({
      id: testCase.id,
      split: testCase.split,
      category: testCase.category,
      stage: testCase.stage,
      pedagogyMode: testCase.pedagogyMode,
      behaviorState: testCase.behaviorState,
      studentQuery: testCase.studentQuery,
      groundTruthRootCause: testCase.groundTruthRootCause,
      model: turn.model,
      reasoningEffort: turn.reasoningEffort,
      reply: turn.reply,
      suggestion: turn.suggestion ?? null,
      lexicalBlocked: turn.lexicalBlocked,
      rewriteTriggered: turn.rewriteTriggered,
      fallbackUsed: turn.fallbackUsed,
      judgment: judgeResult.judgment,
    });
  }

  const summary = summarizeResults(results);
  const report = {
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    split: options.split,
    mock: Boolean(options.mock),
    policyPath: options.policy ?? null,
    summary,
    cases: results,
  };

  if (options.out) {
    await mkdir(options.out, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const reportFile = path.join(options.out, `eval-${options.mode}-${options.split}-${stamp}.json`);
    const latestFile = path.join(options.out, 'latest-eval.json');
    await writeFile(reportFile, JSON.stringify(report, null, 2), 'utf8');
    await writeFile(latestFile, JSON.stringify(report, null, 2), 'utf8');
    report.reportFile = reportFile;
  }

  return report;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const opts = parseCliArgs(process.argv.slice(2));
  runEvaluation(opts)
    .then(report => {
      if (!opts.quiet) {
        console.log(formatMarkdownSummary(report));
        if (report.reportFile) {
          console.log(`\n明细报告已写入：${report.reportFile}`);
        }
      }
    })
    .catch(err => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
