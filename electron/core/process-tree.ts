import { execFile, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Terminate a child process and its entire descendant tree.
 * Uses Windows `taskkill /T /F` when available and falls back to `SIGKILL`.
 */
export async function killProcessTree(child: ChildProcess | null | undefined, timeoutMs = 5000): Promise<void> {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: timeoutMs,
      });
      return;
    } catch {
      // Process may already have exited or taskkill failed; fall through to direct kill.
    }
  }
  child.kill('SIGKILL');
}
