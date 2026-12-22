import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { checkedCases, type SampleCase } from '../../shared/sample';
import { hashText } from './workspace';
import { activityKey } from './learning';
import type { TutorEvidence } from './tutor.mjs' with { "resolution-mode": "import" };
import type { Settings } from '../../shared/types';

export const caseScope = (account:string|null, root:string, file:string) =>
  hashText(JSON.stringify([account ? 'oj:' + account : 'local',root,activityKey(file)]));
export const buildKey = (s:Settings) => JSON.stringify([s.standard,s.cStandard ?? 'c11',s.timeoutMs,s.compilerC,s.compilerCpp]);

export class SampleCases {
  private cache = new Map<string,{scope:string; id:string; settings:string; data:TutorEvidence}>();
  private dir: string;
  constructor(root: string) {
    this.dir = path.join(root,'sample-cases');
    mkdirSync(this.dir,{recursive:true});
  }
  reset() { this.cache.clear(); }
  access(scope:string, save?:{scope:string;cases:SampleCase[]}) {
    const target = path.join(this.dir, scope + '.json');
    if (!save) {
      if (!existsSync(target)) return {scope, cases:[]};
      // Only quarantine invalid content. Do not rename a file on an I/O failure.
      const text = readFileSync(target, 'utf8');
      try { return {scope, cases:checkedCases(JSON.parse(text))}; }
      catch {
        renameSync(target, target + '.damaged-' + randomUUID());
        for (const [key,entry] of this.cache) {
          if (entry.scope === scope) this.cache.delete(key);
        }
        return {scope, cases:[], recovered:true};
      }
    }
    if (scope !== save.scope) throw new Error('样例所属账号或工程已切换。');
    const cases = checkedCases(save.cases);
    for (const [key,entry] of this.cache) {
      if (entry.scope !== scope) continue;
      const c = cases.find(item=>item.caseId === entry.id);
      const sample = entry.data.sample;
      if (!c || !sample || c.input !== sample.stdin || (c.compareExpected ? c.expected : undefined) !== sample.expected)
        this.cache.delete(key);
    }
    writeFileSync(target+'.tmp', JSON.stringify(cases));
    renameSync(target+'.tmp',target);
    return {scope,cases};
  }
  invalidate(scope:string, id:string) {
    this.cache.delete(scope + ':' + id);
  }
  remember(scope:string, id:string, settings:string, data:TutorEvidence) {
    this.invalidate(scope,id);
    if (data.sample) this.cache.set(scope + ':' + id,{scope,id,settings,data});
    if (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value!);
  }
  find(scope:string, runEvidenceId:string, settings: Settings) {
    return [...this.cache.values()].find(c=>c.scope===scope && c.settings===buildKey(settings) &&
      c.data.sample?.id===runEvidenceId)?.data;
  }
}
