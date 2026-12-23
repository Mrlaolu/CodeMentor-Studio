import { test, expect, _electron } from '@playwright/test';
import { promises as fs } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLearningServer } from '../../server/learning';
import { learningUploadPath } from '../../shared/learning-upload';
import { OJ_HOME } from '../../shared/oj';

const listen = async (server: Server) => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const close = (server: Server) => new Promise<void>(resolve => server.close(() => resolve()));

test('OJ account activity is captured by default, survives offline restart and is ingested once', async () => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-learning-e2e-'));
  const profile = path.join(data, 'profile');
  const project = path.join(data, 'project');
  const dbPath = path.join(data, 'server.sqlite');
  await fs.mkdir(project);
  const file = 'private-source.cpp';
  const secret = 'synthetic-oj-password';
  const codeMarker = 'PRIVATE_CODE_MARKER';
  const question = 'PRIVATE_QUESTION_MARKER';
  await fs.writeFile(path.join(project, file), `int main() { return 0; } // ${codeMarker}\n`);
  const modelBodies: string[] = [];
  const fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    const page = (body: string) => response.end(`<!doctype html><div id="main">${body}</div>`);
    const route = new URL(request.url!, 'http://127.0.0.1').pathname.split('/').at(-1);
    if (route === 'completions') {
      modelBodies.push(raw);
      response.setHeader('Content-Type', 'text/event-stream');
      for (const [delta, finish_reason] of [[{ content: '教学回复' }, null], [{}, 'stop']]) {
        response.write('data: ' + JSON.stringify({ id: 'learning-sync', object: 'chat.completion.chunk', created: 1,
          model: 'local-test', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
      }
      return response.end('data: [DONE]\n\n');
    }
    if (route === 'loginpage.php') {
      return page('<form method="post" action="login.php"><input name="user_id"><input name="password"></form>');
    }
    if (route === 'login.php') {
      const params = new URLSearchParams(raw);
      const user = params.get('user_id');
      if (['student-A', 'student-B'].includes(user ?? '') && params.get('password') === secret) {
        response.setHeader('Set-Cookie', `oj_account=${user}; Path=/JudgeOnline/; HttpOnly`);
      }
      return page('');
    }
    if (route === 'logout.php') return page('');
    const account = /oj_account=(student-[AB])/.exec(request.headers.cookie ?? '')?.[1];
    return page(account ? `<div id="profile"><a href="userinfo.php?user=${account}">${account}</a><a href="logout.php">退出</a></div>` : '');
  });
  const receiver = createLearningServer(dbPath);
  const fixtureUrl = await listen(fixture);
  const receiverUrl = await listen(receiver);
  const received: string[] = [];
  let online = false;
  const gateway = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (!online) return response.writeHead(503).end();
    received.push(body);
    const forward = () => fetch(receiverUrl + learningUploadPath, {
      method: 'POST', body, headers: { 'Content-Type': 'application/json' },
    });
    const first = await forward();
    const duplicate = await forward();
    response.writeHead(first.status === duplicate.status ? first.status : 503, {
      'X-CodeMentor-Learning': first.headers.get('X-CodeMentor-Learning') ?? '',
    }).end();
  });
  const gatewayUrl = await listen(gateway);
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined;
  const launch = async () => {
    const executablePath = process.env.CODEMENTOR_TEST_EXECUTABLE;
    const env = Object.fromEntries(Object.entries(process.env)
      .filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined));
    app = await _electron.launch({ executablePath,
      args: [...(executablePath ? [] : [path.resolve('.')]), `--user-data-dir=${profile}`, `--learning-test-port=${new URL(gatewayUrl).port}`], env });
    await app.evaluate(({ dialog }, { fixtureUrl, ojOrigin, project }) => {
      const original = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        return original(url.origin === ojOrigin ? fixtureUrl + url.pathname + url.search : input, init);
      };
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [project] })) as typeof dialog.showOpenDialog;
      dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof dialog.showMessageBox;
    }, { fixtureUrl, ojOrigin: new URL(OJ_HOME).origin, project });
    return app.firstWindow();
  };
  const records = () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try { return db.prepare('SELECT operator_id, kind, record_id, payload FROM learning_records').all(); }
    finally { db.close(); }
  };
  try {
    const page = await launch();
    const open = page.getByRole('button', { name: '打开工程', exact: true });
    await open.click();
    await expect(page.getByRole('tab', { name: file })).toBeVisible();
    const edit = async () => {
      await page.locator('.monaco-editor').first().click({ position: { x: 155, y: 20 } });
      await page.keyboard.press('Control+End');
      await page.keyboard.type('// revision\n');
      await page.keyboard.press('Control+s');
    };
    await edit();
    expect(await page.evaluate(() => window.desktop.learningSyncStatus())).toMatchObject({ value: { signedIn: false, pending: 0 } });
    expect((await page.evaluate(async ({ secret }) => window.desktop.oj.login('student-A', secret), { secret })).ok).toBe(true);
    await page.getByRole('button', { name:'样例测试', exact:true }).click();
    const sampleInput = page.getByLabel('标准输入', {exact:true});
    await sampleInput.fill('private case A');
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await expect(page.getByRole('checkbox', { name: '启用行为辅导' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: '参与课堂行为同步' })).toBeChecked();
    await page.getByRole('checkbox', { name: '启用行为辅导' }).uncheck();
    await page.getByRole('button', { name: '完成', exact: true }).click();
    await edit();
    const build = await page.evaluate(file => window.desktop.run({
      file, mode: 'file', action: 'build', stdin: '', execution: 'capture',
    }), file);
    expect(build.ok).toBe(true);
    await expect(page.locator('.execution-state')).toContainText('编译成功', { timeout: 45_000 });
    const endpoint = fixtureUrl + '/v1';
    expect((await page.evaluate(endpoint => window.desktop.tutorConfig({
      endpoint, model: 'local-test', protocol: 'openai-completions',
    }), endpoint)).ok).toBe(true);
    const chat = await page.evaluate(({ file, question }) => window.desktop.tutorAsk({
      id: crypto.randomUUID(), mode: 'chat', question, activityFile: file,
    }), { file, question });
    expect(chat.ok).toBe(true);
    expect(modelBodies).toHaveLength(1);
    const content: string | { text: string }[] = JSON.parse(modelBodies[0]).messages.at(-1).content;
    const modelPrompt = JSON.parse(typeof content === 'string' ? content : content.map(part => part.text).join(''));
    expect(modelPrompt).toMatchObject({ question });
    expect(modelPrompt).not.toHaveProperty('learning');
    await edit();
    await expect.poll(async () => {
      const result = await page.evaluate(() => window.desktop.learningSyncStatus());
      return result.ok && result.value.retrying && result.value.pending >= 4;
    }).toBe(true);
    expect(records()).toHaveLength(0);
    expect((await page.evaluate(() => window.desktop.oj.logout())).ok).toBe(true);
    expect((await page.evaluate(async ({ secret }) => window.desktop.oj.login('student-B', secret), { secret })).ok).toBe(true);
    await page.getByRole('button', { name:'样例测试', exact:true }).click();
    await expect(sampleInput).toBeEnabled();
    await expect(sampleInput).toHaveValue('');
    expect(await page.evaluate(() => window.desktop.profile())).toMatchObject({value:{seenEvidenceKeys:[]}});
    await edit();
    await app!.close();
    app = undefined;
    online = true;
    await launch();
    await expect.poll(() => records().map(row => `${row.operator_id}:${row.kind}`), { timeout: 15_000 }).toEqual(expect.arrayContaining([
      'student-A:edits', 'student-A:check', 'student-A:sample', 'student-A:outcome', 'student-B:edits',
    ]));
    const rows = records();
    expect(rows.every(row => row.operator_id === 'student-A' || row.operator_id === 'student-B')).toBe(true);
    expect(rows.filter(row => row.operator_id === 'student-B')).toHaveLength(1);
    const sample = rows.find(row => row.kind === 'sample')!;
    const outcome = rows.find(row => row.kind === 'outcome')!;
    expect(outcome.record_id).toBe(sample.record_id);
    const metrics = JSON.parse(String(sample.payload)).metrics;
    expect(metrics.edits).toBeGreaterThan(0);
    expect(metrics.buildChecks).toBe(1);
    expect(JSON.parse(String(outcome.payload)).nextAction).toBe('edit');
    expect(JSON.parse(String(rows.find(row => row.kind === 'check')!.payload))).toMatchObject({ action: 'build', verdict: 'built' });
    const originals = received.flatMap(body => JSON.parse(body).records);
    expect(rows).toHaveLength(originals.length);
    for (const disallowed of [file, secret, codeMarker, question, 'oj_account=', 'private case A', 'episodeId', 'profileIncluded']) {
      expect(received.join('')).not.toContain(disallowed);
    }
    const invalid = await fetch(receiverUrl + learningUploadPath, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 1, records: [{ ...originals[0], password: secret }] }),
    });
    expect(invalid.status).toBe(400);
    expect(records()).toHaveLength(rows.length);
  } finally {
    await app?.close();
    await Promise.all([close(gateway), close(receiver), close(fixture)]);
    await fs.rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
