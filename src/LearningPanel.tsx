import { useEffect, useState } from 'react';
import type { DesktopAPI, LearningEvent, LearningSyncStatus } from '../shared/types';

interface Props {
  api: DesktopAPI;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  notify: (message: string, error?: boolean) => void;
  revision: number;
  accountRevision: number;
}

function syncMessage(status: LearningSyncStatus) {
  if (!status.available) return '本地行为同步队列不可用。';
  if (!status.signedIn) return '登录校内 OJ 后，新行为记录会随账号自动上传。';
  const pending = status.pending ? `${status.pending} 条待传${status.retrying ? '，将自动重试' : ''}` : '无待上传记录';
  const warning = status.quarantined ? `，已在本机隔离 ${status.quarantined} 条异常记录` : '';
  return `按 OJ 账号自动同步 · ${pending}${warning}`;
}

function EventItem({ event }: { event: LearningEvent }) {
  const { time, type, detail, learning, file } = event;
  const metrics = learning?.kind === 'sample' ? learning.metrics : undefined;
  const title = metrics ? detail : learning?.kind === 'outcome' ? '回复后的下一步' : type;
  return <div className="event-item">
    <small>{new Date(time).toLocaleTimeString('zh-CN')}</small>
    <strong>{title}</strong>
    <span>{metrics
      ? `编辑 ${metrics.edits} 次 · 本地检查 ${metrics.buildChecks + metrics.runChecks + metrics.sampleChecks} 次 · 失败 ${metrics.failures} 次`
      : detail}</span>
    {file && <code>{file}</code>}
  </div>;
}

export default function LearningPanel({ api, enabled, onToggle, notify, revision, accountRevision }: Props) {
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
  }, [api, revision, accountRevision]);

  const exportEvents = async () => {
    const result = await api.exportEvents();
    if (!result.ok) notify(result.error, true);
    else if (result.value) notify('学习记录已导出');
  };
  const clear = async () => {
    const result = await api.clearEvents();
    notify(result.ok ? '本地学习记录已清除' : result.error, !result.ok);
  };
  return <div className="sidebar-scroll">
    <label className="learning-toggle"><input type="checkbox" checked={enabled}
      onChange={e => onToggle(e.target.checked)} />启用行为辅导</label>
    <p className="empty-note">开启后，AI 会根据当前任务的行为统计调整提示。反复失败或快速追问时，可能自动在沙盒验证所附的 C 代码。此开关不控制 OJ 同步。</p>
    {status && <p className="empty-note">{status}</p>}
    <div className="event-actions">
      <button className="secondary" onClick={exportEvents}>导出 JSON</button>
      <button onClick={clear} title="仅清除本地日志，保留上传队列和服务器记录">清除</button>
    </div>
    {events.map((event, i) => <EventItem key={i} event={event} />)}
    {!events.length && <p className="empty-note">{error || '尚无学习记录'}</p>}
  </div>;
}
