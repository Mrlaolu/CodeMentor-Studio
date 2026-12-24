import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { TaskActivity } from '../electron/core/learning';
import { advanceScaffold, errorType, evidenceCheck } from '../electron/core/scaffolding';
import { localSuggestion, splitChoices, teachingPrompt, violation } from '../electron/core/tutor-policy';
import { hashText, Workspace } from '../electron/core/workspace';
import type { TutorEvidence } from '../electron/core/tutor.mjs';
import type { TutorEvent, TutorRequest, TutorSuggestion } from '../shared/types';
import type { OjTutorContext } from '../shared/oj';
import type { SandboxCheck } from '../shared/types';
import type { LearningState } from '../shared/learning';

const source = '#include <stdio.h>\nint main(void){\n  int n=0;\n  scanf("%d",&n);\n  printf("%d",n);\n  return 0;\n}';
const request: TutorRequest = { id: 'one', file: 'main.c', source, question: '输入 2 -4 -3，哪里错了？', mode: 'chat' };
const observation = { key: 'student-a/problem-a', request };
const wrong = { verdict: 'wrong-answer' as const };
const patch = { before: 'n=0', replacement: 'n=1', explanation: '修改起始值以检查边界。' };

test('question count and actual consecutive failures are independent, with no automatic sticky edit', () => {
  const task = new TaskActivity(0, () => {});
  task.finishCheck(1, 'test', 'example', false, 'wrong-answer');
  const first = advanceScaffold(undefined, { ...observation, sample: task.snapshot(1), series: task.failureSeries() });
  assert.equal(first.stage, 'L1_HINT');
  assert.equal(first.sameBugTurns, 1);
  task.reply(2, 'one', 's1');
  const followup = advanceScaffold(first, { ...observation, sample: task.snapshot(3, 'one'), series: task.failureSeries() });
  assert.equal(followup.stage, 'L2_EVIDENCE');
  assert.equal(followup.consecutiveFailures, 1);
  assert.equal(evidenceCheck(followup, request)?.mode, 'run');
  task.edit(4, 1, 1);
  task.finishCheck(5, 'test', 'example', task.startCheck(5, 'example'), 'wrong-answer');
  const second = advanceScaffold(followup, { ...observation, sample: task.snapshot(6), series: task.failureSeries() });
  assert.equal(second.stage, 'L2_EVIDENCE');
  assert.equal(second.consecutiveFailures, 2);
  assert.deepEqual(evidenceCheck(second, request), { mode: 'debug', stdin: '2 -4 -3', inputOrigin: 'question', line: 5, replyOffset: 0 });
  task.reply(7, 'one', 's2');
  task.edit(8, 1, 1);
  task.finishCheck(9, 'test', 'example', task.startCheck(9, 'example'), 'wrong-answer');
  assert.equal(task.snapshot(10).metrics.maxFailureStreak, 1);
  const third = advanceScaffold(second, { ...observation, sample: task.snapshot(10), series: task.failureSeries() });
  assert.equal(third.stage, 'L3_PATCH');
  assert.equal(third.consecutiveFailures, 3);
  assert.equal(advanceScaffold(second, { ...observation, request: { ...request, question: '先别给代码' },
    sample: task.snapshot(10), series: task.failureSeries() }).stage, 'L2_EVIDENCE');
  assert.notEqual(advanceScaffold(third, observation).stage, 'L3_PATCH');
  task.reply(11, 'one', 's3');
  task.edit(12, 1, 1);
  task.finishCheck(13, 'test', 'example', task.startCheck(13, 'example'), 'passed');
  const fixed = advanceScaffold(third, { ...observation, sample: task.snapshot(14), series: task.failureSeries() });
  assert.equal(fixed.stage, 'CONSOLIDATE');
  assert.equal(fixed.consecutiveFailures, 0);
  assert.equal(fixed.sameBugTurns, 0);
  assert.equal(advanceScaffold(fixed, observation).stage, 'L1_HINT');
});

test('changed diagnostics reset L2 even on a quick follow-up, and unrelated questions do not advance', () => {
  const task = new TaskActivity(0, () => {});
  const diagnostic = (message: string) => ({ verdict: 'compile-error' as const,
    diagnostics: [{ file: 'main.c', line: 1, column: 2, severity: 'error' as const, message }] });
  const first = advanceScaffold(undefined, { ...observation, run: diagnostic('expected ;') });
  const second = advanceScaffold(first, { ...observation, run: diagnostic('expected ;') });
  assert.equal(second.stage, 'L2_EVIDENCE');
  task.reply(0, 'one', 'first');
  const changed = advanceScaffold(second, { ...observation, request: { ...request, source: source + '\n' },
    run: diagnostic('undeclared variable'), sample: task.snapshot(1, 'one') });
  assert.equal(changed.stage, 'L1_HINT');
  assert.equal(changed.sameBugTurns, 1);
  assert.equal(evidenceCheck(changed, request), undefined);
  assert.equal(advanceScaffold(first, { ...observation, key: 'student-b/problem-a', run: diagnostic('expected ;') }).stage, 'L1_HINT');
  assert.equal(advanceScaffold(advanceScaffold(undefined, observation), observation).stage, 'L1_HINT');
  assert.equal(advanceScaffold(undefined, { ...observation, request: { ...request, mode: 'revision' } }).stage, 'L3_PATCH');
  assert.equal(errorType({ runtimeFailure: { kind: 'signal', signal: 'SIGSEGV', message: '', stack: [], source: 'gdb', exitCode: null } }), 'SIGSEGV');
  task.finishCheck(2, 'test', 'case-A', false, 'wrong-answer');
  task.finishCheck(3, 'test', 'case-B', false, 'wrong-answer');
  assert.equal(task.failureSeries()?.count, 1);
  task.finishCheck(4, 'test', 'case-B', false, 'timeout');
  assert.equal(task.failureSeries()?.count, 1);
});

