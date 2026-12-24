import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

export const LEARNING_STATES = [
  'quick-followup',
  'repeated-failure',
  'debugging',
  'rechecked',
  'testing',
  'editing',
  'insufficient',
];

const STATE_LABELS = {
  'quick-followup': '回复后直接追问',
  'repeated-failure': '修改后仍遇到失败',
  debugging: '正在排查失败',
  rechecked: '修改后复测成功',
  testing: '已做本地检查',
  editing: '已编辑代码',
  insufficient: '观察信息较少',
  unrecorded: '未记录状态（旧日志）',
};

function pct(num, den) {
  if (!den) return null;
  return Number(((num / den) * 100).toFixed(1));
}

function fmtPct(num, den) {
  if (!den) return '暂无数据';
  return `${((num / den) * 100).toFixed(1)}% (${num}/${den})`;
}

function avg(values) {
  if (!values.length) return null;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2));
}

export function parseAnalyzeArgs(argv) {
  const opts = {
    input: undefined,
    out: path.join(REPO_ROOT, 'eval-results'),
    json: undefined,
    md: undefined,
    mock: false,
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mock') opts.mock = true;
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg === '--input' || arg === '-i') opts.input = argv[++i];
    else if (arg === '--out') opts.out = argv[++i];
    else if (arg === '--json') opts.json = argv[++i];
    else if (arg === '--md') opts.md = argv[++i];
    else if (!arg.startsWith('-') && !opts.input) opts.input = arg;
    else throw new Error(`未知参数：${arg}`);
  }
  if (!opts.mock && !opts.input) {
    throw new Error('用法：node scripts/analyze-outcomes.mjs <study-events.jsonl|导出目录> [--out eval-results] [--mock]');
  }
  return opts;
}

function parseRowsText(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  }
  const rows = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean) continue;
    try {
      rows.push(JSON.parse(clean));
    } catch {
      rows.push({ __malformed: true });
    }
  }
  return rows;
}

async function loadInputRecords(inputPath) {
  const info = await stat(inputPath);
  if (info.isDirectory()) {
    const entries = (await readdir(inputPath)).filter(name => name.endsWith('.json') || name.endsWith('.jsonl')).sort();
    const groups = [];
    for (const name of entries) {
      const full = path.join(inputPath, name);
      const raw = await readFile(full, 'utf8');
      groups.push({ source: name, rows: parseRowsText(raw) });
    }
    return { sourceKind: 'directory', sourcePath: inputPath, groups };
  }
  const raw = await readFile(inputPath, 'utf8');
  return {
    sourceKind: 'file',
    sourcePath: inputPath,
    groups: [{ source: path.basename(inputPath), rows: parseRowsText(raw) }],
  };
}

