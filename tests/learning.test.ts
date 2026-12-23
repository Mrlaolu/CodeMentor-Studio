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
import { LearningSync, projectV1 } from '../electron/core/learning-sync';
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

import { Profiles, classify } from '../electron/core/learner-profile';
import { StudyLog } from '../electron/core/study';
import { Observations } from '../electron/core/observations';
import { effectiveMastery } from '../shared/profile';
import type { RunEvent } from '../shared/types';
const formatFailure: RunEvent = { kind:'done', verdict:'compile-error', diagnostics:[
  { file:'m.c', line:1, column:1, severity:'error', message:"format '%d' expects argument of type int" }] };

test('profiles decay to neutral, ignore weak signals and deduplicate A B A within account', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'cms-profile-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const p = new Profiles(root);
  const r = p.data.concepts['io-format'];
  for (const [mastery,expected] of [[.9,.7],[.1,.3]]) {
    assert.equal(effectiveMastery({...r,mastery},Date.parse(r.lastUpdatedAt)+14*86400000),expected);
  }
  assert.equal(classify('int a[2];',{kind:'done',verdict:'wrong-answer'}).strong.size,0);
  assert.equal(classify('p->next = a[i];',{kind:'done',runtimeFailure:{kind:'signal',source:'gdb',signal:'SIGSEGV',stack:[],exitCode:null,message:''}}).strong.size,0);
  for (const id of ['A','B']) p.observe(id,'oj:1004','',formatFailure,{id,charged:new Set()});
  assert.ok(p.summary().includes('输入输出'));
  p.dismiss('io-format',true);
  p.observe('A','oj:1004','',formatFailure,{id:'C',charged:new Set()});
  assert.equal(r.failureEpisodeCount,2);
  assert.equal(p.summary(),'');
  p.observe('D','oj:1004','',formatFailure,{id:'D',charged:new Set()},Date.now()+100);
  assert.ok(p.summary().includes('输入输出'));
  p.select('student-b');
  assert.equal(p.summary(),'');
  assert.ok(new Profiles(root).summary().includes('输入输出'));
  for(let i=0;i<101;i++) p.observe(String(i),'local','a[i]',{kind:'done'});
  assert.equal(p.data.seenEvidenceKeys.length,100);
  p.clear();
  assert.equal(p.data.seenEvidenceKeys.length,0);
});

