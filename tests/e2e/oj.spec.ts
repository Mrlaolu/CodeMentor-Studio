import { test, expect, _electron as electron } from '@playwright/test';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { OJ_HOME } from '../../shared/oj';

test('OJ uses the editor buffer, keeps the contest target, and follows only the user’s verdict', async () => {
  const account = 'student-test';
  const secret = 'temporary-fixture-password';
  const received: URLSearchParams[] = [];
  const accountCookie = 'oj_session=authenticated';
  let resultReads = 0;
  let imageReads = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1');
    const end = url.pathname.split('/').at(-1);
    const loggedIn = request.headers.cookie?.includes(accountCookie);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = new URLSearchParams(Buffer.concat(chunks).toString());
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
      if (cid === '502') return html('<h3>Contest - 第11周课后练习题</h3>Start Time: 2026-11-26 09:50:00 End Time: 2026-12-03 23:59:00<table><tr><td></td><td>1000 Problem A</td><td><a href="problem.php?cid=502&pid=0">Practice A</a></td></tr></table>');
      return html('<table><tr><td>501</td><td><a href="contest.php?cid=501">第11周私有作业</a></td><td>Running</td><td>Private</td></tr><tr><td>502</td><td><a href="contest.php?cid=502">第11周课后练习题</a></td><td>Running</td><td>Public</td></tr></table>');
    }
    if (end === 'problem.php') {
      const query = url.searchParams.has('cid') ? 'cid=502&pid=0&langmask=126' : `id=${url.searchParams.get('id')}`;
      return html(`<center><h2>Practice A</h2>时间限制: 1 Sec 内存限制: 32 MB [<a href="submitpage.php?${query}">提交</a>]</center>
        <h2>题目描述</h2><div class=content><p>Compute <strong>a + b</strong>.</p><img src="pic.png" alt="题面图" onerror="window.ojInjected=1"><script>window.ojInjected=1</script></div>
        <h2>样例输入</h2><div class=content><span class=sampledata>1 2\n</span></div>
        <h2>样例输出</h2><div class=content><span class=sampledata>3\n</span></div>`);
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
    app = await electron.launch({ args: [path.resolve('.'), `--user-data-dir=${data}`], env });
    await app.evaluate((_, { host, redirectTo }) => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        return originalFetch(url.origin === host ? redirectTo + url.pathname + url.search : input, init);
      };
    }, { host: new URL(OJ_HOME).origin, redirectTo: fixtureOrigin });
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '校内 OJ', exact: true }).click();
    await expect(page.getByRole('button', { name: /1000 Practice A/ })).toBeVisible();
    await page.getByRole('searchbox', { name: '搜索 OJ 题目' }).fill('sum');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await expect(page.getByRole('button', { name: /1001 Sum of two/ })).toBeVisible();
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
    await page.getByRole('button', { name: 'A Practice A', exact: true }).click();
    const statement = page.getByRole('complementary', { name: 'OJ 题面' });
    await expect(statement.getByRole('heading', { name: 'Practice A' })).toBeVisible();
    await expect(statement.getByRole('img', { name: '题面图' })).toHaveAttribute('src', /^data:image\/png;base64,/);
    expect(imageReads).toBe(1);
    expect(await page.evaluate(() => Reflect.get(window, 'ojInjected'))).toBeUndefined();
    await expect(statement.locator('img')).not.toHaveAttribute('onerror');
    await expect(statement.getByRole('combobox', { name: '解题文件语言' })).toHaveValue('c');
    await statement.getByRole('button', { name: '打开解题文件' }).click();
    await expect(page.getByRole('tab', { name: 'oj-502-A.c' })).toBeVisible();
    const source = '#include <stdio.h>\nint main(void) { printf("3\\n"); return 0; }\n';
    await page.locator('.monaco-editor').first().click({ position: { x: 100, y: 36 } });
    await page.keyboard.insertText(source);
    await statement.getByRole('button', { name: '载入样例' }).click();
    await expect(page.getByRole('textbox', { name: '标准输入' })).toHaveValue('1 2\n');
    await expect(page.getByRole('textbox', { name: '预期输出' })).toHaveValue('3\n');
    await statement.getByRole('button', { name: '提交当前文件' }).click();
    const dialog = page.getByRole('dialog', { name: '提交到校内 OJ' });
    await expect(dialog).toContainText('竞赛 #502 · A');
    await expect(dialog).toContainText('oj-502-A.c');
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
    await page.getByRole('button', { name: '退出 OJ' }).click();
    await expect(page.getByRole('button', { name: '登录 OJ' })).toBeVisible();
    await expect(history).toHaveCount(0);
  } finally {
    if (app) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {});
      await app.close().catch(() => {});
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