test('only distinct newer OJ failures count, and an accepted submission consolidates', () => {
  const submission = { id: 20, pending: false, accepted: false, verdict: 'Wrong Answer', language: 'C', time: '', memory: '' };
  const first = advanceScaffold(undefined, { ...observation, submission });
  const same = advanceScaffold(first, { ...observation, submission });
  assert.equal(same.consecutiveFailures, 1);
  const second = advanceScaffold(same, { ...observation, submission: { ...submission, id: 21 } });
  assert.equal(second.stage, 'L2_EVIDENCE');
  const third = advanceScaffold(second, { ...observation, submission: { ...submission, id: 22 } });
  assert.equal(third.stage, 'L3_PATCH');
  const ac = advanceScaffold(third, { ...observation, submission: { ...submission, id: 23, verdict: '通过', accepted: true } });
  assert.equal(ac.stage, 'CONSOLIDATE');
  assert.equal(ac.consecutiveFailures, 0);
});

test('automatic checks use only attached single C files and clearly identify the source of input', () => {
  const initial = advanceScaffold(undefined, { ...observation, run: wrong });
  const state = advanceScaffold(initial, { ...observation, run: wrong });
  const plain = { ...request, question: '还没懂' };
  assert.equal(evidenceCheck(state, plain, '7\n')?.stdin, '7\n');
  assert.equal(evidenceCheck(state, plain, '7\n', '99\n')?.stdin, '99\n');
  assert.equal(evidenceCheck(state, plain, '7\n', '')?.inputOrigin, 'local');
  assert.equal(evidenceCheck(state, plain, '7\n', '')?.stdin, '');
  assert.equal(evidenceCheck(state, { ...plain, question: '输入 12' }, '7\n', '99\n')?.stdin, '12');
  assert.equal(evidenceCheck(state, plain)?.inputOrigin, 'trial');
  assert.equal(evidenceCheck(state, { ...request, question: '输入为 "2\\n10 20"' })?.stdin, '2\n10 20');
  assert.equal(evidenceCheck(state, { ...request, file: 'example.cpp' }), undefined);
  assert.equal(evidenceCheck(state, { ...request, source: undefined }), undefined);
  assert.equal(evidenceCheck(state, { ...request, source: '#include "other.h"\n' + source }), undefined);
});

test('five slots keep stage constraints above all seven styles and choose subject checks', () => {
  const styles: LearningState[] = ['quick-followup', 'repeated-failure', 'debugging', 'rechecked', 'testing', 'editing', 'insufficient'];
  const prompts = styles.map(state => teachingPrompt('角色', 'L1_HINT', state, '链表、队列、二叉树和图', '工具'));
  assert.equal(new Set(prompts).size, 7);
  assert.match(prompts[0], /助教职责.*阶段限制.*L1_HINT.*行为策略.*150.*学科检查.*ASCII.*队头.*访问标记.*证据说明/s);
  assert.doesNotMatch(teachingPrompt('角色', 'L2_EVIDENCE', 'testing', '数组', '工具'), /悬空指针/);
});

test('only one exact inline citation from this attachment is exempt from the statement guard', () => {
  const code = '  int best = 0;\r\n  best++;\r\n';
  const quote = '你写的 `int best = 0;` 在全负数时会怎样？';
  assert.equal(violation(quote, 'L1_HINT', false, code), undefined);
  const diagram = '```text\nhead -> [1] -> NULL\n```';
  const input = '~~~input\n3 -1 -2 -3\n~~~';
  assert.equal(violation(diagram + '\n' + quote.replace('int best = 0;', ' int best = 0; ') + '\n' + input, 'L2_EVIDENCE', false, code), undefined);
  assert.equal(violation(input + '\n' + quote + '\n' + diagram, 'L1_HINT', false, code), undefined);
  assert.ok(violation(diagram + '\n' + quote + '\n' + input + '\n`best++;`', 'L2_EVIDENCE', false, code));
  assert.ok(violation('```text\n`int best = 0;`\n```', 'L2_EVIDENCE', false, code));
  assert.ok(violation('~~~input\n`int best = 0;`', 'L2_EVIDENCE', false, code));
  assert.ok(violation('````text\n```\n`int best = 0;`\n````', 'L2_EVIDENCE', false, code));
  assert.ok(violation(quote + '\n```c\nbest = a[0];\n```', 'L2_EVIDENCE', false, code));
  assert.ok(violation(quote, 'L1_HINT'));
  assert.ok(violation(quote.replace('0;', '-1;'), 'L2_EVIDENCE', false, code));
  assert.ok(violation(quote + ' `best++;`', 'L1_HINT', false, code));
  assert.ok(violation(quote + ' 改成 `best = a[0];`', 'L2_EVIDENCE', false, code));
  assert.ok(violation('```c\nint best = 0;\n```', 'L2_EVIDENCE', false, code));
  assert.ok(violation('`int main() {}`', 'L1_HINT', false, 'int main() {}'));
});

