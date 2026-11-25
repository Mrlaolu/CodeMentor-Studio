import type { RuntimeFailure } from '../../shared/types';
import { normalizeLines } from '../../shared/tutor';
import { hashText, type Workspace } from './workspace';

export async function evidenceMatches(workspace: Workspace, evidence: {
  file: string;
  hash: string;
  sourceHashes?: Record<string, string>;
}) {
  const snapshots = { ...evidence.sourceHashes, [evidence.file]: evidence.hash };
  const matches = await Promise.all(Object.entries(snapshots).map(async ([file, hash]) => {
    const disk = await workspace.read(file).catch(() => null);
    return disk !== null && hashText(normalizeLines(disk.content)) === hash;
  }));
  return matches.every(Boolean);
}

const windowsFaults = new Map([
  [0xc0000005, '访问无效内存'],
  [0xc000001d, '非法指令'],
  [0xc000008e, '浮点除零'],
  [0xc0000094, '整数除零'],
  [0xc00000fd, '栈溢出'],
]);

export function processFailure(code: number | null, source: RuntimeFailure['source']): RuntimeFailure {
  const windowsStatus = code === null ? null : code >>> 0;
  const fault = windowsStatus === null ? undefined : windowsFaults.get(windowsStatus);
  const message = fault && windowsStatus !== null
    ? `${fault}（Windows 状态 0x${windowsStatus.toString(16).toUpperCase()}）`
    : code === null ? '程序异常结束，未返回退出码。' : `程序退出，退出码 ${code}。`;
  return { source, kind: 'exit-code', message, exitCode: code, stack: [] };
}