function createMockStudyRows() {
  return [
    // Episode 1: quick-followup -> semantic leak rewrite pass -> edit -> passed (hint-guided, 2 turns)
    {
      type: 'study.query',
      queryId: 'q1',
      episodeId: 'ep1',
      tutorMode: 'chat',
      stage: 'L1_HINT',
      learningState: 'editing',
      behaviorIncluded: true,
      profileIncluded: true,
      lexicalBlocked: false,
      semanticChecked: true,
      semanticBlocked: false,
      semanticDegraded: false,
      rewriteCount: 0,
      fallbackUsed: false,
      replyStatus: 'done',
    },
    { type: 'study.turn_end', queryId: 'q1', episodeId: 'ep1', firstAction: 'query', quickFollowup: true, excludedFromDependency: false, endReason: 'next-query' },
    {
      type: 'study.query',
      queryId: 'q2',
      episodeId: 'ep1',
      tutorMode: 'chat',
      stage: 'L2_EVIDENCE',
      learningState: 'quick-followup',
      behaviorIncluded: true,
      profileIncluded: true,
      lexicalBlocked: false,
      semanticChecked: true,
      semanticBlocked: true,
      semanticViolationType: 'leak',
      semanticDegraded: false,
      rewriteCount: 1,
      rewritePassed: true,
      fallbackUsed: false,
      replyStatus: 'done',
    },
    { type: 'study.turn_end', queryId: 'q2', episodeId: 'ep1', firstAction: 'edit', quickFollowup: false, excludedFromDependency: false, endReason: 'action' },
    { type: 'study.episode_end', episodeId: 'ep1', fixAttribution: 'hint-guided', endReason: 'passed' },

    // Episode 2: repeated-failure -> lexical block rewrite pass -> check -> passed (hint-guided, 1 turn)
    {
      type: 'study.query',
      queryId: 'q3',
      episodeId: 'ep2',
      tutorMode: 'chat',
      stage: 'L2_EVIDENCE',
      learningState: 'repeated-failure',
      behaviorIncluded: true,
      profileIncluded: true,
      lexicalBlocked: true,
      semanticChecked: false,
      semanticBlocked: false,
      rewriteCount: 1,
      rewritePassed: true,
      fallbackUsed: false,
      replyStatus: 'done',
    },
    { type: 'study.turn_end', queryId: 'q3', episodeId: 'ep2', firstAction: 'check', quickFollowup: false, excludedFromDependency: false, endReason: 'action' },
    { type: 'study.episode_end', episodeId: 'ep2', fixAttribution: 'hint-guided', endReason: 'passed' },

    // Episode 3: repeated-failure -> L3_PATCH applied -> passed (patch-assisted, NOT independent recovery)
    {
      type: 'study.query',
      queryId: 'q4',
      episodeId: 'ep3',
      tutorMode: 'revision',
      stage: 'L3_PATCH',
      learningState: 'repeated-failure',
      behaviorIncluded: true,
      profileIncluded: true,
      lexicalBlocked: false,
      semanticChecked: false,
      semanticBlocked: false,
      rewriteCount: 0,
      fallbackUsed: false,
      replyStatus: 'done',
    },
    { type: 'study.turn_end', queryId: 'q4', episodeId: 'ep3', firstAction: 'check', quickFollowup: false, excludedFromDependency: false, endReason: 'action' },
    { type: 'study.patch', queryId: 'q4', episodeId: 'ep3', patchApplied: true, patchUndone: false, sameCheckRetried: true, sameCheckPassed: true },
    { type: 'study.episode_end', episodeId: 'ep3', fixAttribution: 'patch-assisted', endReason: 'passed' },

    // Episode 4: debugging -> missing nextAction (timeout) & timeout episode
    {
      type: 'study.query',
      queryId: 'q5',
      episodeId: 'ep4',
      tutorMode: 'chat',
      stage: 'L1_HINT',
      learningState: 'debugging',
      behaviorIncluded: true,
      profileIncluded: true,
      lexicalBlocked: true,
      semanticChecked: false,
      semanticBlocked: false,
      rewriteCount: 1,
      rewritePassed: false,
      fallbackUsed: true,
      replyStatus: 'done',
    },
    { type: 'study.turn_end', queryId: 'q5', episodeId: 'ep4', firstAction: 'none', quickFollowup: false, excludedFromDependency: false, endReason: 'timeout' },
    { type: 'study.episode_end', episodeId: 'ep4', fixAttribution: 'unknown', endReason: 'timeout' },

    // Episode 5: unassisted recovery
    { type: 'study.episode_end', episodeId: 'ep5', fixAttribution: 'unassisted', endReason: 'passed' },
  ];
}

function emptyStateBucket() {
  return { total: 0, labeled: 0, missing: 0, edit: 0, check: 0, query: 0, actionSwitch: 0 };
}