test('three attempts cost one deduction; three turns, undo and concept questions preserve attribution', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'cms-study-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const study = new StudyLog(root,'control');
  let time = Date.now();
  for (const [kind,score] of [['unassisted',.53],['patch-assisted',.42],['hint-guided',.48]] as const) {
    const p = new Profiles(root);
    p.select(kind);
    const o = new Observations(p,study,()=>time);
    const check=(id:string)=>o.check('file','same',id,'',formatFailure);
    check('first');
    if(kind==='unassisted'){check('second');check('third');}
    else {
      for(const id of ['L1','concept','L2','L3']) {
        time+=10000;
        const query=o.beginQuery('file', id==='concept'?'concept':'chat',id,false);
        if (id!=='concept') query.emit({kind:'stage',id,stage:id==='L3'?'L3_PATCH':id==='L2'?'L2_EVIDENCE':'L1_HINT',
          posture:id==='L3'?'PATCH_RECHECK':'SOCRATIC_GUIDE',codeShape:'partial'});
        query.emit({kind:'done',id,conversationId:'session',turnId:id,
          suggestion:id==='L3'?{before:'a',replacement:'b',explanation:'c'}:undefined});
      }
      assert.equal(p.data.helpSeeking.recentOutcomes.length,2);
      assert.equal(p.data.helpSeeking.recentOutcomes[0].action,'query');
      o.patch('L3',false);
      if(kind==='hint-guided'){o.patch('L3',true);o.action('file','edit');}
    }
    o.action('file','check');
    o.check('file','same','pass','',{kind:'done',verdict:'passed'});
    assert.equal(Number(p.data.concepts['io-format'].mastery.toFixed(2)),score);
    const rows=(await fs.readFile(study.file,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
    assert.equal(rows.at(-1).fixAttribution,kind);
    assert.equal(rows.filter(r=>r.type==='study.episode_end').length,1);
    assert.equal(rows.filter(r=>r.type==='study.query' && r.episodeId===rows.at(-1).episodeId).length,kind==='unassisted'?0:3);
    study.clear();
  }
});

test('experiment log survives ordinary event rotation and produces the hand-calculated rates',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cms-study-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const study=new StudyLog(dir,'control');
  const {Store}=await import('../electron/core/store');
  const store=new Store(dir);
  for(const [i,firstAction] of (['edit','edit','check','query'] as const).entries()) {
    const queryId=String(i);
    study.append({type:'study.query',queryId,behaviorIncluded:false,profileIncluded:false,tutorMode:'chat',stage:'L1_HINT',
      hasLocalSample:false,profileRuleVersion:1,replyStatus:'done',repliedAt:new Date().toISOString()});
    study.append({type:'study.turn_end',queryId,firstAction,firstActionDelayMs:1000,manualEdit:firstAction==='edit',
      quickFollowup:firstAction==='query',endReason:'action'});
  }
  await fs.writeFile(path.join(dir,'events.jsonl'),(' '.repeat(2100)+'\n').repeat(1100));
  await store.event('workspace.open','打开');
  for(const queryId of ['0','1']){
    study.append({type:'study.patch',queryId,episodeId:queryId,patchApplied:true,patchUndone:false,sameCheckRetried:queryId==='1',sameCheckPassed:false});
    study.append({type:'study.episode_end',episodeId:queryId,endReason:'timeout',fixAttribution:'unknown'});
  }
  const {stdout}=await promisify(execFile)(process.execPath,['scripts/eval-learning.mjs',study.file]);
  const {total}=JSON.parse(stdout);
  assert.equal(total.firstWork,'3/4 (75.0%)');
  assert.equal(total.quickFollowup,'1/4 (25.0%)');
  assert.equal(total.legacyUnmarkedTurns,4);
  assert.equal(total.quickFollowupAdjusted,'暂无数据');
  assert.equal(total.patchRetry,'1/2 (50.0%)');
  assert.equal(total.patchPass,'0/1 (0.0%)');
  study.clear();
  assert.equal(await fs.readFile(study.file,'utf8'),'');
});

test('v1 projection drops local fields and preserves the exact metric whitelist', () => {
  const task = new TaskActivity(0, () => {});
  const sample = task.snapshot(1000);
  const extra = {queryId:'local',episodeId:'local',profileIncluded:true,caseId:'local',file:'local.c'};
  const mixed = {...sample, ...extra, metrics:{...sample.metrics, ...extra}};
  const records = [mixed,
    {version:1,kind:'edits',eventId:randomUUID(),edits:1,inserted:2,deleted:0,...extra},
    {version:1,kind:'check',eventId:randomUUID(),action:'test',verdict:'passed',...extra},
    {version:1,kind:'outcome',sampleId:sample.sampleId,nextAction:'edit',...extra},
  ] as const;
  const upload = records.map(record=>({operatorId:'student', capturedAt:new Date().toISOString(), record:projectV1(record)}));
  assert.ok(validLearningBatch({version:1,records:upload}));
  assert.doesNotMatch(JSON.stringify(upload),/local|profileIncluded/);
});

