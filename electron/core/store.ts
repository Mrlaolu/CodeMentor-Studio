import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { LearningEvent, Settings } from '../../shared/types';
import type { LearningRecord } from '../../shared/learning';
import { validLearningRecord } from '../../shared/learning-upload';
import { compilerMinHeight, panelMax, panelMin } from '../../shared/panels';
import { writeFileAtomic } from './atomic-fs';
import { assertBoolean, assertBoundedString, assertIntRange, assertOneOf } from './validators';

export const defaults: Settings = {
  adaptiveTutor: true,
  classroomSync: true,
  semanticGuardrail: false,
  compilerCpp: '',
  compilerC: '',
  gdbPath: '',
  autoSave: true,
  fontSize: 14,
  uiZoom: 100,
  uiFontSize: 13,
  completionEnabled: true,
  clangdPath: '',
  theme: 'light',
  timeoutMs: 10000,
  standard: 'c++17',
  recentWorkspaces: [],
};

const MAX_EVENT_LOG_BYTES = 2 * 1024 * 1024;
const RETAINED_EVENT_ROWS = 1000;
const PATH_KEYS = ['compilerCpp', 'compilerC', 'clangdPath', 'gdbPath'] as const;
const PANEL_WIDTH_KEYS = ['explorerWidth', 'studyWidth'] as const;

function parseEvent(line: string): LearningEvent | undefined {
  let row: Record<string, unknown>;
  try {
    row = JSON.parse(line);
  } catch {
    return;
  }
  if (
    !row ||
    typeof row.time !== 'string' ||
    typeof row.type !== 'string' ||
    typeof row.detail !== 'string' ||
    (row.file !== undefined && typeof row.file !== 'string')
  ) {
    return;
  }
  if (
    row.learning !== undefined &&
    (!validLearningRecord(row.learning) || !['sample', 'outcome'].includes(row.learning.kind))
  ) {
    return;
  }
  return row as unknown as LearningEvent;
}

export class Store {
  value: Settings = { ...defaults, recentWorkspaces: [] };
  trusted = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private eventQueue: Promise<void> = Promise.resolve();

  constructor(
    readonly root: string,
    private readonly eventsChanged?: () => void,
  ) {}

