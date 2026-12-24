import { useRef, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  LoaderCircle,
  LogIn,
  LogOut,
  RefreshCw,
  Search,
  User,
} from 'lucide-react';
import {
  ojLabel,
  ojProblemKey,
  type OjCatalog,
  type OjContest,
  type OjContestRow,
  type OjProblem,
  type OjProblemRef,
  type OjProblemRow,
} from '../../../shared/oj';
import { catalogLabel, CONTEST_PAGE_SIZE, contestStatus, WEEKLY_CONTEST_RE } from './ojFormat';

interface OjNavigatorProps {
  account: string | null;
  loginOpen: boolean;
  username: string;
  tab: 'problems' | 'contests' | 'history';
  catalog?: OjCatalog;
  page: number;
  search: string;
  contests?: OjContestRow[];
  contest?: { id: number; data: OjContest };
  contestFilter: string;
  weekly: boolean;
  contestPage: number;
  activeProblem?: OjProblem;
  working: boolean;
  errorText?: string;
  loginErrorText?: string;
  onToggleLogin: () => void;
  onUsernameChange: (value: string) => void;
  onLogin: (password: string) => void;
  onLogout: () => void;
  onRefresh: () => void;
  onSelectTab: (tab: 'problems' | 'contests' | 'history') => void;
  onSearchChange: (value: string) => void;
  onSearchSubmit: () => void;
  onCatalogPage: (page: number) => void;
  onOpenProblem: (ref: OjProblemRef) => void;
  onOpenContest: (id: number) => void;
  onCloseContest: () => void;
  onContestFilterChange: (value: string) => void;
  onWeeklyChange: (checked: boolean) => void;
  onContestPageChange: (page: number) => void;
}

