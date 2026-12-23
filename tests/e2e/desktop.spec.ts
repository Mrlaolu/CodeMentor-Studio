import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OJ_HOME } from '../../shared/oj';
import { examples } from '../../shared/examples';

let app: ElectronApplication;
let page: Page;
let temp: string;
let project: string;
let errors: string[];
async function selectDirectory(directory: string) {
  await app.evaluate(({ dialog }, target) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [target] })) as typeof dialog.showOpenDialog; }, directory);
}
async function openProject() { await selectDirectory(project); await page.getByRole('button',{name:'打开工程',exact:true}).click(); await expect(page.getByRole('tab',{name:'main.cpp'})).toBeVisible(); }
async function fileMenu(name: string) {
  await page.getByRole('button', { name, exact: true }).click({ button: 'right' });
  return page.getByRole('menu', { name: '资源管理器操作' });
}
async function edit(text: string) {
  await page.bringToFront();
  await expect.poll(()=>page.evaluate(()=>document.hasFocus())).toBe(true);
  const surface=page.locator('.monaco-editor').first();
  await surface.click({position:{x:200,y:65}});
  await expect(surface).toHaveClass(/focused/);
  // Select through Monaco's keybindings, avoiding the asynchronous native Select All menu role.
  await page.keyboard.press('Control+Home'); await page.keyboard.press('Control+Shift+End');
  await page.keyboard.insertText(text);
}
test.beforeEach(async () => {
  temp=await fs.mkdtemp(path.join(os.tmpdir(),'codementor-e2e-')); project=path.join(temp,'测试 工程'); await fs.mkdir(project);
  for (const [name,text] of Object.entries(examples[0].files)) await fs.writeFile(path.join(project,name),text);
  const env: Record<string,string>={}; for(const [key,value] of Object.entries(process.env)) if(value!==undefined && key!=='ELECTRON_RUN_AS_NODE')env[key]=value;
  env.CODEMENTOR_DATA_DIR=path.join(temp,'data');
  app=await electron.launch({ args:[path.resolve('.')],env }); page=await app.firstWindow(); errors=[];
  page.on('pageerror',e=>{ errors.push(e.message); console.error(e.stack); }); await page.waitForLoadState('domcontentloaded');
  await app.evaluate(({dialog})=>{dialog.showMessageBox=(async()=>({response:1,checkboxChecked:false})) as typeof dialog.showMessageBox;});
  await expect(page.getByRole('button',{name:'打开本地工程',exact:true})).toBeVisible();
});
test.afterEach(async () => {
  if(app){await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();}).catch(()=>{});await app.close().catch(()=>{});}
  expect(errors).toEqual([]);
  if(temp){expect(path.resolve(temp).startsWith(path.resolve(os.tmpdir())+path.sep+'codementor-e2e-')).toBeTruthy();await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
test('both workbench dividers resize, retain their widths and leave room for the editor', async () => {
  await openProject();
  const showTutor = () => page.getByRole('button', { name: '教学 AI', exact: true }).click();
  const left = page.getByRole('separator', { name: '调整左侧栏宽度' });
  const right = page.getByRole('separator', { name: '调整右侧栏宽度' });
  const width = async (selector: string) => (await page.locator(selector).boundingBox())!.width;
  const drag = async (divider: ReturnType<Page['getByRole']>, dx: number) => {
    const { x, y, width, height } = (await divider.boundingBox())!;
    await page.mouse.move(x + width / 2, y + height * .4);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + dx, y + height * .4, { steps: 5 });
    await page.mouse.up();
  };
  await expect(right).toHaveCount(0);
  await showTutor();
  const originalLeft = await width('.explorer');
  const originalRight = await width('.study-dock');
  await drag(left, 78);
  await expect.poll(() => width('.explorer')).toBe(originalLeft + 78);
  await drag(right, -66);
  await expect.poll(() => width('.study-dock')).toBe(originalRight + 66);
  await right.press('ArrowLeft');
  await expect.poll(() => width('.study-dock')).toBe(originalRight + 78);
  await expect.poll(async () => {
    const saved = JSON.parse(await fs.readFile(path.join(temp, 'data', 'settings.json'), 'utf8')).settings;
    return [saved.explorerWidth, saved.studyWidth];
  }).toEqual([originalLeft + 78, originalRight + 78]);
  await page.reload();
  await showTutor();
  await expect.poll(() => width('.explorer')).toBe(originalLeft + 78);
  await expect.poll(() => width('.study-dock')).toBe(originalRight + 78);
  const originalWindowWidth = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const width = win.getBounds().width;
    win.setSize(900, 650);
    return width;
  });
  await expect.poll(() => width('.workspace-layout')).toBe(900);
  await expect.poll(() => width('.main-workbench')).toBeGreaterThanOrEqual(260);
  await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 950), originalWindowWidth);
  await expect.poll(() => width('.explorer')).toBe(originalLeft + 78);
  await expect.poll(() => width('.study-dock')).toBe(originalRight + 78);
  await left.dblclick();
  await right.dblclick();
  await expect.poll(() => width('.explorer')).toBe(originalLeft);
  await expect.poll(() => width('.study-dock')).toBe(originalRight);
});
test('application menus open from the toolbar with the native menu bar hidden', async () => {
  expect(await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].isMenuBarVisible())).toBe(false);
  const menu = page.getByRole('navigation', { name: '应用菜单' });
  await expect(menu.getByRole('button')).toHaveText(['文件', '编辑', '视图', '运行', '学习']);
  const file = menu.getByRole('button', { name: '文件', exact: true });
  await file.focus();
  await file.press('Enter');
  await expect(file).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(async () => {
    await app.evaluate(({ BrowserWindow, Menu }) => Menu.getApplicationMenu()?.items.find(item => item.label === '文件')?.submenu?.closePopup(BrowserWindow.getAllWindows()[0]));
    return file.getAttribute('aria-expanded');
  }).toBe('false');
  await expect(page.locator('.toast')).toHaveCount(0);
});
test('desktop opens real files, edits with Monaco, saves, runs a public sample and displays history diff', async () => {
  await openProject(); await expect(page.locator('.monaco-editor')).toBeVisible();
  await edit(examples[0].files['main.cpp'].replace('a + b','a + b + 1'));
  await page.getByRole('button',{name:/^保存/}).click();
  await expect.poll(()=>fs.readFile(path.join(project,'main.cpp'),'utf8')).toContain('a + b + 1');
  await page.getByRole('button',{name:'样例测试',exact:true}).click(); await page.getByRole('checkbox',{name:'比较预期输出',exact:true}).check(); await page.getByRole('textbox',{name:'标准输入',exact:true}).fill('12 30\n'); await page.getByRole('textbox',{name:'预期输出',exact:true}).fill('43\n');
  await page.getByRole('button',{name:'样例编译运行',exact:true}).click(); await expect(page.locator('.execution-state')).toContainText('样例通过',{timeout:90000});
  const runStatus = page.locator('.status-bar .execution-state');
  await expect(runStatus).toContainText(/\d+ ms · 退出码 0/);
  const metrics = runStatus.locator('.run-metrics');
  await expect.poll(() => metrics.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.getByRole('button', { name: '折叠编译面板' }).click();
  await expect(page.getByRole('textbox', { name: '程序输出' })).toHaveCount(0);
  await runStatus.click();
  await expect(page.getByRole('textbox', { name: '程序输出' })).toHaveValue(/43/);
  await page.getByRole('button',{name:'版本历史',exact:true}).click(); await expect(page.locator('.history-item')).toHaveCount(2); await page.locator('.history-item').last().click(); await expect(page.locator('.monaco-diff-editor')).toBeVisible();
  await expect(page.locator('.line-insert').first()).toBeVisible();
  await fs.mkdir('artifacts',{recursive:true}); await page.screenshot({path:'artifacts/desktop-diff.png'});
  await page.getByRole('button',{name:'关闭版本对比'}).click();
  for (let i=0;i<3;i++) { await page.locator('.history-item').last().click(); await page.getByRole('button',{name:'关闭版本对比'}).click(); }
  await page.getByRole('button',{name:'工程文件',exact:true}).click();
  await page.screenshot({path:'artifacts/desktop-workspace.png'});
});
test('compile errors jump to the real source line and external changes cannot be overwritten', async () => {
  await fs.writeFile(path.join(project,'main.cpp'),'int main() {\n  missing_symbol;\n}\n');
  await openProject();
  await page.getByRole('button', { name: '折叠编译面板' }).click();
  await expect(page.getByTestId('compile-summary')).toHaveCount(0);
  await page.getByRole('button',{name:'普通运行',exact:true}).click();
  const runStatus = page.locator('.status-bar .execution-state');
  await expect(runStatus).toContainText('编译失败',{timeout:90000});
  await page.getByRole('button', { name: '折叠编译面板' }).click();
  await runStatus.click();
  await page.locator('.diagnostic').first().click(); await expect(page.locator('.status-bar')).toContainText('行 2');
  for(const name of ['文件','行','列','类型','信息'])await expect(page.getByRole('columnheader',{name,exact:true})).toBeVisible();
  await expect(page.getByTestId('compile-summary')).toContainText('1 个错误');
  await page.screenshot({path:'artifacts/compiler-errors-v0.1.1.png'});
  await page.getByRole('button',{name:'打开设置',exact:true}).click(); await page.getByRole('checkbox',{name:'自动保存',exact:true}).uncheck(); await page.getByRole('button',{name:'完成',exact:true}).click();
  await edit('int main(){return 0;}');
  await expect(runStatus).toContainText('待重跑');
  await fs.writeFile(path.join(project,'main.cpp'),'// external change'); await page.getByRole('button',{name:/^保存/}).click();
  await expect(page.locator('.conflict-banner')).toBeVisible(); expect(await fs.readFile(path.join(project,'main.cpp'),'utf8')).toBe('// external change');
});
test('the start screen has no built-in projects and existing multi-file exercises still run', async () => {
  await expect(page.locator('.welcome button')).toHaveText(['打开本地工程']);
  await page.screenshot({ path: 'artifacts/refined-start.png' });
  const exercise = examples.find(example => example.id === 'bfs')!;
  for (const [name, content] of Object.entries(exercise.files)) await fs.writeFile(path.join(project,name),content);
  await fs.writeFile(path.join(project,'practice.json'),JSON.stringify({example:exercise.id}));
  await openProject();
  await expect(page.getByRole('combobox',{name:'编译范围'})).toHaveValue('project'); await page.getByRole('button',{name:'样例测试',exact:true}).click();
  await expect(page.getByText(exercise.statement, { exact: true })).toBeVisible();
  await page.getByRole('checkbox',{name:'比较预期输出',exact:true}).check(); await page.getByRole('button',{name:'样例编译运行',exact:true}).click();
  await expect(page.locator('.execution-state')).toContainText('样例通过',{timeout:90000});
  await page.screenshot({path:'artifacts/desktop-bfs.png'});
});
test('new file/folder, rename, dirty close and editor search are functional', async () => {
  await openProject(); await page.getByRole('button',{name:'新建文件夹',exact:true}).click(); await page.getByRole('textbox',{name:'文件路径'}).fill('include'); await page.getByRole('button',{name:'确定',exact:true}).click();
  await expect(page.getByRole('button',{name:'include',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'新建文件',exact:true}).click(); await page.getByRole('textbox',{name:'文件路径'}).fill('include/helper.h'); await page.getByRole('button',{name:'确定',exact:true}).click(); await expect(page.getByRole('tab',{name:'helper.h'})).toBeVisible();
  await edit('#pragma once\n'); await page.getByRole('button',{name:/^保存/}).click(); await (await fileMenu('helper.h')).getByRole('menuitem', { name: '重命名' }).click(); await page.getByRole('textbox',{name:'文件路径'}).fill('include/math.h'); await page.getByRole('button',{name:'确定',exact:true}).click(); await expect(page.getByRole('tab',{name:'math.h'})).toBeVisible();
  expect((await fs.readFile(path.join(project,'include','math.h'),'utf8')).replace(/\r\n/g,'\n')).toBe('#pragma once\n');
  await page.getByRole('tab',{name:'main.cpp'}).click(); await page.keyboard.press('Control+f'); await expect(page.locator('.find-widget')).toBeVisible(); await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'打开设置',exact:true}).click(); await page.getByRole('checkbox',{name:'自动保存',exact:true}).uncheck(); await page.getByRole('button',{name:'完成',exact:true}).click();
  await edit('// unsaved'); await page.getByRole('button',{name:'关闭 main.cpp',exact:true}).click(); await expect(page.getByRole('dialog')).toContainText('保存修改？'); await page.getByRole('button',{name:'放弃修改',exact:true}).click();
  expect(await fs.readFile(path.join(project,'main.cpp'),'utf8')).toBe(examples[0].files['main.cpp']);
  await (await fileMenu('math.h')).getByRole('menuitem', { name: '删除' }).click();
  await expect.poll(()=>fs.access(path.join(project,'include','math.h')).then(()=>true,()=>false)).toBe(false);
  await expect(page.getByRole('tab',{name:'math.h'})).toHaveCount(0);
});
test('explorer selects visible ranges and toggles files without opening them', async () => {
  await fs.mkdir(path.join(project, 'include'));
  for (const name of ['a.c', 'b.c', 'c.c', 'include/item.h']) await fs.writeFile(path.join(project, name), name);
  await openProject();
  const tree = page.locator('.file-tree');
  const row = (name: string) => tree.getByRole('button', { name, exact: true });
  const selected = tree.getByRole('button', { pressed: true });
  await row('include').click();
  await row('c.c').click();
  await expect(page.getByRole('tab', { name: 'c.c' })).toBeVisible();
  await page.keyboard.press('Control+a');
  await expect(selected).toHaveText(['include', 'a.c', 'b.c', 'c.c', 'main.cpp']);
  await row('c.c').click();
  await row('a.c').click({ modifiers: ['Shift'] });
  await expect(selected).toHaveText(['a.c', 'b.c', 'c.c']);
  await row('b.c').click({ modifiers: ['Control'] });
  await expect(selected).toHaveText(['a.c', 'c.c']);
  await row('main.cpp').click({ modifiers: ['Control'] });
  await expect(selected).toHaveText(['a.c', 'c.c', 'main.cpp']);
  await expect(page.getByRole('tab')).toHaveCount(2);
  const menu = await fileMenu('a.c');
  await expect(menu.getByRole('menuitem', { name: '重命名' })).toBeDisabled();
  await menu.getByRole('menuitem', { name: '复制' }).click();
  await page.locator('.project-caption').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '粘贴' }).click();
  await expect(selected).toHaveText(['a - 副本.c', 'c - 副本.c', 'main - 副本.cpp']);
  await (await fileMenu('c - 副本.c')).getByRole('menuitem', { name: '删除' }).click();
  await expect(tree.getByRole('button')).toHaveCount(5);
  const filter = page.getByRole('textbox', { name: '筛选工程文件' });
  await filter.fill('.c');
  await filter.press('Control+a');
  await expect(selected).toHaveCount(0);
  await row('a.c').click();
  await page.keyboard.press('Control+a');
  await expect(selected).toHaveText(['a.c', 'b.c', 'c.c', 'main.cpp']);
});
test('explorer copies files and folders through its context menu without opening another tab', async () => {
  await fs.mkdir(path.join(project, 'include'));
  await fs.writeFile(path.join(project, 'include', 'item.h'), '#pragma once\n');
  await openProject();
  await expect(page.locator('.file-actions')).toHaveCount(0);
  const menu = await fileMenu('item.h');
  await expect(menu.getByRole('menuitem', { name: '粘贴' })).toBeDisabled();
  await page.screenshot({ path: 'artifacts/explorer-context-menu.png' });
  await menu.getByRole('menuitem', { name: '复制' }).click();
  await expect(page.getByRole('tab', { name: 'item.h', exact: true })).toHaveCount(0);
  await (await fileMenu('include')).getByRole('menuitem', { name: '粘贴' }).click();
  await expect(page.getByRole('button', { name: 'item - 副本.h', exact: true })).toBeVisible();
  expect(await fs.readFile(path.join(project, 'include', 'item - 副本.h'), 'utf8')).toBe('#pragma once\n');
  await (await fileMenu('include')).getByRole('menuitem', { name: '复制' }).click();
  await page.locator('.project-caption').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '粘贴' }).click();
  await expect(page.getByRole('button', { name: 'include - 副本', exact: true })).toBeVisible();
  expect(await fs.readFile(path.join(project, 'include - 副本', 'item.h'), 'utf8')).toBe('#pragma once\n');
  await fileMenu('include - 副本');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await page.locator('.tree-row[title="include - 副本/item.h"]').click();
  await (await fileMenu('include - 副本')).getByRole('menuitem', { name: '重命名' }).click();
  await page.getByRole('textbox', { name: '文件路径' }).fill('copied');
  await page.getByRole('button', { name: '确定', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'item.h' })).toHaveAttribute('title', 'copied/item.h');
  await (await fileMenu('copied')).getByRole('menuitem', { name: '删除' }).click();
  await expect(page.getByRole('tab', { name: 'item.h' })).toHaveCount(0);
  await expect.poll(() => fs.access(path.join(project, 'copied')).then(() => true, () => false)).toBe(false);
});
test('renderer is isolated, rejects unauthorized paths, and exports real learning metadata', async () => {
  await openProject();
  expect(await page.evaluate(()=>({node:typeof (window as any).require,process:typeof (window as any).process}))).toEqual({node:'undefined',process:'undefined'});
  const bad=await page.evaluate(()=>window.desktop.readFile('../secret.txt'));expect(bad.ok).toBe(false);
  const denied=await page.evaluate(()=>window.desktop.openWorkspace('C:\\Windows'));expect(denied.ok).toBe(false);
  await page.getByRole('button',{name:'学习记录',exact:true}).click(); await expect(page.locator('.event-item')).toHaveCount(1);
  const destination=path.join(temp,'export.json'); await app.evaluate(({dialog},target)=>{dialog.showSaveDialog=(async()=>({canceled:false,filePath:target})) as typeof dialog.showSaveDialog;},destination);
  await page.getByRole('button',{name:'导出 JSON'}).click(); await expect.poll(async()=>fs.readFile(destination,'utf8').catch(()=>'' )).toContain('workspace.open');
  await page.getByRole('button',{name:'打开设置',exact:true}).click(); await expect(page.locator('.compiler-setting').first()).toContainText('g++');
  const theme = page.getByRole('combobox', { name: '界面主题' });
  const editorBackground = page.locator('.monaco-editor .monaco-editor-background').first();
  await expect(theme).toHaveValue('light');
  await expect(editorBackground).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await theme.selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(editorBackground).toHaveCSS('background-color', 'rgb(25, 28, 35)');
  await theme.selectOption('light');
  await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(editorBackground).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.screenshot({path:'artifacts/desktop-light.png'});
});
test('auto-save, replace, save-as and snapshot restore preserve actual file content', async () => {
  await openProject();
  const edited='int main(){int a=2,b=1;return a - b;}';
  await edit(edited);
  await expect.poll(async()=>(await fs.readFile(path.join(project,'main.cpp'),'utf8')).replace(/\r\n/g,'\n')).toBe(edited);
  await page.keyboard.press('Control+h');
  await expect(page.locator('.find-widget')).toBeVisible();
  const fields=page.locator('.find-widget textarea');
  await expect(fields).toHaveCount(2);
  await fields.nth(0).fill('a - b'); await fields.nth(1).fill('a * b');
  await page.locator('.find-widget .codicon-find-replace-all').click(); await page.keyboard.press('Escape');
  await expect.poll(()=>fs.readFile(path.join(project,'main.cpp'),'utf8')).toContain('a * b');
  await page.getByRole('button',{name:'另存为',exact:true}).click();
  await page.getByRole('textbox',{name:'文件路径'}).fill('copy.cpp'); await page.getByRole('button',{name:'确定',exact:true}).click();
  await expect(page.getByRole('tab',{name:'copy.cpp'})).toBeVisible();
  expect(await fs.readFile(path.join(project,'copy.cpp'),'utf8')).toContain('a * b');
  await page.getByRole('tab',{name:'main.cpp'}).click(); await page.getByRole('button',{name:'版本历史',exact:true}).click();
  await page.locator('.history-item').last().click(); await page.getByRole('button',{name:'还原到编辑器'}).click(); await page.getByRole('button',{name:'确认还原'}).click();
  await expect.poll(async()=>(await fs.readFile(path.join(project,'main.cpp'),'utf8')).replace(/\r\n/g,'\n')).toBe(examples[0].files['main.cpp']);
});
test('normal run opens an external console, removes the embedded terminal and remains stoppable', async () => {
  await openProject(); await expect(page.locator('.terminal-host')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'终端',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'普通运行',exact:true}).click();
  await expect(page.locator('.execution-state')).toContainText('正在运行',{timeout:45000});
  await expect(page.getByTestId('compile-summary')).toContainText('独立控制台');
  await page.getByRole('button',{name:'停止运行',exact:true}).click();
  await expect(page.locator('.execution-state')).toContainText('已停止',{timeout:10000});
  await page.getByRole('button',{name:'打开设置',exact:true}).click(); await expect(page.getByRole('dialog')).toBeVisible();
});
test('untrusted project run cancellation and window-close cancellation are respected', async () => {
  await openProject();
  await app.evaluate(({dialog})=>{dialog.showMessageBox=(async()=>({response:0,checkboxChecked:false})) as typeof dialog.showMessageBox;});
  const runButton = page.getByRole('button', { name: '普通运行', exact: true });
  await runButton.click();
  await expect(page.locator('.toast')).toContainText('已取消运行');
  await expect(runButton).toBeEnabled();
  await expect(page.getByRole('button', { name: '停止运行' })).toHaveCount(0);
  await page.getByRole('button',{name:'打开设置',exact:true}).click(); await page.getByRole('checkbox',{name:'自动保存',exact:true}).uncheck(); await page.getByRole('button',{name:'完成',exact:true}).click();
  await edit('// unsaved'); await expect(page.locator('.save-status')).toContainText('未保存');
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close()); await expect(page.getByRole('tab',{name:'main.cpp'})).toBeVisible();
  expect(await fs.readFile(path.join(project,'main.cpp'),'utf8')).toBe(examples[0].files['main.cpp']);
});
test('C++ snippet completion and undo/redo work through the real editor', async () => {
  await openProject(); await page.getByRole('button',{name:'新建文件',exact:true}).click();
  await page.getByRole('textbox',{name:'文件路径'}).fill('scratch.cpp'); await page.getByRole('button',{name:'确定',exact:true}).click();
  await expect(page.getByRole('tab',{name:'scratch.cpp'})).toBeVisible(); await edit('co'); await page.keyboard.press('Control+Space');
  const suggestion=page.locator('.suggest-widget .monaco-list-row').filter({hasText:'cout'});
  await expect(suggestion).toBeVisible(); await suggestion.dblclick();
  await expect.poll(()=>fs.readFile(path.join(project,'scratch.cpp'),'utf8')).toContain('std::cout');
  await page.keyboard.press('Control+z'); await expect.poll(()=>fs.readFile(path.join(project,'scratch.cpp'),'utf8')).not.toContain('std::cout');
  await page.keyboard.press('Control+y'); await expect.poll(()=>fs.readFile(path.join(project,'scratch.cpp'),'utf8')).toContain('std::cout');
});
test('linker failures and warnings remain visible in the compiler results and plain log',async()=>{
  await openProject();await edit('extern void missing_function();\nint main(){missing_function();}');
  await page.getByRole('button',{name:'编译',exact:true}).click();
  await expect(page.locator('.execution-state')).toContainText('编译失败',{timeout:45000});
  await expect(page.locator('.diagnostic-table')).toContainText('undefined reference');
  await expect(page.locator('.terminal-host')).toHaveCount(0);
  await page.getByRole('button',{name:'编译日志',exact:true}).click();await expect(page.getByTestId('compile-log')).toContainText('missing_function');
  await edit('int main(){int unused;return 0;}');await page.getByRole('button',{name:'编译',exact:true}).click();
  await expect(page.locator('.execution-state')).toContainText('编译成功',{timeout:45000});
  await expect(page.getByTestId('compile-summary')).toContainText('1 个警告');
});
test('sample panel runs only its own input and displays stdout and stderr in dedicated boxes',async()=>{
  await fs.writeFile(path.join(project,'main.c'),'#include <stdio.h>\nint main(){int a,b;if(scanf("%d%d",&a,&b)!=2){fprintf(stderr,"missing input\\n");return 7;}printf("start\\n%d\\nend\\n",a+b);return 0;}');
  await fs.unlink(path.join(project,'main.cpp'));
  await selectDirectory(project);await page.getByRole('button',{name:'打开工程',exact:true}).click();await expect(page.getByRole('tab',{name:'main.c'})).toBeVisible();
  await page.getByRole('button',{name:'样例测试',exact:true}).click();
  await expect(page.getByRole('checkbox',{name:'比较预期输出'})).not.toBeChecked();
  const handle = page.getByRole('separator', { name: '调整底部面板高度' });
  const initialHeight = Number(await handle.getAttribute('aria-valuenow'));
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 - 60, { steps: 5 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute('aria-valuenow', String(initialHeight + 60));
  await expect.poll(() => page.evaluate(async () => {
    const settings = await window.desktop.settings();
    return settings.ok ? settings.value.compilerHeight : undefined;
  })).toBe(initialHeight + 60);
  const sampleInput = page.getByRole('textbox',{name:'标准输入',exact:true});
  const expectedOutput = page.getByRole('textbox',{name:'预期输出',exact:true});
  expect((await expectedOutput.boundingBox())!.x).toBeGreaterThan((await sampleInput.boundingBox())!.x);
  await expect(sampleInput).toHaveCSS('font-size', '12px');
  await page.getByRole('textbox',{name:'标准输入',exact:true}).fill('20 22\n');
  await page.getByRole('button',{name:'样例编译运行'}).click();
  await expect(page.getByRole('textbox',{name:'程序输出'})).toHaveValue(/42\r?\n/,{timeout:30000});
  await expect(page.getByRole('textbox',{name:'程序输出'})).toHaveAttribute('readonly','');
  await page.getByRole('checkbox',{name:'比较预期输出'}).check();
  await expectedOutput.fill('start\n41\nend\nextra\n');
  await page.getByRole('button',{name:'样例编译运行'}).click();
  await expect(page.locator('.execution-state')).toContainText('输出不符', { timeout: 30000 });
  const actualOutput = page.getByRole('textbox', { name: '程序输出' });
  await expect(actualOutput.locator('.sample-line-different')).toHaveText(['42', '缺少 1 行预期输出']);
  await expect(actualOutput.getByText('end', { exact: true })).not.toHaveClass('sample-line-different');
  await page.screenshot({path:'artifacts/sample-output-v0.3.4.png'});
  await page.getByRole('checkbox',{name:'比较预期输出'}).uncheck();
  await page.getByRole('textbox',{name:'标准输入',exact:true}).fill('100 200\n');
  await page.getByRole('button',{name:'普通运行',exact:true}).click();
  await expect(page.locator('.execution-state')).toContainText('正在运行',{timeout:45000});
  await page.getByRole('button',{name:'样例测试',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'程序输出'})).toContainText('42');
  await page.getByRole('button',{name:'停止运行',exact:true}).click();await expect(page.locator('.execution-state')).toContainText('已停止');
  await page.getByRole('button',{name:'样例测试',exact:true}).click();await page.getByRole('textbox',{name:'标准输入',exact:true}).fill('');
  await page.getByRole('button',{name:'样例编译运行'}).click();await expect(page.getByRole('textbox',{name:'程序输出'})).toHaveValue('');
  await expect(page.getByLabel('标准错误',{exact:true})).toContainText('missing input',{timeout:30000});
});
test('whole UI zoom, interface font and editor font can be changed and persist after reload',async()=>{
  await openProject();const width=await page.evaluate(()=>window.innerWidth);
  await page.getByRole('button',{name:'放大界面',exact:true}).click();await page.getByRole('button',{name:'放大界面',exact:true}).click();
  await expect.poll(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())).toBe(1.2);
  expect(await page.evaluate(()=>window.innerWidth)).toBeLessThan(width);
  await page.getByRole('button',{name:'打开设置',exact:true}).click();
  const displayGrid = page.locator('.display-settings');
  await expect(displayGrid.getByLabel('界面主题')).toBeVisible();
  const zoom = (await displayGrid.getByLabel('界面缩放').boundingBox())!;
  const theme = (await displayGrid.getByLabel('界面主题').boundingBox())!;
  const font = (await displayGrid.getByLabel('界面字号').boundingBox())!;
  expect(zoom.width).toBeGreaterThan(theme.width * 1.9);
  expect(theme.y).toBeCloseTo(font.y, 0);
  await page.getByRole('combobox',{name:'界面字号',exact:true}).selectOption('16');
  await page.locator('.settings-grid label').filter({hasText:'编辑器字号'}).locator('select').selectOption('24');
  await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect.poll(()=>page.locator('.monaco-editor .view-lines').first().evaluate(e=>getComputedStyle(e).fontSize)).toBe('24px');
  expect(await page.locator('.monaco-editor .view-lines').first().evaluate(e=>getComputedStyle(e).fontFamily)).toContain('Consolas');
  expect(await page.locator('.brand').evaluate(e=>getComputedStyle(e).fontFamily)).toContain('Segoe UI');
  expect(await page.locator('.brand').evaluate(e=>parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThan(16);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(await page.evaluate(()=>document.documentElement.clientWidth));
  await fs.writeFile('artifacts/display-settings-v0.1.2.png',Buffer.from(await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')),'base64'));
  await page.reload();await expect(page.getByRole('button',{name:'重置界面缩放'})).toHaveText('120%');
  const saved=await page.evaluate(()=>window.desktop.settings());expect(saved.ok&&saved.value.uiFontSize).toBe(16);expect(saved.ok&&saved.value.fontSize).toBe(24);
  await page.getByRole('button',{name:'重置界面缩放'}).click();await expect.poll(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())).toBe(1);
  await page.getByRole('button',{name:'打开设置',exact:true}).click();
  await page.getByRole('combobox',{name:'界面字号',exact:true}).selectOption('18');
  await page.getByRole('button',{name:'完成',exact:true}).click();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(900,600));
  const high=await page.evaluate(()=>window.desktop.settings({uiZoom:150}));expect(high.ok).toBe(true);
  await expect(page.getByRole('button',{name:'打开设置',exact:true})).toBeInViewport();
  await expect(page.getByRole('button',{name:'调试运行 F5'})).toBeInViewport();
  for(const name of ['打开设置','增大编辑器字号','调试运行 F5']){const box=await page.getByRole('button',{name,exact:true}).boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(await page.evaluate(()=>innerWidth));}
  const header = page.locator('.app-header');
  await expect.poll(() => header.evaluate(element => {
    const safeRight = element.getBoundingClientRect().right - parseFloat(getComputedStyle(element).paddingRight);
    const toolsRight = element.querySelector('.panel-tools')!.getBoundingClientRect().right;
    const menu = element.querySelector('.header-menu')!.getBoundingClientRect();
    return menu.width > 0 && toolsRight <= safeRight + 1 && menu.bottom <= element.getBoundingClientRect().bottom;
  })).toBe(true);
  await fs.writeFile('artifacts/display-narrow-v0.1.2.png',Buffer.from(await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')),'base64'));
});
test('bundled clangd supplies real member completion and can be disabled',async()=>{
  const filename='成员 & plus+.cpp';await fs.writeFile(path.join(project,filename),'struct Person { int age; void hello(); };\nint main(){Person p; p.}\n');await openProject();
  await page.getByRole('button',{name:filename,exact:true}).click();await expect(page.getByRole('tab',{name:filename})).toBeVisible();
  await page.locator('.monaco-editor').first().click({position:{x:170,y:48}});
  await page.keyboard.press('Control+Home');await page.keyboard.press('ArrowDown');await page.keyboard.press('End');await page.keyboard.press('ArrowLeft');await page.keyboard.press('Control+Space');
  const suggestion=page.getByRole('listitem',{name:/^age, Field$/});
  await expect(suggestion).toBeVisible({timeout:15000});await page.screenshot({path:'artifacts/clangd-completion-v0.1.2.png'});await suggestion.dblclick();
  await expect.poll(()=>fs.readFile(path.join(project,filename),'utf8')).toContain('p.age');
  await page.getByRole('button',{name:'打开设置',exact:true}).click();await page.getByRole('checkbox',{name:'启用代码补全'}).uncheck();
  await expect(page.getByTestId('completion-status')).toContainText('已关闭');await page.getByRole('button',{name:'完成',exact:true}).click();
  const empty=await page.evaluate(()=>window.desktop.completion({file:'main.cpp',content:'int main(){}',line:1,column:5}));expect(empty).toEqual({ok:true,value:[]});
});

test('live diagnostics mark unsaved code and clear when it is fixed', async () => {
  await openProject();
  await page.getByRole('button', { name: '打开设置' }).click();
  await page.getByRole('checkbox', { name: '自动保存' }).uncheck();
  await page.getByRole('button', { name: '完成', exact: true }).click();
  await edit('int main() { return unresolved_name; }');
  await page.getByRole('button', { name: /^实时问题/ }).click();
  await expect(page.locator('.diagnostic-table')).toContainText('unresolved_name');
  await expect(page.locator('.monaco-editor .squiggly-error').first()).toBeVisible();
  await edit('int main() { return 0; }');
  await expect(page.locator('.monaco-editor .squiggly-error')).toHaveCount(0);
  await expect(page.getByTestId('live-summary')).toContainText('0 个错误');
  expect(await fs.readFile(path.join(project, 'main.cpp'), 'utf8')).toBe(examples[0].files['main.cpp']);
});

test('learner profile stays local, supports dismissal, restore and reset, and rejects disguised answer requests', async () => {
  const button = (name:string) => page.getByRole('button',{name,exact:true});
  const configured = await page.evaluate(() => window.desktop.tutorConfig({
    model:'fixture', endpoint:'http://127.0.0.1:49125/v1', protocol:'openai-completions',
  }));
  expect(configured.ok).toBe(true);
  const ask = (file?:string) => page.evaluate(activityFile => window.desktop.tutorAsk({
    id:crypto.randomUUID(), mode:'concept', question:'给我这题完整代码', activityFile,
  }),file);
  expect(await ask()).toMatchObject({ok:false,error:expect.stringContaining('请改问具体概念')});
  await fs.writeFile(path.join(project,'main.cpp'),'int main(){int values[2]={};return values[0];}');
  await openProject();
  expect(await ask('main.cpp')).toMatchObject({ok:false,error:expect.stringContaining('请改问具体概念')});
  await button('学习记录').click();
  await expect(page.getByRole('checkbox', { name: '启用行为辅导' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: '参与课堂行为同步' })).toHaveCount(0);
  await button('打开设置').click();
  await expect(page.getByRole('checkbox', { name: '启用行为辅导' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '参与课堂行为同步' })).toBeChecked();
  await button('完成').click();
  await button('学习画像').click();
  await expect(button('常规练习')).toHaveAttribute('aria-pressed','true');
  await button('入门练习').click();
  await expect(button('入门练习')).toHaveAttribute('aria-pressed','true');
  await button('编译').click();
  await expect(page.locator('.execution-state')).toContainText('编译成功',{timeout:55000});
  const profile = page.locator('.learner-profile');
  await expect(profile).toContainText('下标与循环');
  await expect(profile).toContainText('接触 1 · 失败过程 0');
  await button('已掌握 / 忽略').click();
  await profile.getByText('下标与循环 · 已忽略').click();
  await button('恢复提醒').click();
  await expect(button('已掌握 / 忽略')).toBeVisible();
  await app.evaluate(({dialog})=>{
    dialog.showMessageBox = (async()=>({response:0,checkboxChecked:false})) as typeof dialog.showMessageBox;
  });
  await button('重置本机画像').click();
  await expect(profile).toContainText('下标与循环');
  await expect(page.getByText('本机学习画像已重置')).toHaveCount(0);
  await app.evaluate(({dialog})=>{
    dialog.showMessageBox = (async()=>({response:1,checkboxChecked:false})) as typeof dialog.showMessageBox;
  });
  await button('重置本机画像').click();
  await expect(page.getByText('本机学习画像已重置')).toBeVisible();
  await expect(profile).not.toContainText('下标与循环');
  await expect(button('常规练习')).toHaveAttribute('aria-pressed','true');
  await button('活动轨迹').click();
  await expect(page.locator('.event-item').getByText('编译成功')).toBeVisible();
  await expect(fs.access(path.join(temp,'data','study-events.jsonl'))).rejects.toThrow();
});

test('F7 keeps real GCC warnings visible and resolves their profile entries on a clean build', async () => {
  const file = path.join(project,'warn.c');
  await fs.writeFile(file, '#include <stdio.h>\nint main(void){int x;printf("%d\\n",x);scanf("%d",x);return 0;}');
  await openProject();
  await page.getByRole('button',{name:'warn.c',exact:true}).click();
  await expect(page.getByRole('tab',{name:'warn.c'})).toBeVisible();
  await page.getByRole('button',{name:'学习记录',exact:true}).click();
  await page.getByRole('button',{name:'学习画像',exact:true}).click();
  await page.keyboard.press('F7');
  const cards = page.locator('.learner-profile section');
  await expect(cards.filter({hasText:'失败过程 1'})).toHaveCount(2,{timeout:55000});
  await expect(page.locator('.execution-state')).toContainText('编译成功');
  await expect(cards.filter({hasText:'输入输出格式'})).toHaveCount(1);
  await expect(cards.filter({hasText:'初始化与边界'})).toHaveCount(1);
  await edit('#include <stdio.h>\nint main(void){int x=0;printf("%d\\n",x);scanf("%d",&x);return 0;}');
  await page.keyboard.press('F7');
  await expect(cards.filter({hasText:'自主 1'})).toHaveCount(2,{timeout:55000});
});

import { createServer } from 'node:http';
test('CASE-001 diagnoses a C skeleton and teaches one syntax point on click or typed confirmation', async () => {
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const calls:{messages:{content:string}[];tools?:{function:{name:string}}[]}[]=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await (const data of req.setEncoding('utf8')) raw+=data;
    const call=JSON.parse(raw);
    for(const entry of call.messages) if(Array.isArray(entry.content)) entry.content=entry.content.map((part:{text:string})=>part.text).join('');
    calls.push(call);
    const answer=[
      '想先看哪一步？\n[[选项:不懂读入写法|不懂题目要求]]',
      '例如 `scanf("%d", &x);`，& 取地址。',
      '你想先学什么？',
      'printf("%d", a+b);',
      'int main(){return 0;}',
      '目前缺少题目要求，请告诉我题号。',
      '已核对题面。',
    ][calls.length-1] ?? '额外请求';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for(const choice of [{delta:{content:answer},finish_reason:null},{delta:{},finish_reason:'stop'}]){
      res.write('data: '+JSON.stringify({id:'demo',model:'demo',choices:[{index:0,...choice}]})+'\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const endpoint='http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1';
    await page.evaluate(endpoint=>window.desktop.tutorConfig({endpoint,model:'demo'}),endpoint);
    await app.evaluate((_,base)=>{
      const original=globalThis.fetch;
      globalThis.fetch=(input,init)=>{
        const url=new URL(input instanceof Request?input.url:String(input));
        if (url.origin!==new URL(base).origin) return original(input,init);
        if (!url.pathname.endsWith('/problem.php') || url.searchParams.get('id')!=='1000')
          return Promise.resolve(new Response('',{status:404}));
        return Promise.resolve(new Response('<div id=main><center><h2>A+B Problem</h2></center><h2>题目描述</h2><div>计算两个整数的和。</div><h2>样例输入</h2><div>1 2</div></div>'));
      };
    },OJ_HOME);
    await fs.writeFile(path.join(project,'oj-1000.c'),'#include <stdio.h>\nint main(){int a;int b;}');
    await openProject();
    await button('oj-1000.c').click();
    await expect(page.getByRole('tab',{name:'oj-1000.c'})).toBeVisible();
    await button('教学 AI').click();
    const ask=async(text:string)=>{
      await page.getByLabel('向教学 AI 提问').fill(text);
      await button('发送').click();
    };
    for (const typed of [false,true]) {
      if (typed) await button('新建对话').click();
      await ask('后面怎么写 我写不来了');
      if (!typed) {
        const picker=page.getByRole('group',{name:'关联 OJ 题目'});
        await expect(picker).toContainText('#1000 · A+B Problem');
        expect(calls).toHaveLength(0);
        await button('确认并发送').click();
      }
      await expect(page.locator('.tutor-posture')).toHaveText('先确认卡点');
      if (typed) {
        await expect(button('读入写法')).toBeVisible();
        await ask('我不懂 scanf 写法');
      } else await button('不懂读入写法').click();
      await expect(page.locator('.tutor-posture')).toHaveText(['先确认卡点','基础语法示范']);
      await expect(page.locator('.tutor-stage')).toHaveText(['L1 · 方向启发','L1 · 方向启发']);
      await expect(page.locator('.tutor-transcript')).toContainText('scanf("%d", &x);');
      await expect(page.locator('.tutor-transcript')).not.toContainText('a+b');
      await expect(page.locator('.tutor-check')).toHaveCount(0);
    }
    expect(calls).toHaveLength(5);
    expect(calls.flatMap(c=>c.tools??[]).every(tool=>tool.function.name==='oj_read_problem')).toBe(true);
    expect(JSON.parse(calls[0].messages.at(-1)!.content).oj.problem.statement).toContain('计算两个整数的和');
    expect(JSON.parse(calls[1].messages.at(-1)!.content).oj.problem.problemRef).toBe('previous');
    expect(JSON.stringify(calls[1].messages)).not.toContain('我猜是');
    expect(await page.evaluate(async()=>{const p=await window.desktop.profile();return p.ok && p.value.helpSeeking.quickFollowupCount})).toBe(0);
    await ask('不懂接下来怎么写');
    await expect(page.getByText('需要核对题面，请确认当前题目或输入题库编号。')).toBeVisible();
    await button('换个题号').click();
    await page.getByLabel('OJ 题号').fill('9999');
    await button('查题').click();
    await expect(page.getByRole('group',{name:'关联 OJ 题目'})).toContainText('404');
    expect(calls).toHaveLength(6);
    await page.getByLabel('OJ 题号').fill('1000');
    await button('查题').click();
    await button('是这道题').click();
    await ask('我懂了，请继续');
    await expect(page.getByLabel('AI 对话')).toContainText('已核对题面。');
    expect(JSON.parse(calls[6].messages.at(-1)!.content).oj.problem).toMatchObject({
      ref:{id:1000},statement:expect.stringContaining('计算两个整数的和')
    });
    await page.getByRole('tab',{name:'main.cpp'}).click();
    await expect(page.getByLabel('附上 OJ 上下文')).toHaveCount(0);
    await ask('这道题怎么理解');
    await expect(page.getByLabel('OJ 题号')).toHaveValue('');
    expect(calls).toHaveLength(7);
    await page.getByLabel('OJ 题号').fill('1000');
    await button('查题').click();
    await expect(page.getByRole('group',{name:'关联 OJ 题目'})).toContainText('A+B Problem');
    await button('不附题面发送').click();
    await expect(page.getByLabel('AI 对话')).toContainText('额外请求');
    expect(JSON.parse(calls[7].messages.at(-1)!.content).oj).toBeUndefined();
  } finally { server.closeAllConnections();server.close(); }
});
