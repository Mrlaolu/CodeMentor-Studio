import { randomUUID } from 'node:crypto';
import { promises as fs, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Write text to a unique sibling temporary file, then atomically replace target. */
export async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
  const tempPath = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.${randomUUID()}.tmp`,
  );
  try {
    await fs.writeFile(tempPath, content, { flag: 'wx' });
    await fs.rename(tempPath, targetPath);
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => {});
  }
}

/** Synchronous atomic replacement for small local state files (profiles, sample cases). */
export function writeFileAtomicSync(targetPath: string, content: string): void {
  const tempPath = path.join(
    path.dirname(targetPath),
    `.${path.basename(targetPath)}.${randomUUID()}.tmp`,
  );
  try {
    writeFileSync(tempPath, content, { flag: 'wx' });
    renameSync(tempPath, targetPath);
  } finally {
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // Temp file was already renamed or never created.
    }
  }
}

/** Move a corrupt JSON file aside with a unique damaged suffix. */
export function quarantineDamagedFileSync(filePath: string): string {
  const backupPath = `${filePath}.damaged-${randomUUID()}`;
  renameSync(filePath, backupPath);
  return backupPath;
}
