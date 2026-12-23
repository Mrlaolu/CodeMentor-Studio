import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { checkedCases, type SampleCase } from '../../shared/sample';
import type { Settings } from '../../shared/types';
import { quarantineDamagedFileSync, writeFileAtomicSync } from './atomic-fs';
import { activityKey } from './learning';
import type { TutorEvidence } from './tutor.mjs' with { 'resolution-mode': 'import' };
import { hashText } from './workspace';

const MAX_CACHED_EVIDENCE = 12;

export const caseScope = (account: string | null, root: string, file: string) =>
  hashText(JSON.stringify([account ? 'oj:' + account : 'local', root, activityKey(file)]));

export const buildSettingsTuple = (settings: Settings) => [
  settings.standard,
  settings.cStandard ?? 'c11',
  settings.timeoutMs,
  settings.compilerC,
  settings.compilerCpp,
] as const;

export const buildKey = (settings: Settings) => JSON.stringify(buildSettingsTuple(settings));

interface CachedSampleEvidence {
  scope: string;
  id: string;
  settings: string;
  data: TutorEvidence;
}

export class SampleCases {
  private readonly cache = new Map<string, CachedSampleEvidence>();
  private readonly dir: string;

  constructor(root: string) {
    this.dir = path.join(root, 'sample-cases');
    mkdirSync(this.dir, { recursive: true });
  }

  reset(): void {
    this.cache.clear();
  }

  access(scope: string, save?: { scope: string; cases: SampleCase[] }) {
    const target = path.join(this.dir, `${scope}.json`);
    if (!save) {
      if (!existsSync(target)) return { scope, cases: [] };
      // Read before parsing so I/O failures surface rather than quarantining a valid file.
      const text = readFileSync(target, 'utf8');
      try {
        return { scope, cases: checkedCases(JSON.parse(text)) };
      } catch {
        quarantineDamagedFileSync(target);
        for (const [key, entry] of this.cache) {
          if (entry.scope === scope) this.cache.delete(key);
        }
        return { scope, cases: [], recovered: true };
      }
    }

    if (scope !== save.scope) throw new Error('样例所属账号或工程已切换。');
    const cases = checkedCases(save.cases);
    for (const [key, entry] of this.cache) {
      if (entry.scope !== scope) continue;
      const item = cases.find(c => c.caseId === entry.id);
      const sample = entry.data.sample;
      if (
        !item ||
        !sample ||
        item.input !== sample.stdin ||
        (item.compareExpected ? item.expected : undefined) !== sample.expected
      ) {
        this.cache.delete(key);
      }
    }
    writeFileAtomicSync(target, JSON.stringify(cases));
    return { scope, cases };
  }

  invalidate(scope: string, id: string): void {
    this.cache.delete(`${scope}:${id}`);
  }

  remember(scope: string, id: string, settings: string, data: TutorEvidence): void {
    this.invalidate(scope, id);
    if (data.sample) this.cache.set(`${scope}:${id}`, { scope, id, settings, data });
    if (this.cache.size > MAX_CACHED_EVIDENCE) {
      this.cache.delete(this.cache.keys().next().value!);
    }
  }

  find(scope: string, runEvidenceId: string, settings: Settings): TutorEvidence | undefined {
    const expectedKey = buildKey(settings);
    for (const entry of this.cache.values()) {
      if (entry.scope === scope && entry.settings === expectedKey && entry.data.sample?.id === runEvidenceId) {
        return entry.data;
      }
    }
  }
}
