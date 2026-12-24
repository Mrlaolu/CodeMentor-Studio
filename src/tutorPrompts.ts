import type { TutorGuidance, TutorTurn } from '../shared/types';

export interface TutorPrompt {
  label: string;
  question: string;
  display?: string;
  guidance: TutorGuidance;
  diagnostics?: boolean;
  previewSample?: boolean;
}

function ask(
  label: string,
  question: string,
  guidance: TutorGuidance = 'explore',
  display?: string,
): TutorPrompt {
  return { label, question, guidance, ...(display ? { display } : {}) };
}

const predict = ask('预测变量', '挑一个关键变量，给我一个小输入，让我猜它下一步的值。', 'explore', '给我一个小输入来预测变量变化');
const boundary = ask('找边界', '从一个容易忽略的限制出发，问我怎样构造刚好碰到它的输入。', 'explore', '帮我找一个边界输入');
const explain = ask('直接讲这一步', '我还没听懂，请直接讲这一步，用一个通用的小例子说明。', 'respond', '我还没听懂，请直接讲这一步');
const smaller = ask('再拆小一步', '这一步我还不确定。能换个更小的例子，只问我其中一步吗？', 'respond', '这一步我还不太确定，能再拆小一步吗？');
export const verify = ask(
  '验证猜想',
  '用当前代码或一个小例子验证刚才的判断。若有差异，先让我找出从哪一步开始不同。',
  'verify',
  '验证刚才的猜想',
);
export const compareOutput = {
  ...ask('核对输出', '请对照这组样例，带我找出预期和实际输出第一次不同的地方。', 'explore', '对照这组样例核对输出差异'),
  previewSample: true,
};
const reflect = [
  ask('考我一个变式', '只改变一个条件，考考我原来的判断还成不成立。', 'explore', '考我一个变式条件'),
  ask('换个边界', '给我一个没讨论过的边界输入，让我先预测结果。', 'explore', '换一个边界输入考我'),
  ask('分析复杂度', '从一个关键操作入手，问我输入扩大后它会执行多少次。', 'explore', '带我分析这段代码的复杂度'),
];

export function starters(context: {
  selection: boolean; oj: boolean; hasSample?: boolean; accepted?: boolean; diagnostics: boolean; sampleMismatch?: boolean; file: boolean;
}): TutorPrompt[] {
  if (context.selection) return [
    ask('读懂选区', '从选区中挑一个关键操作，先问我它的作用，不要逐行讲完。', 'explore', '带我读懂选中的这段代码'),
    predict,
    ask('找退出条件', '引导我判断这段代码在什么条件下会结束或跳过。', 'explore', '帮我判断这段代码的退出条件'),
  ];
  if (context.accepted === true) return reflect;
  if (context.accepted === false) return [
    ask('读懂判题', '只解释这次判题能确定的一件事，问我接下来最该核对什么。', 'explore', '帮我读懂这次判题结果'),
    ask('找复现条件', '根据这次判题，带我设计一个最小检查。先问我需要满足哪一个条件。', 'explore', '带我找一个最小复现条件'),
    ask('对照证据', '结合这次判题和可用证据，让我找出一处值得核对的差异。', 'verify', '对照这次判题和代码证据'),
  ];
  if (context.oj) return [
    ask('读懂题意', '我想先读懂题意。请从题面挑一个关键信息，问我它和要输出的内容有什么关系，等我回答。', 'explore', '我想先读懂题意'),
    context.hasSample
      ? ask('手推样例', '用第一组公开样例，先问我第一步会发生什么。先别展示结果。', 'explore', '带我手推第一组公开样例')
      : ask('构造输入', '引导我构造一个最小合法输入。先问我它要满足的一个条件。', 'explore', '引导我构造一个最小合法输入'),
    boundary,
  ];
  const first = context.sampleMismatch
    ? compareOutput
    : context.diagnostics
      ? {
          ...ask('看第一条报错', '帮我读懂第一条关键诊断，问我应该先检查哪一个条件。', 'explore', '帮我读懂第一条关键诊断'),
          diagnostics: true,
        }
      : context.file
        ? ask('读懂代码', '挑一个关键操作，让我先说说它的作用。', 'explore', '带我读懂当前代码的关键操作')
        : ask('从哪里开始', '我想自己拆解问题。先问我一个关于输入或目标的问题。', 'explore', '我想先理清从哪里开始');
  return [
    first,
    context.file ? predict : ask('练习读代码', '给我一个简单的变量变化场景，让我预测下一步。', 'explore', '给我一个简单的读代码练习'),
    boundary,
  ];
}

export function followups(turn: TutorTurn): TutorPrompt[] {
  if (turn.posture === 'DIAGNOSE') {
    return turn.choices?.length === 2
      ? turn.choices.map(choice => ask(choice, choice, 'respond', choice))
      : [
          ask('读入写法', '我不懂怎么用 scanf 读入数据', 'respond', '我不懂怎么用 scanf 读入数据'),
          ask('题目要求', '我想先理清这道题的输入输出要求', 'respond', '我想先理清题目输入输出要求'),
        ];
  }
  if (turn.choices?.length === 2) return [
    ...turn.choices.map(choice => ask(choice, '我猜是“' + choice + '”。', 'respond')),
    ask('还不确定', '我还不确定。能给我一条更小的线索，再让我猜一次吗？', 'respond', '我还不确定，能给条更小的线索吗？'),
    ...(turn.posture === 'SOCRATIC_GUIDE' ? [explain] : []),
  ];
  switch (turn.stage) {
    case 'CONSOLIDATE': return reflect;
    case 'L3_PATCH': return [
      ask('理解改动', '先问我这处修改改变了什么条件，让我解释原因。', 'explore', '帮我理解这处修改的原理'),
      ask('设计复测', '先问我哪个输入最能区分修改前后的行为，不要假定我已经应用了修改。', 'explore', '帮我设计复测输入'),
      boundary,
    ];
    case 'L2_EVIDENCE': return [
      ask('找分歧', '沿用刚才的证据，只问我哪一步和预期不同，不要再运行。', 'respond', '沿用刚才的证据找分歧'),
      smaller,
      explain,
      boundary,
    ];
    default: return [
      smaller,
      ...(turn.posture === 'SOCRATIC_GUIDE' ? [explain] : []),
      ask('换个例子', '换一组更简单的数据，让我先推演第一步。', 'explore', '换一组更简单的例子试试'),
      verify,
    ];
  }
}
