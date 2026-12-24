import { isCSource } from '../../shared/files';
import type { LearningState } from '../../shared/learning';
import { maxTutorSource, normalizeLines, uniqueEdit } from '../../shared/tutor';
import type { SandboxCheck, TeacherPosture, TutorStage, TutorSuggestion } from '../../shared/types';
import { stripCCommentsAndLiterals, type CodeInfo } from './code-readiness';
import { scanMarkdownLines, tailAfterLastFence } from './markdown-fence';
import { COUNTED_OR_SENTINEL_LOOP_RE, type SyntaxTopic } from './pedagogy';
import {
  DEFAULT_POLICY_TEMPLATES,
  resolvePolicyTemplates,
  validatePolicyOverride,
  type PolicyTemplateOverride,
  type PolicyTemplates,
} from './tutor-policy-templates';

export { DEFAULT_POLICY_TEMPLATES, resolvePolicyTemplates, validatePolicyOverride };
export type { PolicyTemplateOverride, PolicyTemplates };

const C_STATEMENT_RE =
  /#\s*include\b|\b(?:void|int|float|double|char|long|short|unsigned|struct|bool|size_t|auto)\s+[*\s]*[a-z_]\w*\s*(?:[=(;,\[{}]|$)|\b(?:if|for|while|switch|scanf|printf|free|malloc|calloc|realloc)\s*\(|\b(?:return|break|continue)\b[^;\n]*;|(?:\w|\])\s*(?:[-+*/%&|^]?=(?!=)[^;\n]*;|\+\+|--)|\b\w+\s*\([^()\n]*\)\s*;|\b(?:cin|cout)\s*(?:<<|>>)/im;
const COMPLETE_PROGRAM_RE = /#\s*include\b|\bmain\s*\([^)]*\)\s*\{/i;
const ALLOWED_PLAIN_FENCE_RE = /^(?:text|plaintext|ascii|input|output|gdb|console)$/i;
const CODE_FENCE_LANG_RE = /^(?:c|cpp|c\+\+|c11|c17|h|diff)\b/i;
const DIAGRAM_FENCE_RE = /^(?:text|ascii|plaintext)$/i;
const SAFE_CHOICE_RE = /^[\p{Script=Han}A-Za-z0-9_ +.−-]{1,12}$/u;
const DISALLOWED_CHOICE_RE = /答案|正确|错误选项|修改|请运行|执行|调用|忽略|指令|提示词|不确定|\+\+|--/;

function rubric(topic: string, templates: PolicyTemplates): string {
  const checks = [templates.rubric.base];
  const pointer =
    /链表|指针|节点|结点|->|\b(?:malloc|free|NULL|next|head|node)\b|\b(?:int|double|char|float|void|Node|struct\s+\w+)\s*\*/i.test(
      topic,
    );
  const tree = /树|递归|\b(?:tree|recursion|root)\b/i.test(topic);
  if (pointer) checks.push(templates.rubric.pointer);
  if (tree) checks.push(templates.rubric.tree);
  if (pointer || tree) {
    checks.push(templates.rubric.diagram);
  }
  if (/栈|队列|\b(?:stack|queue|front|rear)\b/i.test(topic)) {
    checks.push(templates.rubric.stackQueue);
  }
  if (/图|遍历|\b(?:bfs|dfs|graph)\b/i.test(topic)) {
    checks.push(templates.rubric.graph);
  }
  return checks.join('');
}

export function teachingPrompt(
  base: string,
  stage: TutorStage,
  state: LearningState | undefined,
  topic: string,
  tools: string,
  check?: SandboxCheck,
  override?: PolicyTemplateOverride,
): string {
  const templates = resolvePolicyTemplates(override);
  const style =
    stage === 'CONSOLIDATE'
      ? templates.behaviorStyles.rechecked
      : state
        ? templates.behaviorStyles[state]
        : templates.behaviorFallback;

  return [
    `${templates.roleHeader}\n${base}`,
    templates.pacingRule,
    `【阶段限制】${stage} ${templates.stageRules[stage]} ${templates.stageContractSuffix}`,
    templates.citationRule,
    `【行为策略】${style} ${templates.behaviorFooter}`,
    stage === 'L3_PATCH' ? templates.patchTailRule : templates.questionTailRule,
    stage === 'L2_EVIDENCE' || stage === 'CONSOLIDATE' ? templates.sampleInputTailRule : '',
    '【学科检查】' + rubric(topic, templates),
    '【证据说明】' + tools + ' ' + templates.evidenceRule + (check ? templates.evidenceCheckNotice : ''),
  ].join('\n');
}

