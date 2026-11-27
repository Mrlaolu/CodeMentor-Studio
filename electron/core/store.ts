import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Settings, LearningEvent } from '../../shared/types';
import { compilerMinHeight, panelMin, panelMax } from '../../shared/panels';

export const defaults: Settings = { compilerCpp: '', compilerC: '', gdbPath: '', autoSave: true, fontSize: 14, uiZoom:100, uiFontSize:13, completionEnabled:true, clangdPath:'', theme: 'light', timeoutMs: 10000, standard: 'c++17', recentWorkspaces: [] };
export class Store {
  value: Settings = { ...defaults, recentWorkspaces: [] };
  trusted = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  constructor(readonly root: string) {}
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
  async update(input: Partial<Settings>) { this.value = { ...this.value, ...this.validate(input) }; await this.persist(); return this.value; }
  async visit(root: string) { this.value.recentWorkspaces = [root, ...this.value.recentWorkspaces.filter(p => p !== root)].slice(0, 10); await this.persist(); }
  async trust(root: string) { this.trusted.add(root); await this.persist(); }
  private persist() {
    const content = JSON.stringify({ settings: this.value, trusted: [...this.trusted] }, null, 2);
    const next = this.queue.then(async () => {
      const temp = path.join(this.root, 'settings.tmp');
      await fs.writeFile(temp, content);
      await fs.rename(temp, path.join(this.root, 'settings.json'));
    });
    this.queue = next.catch(() => {}); return next;
  }
  async event(type: string, detail: string, file?: string) {
    const row: LearningEvent = { time: new Date().toISOString(), type, detail, ...(file ? { file } : {}) };
    const target = path.join(this.root, 'events.jsonl');
    // Keep metadata only. Code and stdin are never written into learning events.
    const size = await fs.stat(target).then(s => s.size, () => 0);
    if (size > 2 * 1024 * 1024) { const rows = (await fs.readFile(target, 'utf8')).trim().split('\n').slice(-1000); await fs.writeFile(target, rows.join('\n') + '\n'); }
    await fs.appendFile(target, JSON.stringify(row) + '\n');
  }
  async events(): Promise<LearningEvent[]> {
    const raw = await fs.readFile(path.join(this.root, 'events.jsonl'), 'utf8').catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return ''; throw e; });
    return raw.trim().split('\n').filter(Boolean).map(s => JSON.parse(s) as LearningEvent).slice(-200).reverse();
  }
  async clearEvents() { await fs.writeFile(path.join(this.root, 'events.jsonl'), ''); }
}
