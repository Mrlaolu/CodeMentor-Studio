import { fork, execFile, type ChildProcess, type ForkOptions } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { Workspace } from './workspace';
import type { Diagnostic, RunEvent, RunRequest, Settings } from '../../shared/types';

const execute = promisify(execFile);
export class RunnerHost {
  private child: ChildProcess | null = null;
  private active = false;
  private watchdog?: NodeJS.Timeout;
  private finish?: (event: RunEvent) => void;
  private stopping?: Promise<void>;
  private started = 0;
  private diagnostics: Diagnostic[] = [];
  private inputReady = false;
  constructor(private readonly buildRoot: string, private readonly emit: (event: RunEvent) => void, private readonly worker = path.join(__dirname,'runner-worker.js'), private readonly consoleRunner?: string) {}
  get busy() { return this.active; }
  async start(workspace: Workspace, request: RunRequest, settings: Settings) {
    if (this.active) throw new Error('已有编译或运行任务，请先停止。');
    this.active = true; this.inputReady = false; this.stopping = undefined; this.diagnostics = []; this.started = Date.now();
    const runRoot = path.join(this.buildRoot, 'session-' + randomUUID());
    try { await fs.mkdir(runRoot,{recursive:true}); } catch (e) { this.active=false; throw e; }
    const externalConsole = request.execution === 'console' || request.action === 'debug';
    return new Promise<void>((resolve,reject) => {
      let settled = false, completed = false;
      const options: ForkOptions & { windowsHide: boolean } = { execArgv: [], env: {...process.env, ELECTRON_RUN_AS_NODE:'1'}, windowsHide: true, stdio:['ignore','ignore','pipe','ipc'] };
      const child = fork(this.worker, [], options);
      this.child = child;
      const arm = (ms: number) => { clearTimeout(this.watchdog); this.watchdog=setTimeout(()=>void this.stop('timeout'),ms); };
      const finish = (event: RunEvent) => {
        if(completed)return;completed=true;clearTimeout(this.watchdog);this.active=false;this.inputReady=false;
        if(!settled){settled=true;resolve();}
        this.emit(event);
      };
      this.finish=finish; arm(45000);
      child.on('message',(message: {type:string; event:RunEvent; error:string}) => {
        // taskkill can terminate the program before its worker, which may report
        // a crash while the host is still completing an explicit stop.
        if(completed || this.stopping)return;
        if(message.type==='accepted'){ if(!settled){settled=true;resolve();} }
        if(message.type==='error'){
          clearTimeout(this.watchdog);this.active=false;completed=true;
          if(!settled){settled=true;reject(new Error(message.error));}
        }
        if(message.type==='input-error')this.emit({kind:'output',stream:'stderr',text:message.error+'\n'});
        if(message.type==='event'){
          const event=message.event;
          if(event.diagnostics)this.diagnostics=event.diagnostics;
          if(event.kind==='phase'){
            this.inputReady = event.phase === 'running' && !externalConsole;
            if (event.phase === 'running' && externalConsole) clearTimeout(this.watchdog);
            else arm(event.phase==='running'?settings.timeoutMs+500:event.phase==='starting'?45000:50000);
          }
          if(event.kind==='done')finish(event);else this.emit(event);
        }
      });
      child.on('error',error=>{if(!settled){settled=true;reject(error);}finish({kind:'done',verdict:'runtime-error',diagnostics:this.diagnostics,exitCode:null,durationMs:Date.now()-this.started});});
      // Let IPC drain before treating a worker shutdown as an abnormal exit.
      child.on('close',()=>{
        if(this.child===child)this.child=null;
        if(!completed&&!this.stopping)finish({kind:'done',verdict:'runtime-error',diagnostics:this.diagnostics,exitCode:null,durationMs:Date.now()-this.started});
        void fs.rm(runRoot,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
      });
      child.send({type:'start',root:workspace.root,buildRoot:runRoot,request,settings,consoleRunner:this.consoleRunner});
    });
  }
  input(text: string,end=false) {
    if(!this.inputReady||!this.child?.connected)throw new Error('程序尚未就绪或已关闭输入。');
    if(typeof text!=='string'||text.length>65536)throw new Error('输入过长。');
    this.child.send({type:'input',text,end});if(end)this.inputReady=false;
  }
  async stop(reason: RunEvent['verdict']='stopped') {
    if(!this.active)return;
    if(this.stopping)return this.stopping;
    clearTimeout(this.watchdog);
    const child=this.child;
    this.stopping=(async()=>{
      if(child?.pid){
        try{if(process.platform==='win32')await execute('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:5000});else child.kill('SIGKILL');}
        catch{child.kill('SIGKILL');}
      }
      this.finish?.({kind:'done',verdict:reason,exitCode:null,diagnostics:this.diagnostics,durationMs:Date.now()-this.started});
    })();
    return this.stopping;
  }
}
