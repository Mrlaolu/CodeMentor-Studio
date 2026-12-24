import type { RunVerdict } from '../../shared/files';

export const VERDICT_TEXT: Record<RunVerdict, string> = {
  built: '编译成功',
  passed: '样例通过',
  'wrong-answer': '输出不符',
  finished: '运行完成',
  'compile-error': '编译失败',
  'runtime-error': '运行异常',
  timeout: '已超时停止',
  stopped: '已停止',
  'output-limit': '输出超过上限',
};

const EXIT_CODE_HINTS: Record<number, { label: string; detail: string }> = {
  // 0xC0000005 STATUS_ACCESS_VIOLATION (unsigned / signed)
  3221225477: {
    label: '内存访问冲突',
    detail: '内存访问冲突 (0xC0000005)，常见于空/野指针解引用、数组严重越界或 scanf 漏写 &',
  },
  [-1073741819]: {
    label: '内存访问冲突',
    detail: '内存访问冲突 (0xC0000005)，常见于空/野指针解引用、数组严重越界或 scanf 漏写 &',
  },
  // 0xC00000FD STATUS_STACK_OVERFLOW
  3221225725: {
    label: '栈溢出',
    detail: '栈溢出 (0xC00000FD)，常见于递归缺少终止条件或局部数组过大',
  },
  [-1073741571]: {
    label: '栈溢出',
    detail: '栈溢出 (0xC00000FD)，常见于递归缺少终止条件或局部数组过大',
  },
  // 0xC0000094 STATUS_INTEGER_DIVIDE_BY_ZERO
  3221225620: {
    label: '整数除零',
    detail: '整数除以零 (0xC0000094)，请检查除法或取模运算的分母是否为 0',
  },
  [-1073741676]: {
    label: '整数除零',
    detail: '整数除以零 (0xC0000094)，请检查除法或取模运算的分母是否为 0',
  },
  // 0xC0000409 STATUS_STACK_BUFFER_OVERRUN
  3221226505: {
    label: '栈缓冲区溢出',
    detail: '栈缓冲区溢出 (0xC0000409)，常见于数组下标越界写入',
  },
  [-1073740791]: {
    label: '栈缓冲区溢出',
    detail: '栈缓冲区溢出 (0xC0000409)，常见于数组下标越界写入',
  },
};

export function explainExitCode(exitCode: number | null | undefined): { label: string; detail: string } | undefined {
  if (typeof exitCode !== 'number') return undefined;
  return EXIT_CODE_HINTS[exitCode];
}
