import { test, expect, _electron } from '@playwright/test';
import { promises as fs, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';

test('C tutor checks replies before display, then runs the attachment on a quick follow-up without a model tool call', async () => {
  test.setTimeout(100000);
  const executablePath = process.env.CODEMENTOR_TEST_EXECUTABLE;
  test.skip(!executablePath && !existsSync('vendor/sandbox/root.cpio'), 'Run npm run setup:sandbox');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-stage-'));
  const project = path.join(dir, 'project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'main.c'), '#include <stdio.h>\nint main(void){int n; scanf("%d",&n);printf("value=%d",n);return 0;}');
  const calls: { messages: { content: string | { text: string }[] }[]; tools?: unknown[] }[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const data of req.setEncoding('utf8')) body += data;
    calls.push(JSON.parse(body));
    const content = ['```c\nint spoiler = 42;\n```', '先想一想输入会存在哪里？', '这次输入的第一个数是多少？', '概念独立演示。你读到了几个值？', '只看原题。'][calls.length - 1];
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const choice of [{ delta: { content }, finish_reason: null }, { delta: {}, finish_reason: 'stop' }]) {
      res.write('data: ' + JSON.stringify({ id: 'stage', model: 'test', choices: [{ index: 0, ...choice }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined));
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    app = await _electron.launch({ executablePath, args: [...(executablePath ? [] : [path.resolve('.')]), '--user-data-dir=' + dir], env });
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, directory) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [directory] })) as typeof dialog.showOpenDialog;
    }, project);
    await page.evaluate(endpoint => window.desktop.tutorConfig({ model: 'test', endpoint, key: 'test-key' }), endpoint);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('打开工程').click();
    await expect(page.getByRole('tab', { name: 'main.c' })).toBeVisible();
    await button('教学 AI').click();
    await page.getByLabel('向教学 AI 提问').fill('看看变量');
    await button('发送').click();
    await expect(page.getByText('先想一想输入会存在哪里？')).toBeVisible();
    await expect(page.locator('.tutor-stage')).toHaveText('L1 · 方向启发');
    await expect(page.locator('.tutor-transcript')).not.toContainText('spoiler');
    expect(calls[0].tools?.length ?? 0).toBe(0);
    expect(calls[1].tools?.length ?? 0).toBe(0);
    await page.getByLabel('向教学 AI 提问').fill('还没看懂，输入 42 17');
    await button('发送').click();
    await expect(page.getByText('这次输入的第一个数是多少？')).toBeVisible({ timeout: 55000 });
    expect(calls).toHaveLength(3);
    expect(JSON.stringify(calls[2].messages.at(-1))).toContain('value=42');
    expect(JSON.stringify(calls[2].messages)).not.toContain('spoiler');
    const ask = page.getByLabel('向教学 AI 提问');
    await ask.fill('/概念 scanf 返回什么');
    await button('发送').click();
    await expect(page.getByText('概念讲解', { exact: true })).toBeVisible();
    await expect(page.getByText('概念独立演示。你读到了几个值？')).toBeVisible();
    expect(JSON.stringify(calls[3].messages)).not.toMatch(/看看变量|value=|main\.c|learning|latestRun/);
    expect(calls[3].tools?.length ?? 0).toBe(0);
    await button('新建对话').click();
    await button('历史对话').click();
    await page.getByRole('region', { name: '历史对话' }).getByRole('button', { name: /看看变量/ }).click();
    await expect(page.locator('.tutor-stage')).toHaveText(['L1 · 方向启发', 'L2 · 实证反例', '概念讲解']);
    await page.locator('.tutor-check summary').click();
    await expect(page.locator('.tutor-check')).toContainText('使用本轮代码附件');
    await expect(page.locator('.tutor-check')).toContainText('value=42');
    await expect(page.locator('.tutor-check')).toContainText('提问中的输入');
    await ask.fill('/概念 帮我把这道题的代码改对');
    await button('发送').click();
    await expect(page.getByText('只看原题。')).toBeVisible();
    await expect(page.locator('.tutor-stage').last()).toHaveText('L1 · 方向启发');
    await expect(page.locator('.tutor-question').last()).toHaveText('帮我把这道题的代码改对');
  } finally {
    await app?.close().catch(() => {});
    server.closeAllConnections();
    server.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('local sample is opt-in, survives enabling guidance, and drives L2 replay', async () => {
  test.setTimeout(100000);
  const executablePath = process.env.CODEMENTOR_TEST_EXECUTABLE;
  test.skip(!executablePath && !existsSync('vendor/sandbox/root.cpio'), 'Run npm run setup:sandbox');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-local-sample-'));
  const project = path.join(dir, 'project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'main.c'), '#include <stdio.h>\nint main(void){int n;scanf("%d",&n);fprintf(stderr,"checking");printf("value=%d",n);return 0;}');
  const prompts: any[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const data of req.setEncoding('utf8')) body += data;
    const {messages,tools} = JSON.parse(body);
    const last = messages.at(-1);
    const isTool = last.role === 'tool';
    if (!isTool) {
      const message = last.content;
      prompts.push(JSON.parse(typeof message === 'string' ? message : message[0].text));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const content = isTool ? '已生成修改建议，请复测原样例。' : '核对第' + prompts.length + '次观察，你猜输出是什么？' + (prompts.length===3?'\n[[测试输入:1\\n-7]]':'');
    const patch = !isTool && tools?.[0]?.function.name === 'propose_edit';
    const delta = patch ? {tool_calls:[{index:0,id:'sample-fix',type:'function',function:{
      name:'propose_edit',arguments:JSON.stringify({before:'printf("value=%d",n)',replacement:'printf("value=%d",n+1)',explanation:'检查相邻值。'}),
    }}]} : {content};
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: patch?'tool_calls':'stop' }]) {
      res.write('data: ' + JSON.stringify({ id: 'stage', model: 'test', choices: [{ index: 0, ...choice }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined));
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    app = await _electron.launch({ executablePath, args: [...(executablePath ? [] : [path.resolve('.')]), '--user-data-dir=' + dir], env });
    const page = await app.firstWindow();
    await app.evaluate(({ dialog }, directory) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [directory] })) as typeof dialog.showOpenDialog;
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
    }, project);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('打开工程').click();
    await expect(page.getByRole('tab', { name: 'main.c' })).toBeVisible();
    await expect(page.locator('.compiler-state')).toHaveText('GCC (C11)');
    await button('打开设置').click();
    await expect(page.getByText(/登录后按 OJ 账号同步行为统计/)).toBeVisible();
    await expect(page.getByText(/新行为记录会随账号自动上传/)).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: '启用行为辅导' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: '参与课堂行为同步' })).toBeChecked();
    await page.getByRole('checkbox', { name: '启用行为辅导' }).uncheck();
    await button('完成').click();
    await button('样例测试').click();
    await page.getByLabel('标准输入', { exact: true }).fill('1789\n');
    await page.getByLabel('比较预期输出').check();
    await page.getByLabel('预期输出', { exact: true }).fill('value=1790');
    await button('+ 新增').click();
    await page.getByLabel('标准输入',{exact:true}).fill('2');
    await button('+ 新增').click();
    await page.getByLabel('标准输入',{exact:true}).fill('3');
    await page.getByLabel('比较预期输出').check();
    await page.getByLabel('预期输出',{exact:true}).fill('value=3');
    await button('运行全部').click();
    await expect(page.getByText('已比较 2 组，通过 1 组，未比较 1 组')).toBeVisible({timeout:55000});
    await button('样例 1').click();
    await expect(page.locator('.sample-verdict')).toHaveText('输出不符', { timeout: 30000 });
    await button('学习记录').click();
    await expect(page.locator('.event-item').getByText('样例输出不符')).toBeVisible();
    await button('打开设置').click();
    await page.getByRole('checkbox', { name: '启用行为辅导' }).check();
    await button('完成').click();
    const input = page.getByLabel('向教学 AI 提问');
    const chip = page.getByLabel(/附上本地样例/);
    await button('与 AI 讨论样例').click();
    await expect(page.getByText(/请先配置模型。保存后/)).toBeVisible();
    await page.getByLabel('API 基础地址').fill(endpoint);
    await page.getByLabel('模型名称').fill('test');
    await button('保存模型配置').click();
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue(/^\/报错/);
    await expect(chip).toBeChecked();
    await chip.uncheck();
    await input.fill('/修');
    const menu = page.getByRole('group', { name: '提问指令' });
    await expect(menu.getByRole('button')).toHaveCount(1);
    await expect(button('发送')).toBeDisabled();
    await menu.getByRole('button', { name: /修改/ }).click();
    await expect(input).toHaveValue('/修改 ');
    await expect(menu).toHaveCount(0);
    await input.fill('/报');
    await expect(menu.getByRole('button')).toHaveText(/报错/);
    await input.fill('我的原问题');
    await button('配置 AI 模型').click();
    await button('与 AI 讨论样例').click();
    await expect(input).toHaveValue('我的原问题');
    await expect(chip).toBeChecked();
    await chip.uncheck();
    await button('配置 AI 模型').click();
    await page.getByLabel('模型名称').fill('unsaved-model');
    await button('与 AI 讨论样例').click();
    await expect(page.getByText(/样例草稿已备好/)).toBeVisible();
    await expect(page.getByLabel('模型名称')).toHaveValue('unsaved-model');
    await page.locator('.tutor-config').getByRole('button', { name: '取消' }).click();
    await expect(input).toHaveValue('我的原问题');
    await expect(chip).toBeChecked();
    await chip.uncheck();
    expect(prompts).toHaveLength(0);
    await input.fill('我想先自己看一看');
    await button('发送').click();
    await expect(page.getByText(/核对第1次观察/)).toBeVisible();
    expect(prompts[0].learning.metrics).toMatchObject({ failures: 1, sampleChecks: 1 });
    expect(JSON.stringify(prompts[0])).not.toContain('1789');
    await button('新建对话').click();
    await button('历史对话').click();
    await page.getByRole('region', { name: '历史对话' }).getByRole('button', { name: /我想先自己看一看/ }).click();
    await expect(page.getByText('本轮观察 · 正在排查失败')).toBeVisible();
    await button('新建对话').click();
    await button('移除本次代码附件').click();
    await button('核对输出').click();
    await expect(page.locator('.tutor-source-chip')).toContainText('main.c');
    await expect(chip).toBeChecked();
    await expect(input).toHaveValue(/^\/报错/);
    expect(prompts).toHaveLength(1);
    await button('发送').click();
    await expect(page.getByText(/核对第2次观察/)).toBeVisible({ timeout: 55000 });
    expect(prompts[1].latestRun).toMatchObject({ verdict: 'wrong-answer', sample: {
      stdin: '1789\n', expected: 'value=1790', stdout: 'value=1789', stderr: 'checking',
    } });
    await expect(chip).not.toBeChecked();
    expect(prompts[1].sandboxEvidence).toBeUndefined();
    await button('用原样例验证').click();
    await expect(page.getByText(/核对第3次观察/)).toBeVisible({ timeout: 55000 });
    expect(prompts[2].sandboxEvidence).toMatchObject({ inputOrigin: 'local', stdin: '1789\n', result: expect.stringContaining('value=1789') });
    await page.getByRole('button',{name:/加入样例测试/}).click();
    await expect(page.getByLabel('标准输入',{exact:true})).toHaveValue('1\n-7');
    await expect(page.getByLabel('比较预期输出')).not.toBeChecked();
    await input.fill('/修改 只修改输出表达式');
    await button('发送').click();
    await button('预览修改').click();
    await button('应用到编辑器').click();
    await expect(page.locator('.sample-retry')).toContainText('已应用修改');
    await expect(page.locator('.toast')).toHaveCount(0);
    await button('样例编译运行').click({trial:true,timeout:1500});
    await button('复测原样例').click({timeout:1500});
    await expect(page.getByLabel('标准输入',{exact:true})).toHaveValue('1789\n');
    await expect(page.locator('.sample-verdict')).toHaveText('样例通过',{timeout:55000});
    await page.getByLabel('标准输入', { exact: true }).fill('99');
    await expect(chip).toHaveCount(0);
    await expect(button('与 AI 讨论样例')).toHaveCount(0);
    expect(await fs.readFile(path.join(dir, 'events.jsonl'), 'utf8')).not.toContain('value=1789');
  } finally {
    await app?.close().catch(() => {});
    server.closeAllConnections();
    server.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('Pi runs GCC in a disposable VM and returns evidence to chat and history', async () => {
  test.setTimeout(100000);
  const executablePath = process.env.CODEMENTOR_TEST_EXECUTABLE;
  test.skip(!executablePath && !existsSync('vendor/sandbox/root.cpio'), 'Run npm run setup:sandbox');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-sandbox-'));
  const calls: { role: string; content: string }[][] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const data of req.setEncoding('utf8')) body += data;
    const { messages, tools } = JSON.parse(body);
    calls.push(messages);
    const first = calls.length === 1 && tools?.[0]?.function.name === 'c11_sandbox';
    const delta = first ? { content: '先验证，再解释。', tool_calls: [{ index: 0, type: 'function', id: 'check_1', function: {
      name: 'c11_sandbox', arguments: JSON.stringify({ mode: 'run', stdin: '42\n', line: 0,
        code: '#include <stdio.h>\nint main(void){int n; scanf("%d",&n);printf("value=%d",n);return 0;}' }),
    } }] } : { content: '收到执行证据' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: first ? 'tool_calls' : 'stop' }]) {
      res.write('data: ' + JSON.stringify({ id: 'sandbox-test', model: 'test', choices: [{ index: 0, ...choice }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
  const env = { ...process.env, CODEMENTOR_DATA_DIR: dir };
  Reflect.deleteProperty(env, 'ELECTRON_RUN_AS_NODE');
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  try {
    app = await _electron.launch({ executablePath, args: [...(executablePath ? [] : [path.resolve('.')]), '--user-data-dir=' + dir], env });
    const page = await app.firstWindow();
    await page.evaluate(endpoint => window.desktop.tutorConfig({ model: 'test', endpoint, key: 'test-key' }), endpoint);
    await page.getByRole('button', { name: '教学 AI', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: 'C11 沙盒' })).toHaveCount(0);
    await page.getByLabel('向教学 AI 提问').fill('用沙盒验证输出');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const details = page.locator('.tutor-check');
    await expect(details).toContainText('编译运行');
    await expect(page.getByText('收到执行证据')).toBeVisible({ timeout: 50000 });
    const turnText = await page.locator('.tutor-turn').innerText();
    expect(turnText.indexOf('先验证，再解释。')).toBeLessThan(turnText.indexOf('C11 沙盒'));
    expect(calls).toHaveLength(2);
    expect(calls[1].at(-1)?.role).toBe('tool');
    expect(JSON.stringify(calls[1].at(-1))).toContain('value=42');
    await page.getByRole('button', { name: '新建对话' }).click();
    await page.getByRole('button', { name: '历史对话' }).click();
    await page.getByRole('region', { name: '历史对话' }).getByRole('button', { name: /用沙盒验证输出/ }).click();
    await details.locator('summary').click();
    await expect(details).toContainText('value=42');
    await expect(details).toContainText('退出码 0');
  } finally {
    await app?.close().catch(() => {});
    server.closeAllConnections();
    server.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('CASE-002 a confused learner gets a direct idiom example after one real L2 check', async () => {
  test.setTimeout(100000);
  const executablePath = process.env.CODEMENTOR_TEST_EXECUTABLE;
  test.skip(!executablePath && !existsSync('vendor/sandbox/root.cpio'), 'Run npm run setup:sandbox');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'codementor-idiom-'));
  const project = path.join(dir,'project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project,'main.c'),
    '#include <stdio.h>\nint main(void){int a,b; scanf("%d %d",&a,&b); printf("%d",a+b);return 0;}');
  const requests: {messages: {content:string}[];tools?:unknown[]}[]=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await (const part of req.setEncoding('utf8')) raw+=part;
    requests.push(JSON.parse(raw));
    const content=[
      '第二组数据也会被处理吗？',
      '只看到了第一组的结果。读到输入末尾 EOF 前，什么时候继续读取下一组？',
      '假设输入合法，EOF 表示文件结束。用整数 x 示范一次读入循环。while (scanf("%d", &x) != EOF) { /* 处理当前组 */ } 换成自己的变量试试。',
    ][requests.length-1] ?? '这条回复不应出现。';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for (const choice of [{delta:{content},finish_reason:null},{delta:{},finish_reason:'stop'}])
      res.write('data: '+JSON.stringify({id:'idiom',model:'test',choices:[{index:0,...choice}]})+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const endpoint='http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1';
  const env=Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>
    entry[0]!=='ELECTRON_RUN_AS_NODE' && entry[1]!==undefined));
  let app: Awaited<ReturnType<typeof _electron.launch>>|undefined;
  try {
    app=await _electron.launch({executablePath,args:[...(executablePath?[]:[path.resolve('.')]),'--user-data-dir='+dir],env});
    const page=await app.firstWindow();
    await app.evaluate(({dialog},directory)=>{
      dialog.showOpenDialog=(async()=>({canceled:false,filePaths:[directory]})) as typeof dialog.showOpenDialog;
    },project);
    await page.evaluate(endpoint=>window.desktop.tutorConfig({model:'test',endpoint,key:'test-key'}),endpoint);
    const button=(name:string)=>page.getByRole('button',{name,exact:true});
    const ask=async(question:string)=>{
      await page.getByLabel('向教学 AI 提问').fill(question);
      await button('发送').click();
    };
    await button('打开工程').click();
    await expect(page.getByRole('tab',{name:'main.c'})).toBeVisible();
    await button('教学 AI').click();
    await ask('题目要求读到输入末尾，为什么答案错误了');
    await expect(page.getByText('第二组数据也会被处理吗？')).toBeVisible();
    await ask('好像不会被处理 那怎么办，输入 "1 2\\n2 5\\n"');
    await expect(page.getByText(/只看到了第一组的结果/)).toBeVisible({timeout:55000});
    await expect(button('直接讲这一步')).toBeVisible();
    await expect(page.locator('.tutor-check')).toHaveCount(1);
    await ask('不知道');
    await expect(page.locator('.tutor-posture').last()).toHaveText('基础语法示范');
    await expect(page.locator('.tutor-transcript')).toContainText('while (scanf("%d", &x) != EOF)');
    await expect(page.locator('.tutor-stage')).toHaveText(['L1 · 方向启发','L2 · 实证反例','L2 · 实证反例']);
    await expect(page.locator('.tutor-check')).toHaveCount(1);
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[1].messages.at(-1))).toContain('沙盒命令退出码');
    expect(requests[2].tools?.length ?? 0).toBe(0);
    expect(JSON.stringify(requests[2].messages.at(-1))).not.toContain('回复后直接追问');
  } finally {
    await app?.close().catch(()=>{});
    server.closeAllConnections();
    server.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
});
