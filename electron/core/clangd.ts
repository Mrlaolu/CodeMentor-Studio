import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Workspace} from './workspace';
import {detectCompilers} from './runner';
import type {CompletionItem,CompletionRequest,CompletionStatus,Settings} from '../../shared/types';

type Pending={resolve:(result:any)=>void;reject:(error:Error)=>void;timer:NodeJS.Timeout};
/** A narrowly scoped LSP client; renderer cannot issue arbitrary server methods/commands. */
export class ClangdService {
  private child:ChildProcessWithoutNullStreams|null=null;
  private buffer=Buffer.alloc(0);
  private sequence=0;
  private pending=new Map<number,Pending>();
  private documents=new Map<string,{content:string;version:number}>();
  private initialized:Promise<void>|null=null;
  private root='';
  private generation=0;
  private compilerPaths:{cpp:string;c:string}={cpp:'clang++',c:'clang'};
  private status:CompletionStatus={state:'starting',path:'',message:'打开 C/C++ 文件后启动 clangd'};
  constructor(private readonly bundledPath:string){}
  async getStatus(settings:Settings):Promise<CompletionStatus>{
    if(!settings.completionEnabled)return {state:'disabled',path:'',message:'代码补全已关闭'};
    const executable=settings.clangdPath||this.bundledPath;
    if(!await fs.stat(executable).then(s=>s.isFile(),()=>false))return {state:'missing',path:executable,message:'未找到 clangd，请在补全模块中选择 clangd.exe'};
    return {...this.status,path:executable};
  }
  stop(){
    this.generation++;
    const child=this.child;this.child=null;this.initialized=null;this.documents.clear();this.root='';this.buffer=Buffer.alloc(0);
    for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new Error('补全服务已重启'));}this.pending.clear();
    if(child){child.stdin.destroy();child.kill();}
    this.status={state:'starting',path:'',message:'打开 C/C++ 文件后启动 clangd'};
  }
  private send(message:unknown){
    if(!this.child?.stdin.writable)throw new Error('clangd 未运行');
    const body=Buffer.from(JSON.stringify(message));this.child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),body]));
  }
  private notify(method:string,params:unknown){this.send({jsonrpc:'2.0',method,params});}
  private request(method:string,params:unknown,timeout=10000):Promise<any>{
    const id=++this.sequence;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error(`clangd 响应超时：${method}`));},timeout);
      this.pending.set(id,{resolve,reject,timer});
      try{this.send({jsonrpc:'2.0',id,method,params});}catch(error){clearTimeout(timer);this.pending.delete(id);reject(error);}
    });
  }
  private accept(data:Buffer){
    this.buffer=Buffer.concat([this.buffer,data]);
    if(this.buffer.length>16*1024*1024){this.stop();return;}
    while(true){
      const boundary=this.buffer.indexOf('\r\n\r\n');if(boundary<0)return;
      const match=/Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0,boundary).toString());
      if(!match){this.stop();return;}
      const length=Number(match[1]);if(length>16*1024*1024){this.stop();return;}if(this.buffer.length<boundary+4+length)return;
      const raw=this.buffer.subarray(boundary+4,boundary+4+length);this.buffer=this.buffer.subarray(boundary+4+length);
      let message:any;try{message=JSON.parse(raw.toString('utf8'));}catch{continue;}
      if(message.method&&message.id!==undefined){this.send({jsonrpc:'2.0',id:message.id,result:message.method==='workspace/configuration'?(message.params?.items??[]).map(()=>null):null});}
      else if(message.id!==undefined){const p=this.pending.get(message.id);if(p){this.pending.delete(message.id);clearTimeout(p.timer);if(message.error)p.reject(new Error(message.error.message));else p.resolve(message.result);}}
    }
  }
  private async start(workspace:Workspace,settings:Settings){
    if(this.root!==workspace.root){this.stop();this.root=workspace.root;}
    if(this.initialized)return this.initialized;
    const generation=this.generation;
    this.initialized=(async()=>{
      const executable=settings.clangdPath||this.bundledPath;await fs.access(executable);
      const compilers=await detectCompilers(settings);this.compilerPaths={cpp:compilers.cpp?.path??'clang++',c:compilers.c?.path??'clang'};
      if(generation!==this.generation)throw new Error('补全启动已取消');
      const drivers=[compilers.cpp?.path,compilers.c?.path].filter((p):p is string=>!!p).map(p=>p.replace(/\\/g,'/'));
      const args=['--background-index=false','--enable-config=false','--clang-tidy=false','--header-insertion=never','--pch-storage=memory','--completion-parse=always',process.env.CODEMENTOR_CLANGD_DEBUG==='1'?'--log=verbose':'--log=error',...(drivers.length?['--query-driver='+drivers.join(',')]:[])];
      const child=spawn(executable,args,{cwd:workspace.root,windowsHide:true,shell:false,stdio:'pipe'});this.child=child;
      this.status={state:'starting',path:executable,message:'clangd 正在启动'};
      child.stdout.on('data',(data:Buffer)=>{if(this.child===child)this.accept(data);});child.stderr.on('data',data=>{if(process.env.CODEMENTOR_CLANGD_DEBUG==='1')process.stderr.write(data);});child.stdin.on('error',()=>{});
      const failed=(error:Error)=>{if(this.child!==child)return;this.stop();this.status={state:'error',path:executable,message:error.message};};
      child.on('error',failed);child.on('exit',()=>failed(new Error('clangd 已退出，可重新启用补全模块')));
      const init=await this.request('initialize',{processId:process.pid,rootUri:pathToFileURL(workspace.root).href,capabilities:{general:{positionEncodings:['utf-16']},textDocument:{completion:{completionItem:{snippetSupport:true,insertReplaceSupport:true}},synchronization:{didSave:false}}},initializationOptions:{fallbackFlags:['-I'+workspace.root]}});
      if(init?.capabilities?.positionEncoding&&init.capabilities.positionEncoding!=='utf-16')throw new Error('clangd 未协商 UTF-16 位置编码');
      this.notify('initialized',{});this.status={state:'ready',path:executable,message:'clangd 语义补全已就绪'};
    })().catch(error=>{if(generation===this.generation){this.stop();this.status={state:'error',path:settings.clangdPath||this.bundledPath,message:(error as Error).message};}throw error;});
    return this.initialized;
  }
  async complete(workspace:Workspace,settings:Settings,input:CompletionRequest):Promise<CompletionItem[]>{
    if(!settings.completionEnabled)return [];
    if(!input||typeof input.content!=='string'||Buffer.byteLength(input.content)>2*1024*1024||!Number.isInteger(input.line)||!Number.isInteger(input.column)||input.line<1||input.column<1)throw new Error('无效的补全请求');
    if(!/\.(c|cpp|cc|cxx|h|hpp)$/i.test(input.file))return [];
    const absolute=await workspace.resolve(input.file);
    const lines=input.content.split(/\r?\n/);if(input.line>lines.length||input.column>lines[input.line-1].length+1)throw new Error('补全位置超出文档');
    await this.start(workspace,settings);
    const uri=pathToFileURL(absolute).href;
    const previous=this.documents.get(uri);
    if(!previous){
      const c=/\.c$/i.test(input.file);const command=[c?this.compilerPaths.c:this.compilerPaths.cpp,'-x',c?'c':'c++','-std='+(c?'c17':settings.standard),'-I',workspace.root,absolute];
      this.notify('workspace/didChangeConfiguration',{settings:{compilationDatabaseChanges:{[absolute.replace(/\\/g,'/')]:{workingDirectory:workspace.root.replace(/\\/g,'/'),compilationCommand:command.map(s=>s.replace(/\\/g,'/'))}}}});
      this.notify('textDocument/didOpen',{textDocument:{uri,languageId:c?'c':'cpp',version:1,text:input.content}});this.documents.set(uri,{version:1,content:input.content});
    }else if(previous.content!==input.content){const version=previous.version+1;this.notify('textDocument/didChange',{textDocument:{uri,version},contentChanges:[{text:input.content}]});this.documents.set(uri,{version,content:input.content});}
    const response=await this.request('textDocument/completion',{textDocument:{uri},position:{line:input.line-1,character:input.column-1},context:{triggerKind:1}},8000);
    const items=Array.isArray(response)?response:response?.items??[];
    return items.slice(0,150).map((item:any)=>{
      const edit=item.textEdit;const range=edit?.replace??edit?.range;
      return {label:String(item.label),insertText:String(edit?.newText??item.insertText??item.label),detail:item.detail??'clangd',kind:item.kind,snippet:item.insertTextFormat===2,sortText:item.sortText,...(range?{range:{startLineNumber:range.start.line+1,startColumn:range.start.character+1,endLineNumber:range.end.line+1,endColumn:range.end.character+1}}:{})};
    });
  }
}