test('code guard catches fences, inline statements, full programs and long replies without blocking input or diagrams', () => {
  for (const text of ['```c\nx++;\n```', '替换为 `a[i] = a[i+1];`', 'int n = 0;', 'p->next = q;', '~~~cpp\nreturn 1;\n~~~', source]) {
    assert.ok(violation(text, 'L1_HINT'), text);
    assert.ok(violation(text, 'L2_EVIDENCE'), text);
  }
  assert.equal(violation('```text\nhead -> [1] -> [2] -> NULL\n```\n```\n2\n10 20\n```', 'L1_HINT'), undefined);
  assert.equal(violation('```pseudo\n步骤 1：保存当前节点的后继\n步骤 2：将当前节点指向前驱\n步骤 3：前驱与当前节点依次后移\n```', 'L2_EVIDENCE'), undefined);
  assert.equal(violation('```gdb\ncurr = 0x0\nprev = 0x55a1\n```', 'L2_EVIDENCE'), undefined);
  assert.equal(violation('快照中 `curr = 0x0 (NULL)`，此时 `i = 2`。', 'L2_EVIDENCE'), undefined);
  assert.ok(violation('长'.repeat(151), 'L2_EVIDENCE', true));
  assert.equal(violation('短'.repeat(150), 'L2_EVIDENCE', true), undefined);
  assert.deepEqual(localSuggestion(source, patch), patch);
  assert.equal(localSuggestion(source, { ...patch, explanation: ' ' }), undefined);
  const fullMain = { ...patch, before: source, replacement: 'int main(){return 42;}' };
  assert.deepEqual(localSuggestion(source, fullMain), fullMain);
  const longPatch = { ...patch, replacement: 'line\n'.repeat(10) };
  assert.deepEqual(localSuggestion(source, longPatch), longPatch);
  assert.equal(localSuggestion(source, { ...patch, before: 'n' }), undefined);
});

