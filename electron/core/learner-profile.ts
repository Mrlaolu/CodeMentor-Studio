import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { syntaxFeatures, type CodeInfo } from './code-readiness';
import { learnerLevels, type LearnerLevel, conceptIds, conceptNames, effectiveMastery, rules, type ConceptId, type ConceptRecord, type LearnerProfile } from '../../shared/profile';
import type { FixAttribution } from '../../shared/study';
import type { RunEvent } from '../../shared/types';

function initial(): LearnerProfile {
  const updatedAt = new Date().toISOString();
  const concepts = Object.fromEntries(conceptIds.map(id => [id, {
    id, exposureCount: 0, failureEpisodeCount: 0, unassistedFixes: 0, hintGuidedFixes: 0, patchAssistedFixes: 0,
    mastery: rules.initial, lastUpdatedAt: updatedAt,
  }])) as LearnerProfile['concepts'];
  return { version: 1, ruleVersion: rules.version, updatedAt, concepts, seenEvidenceKeys: [], recentEpisodes: [],
    helpSeeking: { totalQueries: 0, conceptQueries: 0, quickFollowupCount: 0, editFirstOutcomes: 0,
      checkFirstOutcomes: 0, queryFirstOutcomes: 0, patchAppliedCount: 0, patchUndoneCount: 0,
      patchRecheckedCount: 0, patchRecheckedPassCount: 0, recentOutcomes: [] } };
}

