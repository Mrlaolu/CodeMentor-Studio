import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
if(process.platform!=='win32')throw new Error('The desktop console runner currently targets Windows.');
const executable=process.env.CC||'gcc.exe';
await fs.mkdir('native/bin',{recursive:true});
async function compile(source,target,gui=false){
  const args=['-std=c17','-O2','-Wall','-Wextra','-Werror','-municode',...(gui?['-mwindows']:[]),'-static','-finput-charset=UTF-8',path.resolve(source),'-o',path.resolve(target),'-lshell32'];
  await new Promise((resolve,reject)=>{const child=spawn(executable,args,{windowsHide:true,shell:false,stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error(`GCC exited with ${code}`)));});
}
await compile('native/console-runner.c','native/bin/console-runner.exe',true);
if(process.argv.includes('--tests'))await compile('tests/native/console-input.c','native/bin/console-input-test.exe');
