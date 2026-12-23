import type { LearnerLevel } from '../../shared/profile';
import type { TeacherPosture, TutorRequest, TutorStage } from '../../shared/types';
import type { CodeInfo } from './code-readiness';

export type SyntaxTopic = 'scanf' | 'printf' | 'loop' | 'branch' | 'general' | 'idiom';

export const COUNTED_OR_SENTINEL_LOOP_RE =
  /第一行.{0,24}(?:组数|测试|整数\s*[Tt]\b)|固定次数|给定组数|特殊值|哨兵|(?:输入|遇到|读到).{0,10}(?:为|等于|是)?\s*(?:0|-1).{0,6}结束/;

export const EXPLICIT_SANDBOX_REQUEST_RE =
  /沙盒|运行|调试|断点|编译|实测|\b(?:run|debug|compile|gdb|gcc)\b/i;

const WANTS_SOLUTION_RE =
  /(?:给我|帮我|直接|替我).{0,10}(?:题解|写出答案|整题|全部代码|这道?题的?代码)|完整.{0,5}(?:代码|答案|程序|解法|题解)|直接.{0,6}(?:代码|答案|题解|写给我)|帮我写完|(?:把|帮我).{0,6}(?:这题写出来|补全整)/;

const VAGUE_REPLY_RE = /^(?:我)?(?:还是|都)?(?:不会|不懂|不明白|不确定|没学过|不知道)[啊呀呢了。！!？?]*$/;

const STRONG_CONFUSION_RE =
  /搞不懂|听不懂|看不懂你说|(?:太|别)绕|绕糊涂|说人话|直说吧|没明白你说|直接讲这一步|到底怎么(?:办|写|做)/;

const MILD_NEXT_STEP_RE =
  /^(?:我)?(?:还是)?(?:不懂|不知道|不会)(?:接下来|下一步|后面)(?:该|要)?怎么(?:写|做|办)[啊呀呢了。！!？?]*$/;

const MILD_CONFUSION_RE =
  /^(?:我)?(?:还是|都)?(?:不知道|不懂|不会|没明白|不明白|想不出来|没头绪|忘了|那怎么办|没看懂)[欸诶啊呀呢了吧哦…。，！!？? ]*$/;

const STARTER_HELP_RE =
  /接下来怎么写|后面怎么写|写不来|不会写|写不下|不知道怎么写|怎么开始|卡住|没思路|下一步怎么|帮我看看怎么写/;

const MECHANISM_CUE_RE =
  /读入|读取|下一组|继续读|结束条件|返回值|换行|格式符|初始化|遍历|交换|循环|指针|下标|\b(?:scanf|printf|EOF)\b/i;

const EXPLICIT_HYPOTHESIS_RE =
  /沙盒|验证|编译|调试|运行|断点|实测|我猜|我觉得|我认为|预测|应该是|[=＝]\s*\d|\b(?:run|debug|compile|gdb|gcc)\b/i;

// A reply to a question is an observation, not a request for a stronger hint.
export function confusion(request: Pick<TutorRequest, 'question' | 'mode' | 'guidance'>): 'strong' | 'mild' | undefined {
  const text = request.question.trim();
  if (request.mode !== 'chat' || request.guidance === 'verify' || WANTS_SOLUTION_RE.test(text)) return;
  if (STRONG_CONFUSION_RE.test(text)) return 'strong';
  if (request.guidance === 'respond') return;
  if (MILD_NEXT_STEP_RE.test(text) || VAGUE_REPLY_RE.test(text) || MILD_CONFUSION_RE.test(text)) return 'mild';
}

export interface PreviousGuide {
  posture?: TeacherPosture;
  stage?: TutorStage;
  sameBugTurns: number;
  consecutiveConfused: number;
  reply: string;
}

// Identify a request for a reusable pattern; the tutor chooses the specific idiom in its reply.
function asksForPattern(text: string): boolean {
  if (/unexpected\s+eof|报错|编译错误|答案错误|还是错|运行错误|不通过/i.test(text)) return false;
  return (
    /(?:怎么|如何|怎样|咋|不会|不懂|教我|讲讲|示范|例子|写法|用法|惯用法|模板|什么意思|是什么|怎么用)/.test(text) &&
    /(?:\bEOF\b|输入(?:结束|末尾)|文件末尾|读到末尾|多组|循环读|逐行|遍历|交换|初始化|嵌套|双重循环|惯用法|通用写法|通用示例|常见写法)/i.test(
      text,
    )
  );
}

