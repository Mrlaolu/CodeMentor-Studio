import { createElement, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Bot, Check, ChevronLeft, ChevronRight, CircleAlert, FilePlus2, LoaderCircle, LogIn, LogOut, RefreshCw, Search, Send, X } from 'lucide-react';
import { ojLabel, ojProblemKey, ojVerdict, type OjAPI, type OjCatalog, type OjContest, type OjContestRow, type OjContent, type OjProblem, type OjProblemRef, type OjProblemRow, type OjReceipt, type OjSubmission, type OjSubmitForm } from '../shared/oj';
import type { Result } from '../shared/types';
import type { OjTutorDraft } from './TutorPanel';

const unwrap = <T,>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const titleOf = (ref: OjProblemRef) => 'id' in ref ? `题库 #${ref.id}` : `竞赛 #${ref.contestId} · ${ojLabel(ref)}`;
const catalogLabel = (id: number) => `题库 #${id}`;
const units = (value: string, unit: string) => /^\d+$/.test(value) ? `${value} ${unit}` : /^-+$/.test(value) ? '—' : value;
const isSource = (path: string) => /\.(?:c|cpp|cc|cxx|c\+\+)$/i.test(path);
const contestStatus = (value: string) => value.replace(/^Running$/i, '进行中').replace(/^Ended@/i, '已结束 · ').replace(/^Pending$/i, '未开始');
const week = /第\s*[\d一二三四五六七八九十]+\s*周|作业|课后练习|上机/i;
const pageSize = 40;
const sampleHeading = /样例输入|样例输出|Sample Input|Sample Output/i;

