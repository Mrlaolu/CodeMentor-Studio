import { app, dialog, Menu, shell } from 'electron';
import type { Settings } from '../../shared/types';
import type { AppContext } from './context';
import { HAS_WINDOW_CONTROLS_OVERLAY, windowControlsOverlay, WORKBENCH_BACKGROUND } from './menu';

export function registerWorkspaceIPC(ctx: AppContext): void {
  ctx.handle('app:bootstrap', () => ({ settings: ctx.store.value, version: app.getVersion() }));

  ctx.handle('app:menu', (label: string, left: number, bottom: number) => {
    const submenu = Menu.getApplicationMenu()?.items.find(item => item.label === label)?.submenu;
    const { width, height } = ctx.window.getContentBounds();
    const zoom = ctx.window.webContents.getZoomFactor();
    const x = Math.round(left * zoom);
    const y = Math.round(bottom * zoom);
    if (!submenu || !Number.isFinite(left) || !Number.isFinite(bottom) || x < 0 || x >= width || y < 0 || y >= height) {
      throw new Error('无法打开此菜单。');
    }
    return new Promise<void>(resolve => submenu.popup({ window: ctx.window, x, y, callback: resolve }));
  });

  ctx.handle('app:quit', async () => {
    if (ctx.dirty) throw new Error('文件尚未保存。');
    ctx.closing = true;
    await ctx.runner.stop();
    ctx.window.close();
  });

  ctx.listen('editor:dirty', (value: unknown) => {
    ctx.dirty = value === true;
  });

  ctx.handle('workspace:open', async (recent?: string) => {
    ctx.assertIdle();
    if (ctx.dirty) throw new Error('请先保存或关闭未保存的文件。');
    if (recent !== undefined) {
      if (!ctx.store.value.recentWorkspaces.includes(recent)) {
        throw new Error('此目录不在已授权的最近工程中。');
      }
      return ctx.activateWorkspace(recent);
    }
    const selected = await dialog.showOpenDialog(ctx.window, {
      title: '打开 C/C++ 工程文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    return selected.canceled ? null : ctx.activateWorkspace(selected.filePaths[0]);
  });

  ctx.handle('workspace:tree', () => ctx.currentWorkspace().tree());
  ctx.handle('file:read', (filePath: string) => ctx.currentWorkspace().read(filePath));
  ctx.handle('file:save', async (filePath: string, content: string, hash: string) => {
    const value = await ctx.currentWorkspace().save(filePath, content, hash);
    await ctx.store.event('file.save', '保存代码版本', filePath);
    return value;
  });
  ctx.handle('file:create', (filePath: string, directory: boolean) => {
    ctx.assertIdle();
    return ctx.currentWorkspace().create(filePath, directory === true);
  });
  ctx.handle('file:rename', (filePath: string, target: string) => {
    ctx.assertIdle();
    return ctx.currentWorkspace().rename(filePath, target);
  });
  ctx.handle('file:copy', (filePath: string, directory: string) => {
    ctx.assertIdle();
    return ctx.currentWorkspace().copy(filePath, directory);
  });

  ctx.handle('file:trash', async (paths: string[]) => {
    ctx.assertIdle();
    if (!Array.isArray(paths) || !paths.length || paths.length > 3000) {
      throw new Error('无效的文件选择。');
    }
    const project = ctx.currentWorkspace();
    for (const item of paths) await project.resolve(item);

    const decision = await dialog.showMessageBox(ctx.window, {
      type: 'question',
      title: '移到回收站',
      message: paths.length === 1 ? `将“${paths[0]}”移到回收站？` : `将所选的 ${paths.length} 项移到回收站？`,
      detail: paths.length === 1 ? '' : paths.slice(0, 10).join('\n') + (paths.length > 10 ? '\n…' : ''),
      buttons: ['取消', '移到回收站'],
      defaultId: 0,
      cancelId: 0,
    });
    const removed: string[] = [];
    if (decision.response !== 1) return { removed };

    for (const item of paths) {
      try {
        ctx.assertIdle();
        if (project !== ctx.workspace) throw new Error('工程已切换。');
        await shell.trashItem(await project.resolve(item));
        removed.push(item);
      } catch (error) {
        return { removed, error: `已移除 ${removed.length} 项，无法移除“${item}”：${(error as Error).message}` };
      }
    }
    return { removed };
  });

  ctx.handle('file:history', (filePath: string) => ctx.currentWorkspace().history(filePath));

  ctx.handle('settings', async (patch?: Partial<Settings>) => {
    if (!patch) return ctx.store.value;
    const previous = ctx.store.value;
    const next = await ctx.store.update(patch);

    if ((previous.classroomSync !== false) !== (next.classroomSync !== false)) {
      // Begin a fresh reporting window on resume so paused activity cannot upload later.
      if (next.classroomSync !== false && ctx.oj.account()) ctx.learning.reset();
      ctx.learningSync?.setEnabled(!ctx.study.condition && next.classroomSync !== false);
    }

    ctx.window.webContents.setZoomFactor(next.uiZoom / 100);
    if (previous.theme !== next.theme) {
      ctx.window.setBackgroundColor(WORKBENCH_BACKGROUND[next.theme]);
    }
    if (HAS_WINDOW_CONTROLS_OVERLAY && (previous.theme !== next.theme || previous.uiZoom !== next.uiZoom)) {
      ctx.window.setTitleBarOverlay(windowControlsOverlay(next));
    }

    const clangdKeys: (keyof Settings)[] = [
      'clangdPath',
      'completionEnabled',
      'standard',
      'cStandard',
      'compilerCpp',
      'compilerC',
    ];
    if (clangdKeys.some(key => previous[key] !== next[key])) {
      ctx.completion.stop();
    }
    return next;
  });

  ctx.handle('completion:request', input => ctx.completion.complete(ctx.currentWorkspace(), ctx.store.value, input));
  ctx.handle('completion:status', () => ctx.completion.getStatus(ctx.store.value));
  ctx.handle('completion:diagnostics', input => ctx.completion.diagnose(ctx.currentWorkspace(), ctx.store.value, input));
  ctx.handle('completion:browse', async () => {
    const selected = await dialog.showOpenDialog(ctx.window, {
      title: '选择 clangd.exe',
      properties: ['openFile'],
      filters: [{ name: 'clangd', extensions: ['exe'] }],
    });
    if (selected.canceled) return null;
    await ctx.store.update({ clangdPath: selected.filePaths[0] });
    ctx.completion.stop();
    return selected.filePaths[0];
  });
}
