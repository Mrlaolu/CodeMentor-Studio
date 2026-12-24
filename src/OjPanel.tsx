import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, RefreshCw, X } from 'lucide-react';
import { isCSource, isOjSubmitSource } from '../shared/files';
import {
  ojProblemKey,
  type OjAPI,
  type OjCatalog,
  type OjContest,
  type OjContestRow,
  type OjProblem,
  type OjProblemRef,
  type OjReceipt,
  type OjSubmission,
} from '../shared/oj';
import { errorMessage, unwrap } from '../shared/result';
import OjHistoryView from './components/oj/OjHistoryView';
import OjNavigator from './components/oj/OjNavigator';
import OjProblemView from './components/oj/OjProblemView';
import OjSubmitDialog, { type SubmitDialogState } from './components/oj/OjSubmitDialog';
import { titleOf } from './components/oj/ojFormat';
import type { OjTutorDraft } from './components/tutor/tutorTypes';

export type OjView = 'problem' | 'history' | null;

interface OjPanelProps {
  api: OjAPI;
  visible: boolean;
  panelVisible: boolean;
  view: OjView;
  onView: (view: OjView) => void;
  navigator: HTMLElement | null;
  source?: { path: string; content: string };
  running: boolean;
  historyRequest: number;
  onOpenSource: (problemId: number, kind: 'c' | 'cpp', problem?: OjProblem) => Promise<void>;
  onSample: (input: string, output: string | undefined, problemId: number | null, index: number) => void;
  onVerdict: (row: OjSubmission | null) => void;
  onAsk: (draft: OjTutorDraft) => void;
}