export function syntaxTopic(text: string, afterDiagnosis = false): SyntaxTopic | undefined {
  if (WANTS_SOLUTION_RE.test(text)) return;
  if (asksForPattern(text)) return 'idiom';

  const api = /\b(scanf|printf|getchar|fgets|puts|putchar|while|for|if|switch)\b|%l?[dfsc]|取地址|格式符|(?<!&)&(?!&)/i.exec(text);
  if (
    api &&
    (/怎么|如何|写法|语法|格式|不会|不懂|忘了|什么意思|返回|换行|讲一下|教我|不明白|为什么|干嘛|咋用|为啥/.test(text) ||
      (afterDiagnosis && text.length < 20))
  ) {
    const token = api[0].toLowerCase();
    if (token === 'scanf' || token === '取地址' || token === '&') return 'scanf';
    if (token === 'printf') return 'printf';
    if (token === 'while' || token === 'for') return 'loop';
    if (token === 'if' || token === 'switch') return 'branch';
    return 'general';
  }

  if (/怎么算|逻辑|思路|计算|求和|题意|题目要求|输入输出要求/.test(text)) return;
  if (/读入写法|输入写法|怎么(?:读入|输入)|如何(?:读入|输入)|(?:不懂|不会|忘了).{0,6}(?:读入|输入数据|基本输入)/.test(text)) {
    return 'scanf';
  }
  if (/输出写法|怎么输出|如何输出|(?:不懂|不会|忘了).{0,6}(?:输出格式|基本输出)/.test(text)) {
    return 'printf';
  }
  if (afterDiagnosis && /^(?:我主要是[：:])?(?:读入|输入|输出|语法|写法)$/.test(text)) {
    if (text.includes('输出')) return 'printf';
    return /读入|输入/.test(text) ? 'scanf' : 'general';
  }
}

export function isDialogueResponse(request: TutorRequest, previous?: TeacherPosture): boolean {
  if (previous && confusion(request)) return true;
  if (request.guidance === 'respond') return true;
  if (request.mode !== 'chat' || request.guidance) return false;
  const text = request.question.trim();
  if (WANTS_SOLUTION_RE.test(text)) return false;
  if (previous === 'DIAGNOSE') {
    return Boolean(syntaxTopic(text, true)) || VAGUE_REPLY_RE.test(text) || /题目要求|题意|多组|不会算/.test(text);
  }
  return (
    previous === 'SYNTAX_TEACH' &&
    text.length <= 50 &&
    (Boolean(syntaxTopic(text)) ||
      VAGUE_REPLY_RE.test(text) ||
      /明白|懂了|写好了|为什么|这里|这个|这行|^好|^对|^是|[&%]/.test(text))
  );
}

// Classify the student's intent before applying any time-based escalation.
export function teachingIntent(
  request: TutorRequest,
  info: CodeInfo,
  parent?: PreviousGuide,
  level?: LearnerLevel,
  statement = '',
) {
  const previous = parent?.posture;
  const text = request.question.trim();
  const response = isDialogueResponse(request, previous);
  const starting = info.codeShape === 'empty' || info.codeShape === 'skeleton';
  const solution = WANTS_SOLUTION_RE.test(text);
  const isChat = request.mode === 'chat' && request.guidance !== 'verify';
  const signal = confusion(request);
  const focus = parent?.reply ?? '';
  const evidenceStage = Boolean(parent && (parent.stage === 'L2_EVIDENCE' || parent.sameBugTurns >= 2));
  const mechanism =
    MECHANISM_CUE_RE.test(focus) ||
    (info.hasInputCall && !info.hasLoop && /多组|输入末尾|\bEOF\b/i.test(statement));

  const deadlockEscape = Boolean(
    signal &&
      parent &&
      ((previous === 'SOCRATIC_GUIDE' &&
        (signal === 'strong' || parent.consecutiveConfused >= 1 || (evidenceStage && (mechanism || parent.sameBugTurns >= 3)))) ||
        previous === 'SYNTAX_TEACH'),
  );

  const topic = isChat
    ? syntaxTopic(text, previous === 'DIAGNOSE') ?? (deadlockEscape ? 'idiom' : undefined)
    : undefined;

  const diagnose =
    isChat &&
    starting &&
    !topic &&
    (solution ||
      (info.evidenceState !== 'local-fail' &&
        info.evidenceState !== 'oj-fail' &&
        !EXPLICIT_HYPOTHESIS_RE.test(text) &&
        (STARTER_HELP_RE.test(text) ||
          (previous === 'DIAGNOSE' && VAGUE_REPLY_RE.test(text)) ||
          (!previous && level !== 'independent' && !request.guidance))));

  return { response, topic, diagnose, solution, previous, deadlockEscape };
}

// A repeated-read example is only appropriate when the task actually ends at EOF.
// Generic syntax, fixed counts, sentinel values and compiler diagnostics stay separate.
export function teachesInputLoop(question: string, prior: string, statement: string): boolean {
  if (/unexpected\s+eof|编译错误|报错|换行|输出格式|数组|交换|遍历|初始化/i.test(question)) return false;
  const focus = `${question}\n${prior}`;
  const task = `${statement}\n${focus}`;
  if (COUNTED_OR_SENTINEL_LOOP_RE.test(task)) return false;
  return (
    /(?:读|输入|循环|多组|scanf|下一组|成功转换|继续处理|返回值)/i.test(focus) &&
    /(?:\bEOF\b|输入末尾|文件末尾|读到末尾|直到输入结束|多组.{0,12}(?:结束|末尾))/i.test(task)
  );
}

export function selectPosture(stage: TutorStage, intent: ReturnType<typeof teachingIntent>): TeacherPosture {
  if (stage === 'L3_PATCH') return 'PATCH_RECHECK';
  if (stage === 'CONSOLIDATE') return 'CONSOLIDATE';
  if (intent.topic) return 'SYNTAX_TEACH';
  if (intent.diagnose) return 'DIAGNOSE';
  return 'SOCRATIC_GUIDE';
}