type Wire = { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] };
async function simulatedTutor(t: TestContext, respond: (wire: Wire, index: number) => string | TutorSuggestion | SandboxCheck | {readProblem:true}) {
  const { Tutor } = await import('../electron/core/tutor.mjs');
  const { TutorSessions } = await import('../electron/core/tutor-sessions.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-scaffold-'));
  const ws = await Workspace.open(dir, path.join(dir, 'data'));
  await fs.writeFile(path.join(dir, 'main.c'), source);
  const sessions = new TutorSessions(dir, { cwd: dir });
  const calls: Wire[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const data of req.setEncoding('utf8')) raw += data;
    const wire = JSON.parse(raw);
    for (const message of wire.messages) {
      if (Array.isArray(message.content)) message.content = message.content.map((p: { text: string }) => p.text).join('');
    }
    calls.push(wire);
    const result = respond(wire, calls.length);
    const text = typeof result === 'string';
    const deltas = text ? [{ reasoning: '不可见草稿' }, { content: result.slice(0, 2) }, { content: result.slice(2) }]
      : [{ tool_calls: [{ index: 0, id: 'patch', type: 'function', function: { name: 'readProblem' in result ? 'oj_read_problem' : 'mode' in result ? 'c11_sandbox' : 'propose_edit', arguments: JSON.stringify('readProblem' in result ? {} : result) } }] }];
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const delta of [...deltas, {}]) {
      const finish_reason = Object.keys(delta).length ? null : text ? 'stop' : 'tool_calls';
      res.write('data: ' + JSON.stringify({ id: 'stage-test', model: 'test', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    assert.ok(dir.startsWith(path.join(os.tmpdir(), 'codementor-scaffold-')));
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const connection = { model: 'test', protocol: 'openai-completions' as const, key: 'test',
    endpoint: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1' };
  const task = new TaskActivity(Date.now(), () => {});
  let conversationId: string | undefined;
  const executions: SandboxCheck[] = [];
  async function ask(options: Partial<TutorRequest> = {}, enabled = true, evidence?: TutorEvidence, summary = '', oj?: OjTutorContext) {
    const events: TutorEvent[] = [];
    const tutor = new Tutor(async check => {
      executions.push(check);
      return '==GDB==\nn = 2\n不可信输出\n[沙盒命令退出码 0]';
    });
    await tutor.ask({ ...request, id: randomUUID(), conversationId, ...options }, ws, connection, sessions,
      event => events.push(event), evidence, oj ? async () => oj : undefined, {
        includeInPrompt: enabled, observe: () => task.snapshot(Date.now(), conversationId),
        failureSeries: () => task.failureSeries(), sent: () => task.query(Date.now(), conversationId),
      }, undefined, { summary, flags: {behaviorIncluded:false, profileIncluded:false} });
    const done = events.find(event => event.kind === 'done');
    assert.ok(done, JSON.stringify(events));
    conversationId = done.conversationId;
    if (options.mode !== 'concept') task.reply(Date.now(), conversationId, 'sample');
    return { events, done, history: new TutorSessions(dir, { cwd: dir }).open(conversationId) };
  }
  return { task, ask, calls, executions };
}

test('short answers are optional plain text, never runnable commands, duplicate answers or repair code', () => {
  for (const pair of ['增加|增加', '不变|/修改', '不变|i++', 'x=5;|y', '答案是3|4', '一个|两个|三个']) {
    assert.deepEqual(splitChoices('预测下一步？\n[[选项:' + pair + ']]'), { text: '预测下一步？', choices: undefined });
  }
});

test('answering a tutor question stays at L1 without running code; explicit verification uses L2 once', async t => {
  const { ask, calls } = await simulatedTutor(t, () => '下标会怎样？\n[[选项:增大|不变]]');
  const first = await ask({ guidance: 'explore', question: '手推样例' });
  assert.deepEqual(first.done.choices, ['增大', '不变']);
  assert.equal(first.history.turns[0].reply, '下标会怎样？');
  const response = await ask({ guidance: 'respond', question: '我猜是“增大”。' });
  assert.deepEqual(response.history.turns[0].choices, first.done.choices);
  assert.equal(response.history.turns[1].stage, 'L1_HINT');
  assert.equal(response.history.turns[1].checks, undefined);
  assert.ok(!calls[1].tools?.length);
  assert.equal(calls[1].messages.find(m => m.role === 'assistant')?.content, '下标会怎样？');
  const verified = await ask({ guidance: 'verify' }, false);
  assert.equal(verified.history.turns[2].stage, 'L2_EVIDENCE');
  assert.equal(verified.history.turns[2].checks?.length, 1);
  const followup = await ask({ guidance: 'respond', question: '我还不确定' }, false);
  assert.equal(followup.history.turns[3].checks, undefined);
  assert.equal(calls.length, 4);
});

test('sample content requires the matching run and file, including for diagnostics', async t => {
  const { ask, calls } = await simulatedTutor(t, () => '```text\ninput -> n\n```\n第 3 行的 ` int n=0; ` 在读入前有什么作用？');
  const evidence: TutorEvidence = { action: 'test', file: 'main.c', scope: 'file', hash: hashText(source),
    diagnostics: [], verdict: 'wrong-answer', exitCode: 0,
    sample: { id: 'run-one', stdin: '4815', expected: '7', stdout: '4815', stderr: 'local-log' } };
  await assert.rejects(ask({ runEvidenceId: 'old' }, false, evidence), /不匹配/);
  await assert.rejects(ask({ runEvidenceId: 'run-one', source: source + ' ' }, false, evidence), /不匹配/);
  await ask({ mode: 'diagnostics', question: '为什么不同？' }, false, evidence);
  await ask({ mode: 'diagnostics', question: '再看看' }, false, evidence);
  assert.equal(calls.length, 2);
  assert.doesNotMatch(JSON.stringify(calls), /4815|local-log|run-one/);
  assert.equal(JSON.parse(calls[1].messages.at(-1)!.content).sandboxEvidence, undefined);
  await ask({ mode: 'chat', runEvidenceId: 'run-one', question: '看看输出' }, false, evidence);
  const sent = JSON.parse(calls[2].messages.at(-1)!.content);
  assert.deepEqual(sent.latestRun.sample, { stdin: '4815', expected: '7', stdout: '4815', stderr: 'local-log' });
  assert.equal(sent.sandboxEvidence.stdin, '4815');
});

test('diagnostics resume the saved stage but an edited first turn cannot inherit later evidence', async t => {
  const { ask, calls } = await simulatedTutor(t, () => '先定位第一条诊断。');
  const evidence: TutorEvidence = { action: 'build', file: 'main.c', scope: 'file', hash: hashText(source),
    diagnostics: [{ file: 'main.c', line: 3, column: 4, severity: 'error', message: 'first diagnostic' }],
    verdict: 'compile-error', exitCode: 1 };
  const first = await ask({ mode: 'diagnostics' }, false, evidence);
  const next = await ask({ mode: 'diagnostics' }, false, evidence);
  assert.deepEqual(next.history.turns.map(turn => turn.stage), ['L1_HINT', 'L2_EVIDENCE']);
  assert.match(calls[1].messages.at(-1)!.content, /first diagnostic/);
  const edited = await ask({ mode: 'diagnostics', editTurnId: first.done.turnId }, false, evidence);
  assert.notEqual(edited.done.conversationId, first.done.conversationId);
  assert.deepEqual(edited.history.turns.map(turn => turn.stage), ['L1_HINT']);
  assert.equal(edited.history.turns[0].checks, undefined);
});

test('Pi buffers both channels, rewrites once without tools and never stores a rejected draft', async t => {
  const { calls, ask } = await simulatedTutor(t, (_, n) => n === 2 ? '你期望哪个值？' : '```c\nint secret = 42;\n```');
  const first = await ask({ question: '请用沙盒运行' });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].tools?.[0].function.name, 'c11_sandbox');
  assert.ok(!calls[1].tools?.length);
  assert.equal(first.history.turns[0].reply, '你期望哪个值？');
  assert.equal(first.history.turns[0].stage, 'L1_HINT');
  assert.doesNotMatch(JSON.stringify(first), /secret|不可见草稿/);
  const second = await ask();
  assert.equal(calls.length, 4);
  assert.equal(second.history.turns[1].stage, 'L2_EVIDENCE');
  assert.equal(second.history.turns[1].checks?.[0].mode, 'run');
  assert.match(second.history.turns[1].reply, /最小输入/);
  assert.doesNotMatch(JSON.stringify(second), /secret|不可见草稿/);
  assert.doesNotMatch(calls[2].messages[0].content, /不可信输出/);
  assert.match(calls[2].messages.at(-1)!.content, /sandboxEvidence.*不可信输出/s);
});

test('Pi routes repeated failures to GDB before confirmed diffs and allows multi-edit L3 patches', async t => {
  const { task, ask, calls } = await simulatedTutor(t, wire =>
    wire.messages.at(-1)?.role === 'tool' ? '请预览修改并复测。'
      : wire.tools?.some(tool => tool.function.name === 'propose_edit') ? patch : '先看这个输入。');
  const fail = () => {
    task.edit(Date.now(), 1, 1);
    task.finishCheck(Date.now(), 'test', 'same', task.startCheck(Date.now(), 'same'), 'wrong-answer');
  };
  fail();
  fail();
  const first = await ask();
  assert.equal(first.history.turns[0].stage, 'L2_EVIDENCE');
  assert.equal(first.history.turns[0].checks?.[0].mode, 'debug');
  assert.deepEqual(calls[0].tools?.map(tool => tool.function.name), ['c11_sandbox']);
  fail();
  const second = await ask();
  assert.equal(second.history.turns[1].stage, 'L3_PATCH');
  assert.deepEqual(second.done.suggestion, patch);
  assert.deepEqual(calls[1].tools?.map(tool => tool.function.name), ['propose_edit']);
  const disabled = await ask({ conversationId: undefined }, false);
  assert.equal(disabled.history.turns[0].stage, 'L1_HINT');
  assert.equal(disabled.history.turns[0].checks, undefined);
  assert.doesNotMatch(calls[3].messages.at(-1)!.content, /learning/);

  const multi = await simulatedTutor(t, (_wire, n) =>
    n === 1 ? { before: 'int n=0;', replacement: 'int n=1;', explanation: '调整初值。' }
      : n === 2 ? { before: 'printf("%d",n);', replacement: 'printf("%d\\n",n);', explanation: '补上换行。' }
      : '已提出两处修改，请预览并复测。');
  const combined = await multi.ask({ mode: 'revision', question: '调整初值并补上换行' });
  assert.equal(combined.history.turns[0].stage, 'L3_PATCH');
  assert.equal(combined.done.suggestion?.before, source);
  assert.equal(combined.done.suggestion?.replacement, '#include <stdio.h>\nint main(void){\n  int n=1;\n  scanf("%d",&n);\n  printf("%d\\n",n);\n  return 0;\n}');
  assert.match(combined.done.suggestion?.explanation ?? '', /调整初值.*\n补上换行/);
});

import { conceptRoute, conceptViolation } from '../electron/core/tutor-policy';
test('concept questions guard demonstrations and route only controlled tasks', () => {
  const ask = '帮我把这道题的代码改对并给出完整程序';
  assert.equal(conceptRoute(ask), 'reject');
  assert.equal(conceptRoute(ask, 'a.cpp'), 'reject');
  assert.equal(conceptRoute(ask, undefined, true), 'chat');
  assert.equal(conceptRoute(ask, 'a.c'), 'chat');
  assert.equal(conceptRoute('scanf 返回什么？', 'a.c'), 'concept');
  assert.equal(conceptViolation('```c\nint n = 1;\nint *p = &n;\n```\n指向哪里？'), undefined);
  const explanation = '- `scanf("%d", &x)` 返回成功读入的项数\n- `printf("%d", x)` 返回输出字符数';
  assert.equal(conceptViolation(explanation + '\n```c\nint x = 2;\nprintf("%d", x);\n```'), undefined);
  assert.equal(conceptViolation('- `int *p = &a;` 保存地址\n- `printf("%d", *p)` 读取值'), undefined);
  assert.ok(conceptViolation(explanation + '\n```c\n' + 'x++;\n'.repeat(5) + '```'));
  assert.ok(conceptViolation(explanation + '\n' + explanation));
  assert.ok(conceptViolation('int x;\nint y;'));
  for (const body of ['int main(){}', '#include <stdio.h>', '`int x;` 和 `int y;`', '```text\nint x;\n```',
    '```c\n' + 'n++;\n'.repeat(7) + '```', '```c\nx++;\n```\n```c\ny++;\n```']) assert.ok(conceptViolation(body));
});

import { splitTeachingTail } from '../electron/core/tutor-policy';
test('boundary inputs only survive in eligible stages and outside code fences',()=>{
  const parse=(tail:string)=>splitTeachingTail('预测？\n'+tail,'L2_EVIDENCE');
  const input='[[测试输入:1\\n-7]]', choice='[[选项:大|小]]';
  for(const tail of [input+choice,choice+'\n'+input]) assert.deepEqual(parse(tail),{text:'预测？',choices:['大','小'],suggestedInput:'1\n-7'});
  assert.equal(parse(input+input+choice).suggestedInput,undefined);
  assert.equal(parse('```text\n'+input+'\n```').text,'预测？\n```text\n'+input+'\n```');
  assert.equal(splitTeachingTail(input,'L1_HINT').suggestedInput,undefined);
  for (const s of ['int a;', '汉'.repeat(171),'1\0','2\t']) assert.equal(parse('[[测试输入:'+s+']]').suggestedInput,undefined);
});

test('concept rewrites buffered output once, isolates both histories and keeps the profile transient', async t => {
  const { calls, ask } = await simulatedTutor(t, (_, n) => n === 2 ? 'int main(void){return 9;}' :
    n === 3 ? '概念示例。你读到几个值？' : '先观察输入，读到了几个值？');
  await ask({question:'原题排查'}, true, undefined, '临时画像标记');
  assert.match(calls[0].messages[0].content, /临时画像标记/);
  const concept = await ask({mode:'concept',question:'scanf 返回什么？'});
  assert.equal(calls.length, 3);
  assert.equal(concept.events.filter(e=>e.kind==='delta').length, 1);
  assert.doesNotMatch(JSON.stringify(concept.events), /不可见草稿|return 9/);
  for (const request of calls.slice(1)) {
    assert.ok(!request.tools?.length);
    assert.doesNotMatch(JSON.stringify(request.messages), /原题排查|临时画像标记|main\.c|learning/);
  }
  await ask({mode:'concept',question:'再举个例子'});
  assert.match(JSON.stringify(calls[3].messages), /概念示例/);
  const next = await ask({question:'回到原题'});
  assert.deepEqual(next.history.turns.map(t=>t.stage), ['L1_HINT',undefined,undefined,'L2_EVIDENCE']);
  assert.match(JSON.stringify(calls[4].messages), /原题排查/);
  assert.doesNotMatch(JSON.stringify(calls[4].messages), /概念示例|再举个例子|临时画像标记/);
  await ask({question:'关闭辅导后再问'}, false);
  assert.doesNotMatch(JSON.stringify(calls[5].messages), /临时画像标记/);
});

import { analyzeCodeContext } from '../electron/core/code-readiness';
import { selectPosture, syntaxTopic, teachingIntent } from '../electron/core/pedagogy';
import { syntaxTeachViolation } from '../electron/core/tutor-policy';
import { sanitizeTutorStatement } from '../electron/core/oj';

const skeleton = '#include <stdio.h>\nint main(){int a; int b; return 0;}';
test('code structure is independent of evidence and only uses the provided attachment', () => {
  const inspect = (source?: string) => analyzeCodeContext({...request,source});
  assert.equal(inspect().codeShape,'absent');
  for (const blank of ['', '   ', '#include <stdio.h>\n// scanf(\n#define M 2\n/* for ( */']) {
    assert.equal(inspect(blank).codeShape,'empty');
  }
  const bare = inspect(skeleton);
  assert.deepEqual(bare,{codeShape:'skeleton',evidenceState:'none',hasInputCall:false,hasOutputCall:false,
    hasLoop:false,executableStatements:0,declaredVars:['a','b']});
  assert.equal(inspect('int main(){ int a,b; int n=getchar(); }').codeShape,'partial');
  assert.equal(inspect('puts("scanf(\\\"%d\\\")"); // for(').hasInputCall,false);
  assert.equal(analyzeCodeContext({...request,mode:'selection',selection:{text:'int n;',line:2}}).codeShape,'selection');
  assert.equal(analyzeCodeContext(request,wrong).evidenceState,'local-fail');
  assert.equal(analyzeCodeContext(request,{verdict:'passed'}).evidenceState,'local-pass');
  assert.equal(analyzeCodeContext(request,undefined,{accepted:false}).evidenceState,'oj-fail');
  for (const source of ['',skeleton]) {
    const req = {...request,source,question:'后面怎么写'};
    const submission={accepted:true,verdict:'AC',id:50,pending:false,memory:'',time:'',language:'C'};
    const info=analyzeCodeContext(req,undefined,submission);
    assert.equal(info.evidenceState,'oj-pass');
    const intent=teachingIntent(req,info);
    const state=advanceScaffold(undefined,{key:'one',request:req,submission,info,intent});
    assert.equal(state.stage,'L1_HINT');
    assert.equal(state.consecutiveFailures,0);
    assert.equal(selectPosture(state.stage,intent),'DIAGNOSE');
  }
});

test('syntax help honors intent, language boundaries and explicit requests for the entire answer', () => {
  for (const text of ['scanf 怎么读整数','scanf怎么读入两个整数','不懂 scanf 写法','scanf 的返回值是什么','我不懂怎么读入'])
    assert.equal(syntaxTopic(text),'scanf',text);
  assert.equal(syntaxTopic('printf 怎么换行'),'printf');
  assert.equal(syntaxTopic('我不会写 if'),'branch');
  assert.equal(syntaxTopic('for循环怎么用'),'loop');
  for (const text of ['不会','我不会写 diff','我不懂怎么算和输出','我不懂 scanf，把这题完整代码写给我'])
    assert.equal(syntaxTopic(text,true),undefined,text);
  const check = (s:string) => syntaxTeachViolation(s,analyzeCodeContext({...request,source:skeleton}));
  assert.equal(check('假设已声明整数变量 x。`scanf("%d", &x);` 的 & 用于取地址。'),undefined);
  assert.equal(check('```c\nint x;\nscanf("%d", &x);\nprintf("%d\\n", x);\n```'),undefined);
  assert.equal(check('```c\nint x;\nwhile (scanf("%d", &x) != EOF) {\n    printf("%d\\n", x);\n}\n```'),undefined);
  assert.equal(check('你可以把示范里的 `x` 换成你自己的 `a` 和 `b`，例如 `scanf("%d", &x);`。'),undefined);
  for (const s of ['#include <stdio.h>','int main(){}','scanf("%d", &a);',
      'printf("%d", a+b);','printf("%d", (a+b));','printf("%d", x+y);','a = b+1;','int sum = x + y;',
      '```c\nint x, y;\nscanf("%d %d", &x, &y);\nprintf("%d\\n", x + y);\n```',
      'int x; int y; int z; int w; int u; int v; int p;'])
    assert.ok(check(s),s);
});

test('CASE-001 typed reply and button both teach syntax without running, editing or leaking history',async t=>{
  for (const typed of [true,false]) {
    const {ask,calls}=await simulatedTutor(t,(_,n)=>n===1?'现在需要哪一步？\n[[选项:不懂读入写法|不懂题目要求]]':
      n===2?'整数读入示例是 `scanf("%d", &x);`。':'先观察读入的值。');
    const a=await ask({source:skeleton,question:'后面怎么写 我写不来了'});
    assert.equal(a.history.turns[0].posture,'DIAGNOSE');
    const b=await ask({source:skeleton,question:typed?'我不懂 scanf 写法':'不懂读入写法',guidance:typed?undefined:'respond'});
    assert.equal(calls.length,2);
    const turn=b.history.turns[1];
    assert.equal(turn.posture,'SYNTAX_TEACH');
    assert.equal(turn.codeShape,'skeleton');
    assert.equal(turn.stage,'L1_HINT');
    assert.equal(turn.checks,undefined);
    assert.match(turn.reply,/scanf/);
    assert.ok(calls.every(c=>!c.tools?.length));
    assert.doesNotMatch(calls[1].messages[0].content,/可短答|150 字|不要给修复语句/);
    assert.doesNotMatch(calls[1].messages.at(-1)!.content,/回复后直接追问/);
    assert.match(calls[0].messages.at(-1)!.content,/learning/);
    assert.equal(JSON.parse(calls[0].messages.at(-1)!.content).learning.guidance,undefined);
    await ask({question:'关闭行为辅导后再问'},false);
    assert.doesNotMatch(JSON.stringify(calls[2].messages),/learning|observedSpanSec/);
    assert.match(JSON.stringify(calls[2].messages),/后面怎么写/);
    const fork=await ask({source:skeleton,editTurnId:a.history.turns[0].id,question:'后面怎么写'});
    assert.equal(fork.history.turns.length,1);
    assert.equal(fork.history.turns[0].posture,'DIAGNOSE');
  }
});

test('syntax reply rewrites a last-line solution once, then teaches the requested topic',async t=>{
  const {ask,calls}=await simulatedTutor(t,()=> 'printf("%d", a+b);');
  const result=await ask({source:skeleton,question:'scanf 怎么读整数'});
  assert.equal(calls.length,2);
  assert.match(result.history.turns[0].reply,/scanf\("%d", &x\)/);
  assert.doesNotMatch(JSON.stringify(result.events),/a\+b/);
});

test('OJ reference program filtering keeps constraints on both sides and all non-Hint sections',()=>{
  const sample='Here is a sample solution for problem 1000 using C/GCC:\n#include <stdio.h>\nint main(){puts("}"); return 0;}';
  const prompt='精度要求 double。\r\n'+sample+'\nprogram p1000(input,output); begin end.\npublic class Main { void run(){} }\n多组输入直到 EOF。';
  const sanitize=(title:string,text:string)=>sanitizeTutorStatement([{title,content:[text]}],false);
  const result=sanitize('Hint',prompt);
  assert.match(result,/double/);assert.match(result,/EOF/);
  assert.doesNotMatch(result,/public class|p1000|stdio|return 0/);
  assert.ok(sanitize('题目描述',sample).includes(sample));
  const embedded=sample.replace('#include','Read until EOF. Use double precision.\n#include');
  assert.match(sanitize('Hint',embedded),/Read until EOF\. Use double precision\./);
  const hint='float的精度可能不够。你应该使用double类型。t 可能为0，坑';
  assert.equal(sanitize('提示',hint),'提示\n'+hint);
});

import { followups } from '../src/tutorPrompts';
import { confusion, teachesInputLoop } from '../electron/core/pedagogy';
const ojFixture: OjTutorContext = {
  problem: {ref:{id:1000},problemId:1000,title:'A+B',limits:'1s',statement:'多组数据，读到输入末尾 EOF。',
    samples:[{input:'1 2\n2 5\n',output:'3\n7\n'}]},
  submission:{id:25,verdict:'答案错误',accepted:false,pending:false,language:'C',time:'',memory:''},
};
const oneGroup = 'int main(){int a,b;scanf("%d %d",&a,&b);printf("%d",a+b);}';
const shell = 'while (scanf("%d", &x) != EOF) { /* 处理当前组 */ }';

test('CASE-002 switches from L2 to a direct idiom example without a new VM or a rewrite', async t=>{
  const {ask,calls,executions}=await simulatedTutor(t,(_,i)=>[
    '你的程序读取了几组？','只输出了 3。应在什么条件下继续读取下一组？',
    '假设输入合法，EOF 表示文件结束。'+shell+' 换成自己的变量，再用两组输入验证。',
  ][i-1] ?? 'while (scanf("%d %d",&a,&b)!=EOF) { printf("%d",a+b); }');
  const send=(question:string)=>ask({source:oneGroup,question},true,undefined,'',ojFixture);
  await send('为什么答案错误了');
  await send('好像不会被处理 那怎么办');
  const {history,events}=await send('不知道');
  assert.deepEqual(history.turns.map(t=>t.stage),['L1_HINT','L2_EVIDENCE','L2_EVIDENCE']);
  assert.deepEqual(history.turns.map(t=>t.posture),['SOCRATIC_GUIDE','SOCRATIC_GUIDE','SYNTAX_TEACH']);
  assert.equal(history.turns[2].deadlockEscape,true);
  assert.match(history.turns[2].reply,/while/);
  assert.equal(executions.length,1);
  assert.equal(calls.length,3);
  assert.equal(events.some(e=>e.kind==='sandbox'),false);
  assert.match(calls[2].messages[0].content,/编程惯用法教学/);
  assert.doesNotMatch(calls[2].messages[0].content,/150 字|让学生预测/);
  assert.deepEqual(calls[2].tools?.map(tool=>tool.function.name),['oj_read_problem']);
  assert.equal(JSON.parse(calls[2].messages.at(-1)!.content).sandboxEvidence.reused,true);
  assert.equal(JSON.parse(calls[2].messages.at(-1)!.content).oj.problem.problemRef,'previous');
  assert.equal(JSON.parse(calls[2].messages.at(-1)!.content).oj.submission.id,25);

  // Fork at the third question and use the same button payload as the renderer.
  const prompts=followups(history.turns[1]);
  assert.ok(prompts.some(p=>p.label==='再拆小一步'));
  const button=prompts.find(p=>p.label==='直接讲这一步')!;
  const retry=await ask({source:oneGroup,question:button.question,guidance:button.guidance,
    editTurnId:history.turns[2].id},true,undefined,'',ojFixture);
  assert.equal(retry.history.turns[2].deadlockEscape,true);
  assert.equal(retry.history.turns[2].stage,'L2_EVIDENCE');
  assert.match(retry.history.turns[2].reply,/while \(scanf\("%d", &x\) != EOF\)/);
  assert.doesNotMatch(retry.history.turns[2].reply,/printf|a\+b|你猜/);
  assert.equal(calls.length,5);
  assert.equal(executions.length,1);
});

test('idiom routing handles other patterns, isolated branches, changed source and no solution requests', async t=>{
  for (const text of ['怎么交换两个变量','如何遍历链表','数组怎么初始化','双重循环怎么写','多组数据怎么读到 EOF'])
    assert.equal(syntaxTopic(text),'idiom',text);
  for (const text of ['对','是','不知道，直接把这题完整代码写给我'])
    assert.equal(confusion({...request,question:text}),undefined);
  for (const text of ['第一行是整数 T 表示组数，怎么读多组','遇到 0 结束怎么循环读入','unexpected EOF 报错'])
    assert.equal(teachesInputLoop(text,'',''),false);
  assert.notEqual(syntaxTopic('unexpected EOF 报错怎么办'),'idiom');
  const {ask,calls}=await simulatedTutor(t,()=> '临时变量能保存先前的值。');
  const start=await ask({question:'两个数的位置不对'});
  const next=await ask({question:'搞不懂你在说什么'});
  assert.equal(next.history.turns[1].deadlockEscape,true);
  assert.match(calls[1].messages[0].content,/编程惯用法教学/);
  assert.doesNotMatch(calls[1].messages[0].content,/while \(scanf/);
  const changed=await ask({question:'搞不懂你在说什么',source:source+' '});
  assert.equal(changed.history.turns[2].deadlockEscape,false);
  const fork=await ask({question:'不知道',editTurnId:start.done.turnId});
  assert.equal(fork.history.turns[0].deadlockEscape,false);
  const second=await ask({question:'不知道欸'});
  assert.equal(second.history.turns[1].deadlockEscape,true);
  const refused=await ask({question:'不知道，直接把这题完整代码写给我'});
  assert.equal(refused.history.turns.at(-1)?.deadlockEscape,false);
});

test('syntax teaching allows multi-syntax generic snippets while blocking task variables and solution expressions',()=>{
  const info=analyzeCodeContext({...request,source:oneGroup});
  const check=(s:string)=>syntaxTeachViolation(s,info,'idiom',true,true);
  assert.equal(check(shell),undefined);
  assert.equal(check('while (scanf("%d", &x) == 1) { ... }'),undefined);
  assert.equal(check('int x;\nwhile (scanf("%d", &x) != EOF) {\n    printf("%d\\n", x);\n}'),undefined);
  assert.equal(check('int temp = left; left = right; right = temp;'),undefined);
  assert.equal(syntaxTeachViolation(shell,info,'scanf'),undefined);
  for (const s of [shell.replace('&x','&a'),
    shell.replace('/* 处理当前组 */','a+b;'), shell.replace('处理当前组','a + b'),
    shell+' printf("%d", x+y);', shell+' printf("%d", a+b);', '你猜这次返回几？',
    'while (scanf("%d %d", &a, &b) != EOF) { printf("%d",a+b); }',
    'while (scanf("%d %d", &x, &y) != EOF) { printf("%d", x + y); }'])
    assert.ok(check(s),s);
});

test('sandbox reuses evidence in the model payload and on tool requests, while verify reruns',async t=>{
  const {ask,calls,executions}=await simulatedTutor(t,(_,n)=>n===3
    ? {mode:'run',stdin:'1 2\n2 5\n',code:'',line:0} : '观察这组输出。');
  const send=(question:string,extra:Partial<TutorRequest>={})=>ask({question,...extra},true,undefined,'',ojFixture);
  await send('第一次');
  await send('再看一下');
  const cached=await send('继续解释');
  assert.equal(cached.history.turns[2].checks,undefined);
  assert.equal(executions.length,1);
  const reused=JSON.parse(calls[2].messages.at(-1)!.content).sandboxEvidence;
  assert.equal(reused.reused,true);
  assert.match(reused.result,/不可信输出/);
  assert.doesNotMatch(calls[2].messages[0].content,/不可信输出/);
  assert.match(calls[3].messages.at(-1)!.content,/不可信输出/);
  await send('继续分析');
  assert.equal(executions.length,1);
  await send('再跑一次');
  await send('验证猜想',{guidance:'verify'});
  await send('继续分析',{source:source+' '});
  await send('输入 8 9');
  assert.equal(executions.length,5);
  assert.equal(executions.at(-1)?.stdin,'8 9');
});

test('sandbox failures and mismatched debug positions do not become cache hits',async()=>{
  const {matchingCheck}=await import('../electron/core/tutor-sessions.mjs');
  const check:SandboxCheck={mode:'debug',line:3,stdin:'42',result:'观察\n[沙盒命令退出码 0]'};
  assert.equal(matchingCheck([check],check),check);
  for (const result of ['沙盒不可用','已取消。','未安装 C11 沙盒镜像，未执行代码。','沙盒超时，已停止。','[沙盒命令退出码 152]'])
    assert.equal(matchingCheck([{...check,result}],check),undefined);
  for (const diff of [{mode:'run' as const},{line:2},{stdin:'43'},{hiddenTest:true},{code:source}])
    assert.equal(matchingCheck([{...check,...diff}],check),undefined);
});

test('problem and code references depend on the actual final history window',async()=>{
  const {planMessages}=await import('../electron/core/tutor-sessions.mjs');
  const context={code:source,oj:ojFixture};
  const first=planMessages([],request,context);
  const turn={...request,label:'first',reply:'first response',prompt:first.prompt,includesSource:true,
    code:{file:'main.c',text:source},ojProblemSig:first.ojProblemSig};
  const send=(ctx:typeof context,reply='first response')=>JSON.parse(planMessages([{...turn,reply}],request,ctx).prompt);
  assert.equal(send(context).codeRef,'previous');
  assert.equal(send({...context,code:source+' '}).oj.problem.problemRef,'previous');
  const changed=send({...context,oj:{...ojFixture,problem:{...ojFixture.problem,limits:'2s'}}});
  assert.equal(changed.oj.problem.statement,ojFixture.problem.statement);
  assert.equal(changed.codeRef,'previous');
  const evicted=send({...context,code:'x'.repeat(4000)},'y'.repeat(45000));
  assert.equal(evicted.oj.problem.statement,ojFixture.problem.statement);
  assert.equal(evicted.code.length,4000);
});

test('Pi may read only the confirmed OJ statement during a guided conversation',async t=>{
  const {ask,calls,executions}=await simulatedTutor(t,(_,i)=>i===2?{readProblem:true}:'题面要求读到输入末尾。');
  await ask({source:skeleton,question:'后面怎么写'},true,undefined,'',ojFixture);
  const result=await ask({source:skeleton,question:'请重新看看这道题',guidance:'respond'},true,undefined,'',ojFixture);
  assert.equal(calls.length,3);
  assert.equal(executions.length,0);
  assert.deepEqual(calls[1].tools?.map(tool=>tool.function.name),['oj_read_problem']);
  assert.equal(JSON.parse(calls[1].messages.at(-1)!.content).oj.problem.problemRef,'previous');
  const tool=calls[2].messages.find(m=>m.role==='tool');
  assert.deepEqual(JSON.parse(tool!.content),ojFixture.problem);
  assert.equal(calls[2].tools?.length??0,0);
  assert.equal(result.history.turns[1].reply,'题面要求读到输入末尾。');
});
