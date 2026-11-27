import { spawn } from 'node:child_process';

export async function holdDebugConsole(executable: string, pid: number, title: string) {
  const child = spawn(executable, ['--debug-console', String(pid), title], {
    windowsHide: false, detached: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  child.stdout.on('error', () => {});
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('调试控制台启动超时。'));
    }, 4000);
    const failed = () => {
      clearTimeout(timer);
      reject(new Error('无法保留 GDB 调试控制台。'));
    };
    child.once('error', failed);
    child.once('exit', failed);
    child.stdout.once('data', () => { clearTimeout(timer); resolve(); });
  });
  return {
    pid: child.pid!,
    finish(code: number | null, durationMs: number, signal?: string) {
      const result = code === null ? (signal ? `—（${signal}）` : '—') : String(code);
      child.stdout.destroy();
      child.stdin.end(`\r\n--------------------------------\r\n调试已结束，退出码：${result}   运行用时：${durationMs} ms\r\n按任意键关闭此窗口 . . .`);
      child.unref();
    },
  };
}