function finalizeStateBuckets(buckets) {
  const orderedKeys = [...LEARNING_STATES, ...(buckets.unrecorded?.total ? ['unrecorded'] : [])];
  return Object.fromEntries(
    orderedKeys.map(state => {
      const b = buckets[state] ?? emptyStateBucket();
      return [
        state,
        {
          label: STATE_LABELS[state] ?? state,
          total: b.total,
          labeled: b.labeled,
          missing: b.missing,
          missingRate: pct(b.missing, b.total),
          edit: b.edit,
          check: b.check,
          query: b.query,
          asr: pct(b.actionSwitch, b.labeled),
        },
      ];
    }),
  );
}

export function analyzeOutcomeGroups(groups) {
  const studyQueries = new Map();
  const studyTurns = new Map();
  const studyPatches = new Map();
  const studyEpisodes = new Map();
  const learningSamples = new Map();
  const learningOutcomes = new Map();
  let malformedRows = 0;

  for (const [groupIndex, group] of groups.entries()) {
    for (const row of group.rows) {
      if (!row || typeof row !== 'object' || row.__malformed) {
        malformedRows++;
        continue;
      }
      if (row.type === 'study.query' && row.queryId) {
        studyQueries.set(row.queryId, row);
      } else if (row.type === 'study.turn_end' && row.queryId) {
        studyTurns.set(row.queryId, row);
      } else if (row.type === 'study.patch' && row.queryId) {
        studyPatches.set(row.queryId, row);
      } else if (row.type === 'study.episode_end' && row.episodeId) {
        studyEpisodes.set(row.episodeId, row);
      } else {
        const rec = row.learning ?? (row.version === 1 && row.kind ? row : undefined);
        if (rec?.version === 1 && rec.kind === 'sample' && rec.sampleId) {
          learningSamples.set(`${groupIndex}:${rec.sampleId}`, rec);
        } else if (rec?.version === 1 && rec.kind === 'outcome' && rec.sampleId) {
          learningOutcomes.set(`${groupIndex}:${rec.sampleId}`, rec.nextAction);
        }
      }
    }
  }

  const hasStudy = studyQueries.size > 0 || studyEpisodes.size > 0;
  const hasLearning = learningSamples.size > 0;

  // 1) Action Switch Rate (ASR) + missing-label rate + 7-state distribution
  const stateBuckets = Object.fromEntries(LEARNING_STATES.map(s => [s, emptyStateBucket()]));
  stateBuckets.unrecorded = emptyStateBucket();

  let totalRepliesForAsr = 0;
  let labeledReplies = 0;
  let missingReplies = 0;
  let editFirst = 0;
  let checkFirst = 0;
  let queryFirst = 0;
  let quickFollowupCount = 0;
  let quickFollowupEligible = 0;
  let quickFollowupAdjustedCount = 0;
  let quickFollowupAdjustedEligible = 0;

  const recordAsrSample = (state, action, turnRow) => {
    const key = LEARNING_STATES.includes(state) ? state : 'unrecorded';
    const bucket = stateBuckets[key];
    totalRepliesForAsr++;
    bucket.total++;

    if (action === 'edit' || action === 'check' || action === 'query') {
      labeledReplies++;
      bucket.labeled++;
      if (action === 'edit') {
        editFirst++;
        bucket.edit++;
        bucket.actionSwitch++;
      } else if (action === 'check') {
        checkFirst++;
        bucket.check++;
        bucket.actionSwitch++;
      } else {
        queryFirst++;
        bucket.query++;
      }
      if (turnRow && typeof turnRow.quickFollowup === 'boolean') {
        quickFollowupEligible++;
        if (turnRow.quickFollowup) quickFollowupCount++;
        if (turnRow.excludedFromDependency === false) {
          quickFollowupAdjustedEligible++;
          if (turnRow.quickFollowup) quickFollowupAdjustedCount++;
        }
      }
    } else {
      // Strictly track missing nextAction separately — never count into edit/check work.
      missingReplies++;
      bucket.missing++;
    }
  };

  if (hasStudy) {
    for (const q of studyQueries.values()) {
      if (q.replyStatus !== 'done' || q.tutorMode === 'concept') continue;
      const turn = studyTurns.get(q.queryId);
      const action = turn && ['edit', 'check', 'query'].includes(turn.firstAction) ? turn.firstAction : undefined;
      recordAsrSample(q.learningState, action, turn);
    }
  } else if (hasLearning) {
    for (const [compositeId, sample] of learningSamples.entries()) {
      const action = learningOutcomes.get(compositeId);
      recordAsrSample(sample.state, action, undefined);
    }
  }

  const actionSwitchCount = editFirst + checkFirst;

  // 2) Independent Recovery Rate (IRR) & 3) Turns-to-Fix (TTF)
  const queriesByEpisode = new Map();
  const l3UsedEpisodes = new Set();
  for (const q of studyQueries.values()) {
    if (!q.episodeId) continue;
    if (!queriesByEpisode.has(q.episodeId)) queriesByEpisode.set(q.episodeId, []);
    queriesByEpisode.get(q.episodeId).push(q);
    if (q.stage === 'L3_PATCH' && q.replyStatus === 'done') l3UsedEpisodes.add(q.episodeId);
  }
  const activePatchEpisodes = new Set();
  for (const p of studyPatches.values()) {
    if (p.episodeId && p.patchApplied && !p.patchUndone) activePatchEpisodes.add(p.episodeId);
  }

  const allEpisodeIds = new Set([
    ...studyEpisodes.keys(),
    ...queriesByEpisode.keys(),
    ...[...studyPatches.values()].map(p => p.episodeId).filter(Boolean),
  ]);

  let finishedEpisodes = 0;
  let unfinishedEpisodes = 0;
  let resolvedEpisodes = 0;
  let independentRecoveries = 0;
  let unassistedFixes = 0;
  let hintGuidedFixes = 0;
  let patchAssistedFixes = 0;
  const ttfAllResolved = [];
  const ttfIndependent = [];

  for (const epId of allEpisodeIds) {
    const ep = studyEpisodes.get(epId);
    if (!ep || !['passed', 'switched', 'timeout', 'reset'].includes(ep.endReason)) {
      unfinishedEpisodes++;
      continue;
    }
    finishedEpisodes++;
    if (ep.endReason === 'passed') {
      resolvedEpisodes++;
      const turnCount = (queriesByEpisode.get(epId) ?? []).filter(q => q.replyStatus === 'done').length;
      ttfAllResolved.push(turnCount);

      const usedPatch =
        ep.fixAttribution === 'patch-assisted' || activePatchEpisodes.has(epId) || l3UsedEpisodes.has(epId);
      if (ep.fixAttribution === 'unassisted') unassistedFixes++;
      else if (ep.fixAttribution === 'hint-guided') hintGuidedFixes++;
      else if (ep.fixAttribution === 'patch-assisted') patchAssistedFixes++;

      if (!usedPatch && (ep.fixAttribution === 'unassisted' || ep.fixAttribution === 'hint-guided')) {
        independentRecoveries++;
        ttfIndependent.push(turnCount);
      }
    }
  }

  // 4) Guardrail trigger & rewrite/fallback metrics
  const doneQueries = [...studyQueries.values()].filter(q => q.replyStatus === 'done');
  let lexicalBlocked = 0;
  let semanticChecked = 0;
  let semanticBlocked = 0;
  let semanticLeak = 0;
  let semanticHallucination = 0;
  let semanticDegraded = 0;
  let rewriteTotal = 0;
  let rewritePassed = 0;
  let fallbackUsed = 0;

  for (const q of doneQueries) {
    const hadRewrite = (q.rewriteCount ?? 0) > 0;
    const isLexical =
      q.lexicalBlocked === true || (q.lexicalBlocked === undefined && hadRewrite && !q.semanticBlocked);
    if (isLexical) lexicalBlocked++;
    if (q.semanticChecked) semanticChecked++;
    if (q.semanticBlocked) {
      semanticBlocked++;
      if (q.semanticViolationType === 'leak') semanticLeak++;
      else if (q.semanticViolationType === 'hallucination') semanticHallucination++;
    }
    if (q.semanticDegraded) semanticDegraded++;
    if (q.fallbackUsed) fallbackUsed++;
    if (hadRewrite) {
      rewriteTotal++;
      if (q.rewritePassed === true || (q.rewritePassed === undefined && !q.fallbackUsed)) {
        rewritePassed++;
      }
    }
  }

  return {
    dataFormat: hasStudy ? 'study-events' : hasLearning ? 'learning-v1-export' : 'empty',
    learnersOrFiles: groups.length,
    malformedRows,
    asr: {
      totalEligibleReplies: totalRepliesForAsr,
      labeledReplies,
      missingLabels: missingReplies,
      missingLabelRate: pct(missingReplies, totalRepliesForAsr),
      editFirst,
      checkFirst,
      queryFirst,
      actionSwitchCount,
      rate: pct(actionSwitchCount, labeledReplies),
      quickFollowupRate: pct(quickFollowupCount, quickFollowupEligible),
      quickFollowupAdjustedRate: pct(quickFollowupAdjustedCount, quickFollowupAdjustedEligible),
      byBehaviorState: finalizeStateBuckets(stateBuckets),
    },
    irr: {
      totalEpisodes: allEpisodeIds.size,
      finishedEpisodes,
      unfinishedEpisodes,
      resolvedEpisodes,
      independentRecoveries,
      rate: pct(independentRecoveries, finishedEpisodes),
      resolutionRate: pct(resolvedEpisodes, finishedEpisodes),
      attribution: {
        unassisted: unassistedFixes,
        hintGuided: hintGuidedFixes,
        patchAssisted: patchAssistedFixes,
      },
    },
    ttf: {
      resolvedEpisodesWithTurns: ttfAllResolved.length,
      meanTurnsAllResolved: avg(ttfAllResolved),
      meanTurnsIndependent: avg(ttfIndependent),
    },
    guardrail: {
      validReplies: doneQueries.length,
      lexicalBlocked,
      lexicalBlockRate: pct(lexicalBlocked, doneQueries.length),
      semanticChecked,
      semanticBlocked,
      semanticBlockRate: pct(semanticBlocked, semanticChecked || doneQueries.length),
      semanticLeak,
      semanticHallucination,
      semanticDegraded,
      semanticDegradeRate: pct(semanticDegraded, semanticChecked),
      rewriteTotal,
      rewritePassed,
      rewritePassRate: pct(rewritePassed, rewriteTotal),
      fallbackUsed,
      fallbackRate: pct(fallbackUsed, doneQueries.length),
    },
  };
}

