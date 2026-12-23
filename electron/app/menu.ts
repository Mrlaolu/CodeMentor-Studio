import { app, dialog, Menu } from 'electron';
import type { Settings } from '../../shared/types';
import type { AppContext } from './context';

export const WORKBENCH_BACKGROUND: Record<Settings['theme'], string> = {
  light: '#ffffff',
  dark: '#191c23',
};

export const HAS_WINDOW_CONTROLS_OVERLAY = process.platform === 'win32' || process.platform === 'linux';

export function windowControlsOverlay(settings: Settings) {
  return {
    color: settings.theme === 'dark' ? '#1c2028' : '#f1f3f6',
    symbolColor: settings.theme === 'dark' ? '#e1e5ed' : '#20242b',
    height: Math.round((44 * settings.uiZoom) / 100),
  };
}

export function setupApplicationMenu(ctx: AppContext): void {
  const cmd = (name: string) => () => ctx.command(name);

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: '文件',
        submenu: [
          { label: '打开工程…', accelerator: 'CmdOrCtrl+O', click: cmd('open') },
          { label: '新建文件…', accelerator: 'CmdOrCtrl+N', click: cmd('new') },
          { type: 'separator' },
          { label: '保存', accelerator: 'CmdOrCtrl+S', click: cmd('save') },
          { label: '全部保存', accelerator: 'CmdOrCtrl+Shift+S', click: cmd('save-all') },
          { label: '另存为工程文件…', click: cmd('save-as') },
          { type: 'separator' },
          { label: '退出', role: 'quit' },
        ],
      },
      {
        label: '编辑',
        submenu: [
          { role: 'undo', label: '撤销' },
          { role: 'redo', label: '重做' },
          { type: 'separator' },
          { role: 'cut', label: '剪切' },
          { role: 'copy', label: '复制' },
          { role: 'paste', label: '粘贴' },
          { role: 'selectAll', label: '全选' },
          { type: 'separator' },
          { label: '查找', accelerator: 'CmdOrCtrl+F', click: cmd('find') },
          { label: '替换', accelerator: 'CmdOrCtrl+H', click: cmd('replace') },
        ],
      },
      {
        label: '视图',
        submenu: [
          { label: '放大界面', accelerator: 'CmdOrCtrl+=', click: cmd('zoom-in') },
          { label: '缩小界面', accelerator: 'CmdOrCtrl+-', click: cmd('zoom-out') },
          { label: '重置界面缩放', accelerator: 'CmdOrCtrl+0', click: cmd('zoom-reset') },
          { type: 'separator' },
          { label: '增大编辑器字号', accelerator: 'CmdOrCtrl+Alt+=', click: cmd('font-in') },
          { label: '减小编辑器字号', accelerator: 'CmdOrCtrl+Alt+-', click: cmd('font-out') },
          { type: 'separator' },
          { label: '设置', accelerator: 'CmdOrCtrl+,', click: cmd('settings') },
          { label: '全屏', role: 'togglefullscreen' },
        ],
      },
      {
        label: '运行',
        submenu: [
          { label: '调试运行', accelerator: 'F5', registerAccelerator: false, click: cmd('debug') },
          { label: '定位崩溃', accelerator: 'Shift+F5', registerAccelerator: false, click: cmd('locate-crash') },
          { label: '普通运行', accelerator: 'Ctrl+F5', registerAccelerator: false, click: cmd('run') },
          { label: '编译', accelerator: 'F7', registerAccelerator: false, click: cmd('build') },
          { label: '停止运行', accelerator: 'Ctrl+Shift+F5', registerAccelerator: false, click: cmd('stop') },
          { type: 'separator' },
          { label: '查看运行结果', click: cmd('run-details') },
        ],
      },
      {
        label: '学习',
        submenu: [
          { label: '教学 AI', click: cmd('tutor') },
          { label: '样例测试', click: cmd('sample-input') },
          { label: '本地学习记录', click: cmd('events') },
          {
            label: '关于 CodeMentor Studio',
            click: () =>
              dialog.showMessageBox(ctx.window, {
                title: 'CodeMentor Studio',
                message: `CodeMentor Studio ${app.getVersion()}`,
                detail: 'C/C++ 桌面 IDE\n本地工程、Monaco 编辑、编译运行与 Pi 教学 AI。',
              }),
          },
        ],
      },
    ]),
  );
}