test('case content persists without evidence, isolated by account, task and compiler settings', async t => {
  const {SampleCases, caseScope, buildKey} = await import('../electron/core/sample-cases');
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'cms-cases-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const cases = new SampleCases(root);
  const first = caseScope('a',root,'a.c'), other = caseScope('b',root,'a.c');
  const items = ['1','2'].map(caseId=>({caseId, input:caseId, name:caseId, expected:'', compareExpected:true,origin:{kind:'manual' as const}}));
  cases.access(first,{scope:first,cases:items});
  for (const item of items) cases.remember(first,item.caseId,buildKey(defaults),{
    action:'test',scope:'file',file:'a.c',hash:'source',diagnostics:[],verdict:'passed',exitCode:0,
    sample:{id:item.caseId,stdin:item.input,expected:'',stdout:'',stderr:''}
  });
  assert.ok(cases.find(first,'1',defaults));
  assert.equal(cases.find(first,'1',{...defaults,timeoutMs:999}),undefined);
  assert.equal(cases.find(other,'1',defaults),undefined);
  assert.equal(cases.access(other).cases.length,0);
  assert.throws(()=>cases.access(other,{scope:first,cases:items}));
  assert.equal(cases.access(caseScope('a',root,'b.c')).cases.length,0);
  items[0].input = 'changed';
  cases.access(first,{scope:first,cases:items});
  assert.equal(cases.find(first,'1',defaults),undefined);
  assert.ok(cases.find(first,'2',defaults));
  const restarted = new SampleCases(root);
  assert.equal(restarted.access(first).cases[0].input,'changed');
  assert.equal(restarted.find(first,'2',defaults),undefined);
});

test('account reset rejects late replies, and OJ AC is counted separately and only once', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'cms-reset-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const profiles = new Profiles(root);
  const o = new Observations(profiles,new StudyLog(root,''));
  profiles.select('A');
  const old = o.beginQuery('file','chat','a',false);
  profiles.submission(42,true,'二叉树');
  profiles.submission(43,false,'数组');
  profiles.submission(42,true,'二叉树');
  assert.deepEqual(profiles.data.oj,{submissions:2,accepted:1});
  assert.equal(profiles.data.concepts['tree-recursion'].exposureCount,1);
  o.reset();
  profiles.select('B');
  old.emit({kind:'done',id:'a',conversationId:'session',turnId:'turn'});
  assert.equal(profiles.data.helpSeeking.totalQueries,0);
  assert.equal(profiles.data.oj,undefined);
});

test('turn timeout and repair timeout are independent; changing inputs does not count as fixing', async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cms-timing-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const study=new StudyLog(root,'A');
  let time=Date.now();
  const o=new Observations(new Profiles(root),study,()=>time);
  o.check('file','original','first','',{...formatFailure,caseId:'second'});
  const q=o.beginQuery('file','chat','q',true);
  assert.equal(q.retryCaseId,'second');
  q.emit({id:'q',kind:'done',conversationId:'conversation',turnId:'turn'});
  time+=300000;
  o.expire();
  assert.equal(o.activeFingerprint,'original');
  o.check('file','changed','pass','',{kind:'done',verdict:'passed'});
  o.check('file','another','failure','',formatFailure);
  time+=1800000;
  o.expire();
  assert.equal(o.activeFingerprint,undefined);
  const events=(await fs.readFile(study.file,'utf8')).trim().split('\n').map(r=>JSON.parse(r));
  assert.deepEqual(events.filter(r=>r.type==='study.turn_end').map(r=>r.firstAction),['none']);
  assert.deepEqual(events.filter(r=>r.type==='study.episode_end').map(r=>[r.fixAttribution,r.endReason]),
    [['unknown','switched'],['unknown','timeout']]);
  assert.equal(o.profiles.data.concepts['io-format'].unassistedFixes,0);
});

