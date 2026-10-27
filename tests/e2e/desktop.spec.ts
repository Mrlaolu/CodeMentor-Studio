import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
async function edit(text: string) {
  const surface=page.locator('.monaco-editor').first(); await surface.click({position:{x:200,y:65}}); await page.keyboard.press('Control+A'); await page.keyboard.insertText(text);
}
test.beforeEach(async () => {
  temp=await fs.mkdtemp(path.join(os.tmpdir(),'codementor-e2e-')); project=path.join(temp,'测试 工程'); await fs.mkdir(project);
  for (const [name,text] of Object.entries(examples[0].files)) await fs.writeFile(path.join(project,name),text);
  const env: Record<string,string>={}; for(const [key,value] of Object.entries(process.env)) if(value!==undefined && key!=='ELECTRON_RUN_AS_NODE')env[key]=value;
  env.CODEMENTOR_DATA_DIR=path.join(temp,'data');
  app=await electron.launch({ args:[path.resolve('.')],env }); page=await app.firstWindow(); errors=[];
  page.on('pageerror',e=>errors.push(e.message)); await page.waitForLoadState('domcontentloaded');
  await app.evaluate(({dialog})=>{dialog.showMessageBox=(async()=>({response:1,checkboxChecked:false})) as typeof dialog.showMessageBox;});
  await expect(page.getByText('把想法，')).toBeVisible();
});
test.afterEach(async () => {
  if(app){await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();}).catch(()=>{});await app.close().catch(()=>{});}
  expect(errors).toEqual([]);
  if(temp){expect(path.resolve(temp).startsWith(path.resolve(os.tmpdir())+path.sep+'codementor-e2e-')).toBeTruthy();await fs.rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
test('desktop opens real files, edits with Monaco, saves, runs a public sample and displays history diff', async () => {
  await openProject(); await expect(page.locator('.monaco-editor')).toBeVisible();
  await edit(examples[0].files['main.cpp'].replace('a + b','a + b + 1'));
  await page.getByRole('button',{name:/^保存/}).click();
  await expect.poll(()=>fs.readFile(path.join(project,'main.cpp'),'utf8')).toContain('a + b + 1');
  await page.getByRole('button',{name:'输入与样例',exact:true}).click(); await page.getByRole('textbox',{name:'标准输入',exact:true}).fill('12 30\n'); await page.getByRole('textbox',{name:'预期输出',exact:true}).fill('43\n');
  await page.getByRole('button',{name:'测试样例',exact:true}).click(); await expect(page.locator('.execution-state')).toContainText('样例通过',{timeout:90000});
  await page.getByRole('button',{name:'版本历史',exact:true}).click(); await expect(page.locator('.history-item')).toHaveCount(2); await page.locator('.history-item').last().click(); await expect(page.locator('.monaco-diff-editor')).toBeVisible();
  await fs.mkdir('artifacts',{recursive:true}); await page.screenshot({path:'artifacts/desktop-diff.png'});
  await page.getByRole('button',{name:'关闭版本对比'}).click(); await page.getByRole('button',{name:'工程文件',exact:true}).click();
  await page.screenshot({path:'artifacts/desktop-workspace.png'});
});
test('compile errors jump to the real source line and external changes cannot be overwritten', async () => {
  await openProject(); await edit('int main() {\n  missing_symbol;\n}\n'); await page.getByRole('button',{name:/^编译运行/}).click();
  await expect(page.locator('.execution-state')).toContainText('编译失败',{timeout:90000}); await page.locator('.diagnostic').first().click(); await expect(page.locator('.status-bar')).toContainText('行 2');
  await page.getByRole('button',{name:'打开设置',exact:true}).click(); await page.getByRole('checkbox').uncheck(); await page.getByRole('button',{name:'完成',exact:true}).click();
  await edit('int main(){return 0;}'); await fs.writeFile(path.join(project,'main.cpp'),'// external change'); await page.getByRole('button',{name:/^保存/}).click();
  await expect(page.locator('.conflict-banner')).toBeVisible(); expect(await fs.readFile(path.join(project,'main.cpp'),'utf8')).toBe('// external change');
});
test('templates create a real multi-file BFS project, compile all sources and pass its sample', async () => {
  await selectDirectory(temp); await page.getByRole('button',{name:/BFS 最短路/}).click(); await expect(page.getByRole('tab',{name:'main.cpp'})).toBeVisible();
  await expect(page.getByRole('combobox',{name:'编译范围'})).toHaveValue('project'); await page.getByRole('button',{name:'输入与样例',exact:true}).click(); await page.getByRole('button',{name:'测试样例',exact:true}).click();
  await expect(page.locator('.execution-state')).toContainText('样例通过',{timeout:90000});
  const roots=(await fs.readdir(temp)).filter(n=>n.startsWith('CodeMentor-bfs-'));expect(roots).toHaveLength(1);expect(await fs.readFile(path.join(temp,roots[0],'graph.h'),'utf8')).toContain('shortest_paths');
  await page.screenshot({path:'artifacts/desktop-bfs.png'});
});
test('new file/folder, rename, dirty close and editor search are functional', async () => {
  await openProject(); await page.getByRole('button',{name:'新建文件夹',exact:true}).click(); await page.getByRole('textbox',{name:'文件路径'}).fill('include'); await page.getByRole('button',{name:'确定',exact:true}).click();
  await expect(page.getByRole('button',{name:'include',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'新建文件',exact:true}).click(); await page.getByRole('textbox',{name:'文件路径'}).fill('include/helper.h'); await page.getByRole('button',{name:'确定',exact:true}).click(); await expect(page.getByRole('tab',{name:'helper.h'})).toBeVisible();
  await edit('#pragma once\n'); await page.getByRole('button',{name:/^保存/}).click(); await page.getByRole('button',{name:'重命名',exact:true}).click(); await page.getByRole('textbox',{name:'文件路径'}).fill('include/math.h'); await page.getByRole('button',{name:'确定',exact:true}).click(); await expect(page.getByRole('tab',{name:'math.h'})).toBeVisible();
  expect((await fs.readFile(path.join(project,'include','math.h'),'utf8')).replace(/\r\n/g,'\n')).toBe('#pragma once\n');
  await page.getByRole('tab',{name:'main.cpp'}).click(); await page.keyboard.press('Control+f'); await expect(page.locator('.find-widget')).toBeVisible(); await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'打开设置',exact:true}).click(); await page.getByRole('checkbox').uncheck(); await page.getByRole('button',{name:'完成',exact:true}).click();
  await edit('// unsaved'); await page.getByRole('button',{name:'关闭 main.cpp',exact:true}).click(); await expect(page.getByRole('dialog')).toContainText('保存修改？'); await page.getByRole('button',{name:'放弃修改',exact:true}).click();
  expect(await fs.readFile(path.join(project,'main.cpp'),'utf8')).toBe(examples[0].files['main.cpp']);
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
  await page.locator('.settings-grid label').filter({hasText:'界面主题'}).locator('select').selectOption('light'); await page.getByRole('button',{name:'完成',exact:true}).click(); await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await page.screenshot({path:'artifacts/desktop-light.png'});
});
