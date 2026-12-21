import { useEffect, useState } from 'react';
import type { DesktopAPI, LearningEvent, LearningSyncStatus } from '../shared/types';

interface Props {
  api: DesktopAPI;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  syncing: boolean;
  onSync: (enabled: boolean) => void;
  notify: (message: string, error?: boolean) => void;
  revision: number;
  accountRevision: number;
}

function syncMessage(status: LearningSyncStatus) {
  if (!status.available) return '本地行为同步队列不可用。';
  if (!status.signedIn) return '';
  const pending = status.pending ? `${status.pending} 条待传${status.retrying ? '，将自动重试' : ''}` : '无待上传记录';
  const warning = status.quarantined ? `，已在本机隔离 ${status.quarantined} 条异常记录` : '';
  return `按 OJ 账号自动同步 · ${pending}${warning}`;
}

const verdicts: Record<string, string> = {
  built: '编译成功', passed: '样例通过', 'wrong-answer': '样例输出不符', finished: '运行结束',
  'compile-error': '编译失败', 'runtime-error': '运行异常', timeout: '超时', stopped: '已停止', 'output-limit': '输出超限',
};

function describe({ type, detail }: LearningEvent) {
  if (type === 'run.done') {
    const [verdict, code, duration] = detail.split('; ');
    return [verdicts[verdict] ?? '检查结束', [duration, code && !/null|undefined/.test(code) ? code.replace('exit=', '退出码 ') : ''].filter(Boolean).join(' · ')];
  }
  if (type === 'run.start') {
    const [action, scope] = detail.split(' / ');
    const names: Record<string, string> = { build: '编译', run: '运行', debug: '调试', test: '比较样例' };
    return [names[action] ?? '开始检查', scope === 'project' ? '整个工程' : '当前文件'];
  }
  if (type === 'workspace.open' || type === 'file.save') return [detail, ''];
  if (type === 'debug.locate-crash') return ['定位崩溃', detail];
  return ['学习活动', detail];
}

function EventItem({ event }: { event: LearningEvent }) {
  const { time, type, detail, learning, file } = event;
  const metrics = learning?.kind === 'sample' ? learning.metrics : undefined;
  const [title, description] = metrics ? [detail,
    `编辑 ${metrics.edits} 次 · 检查 ${metrics.buildChecks + metrics.runChecks + metrics.sampleChecks} 次 · 失败 ${metrics.failures} 次`]
    : learning?.kind === 'outcome' ? ['回复后的下一步', detail] : describe(event);
  return <div className="event-item">
    <small>{new Date(time).toLocaleTimeString('zh-CN')}</small>
    <strong>{title}</strong>
    {description && <span>{description}</span>}
    {file && <code>{file}</code>}
  </div>;
}

export default function LearningPanel({ api, enabled, onToggle, syncing, onSync, notify, revision, accountRevision }: Props) {
  const [events, setEvents] = useState<LearningEvent[]>([]);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    let version = 0;
    const refresh = async () => {
      const request = ++version;
      const result = await api.events();
      if (version !== request) return;
      setError(result.ok ? '' : result.error);
      setEvents(result.ok ? result.value : []);
    };
    const unsubscribe = api.onLearningRecord(() => void refresh());
    void refresh();
    return () => { version++; unsubscribe(); };
  }, [api, revision]);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const result = await api.learningSyncStatus();
      if (active) setStatus(result.ok ? syncMessage(result.value) : result.error);
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 3_000);
    return () => { active = false; clearInterval(timer); };
  }, [api, revision, accountRevision, syncing]);

  const exportEvents = async () => {
    const result = await api.exportEvents();
    if (!result.ok) notify(result.error, true);
    else if (result.value) notify('学习记录已导出');
  };
  const clear = async () => {
    const result = await api.clearEvents();
    if (!result.ok) notify(result.error, true);
    else if (result.value) notify('本地学习记录已清除');
  };
  return <div className="sidebar-scroll">
    <label className="learning-toggle"><input type="checkbox" checked={enabled}
      onChange={e => onToggle(e.target.checked)} />启用行为辅导</label>
    <p className="empty-note">本机暂存当前任务的编辑和检查次数。开启后，提问会附上统计摘要，AI 可能在沙盒验证所附的 C 代码。</p>
    <label className="learning-toggle"><input type="checkbox" checked={syncing}
      onChange={e => onSync(e.target.checked)} />参与课堂行为同步</label>
    <p className="empty-note">{syncing ? '登录后按 OJ 账号同步行为统计，含普通工程，不含源码、样例和对话。' :
      '已暂停收集新上传记录及重试。恢复时会继续发送原队列。'}</p>
    {syncing && status && <p className="empty-note">{status}</p>}
    <div className="event-actions">
      <button className="secondary" onClick={exportEvents}>导出 JSON</button>
      <button onClick={clear} title="仅清除本地日志，保留上传队列和服务器记录">清除</button>
    </div>
    {events.map((event, i) => <EventItem key={i} event={event} />)}
    {!events.length && <p className="empty-note">{error || '尚无学习记录'}</p>}
  </div>;
}