const topics: Record<ConceptId, RegExp> = {
  'init-boundary': /初始化|边界|初值|\b(?:min|max|best)\b/i,
  'io-format': /格式|输入输出|\b(?:scanf|printf|fgets|getchar|puts)\b/,
  'array-index': /数组|下标|\[|循环|\b(?:for|while)\b/,
  'pointer-memory': /指针|内存|\b(?:malloc|calloc|realloc|free|NULL)\b|->|\b\w+\s*\*\s*\w+/,
  'linked-list': /链表|头结点|->(?:next|prev)/i, 'stack-queue': /队列|栈|\b(?:stack|queue|push|pop)\b/i,
  'tree-recursion': /递归|二叉树|\b(?:tree|recursion)\b|->(?:left|right)/i,
  'graph-traversal': /遍历|连通|邻接|\b(?:graph|dfs|bfs|visited)\b/i,
};

export function classify(source: string, run: RunEvent) {
  const strong = new Map<ConceptId,string>();
  const message = run.diagnostics?.filter(d => d.severity !== 'note' &&
    !/\[-W(?:maybe-uninitialized|format-nonliteral)\]|may be used uninitialized/i.test(d.message))
    .map(d => d.message).join('\n') ?? '';
  if (/format (?:string|‘|')|expects argument of type|scanf.*(?:argument|format)|格式串|格式字符串/i.test(message))
    strong.set('io-format', 'compile-format');
  if (/uninitiali[sz]ed|未初始化/i.test(message)) strong.set('init-boundary', 'uninitialized');
  if (/array (?:subscript|index|bounds)|out of bounds|数组越界/i.test(message)) strong.set('array-index', 'array-bounds');
  // A signal alone cannot distinguish pointer errors from stack exhaustion or invalid indexing.
  if (run.runtimeFailure?.signal === 'SIGSEGV' && source.length <= 24_000 &&
      /->|\*\s*[a-z_]\w*\s*[=;),]/i.test(source) && !/\[|递归/.test(source)) {
    const recursive = [...source.matchAll(/\b(\w+)\s*\([^;{}]*\)\s*\{/g)].some(m =>
      !['if','for','while','switch'].includes(m[1]) && source.slice(m.index! + m[0].length).includes(m[1] + '('));
    if (!recursive) strong.set('pointer-memory', 'sigsegv');
  }
  const exposed = conceptIds.filter(id => topics[id].test(source) || strong.has(id));
  return { exposed, strong };
}

function adjust(record: ConceptRecord, delta: number, time: number) {
  record.mastery = Math.max(rules.min, Math.min(rules.max, effectiveMastery(record, time) + delta));
  record.lastUpdatedAt = new Date(time).toISOString();
}

export class Profiles {
  private file: string;
  private buckets: Record<string,LearnerProfile> = {};
  private key = 'local';
  constructor(root: string, private changed: () => void = () => {}) {
    this.file = path.join(root, 'learner-profiles.json');
    if (existsSync(this.file)) {
      try {
        const data = JSON.parse(readFileSync(this.file, 'utf8'));
        if (data && typeof data === 'object' && !Array.isArray(data)) this.buckets = data;
      } catch { renameSync(this.file, this.file + '.damaged-' + Date.now()); }
    }
  }
  select(account: string | null) { this.key = account ? 'oj:' + account : 'local'; }
  get data() {
    const profile = this.buckets[this.key] ??= initial();
    if (!profile.level || !Object.hasOwn(learnerLevels, profile.level)) profile.level = 'developing';
    profile.foundation ??= { basicIoBuilt: 0, basicIoPassed: 0, basicLoopBuilt: 0, basicLoopPassed: 0 };
    return profile;
  }
  setLevel(level: LearnerLevel) {
    if (typeof level !== 'string' || !Object.hasOwn(learnerLevels, level)) throw new Error('未知学习偏好');
    const previous = this.data.level;
    this.data.level = level;
    if (!this.save()) {
      this.data.level = previous;
      throw new Error('无法保存学习偏好。');
    }
  }
  save() {
    this.data.updatedAt = new Date().toISOString();
    try {
      writeFileSync(this.file + '.tmp', JSON.stringify(this.buckets));
      renameSync(this.file + '.tmp', this.file);
    } catch { console.warn('本机学习画像保存失败'); return false; }
    this.changed();
    return true;
  }
  clear() {
    const previous = this.data;
    this.buckets[this.key] = initial();
    if (!this.save()) {
      this.buckets[this.key] = previous;
      throw new Error('无法重置本机学习画像，请检查存储空间和写入权限。');
    }
  }
  submission(id: number, accepted: boolean, title: string) {
    const key = 'oj:' + id;
    if (this.data.seenEvidenceKeys.includes(key)) return;
    const oj = this.data.oj ??= { submissions: 0, accepted: 0 };
    oj.submissions++;
    if (accepted) oj.accepted++;
    // OJ verdicts do not establish that a local failure was fixed under identical conditions.
    this.observe(key, '', title, {kind:'done'});
  }
  dismiss(id: ConceptId, hide: boolean) {
    if (!conceptIds.includes(id)) throw new Error('未知概念');
    this.data.concepts[id].dismissedAt = hide ? new Date().toISOString() : undefined;
    this.save();
  }
  observe(evidence: string, task: string, source: string, run: RunEvent,
          episode?: { id: string; charged: Set<ConceptId> }, time = Date.now(), signals = classify(source, run)) {
    const { seenEvidenceKeys: seen, concepts, recentEpisodes: notes } = this.data;
    if (seen.includes(evidence)) return;
    seen.push(evidence);
    if (seen.length > rules.seen) seen.shift();
    const { exposed, strong } = signals;
    if (!strong.size && (run.verdict === 'built' || run.verdict === 'passed')) {
      const { hasInputCall, hasOutputCall, hasLoop } = syntaxFeatures(source);
      const counts = this.data.foundation!;
      if (hasInputCall && hasOutputCall) counts[run.verdict === 'built' ? 'basicIoBuilt' : 'basicIoPassed']++;
      if (hasLoop) counts[run.verdict === 'built' ? 'basicLoopBuilt' : 'basicLoopPassed']++;
    }
    for (const id of exposed) concepts[id].exposureCount++;
    if (episode) for (const [id, signalCode] of strong) {
      if (episode.charged.has(id)) continue;
      episode.charged.add(id);
      const record = concepts[id];
      record.failureEpisodeCount++;
      adjust(record, rules.failure, time);
      if (record.dismissedAt && time > Date.parse(record.dismissedAt)) delete record.dismissedAt;
      const number = /^oj:(\d+)$/.exec(task)?.[1];
      notes.push({ id: randomUUID(), episodeId: episode.id, conceptId: id, signalCode, resolved: false,
        taskKind: number ? 'oj' : 'local', taskRef: number ? 'OJ #' + number : undefined, updatedAt: record.lastUpdatedAt });
      if (notes.length > rules.notes) notes.shift();
    }
    this.save();
  }
  finish(episode: { id: string; charged: Set<ConceptId> }, attribution: FixAttribution, time = Date.now()) {
    for (const id of episode.charged) {
      const record = this.data.concepts[id];
      if (attribution !== 'unknown') {
        adjust(record, rules[attribution], time);
        record[attribution === 'unassisted' ? 'unassistedFixes' : attribution === 'hint-guided' ? 'hintGuidedFixes' : 'patchAssistedFixes']++;
      }
      const note = this.data.recentEpisodes.find(n => n.episodeId === episode.id && n.conceptId === id);
      if (note) Object.assign(note, { resolved: attribution !== 'unknown', fixAttribution: attribution, updatedAt: new Date(time).toISOString() });
    }
    this.save();
  }
  summary(now = Date.now(), context?: CodeInfo) {
    const p = this.data;
    const focus = conceptIds.map(id => p.concepts[id])
      .filter(c => !c.dismissedAt && c.failureEpisodeCount >= rules.minFailures && effectiveMastery(c, now) < rules.weak)
      .sort((a,b) => effectiveMastery(a, now) - effectiveMastery(b, now)).slice(0,2);
    const parts = focus.map(c => conceptNames[c.id] + '有' + Number(c.failureEpisodeCount) + '次排查记录。');
    const old = p.recentEpisodes.slice().reverse().find(n => n.resolved && focus.some(c => c.id === n.conceptId));
    if (old) parts.push('曾在' + (/^OJ #\d+$/.test(old.taskRef ?? '') ? old.taskRef : '本地练习') + '解决过' + conceptNames[old.conceptId] + '问题。');
    const shape = context?.codeShape;
    if (p.level === 'beginner') parts.unshift('学生偏好入门练习节奏，优先用通俗语言和小步说明，不预设熟悉库函数细节。');
    else if (p.level === 'independent') parts.unshift('学生偏好自主刷题节奏，减少基础语法铺垫，直接聚焦关键逻辑与边界。');
    else if (context && !context.hasInputCall && shape !== 'absent' && shape !== 'selection' &&
        !p.foundation!.basicIoBuilt && !p.foundation!.basicIoPassed) {
      parts.unshift('暂无基础输入输出通过记录，不要假设学生已熟悉 scanf 返回值或 EOF 写法。');
    }
    const recent = p.helpSeeking.recentOutcomes;
    if (shape !== 'empty' && shape !== 'skeleton' && recent.length >= rules.minOutcomes) {
      if (recent.filter(r => r.quickFollowup).length / recent.length >= rules.quickRatio) parts.push('近期直接追问较多，用两三个元素引导手推。');
      else if (recent.filter(r => r.action !== 'query').length > recent.length / 2) parts.push('近期常先动手，直接聚焦关键变量。');
    }
    return parts.join('').slice(0,260);
  }
}