function OjImage({ api, path, alt }: { api: OjAPI; path: string; alt: string }) {
  const [source, setSource] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void api.image(path).then(result => {
      if (current) {
        if (result.ok) setSource(result.value);
        else setFailed(true);
      }
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [api, path]);
  return source ? <img src={source} alt={alt} /> : failed ? <span className="muted">{alt || '题面图片加载失败'}</span> : null;
}

function renderContent(nodes: OjContent[], api: OjAPI) {
  return nodes.map((node, key): React.ReactNode => {
    if (typeof node === 'string') return node;
    if ('image' in node) return <OjImage key={key} api={api} path={node.image} alt={node.alt} />;
    return createElement(node.tag, { key }, ...renderContent(node.children, api));
  });
}

type Source = { path: string; content: string };
type SubmitDialog = OjSubmitForm & { problem: OjProblem; source: Source };
export type OjView = 'problem' | 'history' | null;
type Props = {
  api: OjAPI;
  visible: boolean;
  panelVisible: boolean;
  view: OjView;
  onView: (view: OjView) => void;
  navigator: HTMLElement | null;
  source?: Source;
  running: boolean;
  historyRequest: number;
  onOpenSource: (problemId: number, kind: 'c' | 'cpp') => Promise<void>;
  onSample: (input: string, output: string | undefined, problemId: number|null, index:number) => void;
  onVerdict: (row: OjSubmission | null) => void;
  onAsk: (draft: OjTutorDraft) => void;
};

export default function OjPanel({ api, visible, panelVisible, view, onView, navigator, source, running, historyRequest,
  onOpenSource, onSample, onVerdict, onAsk }: Props) {
  const [account, setAccount] = useState<string | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [username, setUsername] = useState('');
  const password = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<'problems' | 'contests' | 'history'>('problems');
  const [catalog, setCatalog] = useState<OjCatalog>();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [contests, setContests] = useState<OjContestRow[]>();
  const [contest, setContest] = useState<{ id: number; data: OjContest }>();
  const [contestFilter, setContestFilter] = useState('');
  const [weekly, setWeekly] = useState(true);
  const [contestPage, setContestPage] = useState(1);
  const [contestTitle, setContestTitle] = useState('');
  const [problem, setProblem] = useState<OjProblem>();
  const [newKind, setNewKind] = useState<'c' | 'cpp'>('c');
  const [history, setHistory] = useState<OjSubmission[]>([]);
  const [historyScope, setHistoryScope] = useState<OjProblemRef>();
  const [details, setDetails] = useState<{ id: number; text: string }>();
  const [dialog, setDialog] = useState<SubmitDialog>();
  const [language, setLanguage] = useState('');
  const [verification, setVerification] = useState('');
  const [receipt, setReceipt] = useState<OjReceipt>();
  const [watch, setWatch] = useState<OjProblemRef>();
  const [watching, setWatching] = useState(false);
  const [working, setWorking] = useState(false);
  const workingRef = useRef(false);
  const [error, setError] = useState<{ text: string; zone: 'nav' | 'detail' }>();
  const opened = useRef(false);
  const historySignal = useRef(historyRequest);

  async function work(action: () => Promise<unknown>, zone: 'nav' | 'detail' = 'nav') {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    setError(undefined);
    try { await action(); }
    catch (caught) {
      setError({ text: (caught as Error).message, zone });
      const current = await api.account().catch(() => undefined);
      if (account && current?.ok && !current.value) {
        clearAccount();
        setLoginOpen(true);
      }
    } finally {
      setWorking(false);
      workingRef.current = false;
    }
  }

  async function getCatalog(nextPage = page, nextQuery = query) {
    const result = unwrap(await api.problems(nextPage, nextQuery));
    setCatalog(result);
    setPage(nextPage);
    setQuery(nextQuery);
    setTab('problems');
  }

  async function getContests() {
    setContests(unwrap(await api.contests()));
    setTab('contests');
  }

  async function showHistory(scope?: OjProblemRef) {
    onView('history');
    setDetails(undefined);
    setHistoryScope(scope);
    setHistory([]);
    if (account) setHistory(unwrap(await api.submissions(scope)));
    else setLoginOpen(true);
  }

  useEffect(() => {
    if (!visible || opened.current) return;
    opened.current = true;
    void work(async () => {
      setAccount(unwrap(await api.account()));
      await getCatalog();
    });
  }, [visible, api]);

  useEffect(() => {
    if (historySignal.current === historyRequest) return;
    historySignal.current = historyRequest;
    setTab('history');
    void work(() => showHistory(), 'detail');
  }, [historyRequest]);

  function updateReceipt(next: OjReceipt) {
    setReceipt(next);
    if (next.submission) {
      const row = next.submission;
      onVerdict(row);
      setHistory(old => old.map(item => item.id === row.id ? row : item));
    }
  }

  useEffect(() => {
    if (!watching || !watch) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;
    async function poll() {
      const result = await api.follow(watch!).catch(() => undefined);
      if (!active) return;
      if (result?.ok) {
        updateReceipt(result.value);
        if (result.value.warning || result.value.submission && !result.value.submission.pending) {
          setWatching(false);
          return;
        }
      }
      if (++attempts >= 25) {
        setWatching(false);
        return;
      }
      timer = setTimeout(() => void poll(), 2500);
    }
    timer = setTimeout(() => void poll(), 1400);
    return () => { active = false; clearTimeout(timer); };
  }, [watch, watching, api]);

  function login(event: FormEvent) {
    event.preventDefault();
    const field = password.current;
    if (!field) return;
    const value = field.value;
    field.value = '';
    void work(async () => {
      const name = unwrap(await api.login(username, value));
      setUsername('');
      setAccount(name);
      setLoginOpen(false);
      if (view === 'history') setHistory(unwrap(await api.submissions(historyScope)));
      else if (tab === 'problems') await getCatalog();
      else if (tab === 'contests') {
        await getContests();
        if (contest) setContest({ id: contest.id, data: unwrap(await api.contest(contest.id)) });
      }
    });
  }

  function clearAccount() {
    setWatching(false);
    setAccount(null);
    setUsername('');
    setHistory([]);
    setDetails(undefined);
    setReceipt(undefined);
    setWatch(undefined);
    setDialog(undefined);
    setContest(undefined);
    setProblem(undefined);
    onView(null);
    onVerdict(null);
  }

  function logout() {
    void work(async () => {
      unwrap(await api.logout());
      clearAccount();
      if (tab === 'problems') await getCatalog();
    });
  }

  function openProblem(ref: OjProblemRef) {
    void work(async () => {
      onView('problem');
      setProblem(undefined);
      setDetails(undefined);
      const value = unwrap(await api.problem(ref));
      setProblem(value);
      setNewKind(value.suggestedLanguage);
      setContestTitle('contestId' in ref && contest?.id === ref.contestId ? contest.data.title : '');
      if ('contestId' in ref && value.problemId !== null) {
        setContest(current => {
          if (!current || current.id !== ref.contestId) return current;
          const key = ojProblemKey(ref);
          const rows = current.data.rows.map(row => ojProblemKey(row.ref) === key && row.problemId !== value.problemId
            ? { ...row, problemId: value.problemId } : row);
          return { ...current, data: { ...current.data, rows } };
        });
      }
    }, 'detail');
  }

  function askAbout(problem: OjProblem, row?: OjSubmission) {
    onAsk({
      context: { problem: problem.ref, submissionId: row?.id },
      title: problem.title, problemId: problem.problemId,
      accepted: row?.accepted,
      hasSample: problem.samples.length > 0,
    });
  }

  function explainSubmission(row: OjSubmission) {
    if (!row.ref || row.pending) return;
    const ref = row.ref;
    if (problem && ojProblemKey(problem.ref) === ojProblemKey(ref)) askAbout(problem, row);
    else void work(async () => askAbout(unwrap(await api.problem(ref)), row), 'detail');
  }

  function startSubmit() {
    if (!problem || !source || !isSource(source.path)) return;
    const draft = { problem, source };
    void work(async () => {
      const form = unwrap(await api.prepare(draft.problem.ref));
      const kind = /\.c$/i.test(draft.source.path) ? 'c' : 'cpp';
      setLanguage(form.languages.find(item => item.kind === kind)?.id ?? '');
      setVerification('');
      setDialog({ ...draft, ...form });
    }, 'detail');
  }

  function send(event: FormEvent) {
    event.preventDefault();
    if (!dialog || !language || source?.path !== dialog.source.path || source.content !== dialog.source.content) return;
    const draft = dialog;
    void work(async () => {
      setWatching(false);
      setWatch(undefined);
      setReceipt(undefined);
      setDialog(undefined);
      setVerification('');
      const next = unwrap(await api.submit(draft.problem.ref, language, draft.source.content, verification));
      setWatch(draft.problem.ref);
      updateReceipt(next);
      if (!next.warning && (!next.submission || next.submission.pending)) setWatching(true);
    }, 'detail');
  }

  function refresh() {
    void work(async () => {
      if (tab === 'problems') await getCatalog();
      else if (tab === 'contests') {
        if (contest) setContest({ id: contest.id, data: unwrap(await api.contest(contest.id)) });
        else await getContests();
      } else await showHistory(historyScope);
    }, tab === 'history' ? 'detail' : 'nav');
  }

  const problemRows = (rows: OjProblemRow[]) => rows.map(row =>
    <button type="button" key={ojProblemKey(row.ref)} className={problem && ojProblemKey(problem.ref) === ojProblemKey(row.ref) ? 'oj-row active' : 'oj-row'}
      onClick={() => openProblem(row.ref)} disabled={working}>
      <span className="oj-row-number">{ojLabel(row.ref)}</span>
      {'contestId' in row.ref && <span className="oj-row-id" title={row.problemId === null ? 'OJ 暂未提供题库编号' : catalogLabel(row.problemId)}>
        {row.problemId === null ? '—' : `#${row.problemId}`}
      </span>}
      <span className="oj-row-title">{row.title}</span>{row.solved && <Check size={13} aria-label="已通过" />}
    </button>);
  const matchingContests = (contests ?? []).filter(row =>
    `${row.id} ${row.title}`.toLowerCase().includes(contestFilter.trim().toLowerCase()));
  const contestRows = weekly ? matchingContests.filter(row => week.test(row.title)) : matchingContests;
  const lastContestPage = Math.max(1, Math.ceil(contestRows.length / pageSize));
  const currentContestPage = Math.min(contestPage, lastContestPage);
  const pager = (current: number, last: number, go: (page: number) => void) => last > 1 && <div className="oj-pager">
    <button type="button" aria-label="上一页" disabled={working || current <= 1} onClick={() => go(current - 1)}><ChevronLeft size={15} /></button>
    <span>{current} / {last}</span>
    <button type="button" aria-label="下一页" disabled={working || current >= last} onClick={() => go(current + 1)}><ChevronRight size={15} /></button>
  </div>;
  const navigatorContent = visible && navigator && createPortal(<>
    <div className="panel-heading oj-nav-heading">
      <span>校内 OJ</span>
      <div className="oj-heading-controls">
        {account ? <button className="icon-button" type="button" aria-label="退出 OJ" title={`已登录 ${account} · 点击退出`} disabled={working} onClick={logout}><LogOut size={14} /></button>
          : <button className="oj-login-toggle" type="button" aria-label="展开 OJ 登录" aria-expanded={loginOpen} onClick={() => setLoginOpen(open => !open)}><LogIn size={14} />登录</button>}
        <button className="icon-button" type="button" aria-label="刷新 OJ" title="刷新 OJ" onClick={refresh} disabled={working}><RefreshCw size={14} /></button>
      </div>
    </div>
    {!account && loginOpen && <form className="oj-login" onSubmit={login}>
        <label>OJ 账号<input aria-label="OJ 账号" placeholder="学号" value={username} onChange={event => setUsername(event.target.value)} autoComplete="off" maxLength={80} required /></label>
        <label>OJ 密码<input aria-label="OJ 密码" placeholder="密码" ref={password} type="password" autoComplete="off" maxLength={256} required /></label>
        <button className="primary" disabled={working} type="submit">登录 OJ</button>
        <p className="empty-note">登录后，编辑、运行和求助的统计会关联 OJ 账号并自动同步。</p>
        <small>校内 OJ 使用 HTTP。请在可信校园网络中登录。</small>
      </form>}
    <div className="oj-nav-buttons" aria-label="OJ 导航">
      <button type="button" aria-pressed={tab === 'problems'} disabled={working} onClick={() => catalog ? (setTab('problems'), setError(undefined)) : void work(() => getCatalog())}>题库</button>
      <button type="button" aria-pressed={tab === 'contests'} disabled={working} onClick={() => contests ? (setTab('contests'), setError(undefined)) : void work(getContests)}>竞赛</button>
      <button type="button" aria-pressed={tab === 'history'} disabled={working} onClick={() => { setTab('history'); void work(() => showHistory(), 'detail'); }}>我的提交</button>
    </div>
    {error?.zone === 'nav' && <p className="oj-error" role="alert"><CircleAlert size={14} />{error.text}</p>}
    {tab === 'problems' && <>
      <form className="oj-search" onSubmit={event => {
        event.preventDefault();
        if (/^#?\d{1,9}$/.test(search.trim()) && Number(search.replace('#', '')) > 0) openProblem({ id: Number(search.replace('#', '')) });
        else void work(() => getCatalog(1, search));
      }}>
        <input type="search" aria-label="搜索 OJ 题目" placeholder="题名或题号" maxLength={120} value={search} onChange={event => setSearch(event.target.value)} />
        <button className="icon-button" type="submit" aria-label="搜索" title="搜索题库" disabled={working}><Search size={15} /></button>
      </form>
      <div className="oj-list">{catalog?.rows.length ? problemRows(catalog.rows) : catalog && <p className="empty-note">未找到题目。</p>}</div>
      {catalog && pager(page, catalog.lastPage, next => void work(() => getCatalog(next)))}
    </>}
    {tab === 'contests' && (contest ? <>
      <button type="button" className="oj-back" disabled={working} onClick={() => { setContest(undefined); setError(undefined); }}><ArrowLeft size={14} />返回竞赛</button>
      <div className="oj-contest-caption"><strong>{contest.data.title}</strong>{contest.data.schedule && <small>{contest.data.schedule}</small>}</div>
      <div className="oj-list">{problemRows(contest.data.rows)}</div>
    </> : <>
      <div className="oj-search"><input type="search" aria-label="筛选竞赛" placeholder="班级 / 周次 / 编号" value={contestFilter} onChange={event => { setContestFilter(event.target.value); setContestPage(1); }} /></div>
      <label className="oj-weekly"><input type="checkbox" checked={weekly} onChange={event => { setWeekly(event.target.checked); setContestPage(1); }} />只看每周作业与测验</label>
      <div className="oj-list">
        {contestRows.slice((currentContestPage - 1) * pageSize, currentContestPage * pageSize).map(row =>
          <button className="oj-contest-row" key={row.id} disabled={working} type="button" onClick={() => void work(async () => {
            setContest({ id: row.id, data: unwrap(await api.contest(row.id)) });
          })}>
            <strong>{row.title}</strong>
            <small>#{row.id} · {contestStatus(row.status)}{row.private ? ' · 私有' : ''}</small>
          </button>)}
        {contests && !contestRows.length && (weekly && matchingContests.length
          ? <button type="button" className="oj-back" onClick={() => { setWeekly(false); setContestPage(1); }}>已隐藏 {matchingContests.length} 场其他竞赛，查看全部</button>
          : <p className="empty-note">没有匹配的竞赛。</p>)}
      </div>
      {pager(currentContestPage, lastContestPage, setContestPage)}
    </>)}
    {working && <div className="oj-loading" role="status"><LoaderCircle className="spin" size={14} />正在读取 OJ…</div>}
  </>, navigator);

  const submission = receipt?.submission;
  const currentReceipt = watch && problem && ojProblemKey(watch) === ojProblemKey(problem.ref) ? receipt : undefined;
  const problemMeta = problem && [
    problem.problemId === null ? titleOf(problem.ref) : catalogLabel(problem.problemId), contestTitle,
  ].filter(Boolean).join(' · ');
  const firstExample = problem?.samples.length ? problem.sections.findIndex(section => sampleHeading.test(section.title)) : -1;
  const sourceChanged = dialog && (source?.path !== dialog.source.path || source.content !== dialog.source.content);
  return <>{navigatorContent}
    {view && <aside className="oj-workbench" hidden={!panelVisible} aria-label={view === 'problem' ? 'OJ 题面' : 'OJ 判题记录'}>
      <div className="panel-heading">
        <span>{view === 'problem' ? 'OJ 题面' : historyScope ? `${titleOf(historyScope)} · 提交记录` : '我的提交'}</span>
        <div className="oj-heading-controls">
          {view === 'history' && account && <button type="button" className="icon-button" aria-label="刷新提交记录" disabled={working} onClick={() => void work(() => showHistory(historyScope), 'detail')}><RefreshCw size={14} /></button>}
          <button type="button" className="icon-button" aria-label="关闭 OJ 面板" onClick={() => { setError(undefined); onView(null); }}><X size={16} /></button>
        </div>
      </div>
      {error?.zone === 'detail' && <p className="oj-error" role="alert"><CircleAlert size={14} />{error.text}</p>}
      {view === 'problem' && problem && <>
        <header className="oj-problem-head">
          <div className="oj-problem-meta">
            <span title={problemMeta}>{problemMeta}</span>
            {account && <button type="button" disabled={working} onClick={() => void work(() => showHistory(problem.ref), 'detail')}>本题提交</button>}
          </div>
          <h2>{problem.title}</h2>
          {problem.limits && <p className="oj-context">{problem.limits}</p>}
          <div className="oj-problem-actions">
            <div className="oj-file-controls">
              <select aria-label="解题文件语言" value={newKind} disabled={working} onChange={event => setNewKind(event.target.value as 'c' | 'cpp')}>
                <option value="cpp">C++</option><option value="c">C</option>
              </select>
              <span title={problem.problemId === null ? 'OJ 暂未提供题库编号' : undefined}>
                <button type="button" aria-label="打开解题文件" title={problem.problemId === null ? undefined : '创建或打开解题文件'}
                  disabled={working || running || problem.problemId === null} onClick={() => {
                    const id = problem.problemId;
                    if (id !== null) void work(() => onOpenSource(id, newKind), 'detail');
                  }}><FilePlus2 size={14} />写代码</button>
              </span>
            </div>
            <button className="oj-ask" type="button" disabled={working} onClick={() => askAbout(problem)}><Bot size={15} />问 AI</button>
            <span className={!account ? 'oj-submit-locked' : undefined} tabIndex={!account ? 0 : undefined}
              aria-label={!account ? '未登录 OJ，请先登录后提交' : undefined}>
              <button type="button" className="primary" disabled={working || !account || !problem.submittable || !source || !isSource(source.path) || !source.content.trim()}
                aria-label="提交当前文件" title={account ? (!problem.submittable ? 'OJ 未开放提交' : '提交当前编辑器中的 C/C++ 源码') : undefined} onClick={startSubmit}><Send size={14} />提交</button>
              {!account && <span className="oj-submit-tooltip" role="tooltip">未登录 OJ，请先登录后提交</span>}
            </span>
          </div>
        </header>
        {currentReceipt && <div className="oj-receipt" role="status">
          <div>{submission ? <><strong title={submission.verdict} className={submission.accepted ? 'oj-ok' : submission.pending ? 'muted' : 'oj-bad'}>{ojVerdict(submission)}</strong>
            <small>#{submission.id} · {units(submission.time, 'ms')} · {units(submission.memory, 'KB')}</small></>
            : <span>{currentReceipt.warning || (watching ? '正在查找运行编号…' : '尚未确认判题记录')}</span>}</div>
          <div className="oj-history-actions">
            {!watching && watch && (!submission || submission.pending) && <button type="button" disabled={working} onClick={() => void work(async () => updateReceipt(unwrap(await api.follow(watch))), 'detail')}>刷新结果</button>}
            {submission?.hasDetails && <button type="button" disabled={working} onClick={() => void work(async () => {
              setDetails({ id: submission.id, text: unwrap(await api.details(submission.id)) });
            }, 'detail')}>诊断详情</button>}
            {submission && !submission.pending && <button type="button" disabled={working} onClick={() => askAbout(problem, submission)}><Bot size={14} />解释判题</button>}
          </div>
        </div>}
        <article className="oj-statement" key={ojProblemKey(problem.ref)}>
          {problem.sections.map((section, i) => {
            if (i === firstExample) return <section key={i} className="oj-examples">
              <h3>样例</h3>
              {problem.samples.map((sample, index) => <div className="oj-example" key={index}>
                <div className="oj-example-grid">
                  <div><span>输入</span><pre>{sample.input}</pre></div>
                  {sample.output !== undefined && <div><span>输出</span><pre>{sample.output}</pre></div>}
                </div>
                <button type="button" disabled={running} onClick={() => onSample(sample.input, sample.output,problem.problemId,index)}>
                  {problem.samples.length > 1 ? `载入样例 ${index + 1}` : '载入样例'}
                </button>
              </div>)}
            </section>;
            if (firstExample >= 0 && sampleHeading.test(section.title)) return null;
            return <section key={i} className="oj-section">
              <h3>{section.title}</h3><div className="oj-section-content">{renderContent(section.content, api)}</div>
            </section>;
          })}
        </article>
      </>}
      {view === 'history' && <div className="oj-history">
        {!account ? <p className="empty-note">登录 OJ 后可查看自己的提交。</p> : <>
          {historyScope && <button className="oj-back" type="button" onClick={() => { onView('problem'); setDetails(undefined); }}><ArrowLeft size={14} />返回题面</button>}
          {history.map(row => <div className="oj-history-row" key={row.id}>
            <div><span>#{row.id}</span><strong title={row.verdict} className={row.accepted ? 'oj-ok' : row.pending ? 'muted' : 'oj-bad'}>{ojVerdict(row)}</strong></div>
            <small>{row.problem} · {row.language} · {units(row.time, 'ms')} · {units(row.memory, 'KB')} · {row.submittedAt}</small>
            <div className="oj-history-actions">
              {row.ref && <button type="button" disabled={working} onClick={() => openProblem(row.ref!)}>打开题目</button>}
              {row.hasDetails && <button type="button" disabled={working} onClick={() => void work(async () => setDetails({ id: row.id, text: unwrap(await api.details(row.id)) }), 'detail')}>诊断详情</button>}
              {row.ref && !row.pending && <button type="button" disabled={working} onClick={() => explainSubmission(row)}><Bot size={14} />解释判题</button>}
            </div>
          </div>)}
          {!history.length && !working && <p className="empty-note">暂无提交记录。</p>}
        </>}
      </div>}
      {details && <div className="oj-diagnostics">
        <div><strong>判题诊断 #{details.id}</strong><button type="button" className="icon-button" aria-label="关闭 OJ 诊断" onClick={() => setDetails(undefined)}><X size={14} /></button></div>
        <pre>{details.text}</pre>
      </div>}
      {working && !problem && view === 'problem' && <p className="empty-note">正在加载题面…</p>}
    </aside>}
    {dialog && <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setDialog(undefined); }}>
      <div className="modal oj-submit-dialog" role="dialog" aria-modal="true" aria-labelledby="oj-submit-title" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setDialog(undefined); } }}>
        <div className="modal-heading"><h2 id="oj-submit-title">提交到校内 OJ</h2><button type="button" aria-label="关闭提交对话框" onClick={() => setDialog(undefined)}><X size={17} /></button></div>
        <form onSubmit={send}>
          <strong>{titleOf(dialog.problem.ref)}
            {'contestId' in dialog.problem.ref && dialog.problem.problemId !== null && ` · ${catalogLabel(dialog.problem.problemId)}`} · {dialog.problem.title}</strong>
          <p title={dialog.source.path}>源文件 <code>{dialog.source.path}</code></p>
          <label>提交语言<select aria-label="OJ 提交语言" value={language} onChange={event => setLanguage(event.target.value)} required>
            <option value="" disabled>选择语言</option>
            {dialog.languages.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select></label>
          {dialog.challenge && <label>验证码<img src={dialog.challenge} alt="OJ 验证码" /><input aria-label="OJ 验证码" value={verification} onChange={event => setVerification(event.target.value)} required maxLength={40} /></label>}
          {sourceChanged && <p className="form-error" role="alert">当前文件已切换或修改，请重新打开提交窗口。</p>}
          <div className="modal-actions"><button className="secondary" type="button" onClick={() => setDialog(undefined)}>取消</button>
            <button autoFocus className="primary" type="submit" disabled={!language || !!sourceChanged || working}>确认提交</button></div>
        </form>
      </div>
    </div>}
  </>;
}