export function formatOutcomesMarkdown(report) {
  const { asr, irr, ttf, guardrail } = report;
  const lines = [
    `## 闭环行为结果指标汇总（数据源：${report.dataFormat}，文件/账号数：${report.learnersOrFiles}）`,
    '',
    '### 1. 核心结果指标总表',
    '| 指标 | 数值 | 口径说明 |',
    '| --- | ---: | --- |',
    `| **行动转化率 (ASR)** | ${fmtPct(asr.actionSwitchCount, asr.labeledReplies)} | 收到有效回复后首动作为 edit (${asr.editFirst}) 或 check (${asr.checkFirst}) 占已标记样本比例 |`,
    `| 标签缺失率 | ${fmtPct(asr.missingLabels, asr.totalEligibleReplies)} | 缺失 nextAction / 超时未观察样本单列，不归入先动手类 |`,
    `| **自主修复率 (IRR)** | ${fmtPct(irr.independentRecoveries, irr.finishedEpisodes)} | 已结束 episode 中复测通过且未依赖 L3_PATCH 的比例（未结束 ${irr.unfinishedEpisodes}） |`,
    `| 总修复通过率 | ${fmtPct(irr.resolvedEpisodes, irr.finishedEpisodes)} | 含 unassisted=${irr.attribution.unassisted}、hint-guided=${irr.attribution.hintGuided}、patch-assisted=${irr.attribution.patchAssisted} |`,
    `| **排错收敛效率 (TTF)** | ${ttf.meanTurnsAllResolved === null ? '暂无数据' : `${ttf.meanTurnsAllResolved} 轮`} | 已修复 episode 平均求助轮数（自主修复子集：${ttf.meanTurnsIndependent === null ? '暂无数据' : `${ttf.meanTurnsIndependent} 轮`}，需与 IRR 联合解读） |`,
    '',
    '### 2. 按 7 类行为状态分解的 ASR 与样本分布',
    '| 行为状态 | 中文名 | 样本数 | 已标记 | 缺失率 | edit | check | query | ASR |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...Object.entries(asr.byBehaviorState).map(([state, b]) => {
      const mark = state === 'quick-followup' || state === 'repeated-failure' ? `**${state}**` : state;
      return `| ${mark} | ${b.label} | ${b.total} | ${b.labeled} | ${b.missingRate === null ? '-' : `${b.missingRate}%`} | ${b.edit} | ${b.check} | ${b.query} | ${b.asr === null ? '-' : `${b.asr}%`} |`;
    }),
    '',
    '### 3. 护栏触发与改写统计',
    '| 护栏指标 | 数值 |',
    '| --- | ---: |',
    `| 有效回复总数 | ${guardrail.validReplies} |`,
    `| 一级词法拦截率 | ${fmtPct(guardrail.lexicalBlocked, guardrail.validReplies)} |`,
    `| 二级语义门控拦截率（相对已检） | ${fmtPct(guardrail.semanticBlocked, guardrail.semanticChecked)}（leak=${guardrail.semanticLeak}, hallucination=${guardrail.semanticHallucination}） |`,
    `| 二级语义门控降级放行率 | ${fmtPct(guardrail.semanticDegraded, guardrail.semanticChecked)} |`,
    `| 改写后通过率 | ${fmtPct(guardrail.rewritePassed, guardrail.rewriteTotal)} |`,
    `| 本地兜底触发率 | ${fmtPct(guardrail.fallbackUsed, guardrail.validReplies)} |`,
  ];
  return lines.join('\n');
}