test('a clean F7 closes a build episode and gives the same success to the patch and the offline report', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cms-f7-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const study = new StudyLog(root,'A');
  const p = new Profiles(root);
  let now = Date.now();
  const o = new Observations(p,study,()=>now);
  const warning: RunEvent = {kind:'done',verdict:'built',diagnostics:[
    {...formatFailure.diagnostics![0],severity:'warning'},
    {...formatFailure.diagnostics![0],severity:'warning',message:"'x' is used uninitialized [-Wuninitialized]"},
  ]};
  const clear: RunEvent = {kind:'done',verdict:'built',diagnostics:[
    {...formatFailure.diagnostics![0],severity:'warning',message:"unused variable 'i' [-Wunused-variable]"},
  ]};
  const check = (id:string,run:RunEvent)=>o.check('file','build',id,'',run);
  const apply = (id:string)=>{
    o.beginQuery('file','revision',id,false).emit({id,kind:'done',conversationId:'chat',turnId:id,
      suggestion:{before:'x',replacement:'&x',explanation:'check address'}});
    o.patch(id,false);
  };
  check('compile',formatFailure);
  apply('patch-1');
  now+=500;
  check('compiled',clear);
  assert.equal(p.data.helpSeeking.patchRecheckedPassCount,1);
  assert.equal(o.activeFingerprint,undefined);
  check('warnings',warning);
  assert.equal(o.activeFingerprint,'build');
  apply('patch-2');
  check('same-warnings',warning);
  assert.equal(p.data.helpSeeking.patchRecheckedCount,2);
  assert.equal(p.data.helpSeeking.patchRecheckedPassCount,1);
  assert.equal(p.data.concepts['init-boundary'].failureEpisodeCount,1);
  assert.equal(p.data.concepts['io-format'].failureEpisodeCount,2);
  now+=900;
  check('clean',clear);
  assert.equal(o.activeFingerprint,undefined);
  assert.equal(p.data.helpSeeking.patchRecheckedPassCount,2);
  assert.equal(p.data.concepts['io-format'].patchAssistedFixes,2);
  const rows=(await fs.readFile(study.file,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(rows.filter(r=>r.sameCheckPassed).map(r=>r.timeToPassMs),[500,900]);
  assert.deepEqual(rows.filter(r=>r.type==='study.episode_end').map(r=>r.fixAttribution),['patch-assisted','patch-assisted']);
  const {stdout}=await promisify(execFile)(process.execPath,['scripts/eval-learning.mjs',study.file]);
  assert.equal(JSON.parse(stdout).total.patchPass,'2/2 (100.0%)');
});

test('invalid sample JSON and invalid case shapes are archived before the next save',async t=>{
  const {SampleCases,caseScope} = await import('../electron/core/sample-cases');
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'cms-broken-cases-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const store=new SampleCases(root);
  const scope=caseScope('a',root,'a.c');
  const dir=path.join(root,'sample-cases');
  const file=path.join(dir,scope+'.json');
  for(const text of ['{"partial":', '[{"caseId":1}]']) {
    await fs.writeFile(file,text);
    assert.deepEqual(store.access(scope),{scope,cases:[],recovered:true});
    const backups=(await fs.readdir(dir)).filter(name=>name.startsWith(scope+'.json.damaged-'));
    assert.ok((await Promise.all(backups.map(name=>fs.readFile(path.join(dir,name),'utf8')))).includes(text));
    const item={caseId:'1',name:'a',input:'restored',expected:'',compareExpected:false,origin:{kind:'manual' as const}};
    store.access(scope,{scope,cases:[item]});
    assert.equal(store.access(scope).cases[0].input,'restored');
  }
});

test('foundation counts reflect distinct checks, ignore strings and survive profile migration and restart',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cms-foundation-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const old = new Profiles(dir).data;
  delete old.level;
  delete old.foundation;
  old.concepts['io-format'].exposureCount=7;
  await fs.writeFile(path.join(dir,'learner-profiles.json'),JSON.stringify({local:old}));
  const p=new Profiles(dir);
  assert.equal(p.data.level,'developing');
  assert.equal(p.data.concepts['io-format'].exposureCount,7);
  assert.match(p.summary(Date.now(),analyzeCodeContext({mode:'chat',id:'x',question:'',source:'int a;'})),/暂无基础输入输出/);
  p.setLevel('beginner');
  const sample='while(scanf("%d",&n)==1) printf("%d", n);';
  p.observe('a','test',sample,{kind:'done',verdict:'built'});
  p.observe('b','test','puts("scanf(for("); // scanf(); while(1)',{kind:'done',verdict:'passed'});
  p.observe('a','test',sample,{kind:'done',verdict:'built'});
  p.observe('c','test',sample,{kind:'done',verdict:'passed'});
  p.observe('d','test',sample,{...formatFailure,verdict:'built'});
  const restored=new Profiles(dir);
  assert.equal(restored.data.level,'beginner');
  assert.deepEqual(restored.data.foundation,{basicIoBuilt:1,basicIoPassed:1,basicLoopBuilt:1,basicLoopPassed:1});
  restored.select('other');
  assert.equal(restored.data.level,'developing');
  restored.select(null);
  restored.clear();
  assert.equal(restored.data.foundation?.basicIoPassed,0);
  assert.equal(restored.data.level,'developing');
});

