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