  async load(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });
    const settingsPath = path.join(this.root, 'settings.json');
    try {
      const parsed = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
      this.value = { ...defaults, ...this.validate(parsed.settings ?? {}) };
      this.value.recentWorkspaces = Array.isArray(parsed.settings?.recentWorkspaces)
        ? parsed.settings.recentWorkspaces.filter((p: unknown): p is string => typeof p === 'string').slice(0, 10)
        : [];
      this.trusted = new Set(
        Array.isArray(parsed.trusted) ? parsed.trusted.filter((p: unknown): p is string => typeof p === 'string') : [],
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        const backupPath = path.join(this.root, `settings-recovery-${Date.now()}.json`);
        await fs.copyFile(settingsPath, backupPath).catch(() => {});
      }
    }
  }

  validate(input: Partial<Settings>): Partial<Settings> {
    const output: Partial<Settings> = {};

    for (const key of PATH_KEYS) {
      if (input[key] !== undefined) {
        output[key] = assertBoundedString(input[key], 1000, '编译器路径无效。');
      }
    }
    if (input.autoSave !== undefined) output.autoSave = Boolean(input.autoSave);
    if (input.cStandard !== undefined) {
      output.cStandard = assertOneOf(input.cStandard, ['c11', 'c17'] as const, '不支持的 C 标准。');
    }
    if (input.classroomSync !== undefined) {
      output.classroomSync = assertBoolean(input.classroomSync, '课堂同步开关无效。');
    }
    if (input.adaptiveTutor !== undefined) {
      output.adaptiveTutor = assertBoolean(input.adaptiveTutor, '行为辅导开关无效。');
    }
    if (input.semanticGuardrail !== undefined) {
      output.semanticGuardrail = assertBoolean(input.semanticGuardrail, '二级语义门控开关无效。');
    }
    if (input.completionEnabled !== undefined) {
      output.completionEnabled = assertBoolean(input.completionEnabled, '补全开关必须为布尔值。');
    }
    if (input.fontSize !== undefined) {
      output.fontSize = assertIntRange(input.fontSize, 11, 32, '编辑器字号范围为 11—32。');
    }
    if (input.uiZoom !== undefined) {
      output.uiZoom = assertIntRange(input.uiZoom, 75, 150, '界面缩放范围为 75%—150%。');
    }
    if (input.uiFontSize !== undefined) {
      output.uiFontSize = assertIntRange(input.uiFontSize, 11, 18, '界面字号范围为 11—18。');
    }
    for (const panel of PANEL_WIDTH_KEYS) {
      const width = input[panel];
      if (width === undefined) continue;
      if (typeof width !== 'number' || !Number.isInteger(width) || (width !== 0 && (width < panelMin[panel] || width > panelMax))) {
        throw new Error('侧栏宽度无效。');
      }
      output[panel] = width;
    }
    if (input.compilerHeight !== undefined) {
      const height = input.compilerHeight;
      if (typeof height !== 'number' || !Number.isInteger(height) || (height !== 0 && (height < compilerMinHeight || height > panelMax))) {
        throw new Error('编译面板高度无效。');
      }
      output.compilerHeight = height;
    }
    if (input.timeoutMs !== undefined) {
      output.timeoutMs = assertIntRange(input.timeoutMs, 1000, 60000, '运行时限范围为 1—60 秒。');
    }
    if (input.standard !== undefined) {
      output.standard = assertOneOf(input.standard, ['c++17', 'c++20', 'c++23'] as const, '不支持的 C++ 标准。');
    }
    if (input.theme !== undefined) {
      output.theme = assertOneOf(input.theme, ['dark', 'light'] as const, '无效主题。');
    }

    return output;
  }

  async update(input: Partial<Settings>): Promise<Settings> {
    const changes = this.validate(input);
    return this.persist(settings => Object.assign(settings, changes));
  }

  async visit(root: string): Promise<void> {
    await this.persist(settings => {
      settings.recentWorkspaces = [root, ...settings.recentWorkspaces.filter(p => p !== root)].slice(0, 10);
    });
  }

  async trust(root: string): Promise<void> {
    await this.persist((_settings, trusted) => trusted.add(root));
  }

  private persist(change: (settings: Settings, trusted: Set<string>) => void): Promise<Settings> {
    const next = this.queue.then(async () => {
      const settings = { ...this.value };
      const trusted = new Set(this.trusted);
      change(settings, trusted);
      const content = JSON.stringify({ settings, trusted: [...trusted] }, null, 2);
      const tempPath = path.join(this.root, 'settings.tmp');
      await fs.writeFile(tempPath, content);
      await fs.rename(tempPath, path.join(this.root, 'settings.json'));
      this.value = settings;
      this.trusted = trusted;
      return settings;
    });
    this.queue = next.then(() => {}, () => {});
    return next;
  }

  private enqueueEvent(write: () => Promise<void>): Promise<void> {
    const next = this.eventQueue.then(write).then(() => this.eventsChanged?.());
    this.eventQueue = next.catch(() => {});
    return next;
  }

  event(type: string, detail: string, file?: string, learning?: LearningRecord): Promise<void> {
    const row: LearningEvent = {
      time: new Date().toISOString(),
      type,
      detail,
      ...(file ? { file } : {}),
      learning,
    };
    return this.enqueueEvent(() => this.appendEvent(row));
  }

  private async appendEvent(row: LearningEvent): Promise<void> {
    const target = path.join(this.root, 'events.jsonl');
    const line = JSON.stringify(row) + '\n';
    const handle = await fs.open(target, 'a+');
    try {
      const { size } = await handle.stat();
      if (size <= MAX_EVENT_LOG_BYTES) {
        // Recover cleanly if a previous crash left an incomplete trailing line without LF.
        const tail = Buffer.alloc(1);
        if (size > 0) await handle.read(tail, 0, 1, size - 1);
        await handle.appendFile(size > 0 && tail[0] !== 10 ? '\n' + line : line);
        return;
      }
    } finally {
      await handle.close();
    }
    const rows = (await fs.readFile(target, 'utf8')).trimEnd().split('\n').slice(-RETAINED_EVENT_ROWS);
    await writeFileAtomic(target, rows.join('\n') + '\n' + line);
  }

  async events(limit = 200): Promise<LearningEvent[]> {
    await this.eventQueue;
    const raw = await fs.readFile(path.join(this.root, 'events.jsonl'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const lines = raw.split('\n');
    const result: LearningEvent[] = [];
    for (let i = lines.length - 1; i >= 0 && result.length < limit; i--) {
      const row = lines[i] && parseEvent(lines[i]);
      if (row) result.push(row);
    }
    return result;
  }

  clearEvents(): Promise<void> {
    return this.enqueueEvent(() => fs.writeFile(path.join(this.root, 'events.jsonl'), ''));
  }
}
