import { dialog } from 'electron';
import { promises as fs } from 'node:fs';
import { isCodeFile } from '../../shared/files';
import { activityKey } from '../core/learning';
import type { AppContext } from './context';

export function registerLearningIPC(ctx: AppContext): void {
  ctx.handle('learning:level', level => ctx.observations.profiles.setLevel(level));

  ctx.handle('learning:profile', async (action, id) => {
    const revision = ctx.accountRevision;
    if (action === 'clear') {
      const choice = await dialog.showMessageBox(ctx.window, {
        message: '重置当前身份的学习画像？',
        detail: '保留对话、活动日志和同步队列。',
        buttons: ['取消', '重置画像'],
        cancelId: 0,
      });
      if (choice.response === 1 && revision === ctx.accountRevision) {
        ctx.observations.reset();
        ctx.observations.profiles.clear();
        return { ...ctx.observations.profiles.data, cleared: true };
      }
    } else if (action === 'dismiss' || action === 'restore') {
      ctx.observations.profiles.dismiss(id, action === 'dismiss');
    }
    return ctx.observations.profiles.data;
  });

  ctx.listen('learning:task', (file: unknown) => {
    if (typeof file === 'string' && file) ctx.observations.switchTask(activityKey(file));
  });

  ctx.listen('learning:patch', (queryId: unknown, undo: unknown) => {
    if (typeof queryId === 'string' && typeof undo === 'boolean') ctx.observations.patch(queryId, undo);
  });

  ctx.listen('learning:edit', (root: unknown, file: unknown, inserted: unknown, deleted: unknown) => {
    if (
      ctx.workspace?.root !== root ||
      typeof file !== 'string' ||
      !isCodeFile(file) ||
      typeof inserted !== 'number' ||
      typeof deleted !== 'number' ||
      !Number.isSafeInteger(inserted) ||
      !Number.isSafeInteger(deleted) ||
      inserted < 0 ||
      deleted < 0 ||
      !(inserted || deleted)
    ) {
      return;
    }
    ctx.observations.action(activityKey(file), 'edit');
    ctx.learning.edit(file, inserted, deleted);
  });

  ctx.handle('study:manage', async (action?: string) => {
    if (action === 'export') {
      const result = await dialog.showSaveDialog(ctx.window, {
        title: '导出本地研究日志',
        defaultPath: 'study-events.jsonl',
      });
      if (!result.canceled && result.filePath) await ctx.study.exportTo(result.filePath);
    } else if (action === 'clear') {
      const result = await dialog.showMessageBox(ctx.window, {
        message: '清除本机全部研究日志？此操作无法撤销。',
        buttons: ['取消', '清除'],
        cancelId: 0,
      });
      if (result.response === 1) {
        ctx.observations.reset();
        ctx.study.clear();
      }
    }
    return ctx.study.condition ?? '';
  });

  ctx.handle('events:list', () => ctx.store.events(200));
  ctx.handle('events:sync-status', () =>
    ctx.learningSync?.status(ctx.oj.account()) ?? {
      available: false,
      signedIn: Boolean(ctx.oj.account()),
      pending: 0,
      retrying: false,
    },
  );

  ctx.handle('events:clear', async () => {
    const choice = await dialog.showMessageBox(ctx.window, {
      type: 'warning',
      title: '清除学习记录',
      message: '要清除本机学习记录和当前观察统计吗？',
      detail: '此操作无法撤销。已排队的同步数据、服务器记录与 AI 对话不会删除。',
      buttons: ['取消', '清除本机记录'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice.response !== 1) return false;
    ctx.learning.reset();
    ctx.observations.reset();
    await ctx.store.clearEvents();
    return true;
  });

  ctx.handle('events:export', async () => {
    const selected = await dialog.showSaveDialog(ctx.window, {
      title: '导出本地学习记录',
      defaultPath: 'codementor-events.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (selected.canceled || !selected.filePath) return false;
    await fs.writeFile(selected.filePath, JSON.stringify(await ctx.store.events(Infinity), null, 2));
    return true;
  });
}
