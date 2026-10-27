import { _electron, expect } from '@playwright/test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {examples}=require('../dist-electron/shared/examples.js');
const executable=path.resolve(process.argv[2]??'release/win-unpacked/CodeMentor Studio.exe');
const root=await fs.mkdtemp(path.join(os.tmpdir(),'codementor-package-'));
let app;
const errors=[],cases=[];
try {
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({executablePath:executable,args:[`--user-data-dir=${path.join(root,'profile')}`],env});
  const page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));
  await expect(page.getByText('把想法，')).toBeVisible();
  const runtime=await app.evaluate(({app})=>({packaged:app.isPackaged,version:app.getVersion(),profile:app.getPath('userData')}));
  if(!runtime.packaged||path.resolve(runtime.profile)!==path.resolve(root,'profile'))throw new Error('Packaged app/profile isolation check failed.');
  await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1,checkboxChecked:false});});
  for(const example of examples){
    const project=path.join(root,example.id);await fs.mkdir(project);
    for(const [name,content] of Object.entries(example.files))await fs.writeFile(path.join(project,name),content);
    await app.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},project);
    await page.getByRole('button',{name:'打开工程',exact:true}).click();
    await expect(page.getByRole('tab',{name:example.id==='hello-c'?'main.c':'main.cpp'})).toBeVisible();
    await page.getByRole('combobox',{name:'编译范围'}).selectOption(example.id==='bfs'?'project':'file');
    await page.getByRole('button',{name:'输入与样例',exact:true}).click();
    await page.getByRole('textbox',{name:'标准输入',exact:true}).fill(example.input);
    await page.getByRole('textbox',{name:'预期输出',exact:true}).fill(example.output);
    await page.getByRole('button',{name:'测试样例',exact:true}).click();
    await expect(page.locator('.execution-state')).toContainText('样例通过',{timeout:90000});
    cases.push({id:example.id,status:await page.locator('.execution-state').innerText()});
  }
  await fs.mkdir('artifacts',{recursive:true});
  await page.screenshot({path:'artifacts/packaged-smoke.png'});
  if(errors.length)throw new Error(errors.join('\n'));
  const report={executable,runtime,cases,rendererErrors:errors,date:new Date().toISOString()};
  await fs.writeFile('artifacts/package-smoke.json',JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
} finally {
  if(app){await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();}).catch(()=>{});await app.close().catch(()=>{});}
  if(!path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'codementor-package-'))throw new Error('Unsafe cleanup path');
  await fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:150});
}
