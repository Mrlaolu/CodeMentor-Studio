import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { LearningSession } from '../electron/core/learning-session';
import { LearningSync } from '../electron/core/learning-sync';
import { OjService } from '../electron/core/oj';
import { defaults } from '../electron/core/store';
import { learningBatchSize, learningUploadPath, validLearningBatch } from '../shared/learning-upload';
import { createLearningServer } from '../server/learning';
import { exportTraining } from '../server/learning-export';
import { activityKey, TaskActivity } from '../electron/core/learning';
import type { LearningOutcome } from '../shared/learning';

async function localServer(server: ReturnType<typeof createServer>) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return 'http://127.0.0.1:' + address.port;
}

test('enabling guidance preserves local failures without disclosing them to the model while disabled', () => {
  const settings = { ...defaults, adaptiveTutor: false };
  const session = new LearningSession(() => settings, () => assert.fail('memory only'));
  session.edit('a.c', 12, 3);
  session.beginCheck('a.c', { file: 'a.c', mode: 'file', action: 'test', stdin: '3', expected: '5', execution: 'capture', closeInput: true });
  session.onRun({ kind: 'phase', phase: 'compiling' });
  session.onRun({ kind: 'done', verdict: 'wrong-answer' });
  assert.equal(session.tutor('file:a.c'), undefined);
  settings.adaptiveTutor = true;
  const sample = session.tutor('file:a.c')!.observe()!;
  assert.equal(sample.state, 'debugging');
  assert.equal(sample.metrics.edits, 1);
  assert.equal(sample.metrics.failures, 1);
  assert.equal(session.tutor('file:b.c')!.observe()!.metrics.failures, 0);
  session.reset();
  assert.equal(session.tutor('file:a.c')!.observe()!.metrics.failures, 0);
});

test('a paused classroom outbox preserves old entries and ignores edits and checks while paused', () => {
  const sync = new LearningSync(':memory:', 'http://127.0.0.1:1', false);
  try {
    sync.edit('student', 1, 0);
    sync.flushEdits();
    assert.equal(sync.status('student').pending, 0);
    sync.setEnabled(true);
    sync.edit('student', 2, 0);
    sync.setEnabled(false);
    sync.record('student', { version: 1, kind: 'check', eventId: randomUUID(), action: 'test', verdict: 'wrong-answer' });
    assert.equal(sync.status('student').pending, 1);
  } finally { sync.close(); }
});

test('OJ expiry detaches pending AI and check callbacks from the next learner', async t => {
  const server = createServer((request, response) => {
    const page = request.url?.includes('loginpage.php')
      ? '<form method="post" action="login.php"><input name="user_id"><input name="password"></form>'
      : request.url?.includes('problemset.php')
        ? '<div id="profile"><a href="userinfo.php?user=first">first</a><a href="logout.php">exit</a></div>'
        : '<div id="profile"><a href="loginpage.php">login</a></div>';
    response.end('<div id="main">' + page + '</div>');
  });
  t.after(() => { server.close(); });
  const recorded: string[] = [];
  const session = new LearningSession(() => ({ ...defaults, adaptiveTutor: true }), () => {}, {
    edit: id => recorded.push(id + ':edit'), flushEdits: () => {},
    record: (id, record) => recorded.push(id + ':' + record.kind),
  });
  const oj = new OjService(await localServer(server) + '/JudgeOnline/', account => session.reset(account));
  await oj.login('first', 'fixture');
  session.edit('a.c', 1, 0);
  const trace = session.tutor('file:a.c')!;
  const sample = trace.observe()!;
  assert.equal(sample.metrics.edits, 1);
  session.beginCheck('a.c', { file: 'a.c', mode: 'file', action: 'build', stdin: '' });
  session.onRun({ kind: 'phase', phase: 'compiling' });
  await assert.rejects(oj.submissions(), /登录已失效/);
  assert.equal(oj.account(), null);
  assert.equal(session.tutor('file:a.c')!.observe()!.metrics.edits, 0);
  session.reset('second');
  trace.sent(sample);
  trace.reply('old');
  session.onRun({ kind: 'done', verdict: 'built' });
  session.edit('a.c', 2, 0);
  assert.equal(trace.observe(), undefined);
  const next = session.tutor('file:a.c')!;
  next.sent(next.observe()!);
  assert.deepEqual(recorded, ['first:edit', 'second:edit', 'second:sample']);
});