export default function OjNavigator({
  account,
  loginOpen,
  username,
  tab,
  catalog,
  page,
  search,
  contests,
  contest,
  contestFilter,
  weekly,
  contestPage,
  activeProblem,
  working,
  errorText,
  loginErrorText,
  onToggleLogin,
  onUsernameChange,
  onLogin,
  onLogout,
  onRefresh,
  onSelectTab,
  onSearchChange,
  onSearchSubmit,
  onCatalogPage,
  onOpenProblem,
  onOpenContest,
  onCloseContest,
  onContestFilterChange,
  onWeeklyChange,
  onContestPageChange,
}: OjNavigatorProps) {
  const passwordRef = useRef<HTMLInputElement>(null);

  const handleLoginSubmit = (event: FormEvent) => {
    event.preventDefault();
    const field = passwordRef.current;
    if (!field) return;
    const value = field.value;
    field.value = '';
    onLogin(value);
  };

  const renderProblemRows = (rows: OjProblemRow[]) =>
    rows.map(row => {
      const key = ojProblemKey(row.ref);
      const isActive = Boolean(activeProblem && ojProblemKey(activeProblem.ref) === key);
      return (
        <button
          type="button"
          key={key}
          className={isActive ? 'oj-row active' : 'oj-row'}
          onClick={() => onOpenProblem(row.ref)}
          disabled={working}
        >
          <span className="oj-row-number">{ojLabel(row.ref)}</span>
          {'contestId' in row.ref && (
            <span
              className="oj-row-id"
              title={row.problemId === null ? 'OJ 暂未提供题库编号' : catalogLabel(row.problemId)}
            >
              {row.problemId === null ? '—' : `#${row.problemId}`}
            </span>
          )}
          <span className="oj-row-title">{row.title}</span>
          {row.solved && <Check size={13} aria-label="已通过" />}
        </button>
      );
    });

  const renderPager = (current: number, last: number, go: (nextPage: number) => void) =>
    last > 1 ? (
      <div className="oj-pager">
        <button
          type="button"
          aria-label="上一页"
          disabled={working || current <= 1}
          onClick={() => go(current - 1)}
        >
          <ChevronLeft size={15} />
        </button>
        <span>
          {current} / {last}
        </span>
        <button
          type="button"
          aria-label="下一页"
          disabled={working || current >= last}
          onClick={() => go(current + 1)}
        >
          <ChevronRight size={15} />
        </button>
      </div>
    ) : null;

  const matchingContests = (contests ?? []).filter(row =>
    `${row.id} ${row.title}`.toLowerCase().includes(contestFilter.trim().toLowerCase()),
  );
  const contestRows = weekly ? matchingContests.filter(row => WEEKLY_CONTEST_RE.test(row.title)) : matchingContests;
  const lastContestPage = Math.max(1, Math.ceil(contestRows.length / CONTEST_PAGE_SIZE));
  const currentContestPage = Math.min(contestPage, lastContestPage);

  return (
    <>
      <div className="panel-heading oj-nav-heading">
        <span>校内 OJ</span>
        <div className="oj-heading-controls">
          {account ? (
            <button
              className="icon-button"
              type="button"
              aria-label="退出 OJ"
              title={`已登录 ${account} · 点击退出`}
              disabled={working}
              onClick={onLogout}
            >
              <LogOut size={14} />
            </button>
          ) : (
            <button
              className="oj-login-toggle"
              type="button"
              aria-label="展开 OJ 登录"
              aria-expanded={loginOpen}
              onClick={onToggleLogin}
            >
              <LogIn size={14} />
              登录
            </button>
          )}
          <button
            className="icon-button"
            type="button"
            aria-label="刷新 OJ"
            title="刷新 OJ"
            onClick={onRefresh}
            disabled={working}
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </div>

      {account && (
        <div className="oj-account-bar" title={`当前已登录 OJ 账号：${account}`}>
          <User size={13} aria-hidden="true" />
          <span>已登录：{account}</span>
        </div>
      )}

      {!account && loginOpen && (
        <form className="oj-login" onSubmit={handleLoginSubmit}>
          <label>
            OJ 账号
            <input
              aria-label="OJ 账号"
              placeholder="学号"
              value={username}
              onChange={event => onUsernameChange(event.target.value)}
              autoComplete="off"
              maxLength={80}
              required
            />
          </label>
          <label>
            OJ 密码
            <input
              aria-label="OJ 密码"
              placeholder="密码"
              ref={passwordRef}
              type="password"
              autoComplete="off"
              maxLength={256}
              required
            />
          </label>
          {loginErrorText && (
            <p className="oj-error" role="alert">
              <CircleAlert size={14} />
              {loginErrorText}
            </p>
          )}
          <button className="primary" disabled={working} type="submit">
            登录 OJ
          </button>
          <p className="empty-note">登录后，编辑、运行和求助的统计会关联 OJ 账号并自动同步。</p>
          <small>校内 OJ 使用 HTTP。请在可信校园网络中登录。</small>
        </form>
      )}

      <div className="oj-nav-buttons" aria-label="OJ 导航">
        <button type="button" aria-pressed={tab === 'problems'} disabled={working} onClick={() => onSelectTab('problems')}>
          题库
        </button>
        <button type="button" aria-pressed={tab === 'contests'} disabled={working} onClick={() => onSelectTab('contests')}>
          竞赛
        </button>
        <button type="button" aria-pressed={tab === 'history'} disabled={working} onClick={() => onSelectTab('history')}>
          我的提交
        </button>
      </div>

      {errorText && (
        <p className="oj-error" role="alert">
          <CircleAlert size={14} />
          {errorText}
        </p>
      )}

      {tab === 'problems' && (
        <>
          <form
            className="oj-search"
            onSubmit={event => {
              event.preventDefault();
              onSearchSubmit();
            }}
          >
            <input
              type="search"
              aria-label="搜索 OJ 题目"
              placeholder="题名或题号"
              maxLength={120}
              value={search}
              onChange={event => onSearchChange(event.target.value)}
            />
            <button className="icon-button" type="submit" aria-label="搜索" title="搜索题库" disabled={working}>
              <Search size={15} />
            </button>
          </form>
          <div className="oj-list">
            {catalog?.rows.length ? renderProblemRows(catalog.rows) : catalog && <p className="empty-note">未找到题目。</p>}
          </div>
          {catalog && renderPager(page, catalog.lastPage, onCatalogPage)}
        </>
      )}

      {tab === 'contests' &&
        (contest ? (
          <>
            <button type="button" className="oj-back" disabled={working} onClick={onCloseContest}>
              <ArrowLeft size={14} />
              返回竞赛
            </button>
            <div className="oj-contest-caption">
              <strong>{contest.data.title}</strong>
              {contest.data.schedule && <small>{contest.data.schedule}</small>}
            </div>
            <div className="oj-list">{renderProblemRows(contest.data.rows)}</div>
          </>
        ) : (
          <>
            <div className="oj-search">
              <input
                type="search"
                aria-label="筛选竞赛"
                placeholder="班级 / 周次 / 编号"
                value={contestFilter}
                onChange={event => onContestFilterChange(event.target.value)}
              />
            </div>
            <label className="oj-weekly">
              <input
                type="checkbox"
                checked={weekly}
                onChange={event => onWeeklyChange(event.target.checked)}
              />
              只看每周作业与测验
            </label>
            <div className="oj-list">
              {contestRows
                .slice((currentContestPage - 1) * CONTEST_PAGE_SIZE, currentContestPage * CONTEST_PAGE_SIZE)
                .map(row => (
                  <button
                    className="oj-contest-row"
                    key={row.id}
                    disabled={working}
                    type="button"
                    onClick={() => onOpenContest(row.id)}
                  >
                    <strong>{row.title}</strong>
                    <small>
                      #{row.id} · {contestStatus(row.status)}
                      {row.private ? ' · 私有' : ''}
                    </small>
                  </button>
                ))}
              {contests &&
                !contestRows.length &&
                (weekly && matchingContests.length ? (
                  <button type="button" className="oj-back" onClick={() => onWeeklyChange(false)}>
                    已隐藏 {matchingContests.length} 场其他竞赛，查看全部
                  </button>
                ) : (
                  <p className="empty-note">没有匹配的竞赛。</p>
                ))}
            </div>
            {renderPager(currentContestPage, lastContestPage, onContestPageChange)}
          </>
        ))}

      {working && (
        <div className="oj-loading" role="status">
          <LoaderCircle className="spin" size={14} />
          正在读取 OJ…
        </div>
      )}
    </>
  );
}
