import { fork, type ForkOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { SandboxCheck } from '../../shared/types';
import { maxTutorSource } from '../../shared/tutor';

export const sandboxRoot = process.resourcesPath && __dirname.includes('app.asar')
  ? path.join(process.resourcesPath, 'sandbox') : path.resolve(__dirname, '../../..', 'vendor/sandbox');

export function runSandbox(check: SandboxCheck, attached?: string, signal?: AbortSignal): Promise<string> {
  const source = check.code || attached;
  if (!source?.trim() || source.length > maxTutorSource || source.includes('\0')) {
    return Promise.resolve('需要一份非空的 C11 单文件源码，最多 ' + maxTutorSource + ' 个字符。');
  }
  if (!['compile', 'run', 'debug'].includes(check.mode) || typeof check.stdin !== 'string' ||
      Buffer.byteLength(check.stdin) > 8192 || (check.line !== undefined && (!Number.isSafeInteger(check.line) || check.line < 0 || check.line > maxTutorSource))) {
    return Promise.resolve('沙盒参数无效，输入限 8 KiB，断点必须是有效行号。');
  }
  if (signal?.aborted) return Promise.resolve('已取消。');
  if (!existsSync(path.join(sandboxRoot, 'root.cpio'))) return Promise.resolve('未安装 C11 沙盒镜像，未执行代码。');
  return new Promise(resolve => {
    const options: ForkOptions & { windowsHide: boolean } = {
      env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: process.env.SystemRoot },
      execArgv: [], windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    };
    const child = fork(path.join(__dirname, 'sandbox-worker.mjs'), [], options);
    let ended = false;
    const cancel = () => end('已取消。');
    const timer = setTimeout(() => end('沙盒超时，已停止。'), check.mode === 'debug' ? 65000 : 35000);
    function end(text: string) {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      child.kill();
      resolve(text);
    }
    signal?.addEventListener('abort', cancel, { once: true });
    child.once('error', () => end('沙盒启动失败，未在宿主机执行。'));
    child.once('exit', () => end('沙盒进程意外退出，未取得完整结果。'));
    child.once('message', value => end(typeof value === 'string' ? value.slice(0, 8400) : '沙盒返回数据无效。'));
    child.send({ root: sandboxRoot, source, mode: check.mode, stdin: check.stdin, line: check.line });
  });
}