test('outbox isolates a full invalid batch, unexpected fields and mismatched accounts before sending', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-outbox-'));
  const file = path.join(dir, 'queue.sqlite');
  const received: string[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    received.push(body);
    response.writeHead(204, { 'X-CodeMentor-Learning': '1' }).end();
  });
  const url = await localServer(server) + learningUploadPath;
  const sync = new LearningSync(file, url);
  const db = new DatabaseSync(file);
  t.after(async () => {
    sync.close();
    db.close();
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const insert = db.prepare('INSERT INTO outbox (operator_id,payload) VALUES (?,?)');
  for (let i = 0; i < learningBatchSize; i++) insert.run('A', '{');
  const valid = { operatorId: 'A', capturedAt: new Date().toISOString(),
    record: { version: 1, kind: 'edits', eventId: randomUUID(), edits: 1, inserted: 1, deleted: 0 } };
  insert.run('B', JSON.stringify(valid));
  insert.run('A', JSON.stringify({ ...valid, secret: 'unexpected' }));
  insert.run('A', JSON.stringify(valid));
  for (let i = 0; i < 200 && sync.status('A').pending; i++) await delay(25);
  assert.equal(sync.status('A').pending, 0);
  assert.equal(sync.status('A').quarantined, learningBatchSize + 1);
  assert.equal(sync.status('B').quarantined, 1);
  assert.deepEqual(received.map(body => JSON.parse(body)), [{ version: 1, records: [valid] }]);
  assert.equal(validLearningBatch({ version: 1, records: [{ ...valid, capturedAt: '2026-02-31T00:00:00.000Z' }] }), false);
});

test('training export pairs within account, omits identities and publishes only a complete directory', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-export-'));
  const file = path.join(dir, 'server.sqlite');
  const server = createLearningServer(file);
  const url = await localServer(server) + learningUploadPath;
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const sample = new TaskActivity(0, () => {}).snapshot(1);
  const outcome = { kind: 'outcome', version: 1, sampleId: sample.sampleId, nextAction: 'query' };
  const capturedAt = new Date().toISOString();
  const records = [
    { operatorId: 'learner-A', capturedAt, record: sample }, { operatorId: 'learner-A', capturedAt, record: outcome },
    { operatorId: 'learner-B', capturedAt, record: sample }, { operatorId: 'learner-C', capturedAt, record: outcome },
  ];
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 1, records }) });
  assert.equal(response.status, 204);
  const target = path.join(dir, 'export');
  assert.equal(exportTraining(file, target), 1);
  assert.throws(() => exportTraining(file, target), /already exists/);
  const rows = JSON.parse(await fs.readFile(path.join(target, 'learner-1.json'), 'utf8'));
  assert.deepEqual(rows, [{ learning: outcome }, { learning: sample }]);
  const db = new DatabaseSync(file);
  db.exec("UPDATE learning_records SET payload = '{}' WHERE operator_id = 'learner-C'");
  db.close();
  assert.throws(() => exportTraining(file, path.join(dir, 'failed')), /Invalid stored/);
  assert.deepEqual((await fs.readdir(dir)).filter(name => name.startsWith('failed')), []);
});

test('same task distinguishes independent debugging from immediate clarification', () => {
  const outcomes: LearningOutcome[] = [];
  const task = new TaskActivity(0, result => outcomes.push(result));
  assert.equal(task.snapshot(0).state, 'insufficient');
  task.startCheck(0, 'sample-a');
  task.finishCheck(1_000, 'test', 'sample-a', false, 'wrong-answer');
  task.edit(21_000, 10, 3);
  const retry = task.startCheck(299_000, 'sample-a');
  task.finishCheck(300_000, 'test', 'sample-a', retry, 'wrong-answer');
  const first = task.snapshot(302_000);
  assert.equal(first.state, 'repeated-failure');
  assert.deepEqual(first.metrics, { edits: 1, inserted: 10, deleted: 3, buildChecks: 0, runChecks: 0, sampleChecks: 2,
    failures: 2, maxFailureStreak: 2, editsAfterFailure: 1, failedRechecks: 1, successfulRechecks: 0,
    firstErrorToEditSec: 20, observedSpanSec: 302, sinceReplySec: null });
  task.query(302_000);
  task.reply(305_000, 'same', first.sampleId);
  assert.equal(task.snapshot(310_000, 'other').state, 'insufficient');
  assert.equal(task.snapshot(335_001, 'same').state, 'insufficient');
  const next = task.snapshot(310_000, 'same');
  assert.equal(next.state, 'quick-followup');
  assert.equal(next.metrics.sinceReplySec, 5);
  task.query(310_000, 'same');
  task.reply(320_000, 'same', next.sampleId);
  task.edit(322_000, 1, 2);
  task.edit(323_000, 1, 2);
  assert.deepEqual(outcomes.map(x => [x.sampleId, x.nextAction]), [[first.sampleId, 'query'], [next.sampleId, 'edit']]);
  assert.equal(task.snapshot(323_000, 'same').state, 'debugging');
  assert.equal(next.metrics.edits, 0);
});

