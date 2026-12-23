import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Settings, LearningEvent } from '../../shared/types';
import type { LearningRecord } from '../../shared/learning';
import { validLearningRecord } from '../../shared/learning-upload';
import { compilerMinHeight, panelMin, panelMax } from '../../shared/panels';

export const defaults: Settings = { adaptiveTutor: true, classroomSync: true, compilerCpp: '', compilerC: '', gdbPath: '', autoSave: true, fontSize: 14, uiZoom:100, uiFontSize:13, completionEnabled:true, clangdPath:'', theme: 'light', timeoutMs: 10000, standard: 'c++17', recentWorkspaces: [] };
function parseEvent(line: string): LearningEvent | undefined {
  let row;
  try { row = JSON.parse(line); }
  catch { return; }
  if (!row || typeof row.time !== 'string' || typeof row.type !== 'string' || typeof row.detail !== 'string' ||
      (row.file !== undefined && typeof row.file !== 'string')) return;
  if (row.learning !== undefined && (!validLearningRecord(row.learning) ||
      !['sample', 'outcome'].includes(row.learning.kind))) return;
  return row;
}

export class Store {
  value: Settings = { ...defaults, recentWorkspaces: [] };
  trusted = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private eventQueue: Promise<void> = Promise.resolve();
  constructor(readonly root: string, private readonly eventsChanged?: () => void) {}
  async load() {
    await fs.mkdir(this.root, { recursive: true });
    try {
      const parsed = JSON.parse(await fs.readFile(path.join(this.root, 'settings.json'), 'utf8'));
      this.value = { ...defaults, ...this.validate(parsed.settings ?? {}) };
      this.value.recentWorkspaces = Array.isArray(parsed.settings?.recentWorkspaces) ? parsed.settings.recentWorkspaces.filter((p: unknown) => typeof p === 'string').slice(0, 10) : [];
      this.trusted = new Set(Array.isArray(parsed.trusted) ? parsed.trusted.filter((p: unknown) => typeof p === 'string') : []);
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') await fs.copyFile(path.join(this.root, 'settings.json'), path.join(this.root, `settings-recovery-${Date.now()}.json`)).catch(() => {}); }
  }
  validate(input: Partial<Settings>): Partial<Settings> {
    const output: Partial<Settings> = {};
    for (const key of ['compilerCpp', 'compilerC', 'clangdPath', 'gdbPath'] as const) if (input[key] !== undefined) {
      if (typeof input[key] !== 'string' || input[key]!.length > 1000) throw new Error('编译器路径无效。');
      output[key] = input[key];
    }
    if (input.autoSave !== undefined) output.autoSave = Boolean(input.autoSave);
    if (input.cStandard !== undefined) {
      if (!['c11', 'c17'].includes(input.cStandard)) throw new Error('不支持的 C 标准。');
      output.cStandard = input.cStandard;
    }
    if (input.classroomSync !== undefined) {
      if (typeof input.classroomSync !== 'boolean') throw new Error('课堂同步开关无效。');
      output.classroomSync = input.classroomSync;
    }
    if (input.adaptiveTutor !== undefined) {
      if (typeof input.adaptiveTutor !== 'boolean') throw new Error('行为辅导开关无效。');
      output.adaptiveTutor = input.adaptiveTutor;
    }
    if (input.fontSize !== undefined) { if (!Number.isInteger(input.fontSize) || input.fontSize < 11 || input.fontSize > 32) throw new Error('编辑器字号范围为 11—32。'); output.fontSize = input.fontSize; }
    if (input.uiZoom !== undefined) { if (!Number.isInteger(input.uiZoom) || input.uiZoom < 75 || input.uiZoom > 150) throw new Error('界面缩放范围为 75%—150%。'); output.uiZoom = input.uiZoom; }
    if (input.uiFontSize !== undefined) { if (!Number.isInteger(input.uiFontSize) || input.uiFontSize < 11 || input.uiFontSize > 18) throw new Error('界面字号范围为 11—18。'); output.uiFontSize = input.uiFontSize; }
    for (const panel of ['explorerWidth', 'studyWidth'] as const) {
      const width = input[panel];
      if (width === undefined) continue;
      if (!Number.isInteger(width) || width !== 0 && (width < panelMin[panel] || width > panelMax)) throw new Error('侧栏宽度无效。');
      output[panel] = width;
    }
    if (input.compilerHeight !== undefined) {
      if (!Number.isInteger(input.compilerHeight) || input.compilerHeight !== 0 &&
          (input.compilerHeight < compilerMinHeight || input.compilerHeight > panelMax)) throw new Error('编译面板高度无效。');
      output.compilerHeight = input.compilerHeight;
    }
    if (input.completionEnabled !== undefined) { if(typeof input.completionEnabled!=='boolean')throw new Error('补全开关必须为布尔值。');output.completionEnabled=input.completionEnabled; }
    if (input.timeoutMs !== undefined) { if (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 60000) throw new Error('运行时限范围为 1—60 秒。'); output.timeoutMs = input.timeoutMs; }
    if (input.standard !== undefined) { if (!['c++17','c++20','c++23'].includes(input.standard)) throw new Error('不支持的 C++ 标准。'); output.standard = input.standard; }
    if (input.theme !== undefined) { if (!['dark', 'light'].includes(input.theme)) throw new Error('无效主题。'); output.theme = input.theme; }
    return output;
  }
  async update(input: Partial<Settings>) {
    const changes = this.validate(input);
    return this.persist(settings => Object.assign(settings, changes));
  }
  async visit(root: string) {
    await this.persist(settings => {
      settings.recentWorkspaces = [root, ...settings.recentWorkspaces.filter(p => p !== root)].slice(0, 10);
    });
  }
  async trust(root: string) {
    await this.persist((_settings, trusted) => trusted.add(root));
  }
  private persist(change: (settings: Settings, trusted: Set<string>) => void) {
    const next = this.queue.then(async () => {
      const settings = { ...this.value };
      const trusted = new Set(this.trusted);
      change(settings, trusted);
      const content = JSON.stringify({ settings, trusted: [...trusted] }, null, 2);
      const temp = path.join(this.root, 'settings.tmp');
      await fs.writeFile(temp, content);
      await fs.rename(temp, path.join(this.root, 'settings.json'));
      this.value = settings;
      this.trusted = trusted;
      return settings;
    });
    this.queue = next.then(() => {}, () => {});
    return next;
  }
  private enqueueEvent(write: () => Promise<void>) {
    const next = this.eventQueue.then(write).then(() => this.eventsChanged?.());
    this.eventQueue = next.catch(() => {});
    return next;
  }
  event(type: string, detail: string, file?: string, learning?: LearningRecord) {
    const row: LearningEvent = { time: new Date().toISOString(), type, detail, ...(file ? { file } : {}), learning };
    return this.enqueueEvent(() => this.appendEvent(row));
  }
  private async appendEvent(row: LearningEvent) {
    const target = path.join(this.root, 'events.jsonl');
    const line = JSON.stringify(row) + '\n';
    const file = await fs.open(target, 'a+');
    try {
      const { size } = await file.stat();
      if (size <= 2 * 1024 * 1024) {
        // A crash can leave the previous row without its final newline.
        const tail = Buffer.alloc(1);
        if (size) await file.read(tail, 0, 1, size - 1);
        await file.appendFile(size && tail[0] !== 10 ? '\n' + line : line);
        return;
      }
    } finally {
      await file.close();
    }
    const rows = (await fs.readFile(target, 'utf8')).trimEnd().split('\n').slice(-1000);
    await fs.writeFile(target + '.tmp', rows.join('\n') + '\n' + line);
    await fs.rename(target + '.tmp', target);
  }
  async events(limit = 200): Promise<LearningEvent[]> {
    await this.eventQueue;
    const raw = await fs.readFile(path.join(this.root, 'events.jsonl'), 'utf8').catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return ''; throw e; });
    const lines = raw.split('\n');
    const result: LearningEvent[] = [];
    for (let i = lines.length - 1; i >= 0 && result.length < limit; i--) {
      const row = lines[i] && parseEvent(lines[i]);
      if (row) result.push(row);
    }
    return result;
  }
  clearEvents() { return this.enqueueEvent(() => fs.writeFile(path.join(this.root, 'events.jsonl'), '')); }
}