export default function OjPanel({
  api,
  visible,
  panelVisible,
  view,
  onView,
  navigator,
  source,
  running,
  historyRequest,
  onOpenSource,
  onSample,
  onVerdict,
  onAsk,
}: OjPanelProps) {
  const [account, setAccount] = useState<string | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [username, setUsername] = useState('');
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
  const [dialog, setDialog] = useState<SubmitDialogState>();
  const [language, setLanguage] = useState('');
  const [verification, setVerification] = useState('');
  const [receipt, setReceipt] = useState<OjReceipt>();
  const [watch, setWatch] = useState<OjProblemRef>();
  const [watching, setWatching] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<{ text: string; zone: 'login' | 'nav' | 'detail' }>();

  const workingRef = useRef(false);
  const openedRef = useRef(false);
  const historySignalRef = useRef(historyRequest);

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

  async function work(action: () => Promise<unknown>, zone: 'login' | 'nav' | 'detail' = 'nav') {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    setError(undefined);
    try {
      await action();
    } catch (caught) {
      setError({ text: errorMessage(caught), zone });
      if (account) {
        const current = await api.account();
        if (current.ok && !current.value) {
          clearAccount();
          setLoginOpen(true);
        }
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

  function updateReceipt(next: OjReceipt) {
    setReceipt(next);
    if (next.submission) {
      const row = next.submission;
      onVerdict(row);
      setHistory(old => old.map(item => (item.id === row.id ? row : item)));
    }
  }

  useEffect(() => {
    if (!visible || openedRef.current) return;
    openedRef.current = true;
    void work(async () => {
      setAccount(unwrap(await api.account()));
      await getCatalog();
    });
  }, [visible, api]);

  useEffect(() => {
    if (historySignalRef.current === historyRequest) return;
    historySignalRef.current = historyRequest;
    setTab('history');
    void work(() => showHistory(), 'detail');
  }, [historyRequest]);

  useEffect(() => {
    if (!watching || !watch) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let attempts = 0;

    async function poll() {
      const result = await api.follow(watch!);
      if (!active) return;
      if (result.ok) {
        updateReceipt(result.value);
        if (result.value.warning || (result.value.submission && !result.value.submission.pending)) {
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
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [watch, watching, api]);

  function login(password: string) {
    void work(async () => {
      const name = unwrap(await api.login(username, password));
      setUsername('');
      setAccount(name);
      setLoginOpen(false);
      if (view === 'history') {
        setHistory(unwrap(await api.submissions(historyScope)));
      } else if (tab === 'problems') {
        await getCatalog();
      } else if (tab === 'contests') {
        await getContests();
        if (contest) setContest({ id: contest.id, data: unwrap(await api.contest(contest.id)) });
      }
    }, 'login');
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
          const rows = current.data.rows.map(row =>
            ojProblemKey(row.ref) === key && row.problemId !== value.problemId
              ? { ...row, problemId: value.problemId }
              : row,
          );
          return { ...current, data: { ...current.data, rows } };
        });
      }
    }, 'detail');
  }

  function askAbout(target: OjProblem, row?: OjSubmission) {
    onAsk({
      context: { problem: target.ref, submissionId: row?.id },
      title: target.title,
      problemId: target.problemId,
      accepted: row?.accepted,
      hasSample: target.samples.length > 0,
    });
  }

  function explainSubmission(row: OjSubmission) {
    const ref = row.ref!;
    if (problem && ojProblemKey(problem.ref) === ojProblemKey(ref)) askAbout(problem, row);
    else void work(async () => askAbout(unwrap(await api.problem(ref)), row), 'detail');
  }

  function startSubmit() {
    if (!problem || !source || !isOjSubmitSource(source.path)) return;
    const draft = { problem, source };
    void work(async () => {
      const form = unwrap(await api.prepare(draft.problem.ref));
      const kind = isCSource(draft.source.path) ? 'c' : 'cpp';
      setLanguage(form.languages.find(item => item.kind === kind)?.id ?? '');
      setVerification('');
      setDialog({ ...draft, ...form });
    }, 'detail');
  }

  function handleSubmit(event: FormEvent) {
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
    void work(
      async () => {
        if (tab === 'problems') await getCatalog();
        else if (tab === 'contests') {
          if (contest) setContest({ id: contest.id, data: unwrap(await api.contest(contest.id)) });
          else await getContests();
        } else {
          await showHistory(historyScope);
        }
      },
      tab === 'history' ? 'detail' : 'nav',
    );
  }

  const currentReceipt = watch && problem && ojProblemKey(watch) === ojProblemKey(problem.ref) ? receipt : undefined;
  const sourceChanged = Boolean(
    dialog && (source?.path !== dialog.source.path || source.content !== dialog.source.content),
  );

  const navigatorPortal =
    visible &&
    navigator &&
    createPortal(
      <OjNavigator
        account={account}
        loginOpen={loginOpen}
        username={username}
        tab={tab}
        catalog={catalog}
        page={page}
        search={search}
        contests={contests}
        contest={contest}
        contestFilter={contestFilter}
        weekly={weekly}
        contestPage={contestPage}
        activeProblem={problem}
        working={working}
        errorText={error?.zone === 'nav' ? error.text : undefined}
        loginErrorText={error?.zone === 'login' ? error.text : undefined}
        onToggleLogin={() => setLoginOpen(open => !open)}
        onUsernameChange={setUsername}
        onLogin={login}
        onLogout={logout}
        onRefresh={refresh}
        onSelectTab={nextTab => {
          if (nextTab === 'problems') {
            if (catalog) {
              setTab('problems');
              setError(undefined);
            } else {
              void work(() => getCatalog());
            }
          } else if (nextTab === 'contests') {
            if (contests) {
              setTab('contests');
              setError(undefined);
            } else {
              void work(getContests);
            }
          } else {
            setTab('history');
            void work(() => showHistory(), 'detail');
          }
        }}
        onSearchChange={setSearch}
        onSearchSubmit={() => {
          const trimmed = search.trim();
          const id = Number(trimmed.replace('#', ''));
          if (/^#?\d{1,9}$/.test(trimmed) && id > 0) openProblem({ id });
          else void work(() => getCatalog(1, search));
        }}
        onCatalogPage={next => void work(() => getCatalog(next))}
        onOpenProblem={openProblem}
        onOpenContest={id => void work(async () => setContest({ id, data: unwrap(await api.contest(id)) }))}
        onCloseContest={() => {
          setContest(undefined);
          setError(undefined);
        }}
        onContestFilterChange={value => {
          setContestFilter(value);
          setContestPage(1);
        }}
        onWeeklyChange={checked => {
          setWeekly(checked);
          setContestPage(1);
        }}
        onContestPageChange={setContestPage}
      />,
      navigator,
    );

  return (
    <>
      {navigatorPortal}
      {view && (
        <aside
          className="oj-workbench"
          hidden={!panelVisible}
          aria-label={view === 'problem' ? 'OJ 题面' : 'OJ 判题记录'}
        >
          <div className="panel-heading">
            <span>{view === 'problem' ? 'OJ 题面' : historyScope ? `${titleOf(historyScope)} · 提交记录` : '我的提交'}</span>
            <div className="oj-heading-controls">
              {view === 'history' && account && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="刷新提交记录"
                  disabled={working}
                  onClick={() => void work(() => showHistory(historyScope), 'detail')}
                >
                  <RefreshCw size={14} />
                </button>
              )}
              <button
                type="button"
                className="icon-button"
                aria-label="关闭 OJ 面板"
                onClick={() => {
                  setError(undefined);
                  onView(null);
                }}
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {error?.zone === 'detail' && (
            <p className="oj-error" role="alert">
              <CircleAlert size={14} />
              {error.text}
            </p>
          )}

          {view === 'problem' && problem && (
            <OjProblemView
              api={api}
              problem={problem}
              contestTitle={contestTitle}
              account={account}
              source={source}
              newKind={newKind}
              working={working}
              running={running}
              receipt={currentReceipt}
              watching={watching}
              watch={watch}
              onKindChange={setNewKind}
              onShowHistory={ref => void work(() => showHistory(ref), 'detail')}
              onOpenSource={(id, kind) => void work(() => onOpenSource(id, kind, problem), 'detail')}
              onAsk={askAbout}
              onStartSubmit={startSubmit}
              onRefreshReceipt={() => {
                if (watch) void work(async () => updateReceipt(unwrap(await api.follow(watch))), 'detail');
              }}
              onViewDetails={id => void work(async () => setDetails({ id, text: unwrap(await api.details(id)) }), 'detail')}
              onLoadSample={onSample}
            />
          )}

          {view === 'history' && (
            <OjHistoryView
              account={account}
              historyScope={historyScope}
              history={history}
              working={working}
              onBackToProblem={() => {
                onView('problem');
                setDetails(undefined);
              }}
              onOpenProblem={openProblem}
              onViewDetails={id => void work(async () => setDetails({ id, text: unwrap(await api.details(id)) }), 'detail')}
              onExplain={explainSubmission}
            />
          )}

          {details && (
            <div className="oj-diagnostics">
              <div>
                <strong>判题诊断 #{details.id}</strong>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="关闭 OJ 诊断"
                  onClick={() => setDetails(undefined)}
                >
                  <X size={14} />
                </button>
              </div>
              <pre>{details.text}</pre>
            </div>
          )}

          {working && !problem && view === 'problem' && <p className="empty-note">正在加载题面…</p>}
        </aside>
      )}

      {dialog && (
        <OjSubmitDialog
          dialog={dialog}
          account={account}
          language={language}
          verification={verification}
          sourceChanged={sourceChanged}
          working={working}
          onLanguageChange={setLanguage}
          onVerificationChange={setVerification}
          onSubmit={handleSubmit}
          onClose={() => setDialog(undefined)}
        />
      )}
    </>
  );
}
