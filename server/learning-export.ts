import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LearningRecord } from '../shared/learning';
import { validLearningRecord } from '../shared/learning-upload';

// Keep only one learner in memory. Pair within that learner even when IDs collide.
function* pairedLearners(db: DatabaseSync) {
  const rows = db.prepare(`SELECT operator_id, kind, payload FROM learning_records
    WHERE kind IN ('sample', 'outcome') ORDER BY operator_id, captured_at, record_id, kind`).iterate();
  let account: string | undefined;
  let group: { learning: LearningRecord }[] = [];
  const outcomes = new Set<string>();
  const paired = () => group.some(({ learning }) => learning.kind === 'sample' && outcomes.has(learning.sampleId));
  for (const row of rows) {
    if (account !== row.operator_id) {
      if (paired()) yield group;
      account = String(row.operator_id);
      group = [];
      outcomes.clear();
    }
    const learning: unknown = JSON.parse(String(row.payload));
    if (!validLearningRecord(learning) || (learning.kind !== 'sample' && learning.kind !== 'outcome') ||
        learning.kind !== row.kind) throw new Error('Invalid stored learning record');
    if (learning.kind === 'outcome') outcomes.add(learning.sampleId);
    group.push({ learning });
  }
  if (paired()) yield group;
}

export function exportTraining(file: string, directory: string) {
  const target = path.resolve(directory);
  if (existsSync(target)) throw new Error('Export directory already exists. Choose a new directory.');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    const staging = mkdtempSync(target + '.tmp-');
    try {
      let count = 0;
      for (const group of pairedLearners(db)) {
        writeFileSync(path.join(staging, `learner-${++count}.json`), JSON.stringify(group), { flag: 'wx' });
      }
      renameSync(staging, target);
      return count;
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  } finally {
    db.close();
  }
}
