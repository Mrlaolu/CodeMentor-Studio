// One export per learner. Predict the first observed action after a tutor reply.
import { readFile } from 'node:fs/promises';

const features = ['edits', 'inserted', 'deleted', 'buildChecks', 'runChecks', 'sampleChecks',
  'failures', 'maxFailureStreak', 'editsAfterFailure', 'failedRechecks', 'successfulRechecks',
  'firstErrorToEditSec', 'observedSpanSec', 'sinceReplySec'];

async function load(file) {
  const rows = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(rows)) throw new Error('请输入从学习记录导出的 JSON 数组。');
  const samples = new Map(), outcomes = new Map();
  for (const { learning } of rows) {
    if (learning?.version !== 1) continue;
    if (learning.kind === 'sample') samples.set(learning.sampleId, learning);
    if (learning.kind === 'outcome') outcomes.set(learning.sampleId, learning.nextAction);
  }
  const paired = [];
  for (const [id, sample] of samples) {
    const action = outcomes.get(id);
    if (!['query', 'edit', 'check'].includes(action)) continue;
    const values = Object.fromEntries(features.map(f => {
      const n = sample.metrics[f];
      if (n === null && (f === 'sinceReplySec' || f === 'firstErrorToEditSec')) return [f, -1];
      if (!Number.isFinite(n) || n < 0) throw new Error('记录中存在无效的数值指标。');
      return [f, n];
    }));
    paired.push({ id, values, target: Number(action === 'query') });
  }
  if (!paired.length) throw new Error('有导出文件尚无配对样本。需要提问、收到回复并执行下一步操作。');
  return { paired, observed: samples.size };
}

// A depth-one CART tree, minimizing the within-leaf sum of squared errors.
function fit(rows) {
  const n = rows.length;
  const positives = rows.reduce((sum, row) => sum + row.target, 0);
  const loss = (count, pos) => pos * (1 - pos / count);
  let best = loss(n, positives);
  let tree = { constant: positives / n };
  for (const feature of features) {
    const sorted = [...rows].sort((a, b) => a.values[feature] - b.values[feature]);
    let leftPos = 0;
    for (let i = 1; i < n; i++) {
      leftPos += sorted[i - 1].target;
      if (i < 2 || n - i < 2 || sorted[i - 1].values[feature] === sorted[i].values[feature]) continue;
      const error = loss(i, leftPos) + loss(n - i, positives - leftPos);
      if (error < best - 1e-9) {
        best = error;
        tree = { feature, atMost: sorted[i - 1].values[feature], leftQueryRate: leftPos / i,
          rightQueryRate: (positives - leftPos) / (n - i) };
      }
    }
  }
  return tree;
}
const predict = (tree, row) => tree.constant ??
  (row.values[tree.feature] <= tree.atMost ? tree.leftQueryRate : tree.rightQueryRate);

async function main(files) {
  if (files.length < 2) throw new Error('用法：node scripts/train-learning.mjs 学生A.json 学生B.json …（每位学生一份）');
  const exports = await Promise.all(files.map(load));
  const groups = exports.map(group => group.paired);
  const all = groups.flat();
  if (new Set(all.map(row => row.id)).size !== all.length) throw new Error('不同导出间含重复样本，请按学生分开导出。');
  if (new Set(all.map(row => row.target)).size < 2) throw new Error('需要同时观察到先追问和先动手两种结果。');
  let trueQuery = 0, falseQuery = 0, missedQuery = 0, trueWork = 0, baselineCorrect = 0;
  for (const [index, test] of groups.entries()) {
    const train = groups.filter((_, j) => j !== index).flat();
    const tree = fit(train);
    const majority = Number(train.filter(row => row.target).length >= train.length / 2);
    for (const row of test) {
      const query = predict(tree, row) >= 0.5;
      if (query && row.target) trueQuery++;
      else if (query) falseQuery++;
      else if (row.target) missedQuery++;
      else trueWork++;
      if (majority === row.target) baselineCorrect++;
    }
  }
  const observed = exports.reduce((sum, group) => sum + group.observed, 0);
  console.log(JSON.stringify({ target: '回复后先追问', learners: groups.length, observedSamples: observed,
    pairedSamples: all.length, missingOutcomes: observed - all.length, queryFirst: trueQuery + missedQuery,
    leaveOneLearnerOut: { trueQuery, falseQuery, missedQuery, trueWork,
      accuracy: (trueQuery + trueWork) / all.length, majorityBaselineAccuracy: baselineCorrect / all.length,
      balancedAccuracy: (trueQuery / (trueQuery + missedQuery) + trueWork / (trueWork + falseQuery)) / 2 },
    treeFitOnAllSamples: fit(all) }, null, 2));
}
main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
