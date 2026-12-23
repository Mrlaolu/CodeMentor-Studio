import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

function rate(items, predicate) {
  const n = items.filter(predicate).length;
  return items.length ? n + '/' + items.length + ' (' + (100*n/items.length).toFixed(1) + '%)' : '暂无数据';
}

export function evaluate(rows) {
  // Patch events are snapshots: keep the last state, including a later undo.
  const queries=new Map(), turns=new Map(), patches=new Map(), episodes=new Map();
  let unknownRows=0;
  for (const r of rows) {
    if (r?.type==='study.episode_end' && r.episodeId) episodes.set(r.episodeId,r);
    else if (r?.type==='study.query' && r.queryId) queries.set(r.queryId,r);
    else if (r?.type==='study.turn_end' && r.queryId) turns.set(r.queryId,r);
    else if (r?.type==='study.patch' && r.queryId) patches.set(r.queryId,r);
    else unknownRows++;
  }
  // A partial export can include the start of an episode without its end.
  for (const row of [...queries.values(), ...patches.values(), ...turns.values()]) {
    if (row.episodeId && !episodes.has(row.episodeId)) episodes.set(row.episodeId, {fixAttribution:'unknown'});
  }
  const done=[...queries.values()].filter(r=>r.replyStatus==='done');
  const eligible=done.filter(r=>r.tutorMode && r.tutorMode!=='concept');
  const actions=eligible.map(q=>turns.get(q.queryId)).filter(r=>r && ['edit','check','query'].includes(r.firstAction));
  const linked=[...patches.values()].filter(r=>r.patchApplied===true && queries.get(r.queryId)?.replyStatus==='done');
  const complete=linked.filter(p=>p.patchUndone===false && typeof p.sameCheckRetried==='boolean' &&
    (p.sameCheckRetried || ['timeout','passed','switched'].includes(episodes.get(p.episodeId)?.endReason)));
  const retried=complete.filter(p=>p.sameCheckRetried && typeof p.sameCheckPassed==='boolean');
  const results=[...episodes.values()];
  const fixes=['unassisted','hint-guided','patch-assisted'];
  const resolved=results.filter(r=>r.endReason==='passed' && fixes.includes(r.fixAttribution));
  const stages={};
  for (const q of done) {
    const stage=q.tutorMode==='concept'?'concept':q.stage??'未分级';
    stages[stage]=(stages[stage]??0)+1;
  }
  return {
    queries:queries.size, successfulReplies:done.length, stages,
    conceptRate:rate(done.filter(r=>r.tutorMode),r=>r.tutorMode==='concept'),
    firstWork:rate(actions,r=>r.firstAction!=='query'),
    quickFollowup:rate(actions.filter(r=>typeof r.quickFollowup==='boolean'),r=>r.quickFollowup),
    quickFollowupAdjusted:rate(actions.filter(r=>r.excludedFromDependency===false && typeof r.quickFollowup==='boolean'),r=>r.quickFollowup),
    legacyUnmarkedTurns:actions.filter(r=>typeof r.excludedFromDependency!=='boolean').length,
    missingAction:eligible.length-actions.length,
    patchApplied:linked.length, patchUndone:linked.filter(r=>r.patchUndone).length,
    patchRetry:rate(complete,r=>r.sameCheckRetried), patchPass:rate(retried,r=>r.sameCheckPassed),
    patchUnknown:patches.size-linked.length+linked.filter(r=>!r.patchUndone && !complete.includes(r)).length,
    episodes:episodes.size, resolved:resolved.length, unresolvedOrUnknown:episodes.size-resolved.length,
    attribution:Object.fromEntries(fixes.map(name=>[name,rate(resolved,r=>r.fixAttribution===name)])),
    unknownRows,
  };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  if (!process.argv[2]) throw new Error('用法 node scripts/eval-learning.mjs <导出的研究日志.jsonl>');
  const raw=(await readFile(process.argv[2],'utf8')).trim();
  const rows=raw.startsWith('[')?JSON.parse(raw):raw.split(/\r?\n/).filter(Boolean).map(line=>{
    try {return JSON.parse(line);} catch {return null;}
  });
  const groups=Object.groupBy(rows,row=>row?.condition??'unknown');
  console.log(JSON.stringify({total:evaluate(rows), byCondition:Object.fromEntries(Object.entries(groups).map(([k,v])=>[k,evaluate(v)]))},null,2));
}
