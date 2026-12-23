import { test, expect, _electron as electron } from '@playwright/test';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { OJ_HOME, type OjTutorContext } from '../../shared/oj';
import { normalizeLines } from '../../shared/tutor';
import { learningUploadUrl } from '../../shared/learning-upload';

test('OJ submits the editor buffer and sends only the selected problem and own verdict to the tutor', async () => {
  const account = 'student-test';
  const secret = 'temporary-fixture-password';
  const received: URLSearchParams[] = [];
  const modelRequests: { role: string; content: string }[][] = [];
  const accountCookie = 'oj_session=authenticated';
  let resultReads = 0;
  let imageReads = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1');
    const end = url.pathname.split('/').at(-1);
    const loggedIn = request.headers.cookie?.includes(accountCookie);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    if (url.pathname === '/v1/chat/completions') {
      const { messages } = JSON.parse(raw) as { messages: { role: string; content: string | { text: string }[] }[] };
      modelRequests.push(messages.map(entry => ({ ...entry, content: typeof entry.content === 'string' ? entry.content : entry.content.map(part => part.text).join('') })));
      const chunk = (delta: object, finish_reason: string | null) => 'data: ' + JSON.stringify({
        id: 'oj-tutor-test', object: 'chat.completion.chunk', created: 1, model: 'oj-tutor-test',
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n';
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const answer = modelRequests.length === 2 ? '先查哪个阶段？\n[[选项:编译阶段|运行阶段]]' : '已收到教学上下文。';
      return response.end(chunk({ content: answer }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
    }
    const body = new URLSearchParams(raw);
    const profile = loggedIn ? `<a href="userinfo.php?user=${account}">[${account}]</a><a href="logout.php">注销</a>` : '<a href="loginpage.php">登录</a>';
    const html = (main: string) => {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(`<!doctype html><div id=profile>${profile}</div><div id=main>${main}</div>`);
    };
    if (end === 'loginpage.php') {
      response.setHeader('Set-Cookie', 'oj_session=visitor; Path=/JudgeOnline/');
      return html('<form method="post" action="login.php"><input type="hidden" name="token" value="login-csrf"><input name="user_id"><input type="password" name="password"></form>');
    }
    if (end === 'login.php') {
      if (request.headers.cookie?.includes('oj_session=visitor') && body.get('user_id') === account && body.get('password') === secret && body.get('token') === 'login-csrf') {
        response.setHeader('Set-Cookie', accountCookie + '; Path=/JudgeOnline/; HttpOnly');
      }
      return html('');
    }
    if (end === 'logout.php') {
      response.setHeader('Set-Cookie', 'oj_session=; Path=/JudgeOnline/; Max-Age=0');
      return html('');
    }
    if (end === 'problemset.php') {
      const rows = url.searchParams.get('search') === 'sum'
        ? '<tr><td></td><td>1001</td><td><a href="problem.php?id=1001">Sum of two</a></td></tr>'
        : '<tr><td></td><td>1000</td><td><a href="problem.php?id=1000">Practice A</a></td></tr>';
      return html(`<a href="problemset.php?page=2">2</a><table id=problemset>${rows}</table>`);
    }
    if (end === 'contest.php') {
      const cid = url.searchParams.get('cid');
      if (cid === '501') return html('<h3>Contest - Private</h3><p>Not Invited!</p>');
      if (cid === '502') return html(`<h3>Contest - 第11周课后练习题</h3>Start Time: 2026-11-26 09:50:00 End Time: 2026-12-03 23:59:00
        <table><tr><td></td><td>1000 Problem A</td><td><a href="problem.php?cid=502&pid=0">Practice A</a></td></tr>
        <tr><td></td><td>Problem B</td><td><a href="problem.php?cid=502&pid=1">Practice B</a></td></tr>
        <tr><td></td><td>Problem C</td><td><a href="problem.php?cid=502&pid=2">Practice C</a></td></tr></table>`);
      return html('<table><tr><td>501</td><td><a href="contest.php?cid=501">第11周私有作业</a></td><td>Running</td><td>Private</td></tr><tr><td>502</td><td><a href="contest.php?cid=502">第11周课后练习题</a></td><td>Running</td><td>Public</td></tr></table>');
    }
    if (end === 'problem.php') {
      const pid = url.searchParams.get('pid');
      const query = url.searchParams.has('cid') ? `cid=502&pid=${pid}&langmask=126` : `id=${url.searchParams.get('id')}`;
      const title = pid === '1' ? 'Practice B' : pid === '2' ? 'Practice C' : 'Practice A';
      const status = pid === '1' ? '<a href="problemstatus.php?id=1001">状态</a>' : '';
      const picture = title === 'Practice A' ? '<img src="pic.png" alt="题面图" onerror="window.ojInjected=1">' : '';
      return html(`<center><h2>${title}</h2>时间限制: 1 Sec 内存限制: 32 MB [<a href="submitpage.php?${query}">提交</a>]${status}</center>
        <h2>题目描述</h2><div class=content><p>Compute <strong>a + b</strong>.</p>${picture}<script>window.ojInjected=1</script></div>
        <h2>输入</h2><div class=content>两个整数</div><h2>输出</h2><div class=content>两个整数的和</div>
        <h2>样例输入</h2><div class=content><span class=sampledata>1 2\n</span></div>
        <h2>样例输出</h2><div class=content><span class=sampledata>3\n</span></div>
        <h2>提示</h2><div class=content>注意边界</div><h2>来源</h2><div class=content>测试题库</div>`);
    }
    if (end === 'pic.png') {
      imageReads++;
      response.setHeader('Content-Type', 'image/png');
      return response.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ2cAAAAASUVORK5CYII=', 'base64'));
    }
    if (end === 'submitpage.php') {
      if (!loggedIn) return html('Please Login First');
      return html('<form method="post" action="submit.php"><input type="hidden" name="cid" value="502"><input type="hidden" name="pid" value="0"><input type="hidden" name="token" value="submit-csrf"><textarea name="source"></textarea><select name="language"><option value="0">C</option><option value="6">Python</option></select></form>');
    }
    if (end === 'submit.php') {
      if (!loggedIn) return html('Please Login First');
      received.push(body);
      response.writeHead(302, { Location: `./status.php?cid=502&user_id=${account}` });
      return response.end();
    }
    if (end === 'status.php') {
      if (!loggedIn) return html('Please Login First');
      const row = (id: number, user: string, verdict: string) => `<tr><td>${id}</td><td>${user}</td><td><a href="problem.php?cid=502&pid=0">A</a></td><td>${verdict}</td><td>756</td><td>4</td><td>C</td><td>120 B</td><td>2026-11-27 15:00:00</td></tr>`;
      const newRow = received.length ? row(2501, account, ++resultReads < 3 ? '等待' : '正确') : '';
      return html(`<table>${row(9998, 'other-account', '正确')}${newRow}${row(2500, account, '<a href="ceinfo.php?sid=2500">编译错误</a>')}</table>`);
    }
    if (end === 'ceinfo.php' && loggedIn) return html('<pre>missing semicolon</pre>');
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const fixtureOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-oj-e2e-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined)) as Record<string, string>;
    const executablePath = process.env.CODEMENTOR_TEST_EXECUTABLE;
    app = await electron.launch({ executablePath, args: [...(executablePath ? [] : [path.resolve('.')]), `--user-data-dir=${data}`], env });
    await app.evaluate((_, { host, redirectTo, uploadUrl }) => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.href === uploadUrl) return Promise.resolve(new Response(null, { status: 204, headers: { 'X-CodeMentor-Learning': '1' } }));
        return originalFetch(url.origin === host ? redirectTo + url.pathname + url.search : input, init);
      };
    }, { host: new URL(OJ_HOME).origin, redirectTo: fixtureOrigin, uploadUrl: learningUploadUrl });
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '校内 OJ', exact: true }).click();
    await expect(page.getByRole('button', { name: /1000 Practice A/ })).toBeVisible();
    await page.getByRole('searchbox', { name: '搜索 OJ 题目' }).fill('sum');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await expect(page.getByRole('button', { name: /1001 Sum of two/ })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'OJ 账号' })).toHaveCount(0);
    await page.getByRole('button', { name: /1001 Sum of two/ }).click();
    await expect(page.getByRole('button', { name: '提交当前文件' })).toBeDisabled();
    await page.locator('.oj-submit-locked').hover();
    await expect(page.getByRole('tooltip')).toHaveText('未登录 OJ，请先登录后提交');
    await expect(page.getByRole('complementary', { name: 'OJ 题面' }).getByRole('img', { name: '题面图' }))
      .toHaveAttribute('src', /^data:image\/png;base64,/);
    await page.getByRole('button', { name: '展开 OJ 登录' }).click();
    await page.getByRole('textbox', { name: 'OJ 账号' }).fill(account);
    await page.locator('[aria-label="OJ 密码"]').fill('incorrect');
    await page.getByRole('button', { name: '登录 OJ' }).click();
    await expect(page.getByRole('alert')).toContainText('OJ 未接受登录');
    await expect(page.locator('[aria-label="OJ 密码"]')).toHaveValue('');
    await page.locator('[aria-label="OJ 密码"]').fill(secret);
    await page.getByRole('button', { name: '登录 OJ' }).click();
    await expect(page.getByRole('button', { name: '退出 OJ' })).toBeVisible();
    await page.getByRole('button', { name: '竞赛', exact: true }).click();
    await page.getByRole('button', { name: /第11周私有作业/ }).click();
    await expect(page.getByRole('alert')).toContainText('当前账号未获邀');
    await page.getByRole('searchbox', { name: '筛选竞赛' }).fill('502');
    await expect(page.getByRole('button', { name: /第11周私有作业/ })).toHaveCount(0);
    await page.getByRole('button', { name: /第11周课后练习题/ }).click();
    const statement = page.getByRole('complementary', { name: 'OJ 题面' });
    await page.getByRole('button', { name: /C.*Practice C/ }).click();
    await expect(statement.getByRole('heading', { name: 'Practice C' })).toBeVisible();
    await expect(statement.getByRole('button', { name: '打开解题文件' })).toBeDisabled();
    await page.getByRole('button', { name: /B.*Practice B/ }).click();
    await expect(statement.getByText('题库 #1001', { exact: false })).toBeVisible();
    await expect(page.getByRole('button', { name: 'B #1001 Practice B', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'A #1000 Practice A', exact: true }).click();
    await expect(statement.getByRole('heading', { name: 'Practice A' })).toBeVisible();
    await expect(statement.getByText('题库 #1000', { exact: false })).toBeVisible();
    const outlinedSections = statement.locator('.oj-section > .oj-section-content');
    await expect(outlinedSections).toHaveCount(5);
    for (const content of await outlinedSections.all()) await expect(content).toHaveCSS('border-top-width', '1px');
    await expect(statement.getByRole('img', { name: '题面图' })).toHaveAttribute('src', /^data:image\/png;base64,/);
    expect(imageReads).toBe(2);
    expect(await page.evaluate(() => Reflect.get(window, 'ojInjected'))).toBeUndefined();
    await expect(statement.locator('img')).not.toHaveAttribute('onerror');
    await expect(statement.getByRole('combobox', { name: '解题文件语言' })).toHaveValue('c');
    await statement.getByRole('button', { name: '打开解题文件' }).click();
    await expect(page.getByRole('tab', { name: 'oj-1000.c' })).toBeVisible();
    const source = '#include <stdio.h>\nint main(void) { printf("3\\n"); return 0; }\n';
    await page.locator('.monaco-editor').first().click({ position: { x: 100, y: 36 } });
    await page.keyboard.insertText(source);
    await statement.getByRole('button', { name: '载入样例' }).click();
    await expect(page.getByRole('textbox', { name: '标准输入' })).toHaveValue('1 2\n');
    await expect(page.getByRole('textbox', { name: '预期输出' })).toHaveValue('3\n');
    expect(await page.evaluate(endpoint => window.desktop.tutorConfig({ endpoint, model: 'oj-tutor-test' }), fixtureOrigin + '/v1')).toMatchObject({ ok: true });
    await statement.getByRole('button', { name: '问 AI', exact: true }).click();
    const tutor = page.getByRole('complementary', { name: '教学 AI 侧栏' });
    const switcher = page.getByRole('navigation', { name: '右侧面板' });
    const attachment = tutor.getByRole('checkbox', { name: '附上 OJ 上下文' });
    await expect(attachment).toBeChecked();
    await expect(tutor.getByRole('textbox', { name: '向教学 AI 提问' })).toHaveValue('');
    const prompts = tutor.getByRole('group', { name: '快捷提问与回答' });
    await expect(prompts.getByRole('button')).toHaveText(['读懂题意', '手推样例', '找边界']);
    await expect(statement).toBeHidden();
    expect(modelRequests).toHaveLength(0);
    const readContext = (index: number) => JSON.parse(modelRequests[index].at(-1)!.content) as { oj?: OjTutorContext; code?: string; codeRef?: string };
    await prompts.getByRole('button', { name: '读懂题意' }).click();
    await expect(tutor.getByLabel('AI 对话')).toContainText('已收到教学上下文。');
    const worksheetContext = readContext(0);
    expect(worksheetContext).toMatchObject({ question: expect.stringContaining('等我回答') });
    await expect(prompts.getByRole('button', { name: '再拆小一步' })).toBeVisible();
    expect(modelRequests[0][0].content).toContain('只用 C 语言（ISO C11）');
    expect(modelRequests[0][0].content).toContain('gcc -std=c11');
    expect(worksheetContext.oj?.problem).toMatchObject({
      ref: { contestId: 502, index: 0 }, title: 'Practice A',
      limits: expect.stringContaining('32 MB'), statement: expect.stringContaining('Compute a + b.'),
      samples: [{ input: '1 2\n', output: '3\n' }],
    });
    expect(worksheetContext.oj?.submission).toBeUndefined();
    expect(normalizeLines(worksheetContext.code ?? '')).toBe(source);
    const narrowWorkflow = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const width = window.getBounds().width;
      window.setSize(900, 650);
      return width;
    });
    await expect.poll(() => page.locator('.main-workbench').evaluate(main => main.getBoundingClientRect().width)).toBeGreaterThan(340);
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 950), narrowWorkflow);
    await switcher.getByRole('button', { name: '题面', exact: true }).click();
    await expect(tutor).toBeHidden();
    await statement.getByRole('button', { name: '提交当前文件' }).click();
    const dialog = page.getByRole('dialog', { name: '提交到校内 OJ' });
    await expect(dialog).toContainText('竞赛 #502 · A');
    await expect(dialog).toContainText('题库 #1000');
    await expect(dialog).toContainText('oj-1000.c');
    await expect(dialog.getByRole('combobox', { name: 'OJ 提交语言' })).toHaveValue('0');
    expect(received).toHaveLength(0);
    await dialog.getByRole('button', { name: '确认提交' }).click();
    await expect(statement.getByRole('status')).toContainText('正确', { timeout: 12000 });
    expect(received).toHaveLength(1);
    expect(Object.fromEntries(received[0])).toEqual({ cid: '502', pid: '0', token: 'submit-csrf', language: '0', source: source.replaceAll('\n', '\r\n') });
    await page.getByRole('button', { name: 'OJ 正确', exact: true }).click();
    const history = page.getByRole('complementary', { name: 'OJ 判题记录' });
    await expect(history).toContainText('#2501');
    await expect(history).not.toContainText('#9998');
    await history.getByRole('button', { name: '诊断详情', exact: true }).click();
    await expect(history).toContainText('missing semicolon');
    await history.locator('.oj-history-row').filter({ hasText: '#2500' }).getByRole('button', { name: '解释判题' }).click();
    await expect(attachment).toBeChecked();
    await expect(tutor.getByText(/判题 #2500/)).toBeVisible();
    expect(modelRequests).toHaveLength(1);
    await prompts.getByRole('button', { name: '读懂判题' }).click();
    await expect(tutor.getByLabel('AI 对话')).toContainText('先查哪个阶段？');
    await expect(tutor.getByLabel('AI 对话')).not.toContainText('[[选项');
    await expect(prompts.getByRole('button', { name: '还不确定' })).toBeVisible();
    await expect(tutor.getByRole('button', { name: '验证猜想' })).toBeVisible();
    const judgedContext = readContext(1);
    expect(modelRequests[1][0].content).toContain('gcc -std=c11');
    expect(judgedContext.code).toBeUndefined();
    expect(judgedContext.codeRef).toBe('previous');
    expect(judgedContext.oj?.problem).toMatchObject({ problemRef:'previous', problemId:1000 });
    expect(judgedContext.oj?.problem.statement).toBeUndefined();
    expect(judgedContext.oj?.problem.samples).toBeUndefined();
    expect(modelRequests[1][1]).toEqual(modelRequests[0][1]);
    expect(judgedContext).toMatchObject({
      oj: { problem: { ref: { contestId: 502, index: 0 } },
        submission: { id: 2500, verdict: '编译错误', diagnostics: 'missing semicolon' } },
    });
    for (const message of [account, secret, accountCookie, 'ojInjected', 'other-account']) {
      expect(JSON.stringify(modelRequests)).not.toContain(message);
    }
    await expect(tutor.getByRole('button', { name: '历史对话' })).toBeEnabled();
    const denied = await page.evaluate(() => window.desktop.tutorAsk({ id: 'foreign-submission', mode: 'chat', question: '解释判题',
      oj: { problem: { contestId: 502, index: 0 }, submissionId: 9998 } }));
    expect(denied).toMatchObject({ ok: false, error: expect.stringContaining('当前账号') });
    expect(modelRequests).toHaveLength(2);
    await attachment.uncheck();
    await tutor.getByRole('button', { name: '移除本次代码附件' }).click();
    await tutor.getByRole('textbox', { name: '向教学 AI 提问' }).fill('另一个普通问题');
    await tutor.getByRole('button', { name: '发送', exact: true }).click();
    await expect(tutor.getByLabel('AI 对话').getByText('已收到教学上下文。')).toHaveCount(1);
    expect(readContext(2).oj).toBeUndefined();
    expect(readContext(2).code).toBeUndefined();
    expect(modelRequests[2][0].content).toContain('gcc -std=c11');
    expect(modelRequests[2].map(entry => entry.role)).toEqual(['system', 'user']);
    await expect(tutor.getByRole('button', { name: '历史对话' })).toBeEnabled();
    const scopes = await page.evaluate(async () => ({
      regular: await window.desktop.tutorHistory(),
      exercise: await window.desktop.tutorHistory({ contestId: 502, index: 0 }),
    }));
    expect(scopes.regular).toMatchObject({ ok: true, value: [expect.objectContaining({ title: '另一个普通问题' })] });
    expect(scopes.exercise).toMatchObject({ ok: true, value: [expect.objectContaining({ title: expect.stringContaining('读懂题意') })] });
    if (!scopes.exercise.ok) throw new Error(scopes.exercise.error);
    const exerciseChat = scopes.exercise.value[0].id;
    expect(await page.evaluate(id => window.desktop.tutorOpen(id), exerciseChat)).toMatchObject({ ok: false });
    const archive = await page.evaluate(() => window.desktop.tutorArchive());
    expect(archive).toMatchObject({ ok: true, value: [
      expect.objectContaining({ title: '另一个普通问题' }),
      expect.objectContaining({ id: exerciseChat, context: expect.stringContaining('竞赛 #502 A'), cwd: path.join(data, 'OJ 练习'), problemKey: 'c502-0' }),
    ] });
    if (!archive.ok) throw new Error(archive.error);
    const { id, scopeKey } = archive.value.find(item => item.id === exerciseChat)!;
    await tutor.getByRole('button', { name: '历史对话' }).click();
    await tutor.getByRole('region', { name: '历史对话' }).getByRole('button', { name: /竞赛 #502 A/ }).click();
    await expect(tutor.getByLabel('AI 对话')).toContainText('先查哪个阶段？');
    await expect(prompts).toHaveCount(0);
    await expect(tutor.locator('.tutor-archive-target code').first()).toContainText(data);
    await tutor.getByRole('button', { name: '检查当前位置并继续' }).click();
    await expect(tutor.getByRole('textbox', { name: '向教学 AI 提问' })).toBeVisible();
    await expect(tutor.getByLabel('AI 对话')).toContainText('我想先读懂题意');
    await prompts.getByRole('button', { name: '编译阶段' }).click();
    await expect(tutor.getByLabel('AI 对话').getByText('已收到教学上下文。')).toHaveCount(2);
    expect(readContext(3)).toMatchObject({ question: '我猜是“编译阶段”。', oj: { submission: { id: 2500 } } });
    expect(modelRequests[3][0].content).toContain('L1_HINT');
    await page.getByRole('button', { name: '题库', exact: true }).click();
    const search = page.getByRole('searchbox', { name: '搜索 OJ 题目' });
    await search.fill('1000');
    await search.press('Enter');
    await expect(statement.getByText('题库 #1000', { exact: true })).toBeVisible();
    await statement.getByRole('combobox', { name: '解题文件语言' }).selectOption('c');
    await statement.getByRole('button', { name: '打开解题文件' }).click();
    await expect(page.getByRole('tab', { name: 'oj-1000.c' })).toHaveCount(1);
    await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('printf');
    await expect(page.getByRole('tab', { name: /oj-502-/ })).toHaveCount(0);
    await page.getByRole('button', { name: '退出 OJ' }).click();
    await expect(page.getByRole('button', { name: '展开 OJ 登录' })).toBeVisible();
    await expect(attachment).toHaveCount(0);
    await expect(history).toHaveCount(0);
    expect(await page.evaluate(item => window.desktop.tutorArchiveOpen(item), { id, scopeKey })).toMatchObject({ ok: false });
    expect(await page.evaluate(item => window.desktop.tutorArchiveResume(item, {contestId:502, index:0}), {id,scopeKey})).toMatchObject({ok:false});
    await fs.unlink(path.join(data, 'tutor-sessions', scopeKey, 'scope.json'));
    const anonymous = await page.evaluate(async id => {
      const ref = { contestId: 502, index: 0 };
      const problem = await window.desktop.oj.problem(ref);
      return { problem, history: await window.desktop.tutorHistory(ref), open: await window.desktop.tutorOpen(id, ref) };
    }, exerciseChat);
    expect(anonymous).toMatchObject({ problem: { ok: true }, history: { ok: true, value: [] }, open: { ok: false } });
    // A conversation started from oj-1000.c before login should still be usable after login.
    await tutor.getByRole('button', { name: '是这道题' }).click();
    await tutor.getByLabel('向教学 AI 提问').fill('未登录时的问题');
    await tutor.getByRole('button', { name: '发送', exact: true }).click();
    await expect(tutor.getByLabel('AI 对话')).toContainText('已收到教学上下文。');
    const guest = await page.evaluate(async () => {
      const archive = await window.desktop.tutorArchive();
      if (!archive.ok) throw new Error(archive.error);
      const { id, scopeKey } = archive.value.find(item => item.problemKey === 'p1000')!;
      return { id, scopeKey };
    });
    const restored = await page.evaluate(async ({ account, secret, id }) => {
      const ref = { contestId: 502, index: 0 };
      const login = await window.desktop.oj.login(account, secret);
      const contest = await window.desktop.oj.contest(ref.contestId);
      const archive = await window.desktop.tutorArchive();
      const problem = await window.desktop.oj.problem(ref);
      return { login, contest, problem, archive, open: await window.desktop.tutorOpen(id, ref) };
    }, { account, secret, id: exerciseChat });
    expect(restored).toMatchObject({ login: { ok: true }, contest: { ok: true }, problem: { ok: true },
      archive: { ok: true, value: expect.arrayContaining([expect.objectContaining({ id: exerciseChat })]) },
      open: { ok: true, value: { turns: [expect.anything(), expect.objectContaining({ choices: ['编译阶段', '运行阶段'] }),
        expect.objectContaining({ question: '我猜是“编译阶段”。' })] } } });
    const resume = (copyFromGuest: boolean, problemId: number, fileId: number) =>
      page.evaluate(({guest,copyFromGuest,problemId,fileId}) =>
        window.desktop.tutorArchiveResume({...guest,copyFromGuest}, {id:problemId}, fileId),
      {guest,copyFromGuest,problemId,fileId});
    expect(await resume(false,1000,1000)).toMatchObject({ok:false});
    expect(await resume(true,1001,1001)).toMatchObject({ok:false});
    expect(await resume(true,1000,1001)).toMatchObject({ok:false,error:expect.stringContaining('#1001')});
    await tutor.getByRole('button',{name:'历史对话'}).click();
    await tutor.getByRole('button',{name:/未登录时的问题.*未登录时/}).click();
    await tutor.getByRole('button',{name:'复制到当前账号并继续'}).click();
    await expect(attachment).toBeChecked();
    await expect(tutor.getByLabel('AI 对话')).toContainText('未登录时的问题');
    expect(modelRequests).toHaveLength(5);
    await tutor.getByLabel('向教学 AI 提问').fill('继续上次的问题');
    await tutor.getByRole('button',{name:'发送',exact:true}).click();
    await expect(tutor.getByLabel('AI 对话').getByText('已收到教学上下文。')).toHaveCount(2);
    expect(JSON.stringify(modelRequests[5])).toContain('未登录时的问题');
    expect(readContext(5).oj?.problem).toMatchObject({ref:{id:1000},statement:expect.stringContaining('Compute a + b.')});
    expect(readContext(5).oj?.submission).toBeUndefined();
    const copy = await page.evaluate(async guest => ({
      original: await window.desktop.tutorArchiveOpen(guest),
      current: await window.desktop.tutorHistory({id:1000}),
    }),guest);
    expect(copy.original).toMatchObject({ok:true,value:{active:false,conversation:{id:guest.id,turns:[expect.anything()]}}});
    expect(copy.current).toMatchObject({ok:true,value:[{id:expect.not.stringMatching(guest.id)}]});
    // Switch from a public problem to a saved contest chat without clicking “问 AI”.
    await tutor.getByRole('button',{name:'历史对话'}).click();
    await tutor.getByRole('button',{name:/竞赛 #502 A/}).click();
    await tutor.getByRole('button',{name:'检查当前位置并继续'}).click();
    await expect(attachment).toBeChecked();
    await expect(tutor.getByLabel('AI 对话')).toContainText('我猜是“编译阶段”。');
    await expect(tutor.getByLabel('向教学 AI 提问')).toBeEditable();
    await page.evaluate(() => window.desktop.oj.logout());
    // The original guest chat is still usable without any confirmed draft or current OJ login.
    await tutor.getByRole('button',{name:'历史对话'}).click();
    await tutor.getByRole('button',{name:/未登录时的问题/}).click();
    await tutor.getByRole('button',{name:'检查当前位置并继续'}).click();
    await expect(attachment).toBeChecked();
    await expect(tutor.getByLabel('AI 对话')).toContainText('未登录时的问题');
    await expect(tutor.getByLabel('AI 对话')).not.toContainText('继续上次的问题');
    expect(modelRequests).toHaveLength(6);
  } finally {
    if (app) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {});
      await app.close().catch(() => {});
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