test('recovery requires edited comparable check; stopped runs cannot prove recovery', () => {
  const task = new TaskActivity(0, () => {});
  task.finishCheck(1, 'test', 'sample-a', false, 'wrong-answer');
  task.edit(2, 1, 0);
  for (const other of ['build', 'sample-b']) {
    const retry = task.startCheck(3, other);
    assert.equal(retry, false);
    task.finishCheck(4, other === 'build' ? 'build' : 'test', other, retry, other === 'build' ? 'built' : 'passed');
  }
  task.finishCheck(5, 'test', 'sample-a', true, 'stopped');
  assert.equal(task.snapshot(6).metrics.successfulRechecks, 0);
  const retry = task.startCheck(7, 'sample-a');
  assert.equal(retry, true);
  task.finishCheck(8, 'test', 'sample-a', retry, 'passed');
  assert.equal(task.snapshot(9).state, 'rechecked');
  assert.equal(activityKey('OJ-2311.cpp'), 'oj:2311');
  assert.notEqual(activityKey('week/oj-2311.cpp'), activityKey('oj-2311.cpp'));
  task.finishCheck(10, 'debug', undefined, false, 'runtime-error');
  task.edit(11, 8, 1);
  const interactiveRetry = task.startCheck(12, undefined);
  assert.equal(interactiveRetry, false);
  task.finishCheck(13, 'debug', undefined, interactiveRetry, 'finished');
  assert.equal(task.snapshot(14).metrics.successfulRechecks, 1);
});

test('work labels use the first observed action and a different conversation censors a pending query label', () => {
  const outcomes: LearningOutcome[] = [];
  const task = new TaskActivity(0, outcome => outcomes.push(outcome));
  task.reply(0, 'one', 'a');
  task.query(5, 'two');
  task.reply(10, 'two', 'b');
  task.startCheck(12, 'compile');
  task.edit(13, 5, 0);
  assert.deepEqual(outcomes.map(x => [x.sampleId, x.nextAction]), [['b', 'check']]);
  assert.equal(task.snapshot(14, 'two').state, 'editing');
});

test('offline decision stump pairs records by ID and holds out complete learners', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'codementor-learning-'));
  const files = ['a.json', 'b.json'].map(file => path.join(folder, file));
  t.after(async () => { for (const file of files) await fs.rm(file, { force: true }); await fs.rmdir(folder); });
  for (const file of files) {
    const rows: { learning: unknown }[] = [];
    for (let i = 0; i < 5; i++) {
      const task = new TaskActivity(0, outcome => rows.push({ learning: outcome }));
      if (i % 2) task.edit(0, 8, 1);
      const sample = task.snapshot(100);
      rows.push({ learning: sample });
      task.query(100);
      task.reply(102, 'chat', sample.sampleId);
      if (i === 4) continue;
      if (i % 2) task.edit(120, 2, 0);
      else task.query(120, 'chat');
    }
    await fs.writeFile(file, JSON.stringify(rows.reverse()));
  }
  const run = (...args: string[]) => promisify(execFile)(process.execPath, ['scripts/train-learning.mjs', ...args]);
  const result = JSON.parse((await run(...files)).stdout);
  assert.equal(result.pairedSamples, 8);
  assert.equal(result.missingOutcomes, 2);
  assert.equal(result.leaveOneLearnerOut.balancedAccuracy, 1);
  assert.equal(result.leaveOneLearnerOut.majorityBaselineAccuracy, 0.5);
  assert.equal(result.treeFitOnAllSamples.feature, 'edits');
  await assert.rejects(run(files[0], files[0]), /重复样本/);
});