import { analyzeCodeContext } from '../electron/core/code-readiness';
test('research retains raw follow-ups while the adjusted denominator excludes dialogue and legacy rows',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cms-dialogue-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const study=new StudyLog(dir,'control');
  let now=Date.now();
  const o=new Observations(new Profiles(dir),study,()=>now);
  for(const [i,posture] of (['DIAGNOSE','SYNTAX_TEACH','SOCRATIC_GUIDE','SOCRATIC_GUIDE'] as const).entries()){
    const id=String(i);
    const q=o.beginQuery('a','chat',id,false,{id,mode:'chat',question:i===1?'不懂读入写法':'再看一下',conversationId:'one'},'beginner');
    q.emit({kind:'stage',id,stage:'L1_HINT',posture,codeShape:i?'partial':'skeleton',evidenceState:'none'});
    q.emit({kind:'done',id,conversationId:'one',turnId:id});
    now+=6000;
  }
  o.action('a','edit');
  assert.equal(o.profiles.data.helpSeeking.quickFollowupCount,1);
  assert.equal(o.profiles.data.helpSeeking.recentOutcomes.length,2);
  const {stdout}=await promisify(execFile)(process.execPath,['scripts/eval-learning.mjs',study.file]);
  const {total}=JSON.parse(stdout);
  assert.equal(total.quickFollowup,'3/4 (75.0%)');
  assert.equal(total.quickFollowupAdjusted,'1/2 (50.0%)');
  assert.equal(total.legacyUnmarkedTurns,0);
  // A reply outside graded tutoring (e.g. ordinary C++ chat) has no stage event.
  o.beginQuery('a','chat','raw',false).emit({kind:'done',id:'raw',conversationId:'one',turnId:'raw'});
  o.action('a','query');
  assert.equal(o.profiles.data.helpSeeking.quickFollowupCount,1);
  assert.equal(o.profiles.data.helpSeeking.recentOutcomes.length,2);
});

test('confusion is excluded before the guided turn is settled, with an explicit escape in the next query',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cms-idiom-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const study=new StudyLog(dir,'control');
  const o=new Observations(new Profiles(dir),study);
  for(const [id,question] of [['first','帮我看看'],['next','不知道']]){
    const q=o.beginQuery('file','chat',id,false,{id,mode:'chat',question,conversationId:'chat'});
    assert.equal(o.profiles.data.helpSeeking.quickFollowupCount,0);
    q.emit({kind:'stage',id,stage:'L2_EVIDENCE',posture:id==='first'?'SOCRATIC_GUIDE':'SYNTAX_TEACH',
      codeShape:'partial',deadlockEscape:id==='next'});
    q.emit({kind:'done',id,conversationId:'chat',turnId:id});
  }
  const rows=(await fs.readFile(study.file,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(rows[1].excludedFromDependency,true);
  assert.equal(rows[1].quickFollowup,true);
  assert.equal(rows[2].deadlockEscape,true);
  assert.equal(o.profiles.data.helpSeeking.recentOutcomes.length,0);
});