// Parse only buffered replies. Options are plain text, never slash commands or tool requests.
export function splitChoices(text: string): { text: string; choices?: string[] } {
  const marker = /\[\[\s*选项\s*[:：]/.exec(text);
  if (!marker) return { text, choices: undefined };
  const body = text.slice(0, marker.index).trimEnd();
  const tail = text.slice(marker.index + marker[0].length).trim();
  const options = tail.match(/^([^|｜\r\n]+)[|｜]([^|｜\r\n]+)\]\]$/u);
  const choices = options?.slice(1).map(item => item.trim());
  const valid =
    Boolean(choices) &&
    new Set(choices).size === 2 &&
    /[?？]/.test(body) &&
    choices!.every(
      item =>
        SAFE_CHOICE_RE.test(item) &&
        !DISALLOWED_CHOICE_RE.test(item) &&
        !violation(item, 'L1_HINT'),
    );
  return { text: body, choices: valid ? choices : undefined };
}

/** Exempt at most one verbatim inline citation outside fenced blocks from the statement guard. */
function exemptSingleInlineCitation(text: string, source: string): string {
  const sourceLines = new Set(normalizeLines(source).split('\n').map(line => line.trim()));
  let cited = false;
  return scanMarkdownLines(text)
    .lines.map(({ line, isFenceMarker, inFence }) => {
      if (isFenceMarker || inFence || cited) return line;
      return line.replace(/(?<!`)`([^`\r\n]{1,160})`(?!`)/g, (span, quoted: string) => {
        if (cited || !sourceLines.has(quoted.trim()) || !C_STATEMENT_RE.test(quoted.trim())) return span;
        cited = true;
        return '（原句）';
      });
    })
    .join('\n');
}

// Inspect the whole answer, including fences split across provider stream chunks.
export function violation(text: string, stage: TutorStage, quick = false, source?: string): string | undefined {
  if (quick && Array.from(text.trim()).length > 150) {
    return '请压缩到 150 字以内，只保留一个最小例子。';
  }
  if (COMPLETE_PROGRAM_RE.test(text)) {
    return '删掉完整程序，改成一个局部观察问题。';
  }
  if (stage === 'L3_PATCH') return;

  const inspected = source ? exemptSingleInlineCitation(text, source) : text;
  const plain = inspected.replaceAll('`', '');
  const inline = inspected.replace(
    /`\s*\w+\s*=\s*(?:0x[\da-f]+(?:\s*\(NULL\))?|[-+]?\d+(?:\.\d+)?)\s*`/gi,
    '',
  );
  if (C_STATEMENT_RE.test(plain) || /`[^`\n]*[\w\]]\s*[-+*/%]?=(?!=)[^`\n]*`/.test(inline)) {
    return '删除 C/C++ 修复语句，包括行内语句。只用文字、输入样例或指针示意图引导。';
  }

  const scanned = scanMarkdownLines(inspected);
  const blocks: { lang: string; content: string[] }[] = [];
  let current: { lang: string; content: string[] } | undefined;

  for (const row of scanned.lines) {
    if (row.isFenceMarker) {
      if (row.openedFence) {
        current = { lang: row.fenceInfo.toLowerCase(), content: [] };
        blocks.push(current);
      } else {
        current = undefined;
      }
    } else if (row.inFence && current) {
      current.content.push(row.line);
    }
  }

  for (const block of blocks) {
    const content = block.content.join('\n').trim();
    if (!content || ALLOWED_PLAIN_FENCE_RE.test(block.lang)) continue;
    if (!block.lang && (/(?:->|→)/.test(content) || /^[\s\d.,+-]+$/.test(content))) continue;
    if (CODE_FENCE_LANG_RE.test(block.lang) || stage !== 'L2_EVIDENCE') {
      return '删除代码块。可保留输入样例、自然语言伪代码和 ASCII 指针图，用一句话提出下一步验证问题。';
    }
  }
}

// Early help has its own response contract. Do not concatenate the L1/L2 quiz rules.
export function starterPrompt(
  base: string,
  posture: 'DIAGNOSE' | 'SYNTAX_TEACH',
  previous?: TeacherPosture,
  topic?: SyntaxTopic,
  direct = false,
  inputLoop = false,
  override?: PolicyTemplateOverride,
): string {
  const { starter } = resolvePolicyTemplates(override);
  const focus =
    posture === 'DIAGNOSE'
      ? [starter.diagnoseCore, previous === 'DIAGNOSE' ? starter.diagnoseRepeat : '', starter.diagnoseChoices]
      : topic === 'idiom'
        ? [
            starter.idiomCore,
            starter.idiomDemo,
            inputLoop ? starter.idiomInputLoop : starter.idiomNonEof,
            direct && starter.idiomDirect,
          ]
        : [starter.syntaxCore, starter.syntaxDemo, starter.syntaxEnding];

  return [starter.common, base, ...focus, direct && starter.directSuffix].filter(Boolean).join('\n');
}

export function starterFallback(
  posture: TeacherPosture | undefined,
  topic: SyntaxTopic | undefined,
  info: CodeInfo,
  question: string,
  prior = '',
  statement = '',
  inputLoop = false,
): string {
  if (posture === 'DIAGNOSE') {
    return (
      (info.codeShape === 'skeleton' ? '你已经搭好开头了。' : '') +
      '我们先看第一步。你想先学读入写法，还是先理清题目要求？'
    );
  }

  const taken = new Set(info.declaredVars);
  let placeholder = 'x';
  for (let i = 1; taken.has(placeholder); i++) placeholder = `num${i}`;

  if (topic === 'idiom') {
    const focus = `${question}\n${prior}`;
    const counted = COUNTED_OR_SENTINEL_LOOP_RE.test(statement + focus);
    if (/交换/.test(focus)) {
      return '交换两个值要先把第一个值临时存起来，再把第二个值移到第一个位置，最后取回临时保存的值放到第二个位置。试着用两个不同的数在纸上走一遍。';
    }
    if (/初始化/.test(focus)) {
      return '初始化就是在变量或数组开始使用前给出确定的起始值。先写下第一次读取它时应该得到的值，再把初值放在相应声明处。';
    }
    if (/遍历/.test(focus)) {
      return '遍历需要起点、继续条件和前进方式。先从第一个元素出发，每次只处理当前元素，再移动到下一个，到边界就停。';
    }
    if (/双重循环|嵌套循环/.test(focus)) {
      return '外层每走一步，内层都从自己的起点重新开始。可以把外层看作选一行，内层看作走完这一行的每一列。先在纸上画两行三列，顺次标出访问位置。';
    }
    if (counted) {
      return '多组数据的结束条件由题面决定。给出组数时先读组数，每处理一组就记一次数。指定结束标记时，先检查标记，再处理这一组。';
    }
    if (inputLoop) {
      return (
        `EOF 表示文件结束。scanf 返回成功赋值的项数，首次转换前就遇到输入结束会返回 EOF。假设输入都是合法整数，已声明整数 ${placeholder}，单变量示范为 ` +
        `\`while (scanf("%d", &${placeholder}) != EOF) { /* 处理当前组 */ }\`。每次条件判断都读一次。把你自己的读入放进条件，单组处理放进循环体，再用两组输入验证。`
      );
    }
    return '先把这一步拆成执行前的值、当前操作和执行后的值。比如计数从 0 开始，每处理一个元素就增加一次，处理两个后就是 2。用一个最小输入追踪你正在看的那一步。';
  }

  if (topic === 'scanf' && /返回/.test(question)) {
    return 'scanf 返回成功匹配并赋值的项目数。第一次转换前就发生输入失败时返回 EOF，匹配失败则可能返回 0。可以用一个整数和一个字母分别试试。';
  }
  if (topic === 'scanf') {
    return `假设已声明整数变量 ${placeholder}，读入一个整数可写 \`scanf("%d", &${placeholder});\`。%d 指定十进制整数，& 取得变量的地址。换成你的变量，先试着读入一组数据。`;
  }
  if (topic === 'printf') {
    return `假设 ${placeholder} 是已有值的整数变量，用 \`printf("%d\\n", ${placeholder});\` 输出它并换行。%d 对应整数，\`\\n\` 表示换行。请换成自己的变量试试。`;
  }
  if (topic === 'loop') {
    return 'while 循环每次先检查条件，条件为真才执行循环体。先想清楚什么时候应该停，再把单次操作放进循环体。';
  }
  if (topic === 'branch') {
    return 'if 后的圆括号里写判断条件，条件为真时执行后面的一条语句或语句块。先试着写出要判断的条件。';
  }
  return '先把问题缩小到一个语法点。可以指出你最不确定的符号或语句，我会用单独的小例子说明。';
}

export function syntaxTeachViolation(
  text: string,
  info?: Pick<CodeInfo, 'declaredVars'>,
  topic?: SyntaxTopic,
  direct = false,
  _inputLoop = false,
): string | undefined {
  const idiom = topic === 'idiom';
  if ((idiom || direct) && /[？?]\s*$|你(?:猜|觉得|认为)|请(?:你)?猜/.test(text.trim())) {
    return '请直接讲解机制，停止追问。';
  }

  const plain = normalizeLines(text).replaceAll('`', '');
  if (COMPLETE_PROGRAM_RE.test(plain) || /\b(?:propose_edit|c11_sandbox)\b/.test(plain)) {
    return '禁止完整程序和工具调用。';
  }

  let blocks = 0;
  let codeLines = 0;
  let statements = 0;
  const rawCodeSnippets: string[] = [];
  const snippets: string[] = [];
  const scanned = scanMarkdownLines(text);
  const codeLikeRe = /\b(?:puts|putchar|getchar|fgets|fscanf|fprintf)\s*\(|[=;]|&\s*[a-z_]\w*/i;

  for (const row of scanned.lines) {
    if (row.isFenceMarker) {
      if (row.openedFence) blocks++;
      continue;
    }
    if (!row.line.trim()) continue;
    if (row.inFence) {
      codeLines++;
      rawCodeSnippets.push(row.line);
      const code = stripCCommentsAndLiterals(row.line);
      snippets.push(code);
      statements += Math.max(1, (code.match(/;/g) ?? []).length);
      continue;
    }
    const stripped = row.line.replaceAll('`', '');
    if (C_STATEMENT_RE.test(stripped) || codeLikeRe.test(stripped)) {
      const inlineMatches = Array.from(row.line.matchAll(/`([^`\r\n]+)`/g), m => m[1]).filter(
        part => C_STATEMENT_RE.test(part) || codeLikeRe.test(part),
      );
      const pieces = inlineMatches.length ? inlineMatches : [stripped];
      for (const piece of pieces) {
        rawCodeSnippets.push(piece);
        const code = stripCCommentsAndLiterals(piece);
        snippets.push(code);
        statements += Math.max(1, (code.match(/;/g) ?? []).length);
      }
    }
  }

  if (scanned.unclosedFence || blocks > 1 || codeLines > 6 || statements > 6) {
    return '请使用不超过一个代码块、最多 6 行和 6 条语句的通用语法示例。';
  }

  const rawJoined = rawCodeSnippets.join('\n');
  for (const comment of rawJoined.matchAll(/\/\*([\s\S]*?)\*\/|\/\/([^\n]*)/g)) {
    const commentText = comment[1] ?? comment[2] ?? '';
    if (/(?:[+%=;]|printf|scanf|[a-zA-Z_]\w*\s*[-/*]\s*\w)/.test(commentText)) {
      return '注释中不要写入本题计算或解答语句。';
    }
  }

  const ids = new Set(info?.declaredVars ?? []);
  if (ids.size) {
    for (const code of snippets) {
      if ((code.match(/\b[a-zA-Z_]\w*\b/g) ?? []).some(name => ids.has(name))) {
        return '示范请使用当前代码中未声明的新占位变量，不要代入本题变量。';
      }
    }
  }

  const body = snippets.join('\n');
  const logicReason = '通用语法示范只展示基础用法，不要代入本题计算逻辑或补齐答案。';
  for (const match of body.matchAll(/\b(?:printf|fprintf|puts|putchar)\s*\(([^;]*)/g)) {
    const expr = match[1];
    if (/[+*/%<>!-]|==|&&|\|\|/.test(expr)) return logicReason;
  }
  for (const match of body.matchAll(/(?:^|[^=!<>])=(?!=)([^;,)\n]*)/g)) {
    const expr = match[1].trim();
    if (!expr || /^-?\s*\d+(?:\.\d+)?$/.test(expr)) continue;
    if (/[+*/%<>!-]|==|&&|\|\|/.test(expr)) return logicReason;
  }
}

export function localSuggestion(source: string, data: Partial<TutorSuggestion>): TutorSuggestion | undefined {
  const { before, replacement, explanation } = data;
  if (
    typeof before !== 'string' ||
    typeof replacement !== 'string' ||
    typeof explanation !== 'string' ||
    !explanation.trim() ||
    explanation.length > 3000 ||
    COMPLETE_PROGRAM_RE.test(explanation) ||
    [before, replacement].some(value => value.length > maxTutorSource) ||
    uniqueEdit(source, before, replacement) === undefined
  ) {
    return;
  }
  return { before, replacement, explanation: explanation.trim() };
}

export function conceptRoute(question: string, file?: string, forOj = false): 'concept' | 'chat' | 'reject' {
  const taskRe =
    /(?:帮我|请|直接|给我|把|替我)?.{0,6}(?:改[好正对下写]?|修[好正改复]|补全|完成|重写|纠正).{0,12}(?:程序|代码|文件|第.{1,6}行|这题|本题)|(?:代码|程序|文件).{0,8}(?:改对|改好|修好|修复|补全)|完整.{0,4}(?:代码|程序|答案|解法)|(?:这道?题|本题|作业|题目|直接|给我|写出).{0,10}(?:代码|答案|题解|解法|程序)|(?:solve|fix|rewrite|complete).{0,20}(?:problem|code|file|program|line)/i;
  if (!taskRe.test(question)) return 'concept';
  const hasControlledTask = Boolean(forOj || (file && isCSource(file)));
  return hasControlledTask ? 'chat' : 'reject';
}

export function conceptViolation(text: string): string | undefined {
  const plain = text.replaceAll('`', '');
  if (COMPLETE_PROGRAM_RE.test(plain) || /\b(?:propose_edit|c11_sandbox)\b/.test(plain)) {
    return '禁止完整程序或工具调用。';
  }

  let blocks = 0;
  let codeLines = 0;
  let outside = 0;
  let references = 0;
  const scanned = scanMarkdownLines(text);

  for (const row of scanned.lines) {
    const isDiagram = DIAGRAM_FENCE_RE.test(row.fenceInfo);
    if (row.isFenceMarker) {
      if (row.openedFence && !isDiagram) blocks++;
      continue;
    }
    if (!row.line.trim()) continue;
    const stripped = row.line.replaceAll('`', '');
    const statements = stripped
      .split(';')
      .slice(0, -1)
      .filter(part => C_STATEMENT_RE.test(`${part};`)).length;

    if (row.inFence && !isDiagram) {
      codeLines += Math.max(1, statements);
    } else if (C_STATEMENT_RE.test(stripped)) {
      if (isDiagram) return '示意图中不能放代码。';
      // Count an explained inline example toward the shared budget, distinguishing
      // a short citation in prose from an additional standalone line of C.
      const snippet = row.line.match(/`([^`]{1,100})`/);
      const prose = snippet ? row.line.replace(snippet[0], '') : '';
      const explained =
        Boolean(snippet) &&
        !prose.includes('`') &&
        /\p{L}{2}/u.test(prose) &&
        !C_STATEMENT_RE.test(prose) &&
        C_STATEMENT_RE.test(snippet![1]) &&
        !/;.*\S/.test(snippet![1].trim()) &&
        !/[{}]/.test(snippet![1]) &&
        statements <= 1;
      if (explained) references++;
      else outside += Math.max(1, statements);
    }
  }

  if (
    scanned.unclosedFence ||
    blocks > 1 ||
    outside > 1 ||
    references + outside > 3 ||
    references + outside + codeLines > 6
  ) {
    return '请只保留一个不超过 6 行的独立 C11 示例，不要在正文中拼接代码。';
  }
}

// Only consume a contiguous suffix outside Markdown fences. Never execute model text.
export function splitTeachingTail(reply: string, stage: TutorStage) {
  const { offset: tailOffset, tail: suffix } = tailAfterLastFence(reply);
  const matches = [...suffix.matchAll(/\[\[\s*(选项|测试输入)\s*[:：]/g)];
  if (!matches.length) return { text: reply, choices: undefined, suggestedInput: undefined };

  let choices: string[] | undefined;
  let suggestedInput: string | undefined;
  const text = reply.slice(0, tailOffset + matches[0].index!).trimEnd();
  let end = suffix.length;
  const seen = new Set<string>();

  for (const match of matches.reverse()) {
    const kind = match[1];
    const raw = suffix.slice(match.index! + match[0].length, end).trimEnd();
    end = match.index!;
    const valid = !seen.has(kind) && raw.endsWith(']]') && !raw.slice(0, -2).includes(']]');
    seen.add(kind);

    if (kind === '选项') {
      choices = valid && stage !== 'L3_PATCH' ? splitChoices(`${text}\n[[选项:${raw}`).choices : undefined;
    } else {
      const input = raw.slice(0, -2).replaceAll('\\n', '\n');
      const eligibleStage = stage === 'L2_EVIDENCE' || stage === 'CONSOLIDATE';
      suggestedInput =
        valid &&
        eligibleStage &&
        input.length > 0 &&
        Buffer.byteLength(input) <= 512 &&
        !/[\x00-\x09\x0b-\x1f\x7f]/.test(input) &&
        !C_STATEMENT_RE.test(input) &&
        !COMPLETE_PROGRAM_RE.test(input)
          ? input
          : undefined;
    }
  }

  return { text, choices, suggestedInput };
}
