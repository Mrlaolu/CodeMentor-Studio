import { appendFileSync, writeFileSync } from 'node:fs';
import { copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { StudyCondition, StudyEvent } from '../../shared/study';

// Kept separate from both the rotating activity log and the classroom outbox.
export class StudyLog {
  readonly file: string;
  readonly condition?: StudyCondition;
  constructor(root: string, flag: string) {
    this.file = path.join(root, 'study-events.jsonl');
    if (flag === 'A' || flag === 'B' || flag === 'control') this.condition = flag;
  }
  append(event: StudyEvent) {
    if (!this.condition) return;
    const row = { ...event, time: new Date().toISOString(), condition: this.condition };
    try { appendFileSync(this.file, JSON.stringify(row) + '\n'); }
    catch { console.warn('本地研究日志写入失败'); }
  }
  async exportTo(destination: string) {
    try { await copyFile(this.file, destination); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // A new study has no source file until the first event is recorded.
      await writeFile(destination, '');
    }
  }
  clear() { writeFileSync(this.file, ''); }
}
