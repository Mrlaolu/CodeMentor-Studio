import { test, expect, _electron } from '@playwright/test';
import { promises as fs, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';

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
