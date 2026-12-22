import { useEffect, useRef, useState } from 'react';
import type { SampleCase } from '../shared/sample';
import type { DesktopAPI, Example, RunEvent } from '../shared/types';

type Outcome = { event: RunEvent; expected?: string; stale?: boolean };
function blank(n = 1): SampleCase {
  return {caseId:crypto.randomUUID(),name:'样例 '+n,input:'',expected:'',compareExpected:false,origin:{kind:'manual'}};
}

export function useSampleCases(api:DesktopAPI, root:string|undefined, file:string|undefined, revision:number,
    settingsKey:string, example:Example|undefined, notify:(message:string,error?:boolean)=>void) {
  const [items,setItems] = useState<SampleCase[]>(()=>[blank()]);
  const [selected,select] = useState('');
  const [scope,setScope] = useState('');
  const [results,setResults] = useState<Record<string,Outcome>>({});
  const [summary,setSummary] = useState('');
  const current = items.find(c=>c.caseId===selected) ?? items[0];
  const running = useRef<SampleCase[]>([]);
  const invalidated = useRef(false);
  const activeCase = useRef('');
  const wasEmpty = useRef(false);
  useEffect(()=>{
    let live = true;
    running.current = [];
    setResults({}); setSummary(''); setScope(''); setItems([blank()]); select('');
    if (!root || !file) return;
    void api.cases(file).then(result=>{
      if (!live) return;
      if (!result.ok) return notify(result.error,true);
      const saved = result.value;
      if (saved.recovered) notify('样例文件损坏，原文件已在同目录备份，现可重新填写样例。',true);
      wasEmpty.current = !saved.cases.length;
      setItems(saved.cases.length ? saved.cases : [blank()]);
      setScope(saved.scope);
    });
    return ()=>{live=false;};
  },[root,file,revision,api]);
  useEffect(()=>{
    if (example && scope && wasEmpty.current) {
      wasEmpty.current = false;
      setItems([{...blank(),input:example.input,expected:example.output}]);
    }
  },[example,scope]);

  function invalidate() {
    invalidated.current = true;
    setSummary('');
    setResults(prev=>Object.fromEntries(Object.entries(prev).map(([id,row])=>[id,{...row,stale:true}])));
  }
  useEffect(invalidate,[settingsKey]);
  useEffect(()=>api.onRun(event=>{
    const cases = running.current;
    if (!cases.length) return;
    if (event.phase==='starting' && event.caseId) activeCase.current = event.caseId;
    if (event.kind==='case' && event.caseId) {
      const item = cases.find(c=>c.caseId===event.caseId);
      if (item) setResults(prev=>({...prev,[item.caseId]:{event,expected:item.compareExpected?item.expected:undefined,stale:invalidated.current}}));
    }
    if (event.kind==='done') {
      running.current = [];
      const target = event.caseId ?? (activeCase.current || cases[0].caseId);
      if (cases.length>1 && !invalidated.current) setSummary('batch');
      setResults(prev=>prev[target] ? prev : {...prev,[target]:{event,stale:invalidated.current}});
    }
  }),[api]);
  function commit(next:SampleCase[]) {
    if (!file || !scope) return;
    wasEmpty.current = false;
    setItems(next); setSummary('');
    void api.cases(file,{scope,cases:next}).then(r=>{if(!r.ok) notify(r.error,true);});
  }
  function update(patch:Partial<SampleCase>) {
    const id=current.caseId;
    commit(items.map(c=>c===current?{...c,...patch,modified:true}:c));
    if (results[id]) setResults(prev=>({...prev,[id]:{...prev[id],stale:true}}));
  }
  function clear() {
    setResults(prev=>{const next={...prev};delete next[current.caseId];return next;});
    setSummary('');
  }
  function remove() {
    if(items.length<=1) return;
    clear();
    const next = items.filter(c=>c!==current);
    select(next[0].caseId); commit(next);
  }
  function insert(input='', output?:string, origin:SampleCase['origin']={kind:'manual'}) {
    if (!scope) { notify('请先打开要测试的源文件。',true); return; }
    const existing = origin.kind==='oj' && items.find(c=>c.origin.kind==='oj' &&
      c.origin.problemId===origin.problemId && c.origin.sampleIndex===origin.sampleIndex);
    if (existing && !existing.modified) { select(existing.caseId);return; }
    if (existing && window.confirm('此公开样例已修改。确定覆盖？取消将保留原内容并另存一组。')) {
      commit(items.map(c=>c===existing?{...existing,input,expected:output??'',compareExpected:output!==undefined,modified:false}:c));
      setResults(prev=>{const next={...prev};delete next[existing.caseId];return next;});
      select(existing.caseId); return;
    }
    const replace = origin.kind==='oj' && items.length===1 && current.origin.kind==='manual' && !current.modified &&
      !current.input && !current.expected && !results[current.caseId];
    if (items.length>=12) {notify('最多保留 12 组样例，请先删除一组。',true); return;}
    let index=1;
    const prefix=origin.kind==='ai'?'边界 ':'样例 ';
    while(items.some(c=>c.name===prefix+index)) index++;
    const item: SampleCase={...blank(),name:origin.kind==='oj'?'OJ '+origin.problemId+' · '+(origin.sampleIndex+1):prefix+index,
      input,expected:output??'',compareExpected:output!==undefined,origin};
    // A saved copy replaces the public identity. Keep the student's edited copy as a manual case.
    const retained = existing ? items.map(c=>c===existing
      ? {...c,origin:{kind:'manual' as const},name:c.name.slice(0,55)+' · 修改'} : c) : items;
    commit(replace?[item]:[...retained,item]); select(item.caseId);
  }
  function start(cases:SampleCase[]) {
    if (!scope) throw new Error('请等待样例载入。');
    invalidated.current=false; activeCase.current=''; running.current=cases;
    setResults(prev=>{const next={...prev};for(const c of cases)delete next[c.caseId];return next;});
    setSummary('');
    return {cases,caseScope:scope};
  }
  const verdicts=items.map(c=>results[c.caseId]?.event.verdict);
  const count=(...types:string[])=>verdicts.filter(v=>types.includes(v??'unrun')).length;
  const compared=count('passed','wrong-answer'), skipped=count('finished');
  const outstanding=items.length-compared-skipped;
  const text = summary ? '已比较 '+compared+' 组，通过 '+count('passed')+' 组，未比较 '+skipped+' 组'+
    (outstanding?'，异常或未完成 '+outstanding+' 组':'') : '';
  return {items,current,scope,results,summary:text,select,insert,remove,update,clear,start,invalidate,
    cancel:()=>{running.current=[];}};
}