export async function runOutcomeAnalysis(options) {
  const loaded = options.mock
    ? { sourceKind: 'mock', sourcePath: 'mock', groups: [{ source: 'mock-study-events.jsonl', rows: createMockStudyRows() }] }
    : await loadInputRecords(options.input);

  const report = {
    generatedAt: new Date().toISOString(),
    sourceKind: loaded.sourceKind,
    sourcePath: loaded.sourcePath,
    mock: Boolean(options.mock),
    ...analyzeOutcomeGroups(loaded.groups),
  };
  const markdown = formatOutcomesMarkdown(report);

  if (options.out || options.json || options.md) {
    const outDir = options.out ?? path.dirname(options.json ?? options.md);
    await mkdir(outDir, { recursive: true });
    const jsonFile = options.json ?? path.join(outDir, 'outcomes-report.json');
    const mdFile = options.md ?? path.join(outDir, 'outcomes-report.md');
    await writeFile(jsonFile, JSON.stringify(report, null, 2), 'utf8');
    await writeFile(mdFile, markdown + '\n', 'utf8');
    report.jsonFile = jsonFile;
    report.mdFile = mdFile;
  }

  return { report, markdown };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const opts = parseAnalyzeArgs(process.argv.slice(2));
  runOutcomeAnalysis(opts)
    .then(({ report, markdown }) => {
      if (!opts.quiet) {
        console.log(markdown);
        if (report.jsonFile) console.log(`\nJSON 报告：${report.jsonFile}`);
        if (report.mdFile) console.log(`Markdown 表格：${report.mdFile}`);
      }
    })
    .catch(err => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
