import { test, expect, _electron } from '@playwright/test';
import { promises as fs } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';

interface ModelRequest {
  model: string;
  stream: boolean;
  messages: { role: string; content: string }[];
  tools?: { function: { name: string } }[];
}

test('Pi tutor streams, uses IDE evidence and previews a confirmed edit through Monaco', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-tutor-'));
  const profile = path.join(temp, 'profile');
  const project = path.join(temp, 'C++ 练习');
  await fs.mkdir(project);
  const file = path.join(project, 'main.cpp');
  const original = 'int main(){return 0}\n';
  await fs.writeFile(file, original);
  const requests: { body: ModelRequest; auth?: string; url?: string }[] = [];
  const responsesRequests: { auth?: string; body: { model: string; stream: boolean; store: boolean; input: unknown[] } }[] = [];
  const held = new Map<string, ServerResponse>();
  const mathStart = 'Responses 流式回复\n\n行内 $x^2$ 和 \\(\\frac{';
  const mathEnd = [
    '1}{2}\\)。', '',
    '\\[', '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}', '\\]', '',
    '$$', 'E = mc^2', '$$', '',
    '```cpp', 'int answer = 42;', '// 保留 \\(x\\) 和 $y$ 的原文', '```', '',
    '| 变量 | 值 |', '| --- | --- |', '| n | 4 |',
  ].join('\n');
  const messageItem = { type: 'message', role: 'assistant', id: 'msg_test', content: [] };
  function responsesEvent(res: ServerResponse, type: string, data: object) {
    res.write('event: ' + type + '\n' + 'data: ' + JSON.stringify({ type, ...data }) + '\n\n');
  }
  function chunk(res: ServerResponse, delta: object, reason: string | null = null) {
    res.write('data: ' + JSON.stringify({
      id: 'test-chat', object: 'chat.completion.chunk', created: 1, model: 'tutor-test',
      choices: [{ index: 0, delta, finish_reason: reason }],
    }) + '\n\n');
  }
  function finish(res: ServerResponse, reason = 'stop') {
    chunk(res, {}, reason);
    res.end('data: [DONE]\n\n');
  }
  const server = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const part of req) raw += part;
    if (req.url === '/v1/responses') {
      responsesRequests.push({ auth: req.headers.authorization, body: JSON.parse(raw) });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const reasoning = { id: 'rs_test', type: 'reasoning', summary: [] };
      responsesEvent(res, 'response.output_item.added', { output_index: 1, item: reasoning });
      responsesEvent(res, 'response.reasoning_summary_text.delta', { output_index: 1, summary_index: 0, delta: '检查题目样例' });
      responsesEvent(res, 'response.output_item.done', { output_index: 1, item: {
        ...reasoning, summary: [{ type: 'summary_text', text: '检查题目样例' }],
      } });
      responsesEvent(res, 'response.output_item.added', { output_index: 0, item: messageItem });
      responsesEvent(res, 'response.output_text.delta', { output_index: 0, content_index: 0, delta: mathStart });
      held.set('math', res);
      res.on('close', () => held.delete('math'));
      return;
    }
    const wire = JSON.parse(raw) as Omit<ModelRequest, 'messages'> & {
      messages: { role: string; content: string | { type: string; text?: string }[] | null }[];
    };
    const body: ModelRequest = {
      ...wire,
      messages: wire.messages.map(({ role, content }) => ({
        role, content: typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => part.text ?? '').join('') : '',
      })),
    };
    requests.push({ body, auth: req.headers.authorization, url: req.url });
    const last = body.messages.at(-1)!;
    const context = last.role === 'user' ? JSON.parse(last.content) : null;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    if (last.role === 'tool') {
      chunk(res, { content: '已生成修改建议，请预览并复测。' });
      finish(res);
    } else if (body.tools?.some(tool => tool.function.name === 'propose_edit')) {
      chunk(res, { tool_calls: [{ index: 0, type: 'function', id: 'edit_1', function: {
        name: 'propose_edit',
        arguments: JSON.stringify({ before: 'return 0', replacement: 'return 0;', explanation: '返回语句末尾需要分号。' }),
      } }] });
      finish(res, 'tool_calls');
    } else if (context && ['流式测试', '取消测试'].includes(context.question)) {
      if (context.question === '流式测试') chunk(res, { reasoning: '核对输入' });
      else chunk(res, { content: '取消前的回复' });
      held.set(context.question, res);
      res.on('close', () => held.delete(context.question));
    } else {
      const answer = context?.latestRun?.runtimeFailure ? '来自 GDB 的崩溃' : context?.latestRun ? '来自编译器的诊断' : '普通问答结果';
      chunk(res, { content: context?.selection ? '选区讲解结果' : answer });
      finish(res);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = (server.address() as { port: number }).port;
  const endpoint = 'http://127.0.0.1:' + port + '/v1';
  const executablePath = process.env.CODEMENTOR_TEST_EXECUTABLE;
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && name !== 'ELECTRON_RUN_AS_NODE') env[name] = value;
  }
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  let debugConsolePid: number | undefined;
  try {
    app = await _electron.launch({ executablePath, args: [...(executablePath ? [] : [path.resolve('.')]), '--user-data-dir=' + profile, '--study-condition=control'], env });
    const page = await app.firstWindow();
    const rendererErrors: string[] = [];
    page.on('pageerror', error => rendererErrors.push(error.message));
    await app.evaluate(({ dialog }, directory) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [directory] })) as typeof dialog.showOpenDialog;
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
    }, project);
    await page.getByRole('button', { name: '打开工程', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'main.cpp' })).toBeVisible();
    await page.getByRole('button', { name: '学习记录', exact: true }).click();
    const emptyStudy = path.join(temp,'empty-study.jsonl');
    await app.evaluate(({dialog},filePath)=>{
      dialog.showSaveDialog = (async()=>({canceled:false,filePath})) as typeof dialog.showSaveDialog;
    },emptyStudy);
    await page.getByRole('button',{name:'导出研究日志'}).click();
    await expect.poll(()=>fs.readFile(emptyStudy,'utf8').catch(()=>null)).toBe('');
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: '启用行为辅导' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: '参与课堂行为同步' })).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: '参与课堂行为同步' })).not.toBeChecked();
    await page.getByRole('button', { name: '完成', exact: true }).click();
    await page.getByRole('button', { name: '教学 AI', exact: true }).click();
    await page.getByRole('button', { name: '配置模型', exact: true }).click();
    await page.getByLabel('API 基础地址').fill(endpoint);
    await page.getByLabel('模型名称').fill('tutor-test');
    await page.getByLabel('API Key', { exact: true }).fill('test-secret');
    await page.getByRole('button', { name: '保存模型配置' }).click();
    await expect(page.getByText('tutor-test', { exact: true })).toBeVisible();
    expect(await fs.readFile(path.join(profile, 'tutor-config.json'), 'utf8')).not.toContain('test-secret');
    expect(await page.evaluate(() => window.desktop.tutorConfig())).toEqual({ ok: true, value: { endpoint, model: 'tutor-test', protocol: 'openai-completions', hasKey: true } });

    const ask = page.getByRole('textbox', { name: '向教学 AI 提问' });
    await ask.fill('流式测试');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const thinking = page.locator('.tutor-thinking');
    await expect(thinking.getByText('核对输入')).toBeVisible();
    await expect(thinking.locator('summary')).toHaveText('正在思考…');
    chunk(held.get('流式测试')!, { reasoning: '和输出' });
    await expect(thinking.getByText('核对输入和输出')).toBeVisible();
    chunk(held.get('流式测试')!, { content: '第一段回复' });
    await expect(page.getByText('第一段回复', { exact: true })).toBeVisible();
    await expect(thinking.getByText('核对输入和输出')).toBeHidden();
    await thinking.locator('summary').click();
    await expect(thinking.getByText('核对输入和输出')).toBeVisible();
    expect(requests[0]).toMatchObject({ auth: 'Bearer test-secret', url: '/v1/chat/completions',
      body: { model: 'tutor-test', stream: true, stream_options: { include_usage: true } } });
    expect(requests[0].body.tools?.map(tool => tool.function.name)).toEqual(['c11_sandbox']);
    expect(requests[0].body.messages[0].content).not.toContain('gcc -std=c11');
    expect(JSON.parse(requests[0].body.messages.at(-1)!.content)).toMatchObject({ file: 'main.cpp', code: original });
    chunk(held.get('流式测试')!, { content: '，已完成' });
    chunk(held.get('流式测试')!, {}, 'stop');
    held.get('流式测试')!.end('data: ' + JSON.stringify({
      choices: [], usage: { prompt_tokens: 1440, prompt_tokens_details: { cached_tokens: 256 },
        completion_tokens: 320, completion_tokens_details: { reasoning_tokens: 108 }, total_tokens: 1760 },
    }) + '\n\ndata: [DONE]\n\n');
    await expect(page.getByText('第一段回复，已完成', { exact: true })).toBeVisible();
    const stats = page.getByRole('group', { name: '本轮 Token 统计' });
    await expect(stats).toContainText(/\d+\.\d tok\/s/);
    await expect(stats).toContainText('输入 1,440');
    await expect(stats).toContainText('思考 108');
    await expect(stats).toContainText('输出 320');
    const originalStats = await stats.textContent();

    await page.locator('.monaco-editor').first().click({ position: { x: 155, y: 33 } });
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Shift+End');
    const addSelection = page.getByRole('button', { name: '把选中内容加入 AI 对话' });
    await expect(addSelection).toBeVisible();
    await addSelection.click();
    await expect(page.locator('.tutor-source-chip')).toContainText('选中代码 · main.cpp:1');
    await ask.fill('这行代码是怎么运行的？');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.getByText('选区讲解结果', { exact: true })).toBeVisible();
    const selected = JSON.parse(requests.at(-1)!.body.messages.at(-1)!.content);
    expect(selected.selection).toEqual({ text: original.trimEnd(), line: 1 });
    expect(selected.question).toBe('这行代码是怎么运行的？');
    expect(selected.learning).toMatchObject({ state: '回复后直接追问', metrics: { edits: 0, failures: 0 } });
    expect(selected).not.toHaveProperty('code');
    expect(requests.at(-1)!.body.messages.some(message => message.role === 'assistant' && message.content === '第一段回复，已完成')).toBe(true);
    expect(JSON.stringify(requests.at(-1)!.body)).not.toContain('核对输入和输出');

    await page.getByRole('button', { name: '编译', exact: true }).click();
    await expect(page.locator('.execution-state')).toContainText('编译失败', { timeout: 45000 });
    await page.locator('.monaco-editor').first().click({ position: { x: 155, y: 33 } });
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText('// try again');
    await page.getByRole('button', { name: '编译', exact: true }).click();
    await expect.poll(async () => (await fs.readFile(path.join(profile, 'events.jsonl'), 'utf8')).split('"type":"run.done"').length - 1).toBe(2);
    await expect(page.locator('.execution-state')).toContainText('编译失败');
    await ask.fill('/报错');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.getByText('来自编译器的诊断', { exact: true })).toBeVisible();
    const evidence = JSON.parse(requests.at(-1)!.body.messages.at(-1)!.content).latestRun;
    expect(evidence).toMatchObject({ verdict: 'compile-error', file: 'main.cpp' });
    expect(evidence.diagnostics[0]).toMatchObject({ line: 1, severity: 'error' });
    expect(evidence.diagnostics[0].message).toContain('expected');
    expect(JSON.parse(requests.at(-1)!.body.messages.at(-1)!.content).learning).toMatchObject({
      state: '修改后仍遇到失败', metrics: { buildChecks: 2, failures: 2, failedRechecks: 1 },
    });
    await expect(page.locator('.event-item').getByText('修改后仍遇到失败', { exact: true })).toBeVisible();
    const exportPath = path.join(temp, 'learning-export.json');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as typeof dialog.showSaveDialog;
    }, exportPath);
    await page.getByRole('button', { name: '导出 JSON' }).click();
    await expect.poll(() => fs.readFile(exportPath, 'utf8').catch(() => '')).toContain('"failedRechecks": 1');
    const exported = JSON.parse(await fs.readFile(exportPath, 'utf8'));
    expect(exported).toContainEqual(expect.objectContaining({ learning: expect.objectContaining({ nextAction: 'query' }) }));
    expect(JSON.stringify(exported)).not.toContain('// try again');
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await page.getByRole('checkbox', { name: '启用行为辅导' }).uncheck();
    await page.getByRole('button', { name: '完成', exact: true }).click();
    await page.getByRole('button', { name: '清除', exact: true }).click();
    await expect(page.getByText('尚无学习记录')).toBeVisible();
    await page.locator('.monaco-editor').first().click({ position: { x: 155, y: 33 } });
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Backspace');
    await expect.poll(() => fs.readFile(file, 'utf8')).toBe(original);

    await expect(page.getByRole('combobox', { name: '提示等级' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '获取提示' })).toHaveCount(0);

    await expect(page.getByRole('button', { name: '生成修改建议' })).toHaveCount(0);
    await ask.fill('/修改 补上缺失的分号');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const preview = page.getByRole('button', { name: '预览修改' });
    await expect(preview).toBeVisible();
    expect(requests.at(-1)!.body.tools?.map(tool => tool.function.name)).toEqual(['propose_edit']);
    for (const message of requests.at(-1)!.body.messages.filter(m => m.role === 'user')) {
      expect(JSON.parse(message.content)).not.toHaveProperty('learning');
    }
    await preview.click();
    await expect(page.locator('.monaco-diff-editor')).toBeVisible();
    await page.screenshot({ path: 'artifacts/tutor-preview.png' });
    expect(await fs.readFile(file, 'utf8')).toBe(original);
    await page.getByRole('button', { name: '取消预览' }).click();
    expect(await fs.readFile(file, 'utf8')).toBe(original);
    await preview.click();
    await page.getByRole('button', { name: '应用到编辑器' }).click();
    await expect.poll(() => fs.readFile(file, 'utf8')).toBe(original.replace('return 0', 'return 0;'));
    await preview.click();
    await expect(page.getByRole('alert').filter({ hasText: '代码已变更' })).toBeVisible();
    await expect(page.getByRole('button', { name: '解释报错' })).toHaveCount(0);
    await ask.fill('取消测试');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.getByText('取消前的回复', { exact: true })).toBeVisible();
    expect(JSON.parse(requests.at(-1)!.body.messages.at(-1)!.content)).not.toHaveProperty('latestRun');
    await page.getByRole('button', { name: '停止生成' }).click();
    await expect(page.getByText('已停止生成')).toBeVisible();
    await expect.poll(() => held.has('取消测试')).toBe(false);
    await page.locator('.monaco-editor').first().click({ position: { x: 155, y: 33 } });
    await page.keyboard.press('Control+z');
    await expect.poll(() => fs.readFile(file, 'utf8')).toBe(original);

    const studyRows = async () => (await fs.readFile(path.join(profile,'study-events.jsonl'),'utf8')).trim().split('\n').map(row=>JSON.parse(row));
    await expect.poll(async () => (await studyRows()).filter(r=>r.type==='study.patch').map(r=>r.patchUndone)).toEqual([false,true]);
    const audit = await studyRows();
    expect(audit.some(r=>r.type==='study.query' && !r.behaviorIncluded && r.tutorMode==='revision')).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain('return 0');
    const gdb = await page.evaluate(() => window.desktop.debuggerInfo());
    if (gdb.ok && gdb.value) {
      const debugEvents = await page.evaluateHandle(() => {
        const capture = { pid: undefined as number | undefined };
        const dispose = window.desktop.onRun(event => {
          if (event.kind === 'console') { capture.pid = event.consolePid; dispose(); }
        });
        return capture;
      });
      const crashing = 'int main() {\n  volatile int *pointer = nullptr;\n  return *pointer;\n}\n';
      await fs.writeFile(file, crashing);
      await page.getByRole('button', { name: '重新载入当前文件' }).click();
      await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('nullptr');
      await page.keyboard.press('F5');
      await expect(page.getByLabel('运行异常详情')).toContainText('SIGSEGV', { timeout: 45000 });
      debugConsolePid = await debugEvents.evaluate(capture => capture.pid);
      await debugEvents.dispose();
      await page.getByRole('button', { name: '折叠编译面板' }).click();
      const runStatus = page.locator('.status-bar .execution-state');
      await expect(runStatus).toContainText('运行异常');
      await runStatus.click();
      await expect(page.getByLabel('运行异常详情')).toContainText('SIGSEGV');
      await expect(page.getByLabel('调用栈')).toContainText('main.cpp:3');
      await page.bringToFront();
      await page.keyboard.press('Shift+F5');
      await expect(page.locator('.status-bar')).toContainText('行 3');
      await ask.fill('/报错');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect(page.getByText('来自 GDB 的崩溃', { exact: true })).toBeVisible();
      const crash = JSON.parse(requests.at(-1)!.body.messages.at(-1)!.content);
      expect(crash.latestRun).toMatchObject({
        action: 'debug', lastOperation: 'locate-crash', locatedFrame: { file: 'main.cpp', line: 3 },
        verdict: 'runtime-error', runtimeFailure: { source: 'gdb', signal: 'SIGSEGV', stack: expect.arrayContaining([expect.objectContaining({ file: 'main.cpp', line: 3 })]) },
      });
      expect(crash.code).toContain('nullptr');
    }

    await page.reload();
    expect(await page.evaluate(() => window.desktop.tutorConfig())).toEqual({ ok: true, value: { endpoint, model: 'tutor-test', protocol: 'openai-completions', hasKey: true } });
    await page.getByRole('button', { name: '教学 AI', exact: true }).click();
    await page.getByRole('button', { name: '历史对话', exact: true }).click();
    await page.getByRole('region', { name: '历史对话' }).getByRole('button', { name: /流式测试/ }).click();
    await expect(stats).toHaveText(originalStats!);
    const codeAttachment = page.locator('.tutor-attachment').filter({ hasText: '当前代码 · main.cpp' }).first();
    const excerptAttachment = page.locator('.tutor-attachment').filter({ hasText: '选中代码 · main.cpp:1' });
    for (const attachment of [codeAttachment, excerptAttachment]) {
      await expect(attachment.locator('pre')).toHaveCount(0);
      await attachment.locator('summary').click();
      await expect(attachment.locator('pre')).toContainText(original.trim());
      await expect(attachment.locator('code [class^="mtk"]').filter({ hasText: 'int' }).first()).toBeVisible();
      await attachment.locator('summary').click();
      await expect(attachment.locator('pre')).toHaveCount(0);
    }
    await page.getByRole('button', { name: '新建对话' }).click();
    // Reload leaves the workspace closed. Reopen the C++ file for the unbuffered Responses path.
    await page.getByRole('button', { name: '打开工程', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'main.cpp' })).toBeVisible();
    await page.getByRole('button', { name: '配置 AI 模型' }).click();
    await page.getByLabel('API 类型').selectOption('openai-responses');
    await page.getByRole('button', { name: '保存模型配置' }).click();
    await ask.fill('Responses 接口测试');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.getByText('Responses 流式回复', { exact: true })).toBeVisible();
    const renderedMath = page.locator('.tutor-markdown');
    await expect(renderedMath.locator('.katex')).toHaveCount(1);
    await expect(page.getByRole('button', { name: '停止生成' })).toBeVisible();
    const mathResponse = held.get('math')!;
    responsesEvent(mathResponse, 'response.output_text.delta', { output_index: 0, content_index: 0, delta: mathEnd });
    const longTail = '\n\n' + '长回复测试。'.repeat(5500) + '\n\n长回复已完整接收';
    responsesEvent(mathResponse, 'response.output_text.delta', { output_index: 0, content_index: 0, delta: longTail });
    const output = { ...messageItem, content: [{ type: 'output_text', text: mathStart + mathEnd + longTail, annotations: [] }] };
    responsesEvent(mathResponse, 'response.output_item.done', { output_index: 0, item: output });
    responsesEvent(mathResponse, 'response.completed', { response: { id: 'resp_test', status: 'completed', output: [output],
      usage: { input_tokens: 472, input_tokens_details: { cached_tokens: 448 }, output_tokens: 2378,
        output_tokens_details: { reasoning_tokens: 609 }, total_tokens: 3459 },
    } });
    mathResponse.end();
    await expect(renderedMath.locator('.katex')).toHaveCount(4);
    await expect(renderedMath.locator('.katex-display')).toHaveCount(2);
    await expect(renderedMath.locator('pre code')).toContainText('// 保留 \\(x\\) 和 $y$ 的原文');
    const keyword = renderedMath.locator('pre code [class^="mtk"]').filter({ hasText: /^int$/ });
    const comment = renderedMath.locator('pre code [class^="mtk"]').filter({ hasText: /保留/ });
    await expect(keyword).toBeVisible();
    expect(await keyword.evaluate(node => getComputedStyle(node).color)).not.toEqual(await comment.evaluate(node => getComputedStyle(node).color));
    await expect(renderedMath.getByRole('table')).toBeVisible();
    await expect(page.getByRole('button', { name: '停止生成' })).toHaveCount(0);
    await page.screenshot({ path: 'artifacts/tutor-math.png' });
    expect(responsesRequests).toHaveLength(1);
    expect(responsesRequests[0]).toMatchObject({
      auth: 'Bearer test-secret', body: { model: 'tutor-test', stream: true, store: false },
    });
    expect(JSON.stringify(responsesRequests[0].body.input)).toContain('Responses 接口测试');
    for (const { body } of [...requests, ...responsesRequests]) {
      expect(body).not.toHaveProperty('max_tokens');
      expect(body).not.toHaveProperty('max_completion_tokens');
      expect(body).not.toHaveProperty('max_output_tokens');
    }
    await expect(renderedMath).toContainText('长回复已完整接收');
    await expect(stats).toContainText('输入 472');
    await expect(stats).toContainText('思考 609');
    await expect(stats).toContainText('输出 2,378');
    await page.getByRole('button', { name: '新建对话' }).click();
    await page.getByRole('button', { name: '历史对话' }).click();
    await page.getByRole('region', { name: '历史对话' }).getByRole('button', { name: /Responses 接口测试/ }).click();
    await expect(renderedMath).toContainText('长回复已完整接收');
    await expect(thinking.locator('summary')).toHaveText('思考摘要');
    await thinking.locator('summary').click();
    await expect(thinking.getByText('检查题目样例')).toBeVisible();
    await expect(stats).toContainText('输出 2,378');
    expect(await page.evaluate(() => window.desktop.tutorConfig())).toEqual({ ok: true, value: { endpoint, model: 'tutor-test', protocol: 'openai-responses', hasKey: true } });
    expect(rendererErrors).toEqual([]);
  } finally {
    if (debugConsolePid) {
      try { process.kill(debugConsolePid); } catch { /* The test console may already be closed. */ }
    }
    if (app) await app.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (!path.resolve(temp).startsWith(path.resolve(os.tmpdir()) + path.sep + 'codementor-tutor-')) throw new Error('Unsafe test cleanup');
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('Pi history survives restart, edits fork earlier turns and confirmed clear removes only the active conversation', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-chat-'));
  const modelRequests: ModelRequest['messages'][] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    modelRequests.push(body.messages.map(({ role, content }: { role: string; content: string | { text: string }[] }) =>
      ({ role, content: typeof content === 'string' ? content : content.map(part => part.text).join('') })));
    const { question } = JSON.parse(modelRequests.at(-1)!.at(-1)!.content);
    if (question === '本次重发失败') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'fixture unavailable' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, finish_reason] of [[{ content: '回答 ' + question }, null], [{}, 'stop']]) {
      res.write('data: ' + JSON.stringify({
        id: 'history-test', object: 'chat.completion.chunk', created: 1, model: 'history-test',
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const executablePath = process.env.CODEMENTOR_TEST_EXECUTABLE;
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
    entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined));
  const launch = () => _electron.launch({ executablePath,
    args: [...(executablePath ? [] : [path.resolve('.')]), '--user-data-dir=' + profile], env });
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch();
    let page = await app.firstWindow();
    const endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
    expect(await page.evaluate(endpoint => window.desktop.tutorConfig({ endpoint, model: 'history-test' }), endpoint)).toMatchObject({ ok: true });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const input = () => page.getByRole('textbox', { name: '向教学 AI 提问' });
    const turn = (question: string) => page.locator('.tutor-turn').filter({ has: page.locator('.tutor-question').getByText(question, { exact: true }) });
    const history = () => page.getByRole('region', { name: '历史对话' });
    async function send(question: string, editing = false) {
      await input().fill(question);
      await button(editing ? '编辑并重发' : '发送').click();
      await expect(turn(question).getByText('回答 ' + question)).toBeVisible();
      await expect(button('历史对话')).toBeEnabled();
    }
    await button('教学 AI').click();
    await button('历史对话').click();
    await expect(history()).toContainText('还没有保存的对话');
    await button('返回当前对话').click();
    await send('基础问题');
    await send('旧的追问');
    await send('旧分支后续');
    await button('新建对话').click();
    await expect(page.getByLabel('AI 对话')).not.toContainText('基础问题');
    await send('独立问题');
    expect(modelRequests.at(-1)!.map(message => message.role)).toEqual(['system', 'user']);

    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await button('教学 AI').click();
    await button('历史对话').click();
    await expect(history().getByRole('listitem')).toHaveCount(2);
    await history().getByRole('button', { name: /基础问题/ }).click();
    await expect(turn('旧分支后续')).toBeVisible();
    await input().fill('保留草稿');
    await turn('旧的追问').getByRole('button', { name: '编辑提问' }).click();
    await expect(input()).toHaveValue('旧的追问');
    await button('取消编辑').click();
    await expect(input()).toHaveValue('保留草稿');
    await turn('旧的追问').getByRole('button', { name: '编辑提问' }).click();
    await input().fill('本次重发失败');
    await button('编辑并重发').click();
    await expect(page.getByRole('alert')).toContainText('模型没有返回可用回复');
    await expect(turn('旧分支后续')).toBeVisible();
    await expect(input()).toHaveValue('本次重发失败');
    await send('修改后的追问', true);
    await expect(turn('基础问题')).toBeVisible();
    await expect(turn('旧的追问')).toHaveCount(0);
    await expect(turn('旧分支后续')).toHaveCount(0);
    expect(JSON.parse(modelRequests[0][1].content)).toMatchObject({ question: '基础问题', learning: expect.any(Object) });
    expect(modelRequests.at(-1)!.slice(1, -1)).toEqual([
      modelRequests[0][1], { role: 'assistant', content: '回答 基础问题' },
    ]);
    await send('新分支后续');
    expect(JSON.stringify(modelRequests.at(-1))).toContain('修改后的追问');
    expect(JSON.stringify(modelRequests.at(-1))).not.toContain('旧的追问');
    await button('历史对话').click();
    await expect(history().getByRole('listitem')).toHaveCount(3);
    await history().getByRole('button', { name: /基础问题/ }).click();
    await expect(turn('旧分支后续')).toBeVisible();
    await turn('基础问题').getByRole('button', { name: '编辑提问' }).click();
    await send('重写首问', true);
    expect(modelRequests.at(-1)!.map(message => message.role)).toEqual(['system', 'user']);
    await expect(turn('基础问题')).toHaveCount(0);
    await app.evaluate(({ dialog }) => {
      let attempts = 0;
      dialog.showMessageBox = (async () => ({ response: attempts++, checkboxChecked: false })) as typeof dialog.showMessageBox;
    });
    await button('清空对话').click();
    await expect(button('清空对话')).toBeEnabled();
    await expect(turn('重写首问')).toBeVisible();
    await button('清空对话').click();
    await expect(turn('重写首问')).toHaveCount(0);
    await button('历史对话').click();
    await expect(history().getByRole('listitem')).toHaveCount(3);
    await expect(history()).not.toContainText('重写首问');
    await expect(history()).toContainText('修改后的追问');
    await expect(history()).toContainText('独立问题');
    await expect(history()).toContainText('基础问题');
  } finally {
    await app?.close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (!path.resolve(profile).startsWith(path.resolve(os.tmpdir()) + path.sep + 'codementor-chat-')) throw new Error('Unsafe test cleanup');
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
