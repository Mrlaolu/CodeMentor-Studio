import { useEffect, useState } from 'react';
import {
  conceptIds,
  conceptNames,
  effectiveMastery,
  learnerLevels,
  rules,
  type LearnerLevel,
  type LearnerProfile,
} from '../shared/profile';
import type { DesktopAPI, LearningEvent, LearningSyncStatus } from '../shared/types';

interface LearningPanelProps {
  api: DesktopAPI;
  syncing: boolean;
  condition: string;
  notify: (message: string, error?: boolean) => void;
  revision: number;
  accountRevision: number;
}

function syncMessage(status: LearningSyncStatus): string {
  if (!status.available) return '本地行为同步队列不可用。';
  if (!status.signedIn) return '';
  const pending = status.pending ? `${status.pending} 条待传${status.retrying ? '，将自动重试' : ''}` : '无待上传记录';
  const warning = status.quarantined ? `，已在本机隔离 ${status.quarantined} 条异常记录` : '';
  return `按 OJ 账号自动同步 · ${pending}${warning}`;
}

const EVENT_VERDICTS: Record<string, string> = {
  built: '编译成功',
  passed: '样例通过',
  'wrong-answer': '样例输出不符',
  finished: '运行结束',
  'compile-error': '编译失败',
  'runtime-error': '运行异常',
  timeout: '超时',
  stopped: '已停止',
  'output-limit': '输出超限',
};

function describeEvent({ type, detail }: LearningEvent): [string, string] {
  if (type === 'run.done') {
    const [verdict, code, duration] = detail.split('; ');
    const exitPart = code && !/null|undefined/.test(code) ? code.replace('exit=', '退出码 ') : '';
    return [EVENT_VERDICTS[verdict] ?? '检查结束', [duration, exitPart].filter(Boolean).join(' · ')];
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
  const { time, detail, learning, file } = event;
  const metrics = learning?.kind === 'sample' ? learning.metrics : undefined;
  const [title, description] = metrics
    ? [
        detail,
        `编辑 ${metrics.edits} 次 · 检查 ${metrics.buildChecks + metrics.runChecks + metrics.sampleChecks} 次 · 失败 ${metrics.failures} 次`,
      ]
    : learning?.kind === 'outcome'
      ? ['回复后的下一步', detail]
      : describeEvent(event);

  return (
    <div className="event-item">
      <small>{new Date(time).toLocaleTimeString('zh-CN')}</small>
      <strong>{title}</strong>
      {description && <span>{description}</span>}
      {file && <code>{file}</code>}
    </div>
  );
}

export default function LearningPanel({
  api,
  syncing,
  condition,
  notify,
  revision,
  accountRevision,
}: LearningPanelProps) {
  const [showProfile, setShowProfile] = useState(false);
  const [profile, setProfile] = useState<LearnerProfile>();
  const [events, setEvents] = useState<LearningEvent[]>([]);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    let version = 0;
    setProfile(undefined);
    const refresh = async () => {
      const request = ++version;
      const [eventResult, profileResult] = await Promise.all([api.events(), api.profile()]);
      if (version !== request) return;
      setError(eventResult.ok ? '' : eventResult.error);
      if (profileResult.ok) setProfile(profileResult.value);
      setEvents(eventResult.ok ? eventResult.value : []);
    };
    const unsubscribe = api.onLearningRecord(() => void refresh());
    void refresh();
    return () => {
      version++;
      unsubscribe();
    };
  }, [api, revision, accountRevision]);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const result = await api.learningSyncStatus();
      if (active) setStatus(result.ok ? syncMessage(result.value) : result.error);
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 3_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, revision, accountRevision, syncing]);

  const exportEvents = async () => {
    const result = await api.exportEvents();
    if (!result.ok) notify(result.error, true);
    else if (result.value) notify('学习记录已导出');
  };

  const clearEvents = async () => {
    const result = await api.clearEvents();
    if (!result.ok) notify(result.error, true);
    else if (result.value) notify('本地学习记录已清除');
  };

  const resetProfile = async () => {
    const result = await api.profile('clear');
    if (!result.ok) notify(result.error, true);
    else if (result.value.cleared) notify('本机学习画像已重置');
  };

  return (
    <div className="sidebar-scroll">
      <div className="learning-tabs">
        <button type="button" aria-pressed={showProfile} onClick={() => setShowProfile(true)}>
          学习画像
        </button>
        <button type="button" aria-pressed={!showProfile} onClick={() => setShowProfile(false)}>
          活动轨迹
        </button>
      </div>
      {showProfile ? (
        <>
          {profile && <ProfileView profile={profile} api={api} />}
          <div className="event-actions">
            <button type="button" className="secondary" onClick={() => void resetProfile()}>
              重置本机画像
            </button>
          </div>
        </>
      ) : (
        <>
          {condition && (
            <>
              <p className="empty-note">本地实验组 {condition} · 课堂上传已暂停</p>
              <div className="event-actions">
                {(['export', 'clear'] as const).map(action => (
                  <button
                    type="button"
                    key={action}
                    onClick={async () => {
                      const result = await api.study(action);
                      if (!result.ok) notify(result.error, true);
                    }}
                  >
                    {action === 'export' ? '导出研究日志' : '清除研究日志'}
                  </button>
                ))}
              </div>
            </>
          )}
          {!condition && syncing && status && <p className="empty-note">{status}</p>}
          <div className="event-actions">
            <button type="button" className="secondary" onClick={() => void exportEvents()}>
              导出 JSON
            </button>
            <button
              type="button"
              onClick={() => void clearEvents()}
              title="仅清除本地日志，保留上传队列和服务器记录"
            >
              清除
            </button>
          </div>
          {events.map((event, index) => (
            <EventItem key={index} event={event} />
          ))}
          {!events.length && <p className="empty-note">{error || '尚无学习记录'}</p>}
        </>
      )}
    </div>
  );
}

function ProfileView({ profile, api }: { profile: LearnerProfile; api: DesktopAPI }) {
  const [error, setError] = useState('');
  const changeLevel = async (level: LearnerLevel) => {
    const result = await api.setLearnerLevel(level);
    setError(result.ok ? '' : result.error);
  };

  const recent = profile.helpSeeking.recentOutcomes;
  const records = conceptIds.map(id => profile.concepts[id]).filter(r => r.exposureCount > 0);
  const levelHint =
    profile.level === 'beginner'
      ? '优先讲解基础写法，小步练习。'
      : profile.level === 'independent'
        ? '直接关注关键逻辑与边界。'
        : '结合当前进度，按需提示语法。';

  return (
    <div className="learner-profile">
      <div className="profile-block">
        <strong>学习阶段偏好</strong>
        <div className="profile-level" role="group" aria-label="学习阶段偏好">
          {(Object.keys(learnerLevels) as LearnerLevel[]).map(level => (
            <button
              type="button"
              key={level}
              aria-pressed={profile.level === level}
              onClick={() => void changeLevel(level)}
            >
              {learnerLevels[level]}
            </button>
          ))}
        </div>
        {error && <p role="alert" className="text-error">{error}</p>}
        <p>{levelHint}</p>
      </div>

      {profile.foundation && (
        <div className="foundation-records profile-block">
          <strong>基础练习记录</strong>
          <p>
            输入输出 · 编译通过 {profile.foundation.basicIoBuilt} 次 · 样例通过 {profile.foundation.basicIoPassed} 次
          </p>
          <p>
            循环 · 编译通过 {profile.foundation.basicLoopBuilt} 次 · 样例通过 {profile.foundation.basicLoopPassed} 次
          </p>
        </div>
      )}

      <div className="profile-block">
        <strong>求助后的第一个动作</strong>
        <p>
          {recent.length < rules.minOutcomes
            ? '暂无足够记录'
            : `最近 ${recent.length} 次中，先编辑或检查 ${recent.filter(r => r.action !== 'query').length} 次，30 秒内直接追问 ${recent.filter(r => r.quickFollowup).length} 次。`}
        </p>
        {profile.oj && (
          <p>
            本机 OJ 提交 {profile.oj.submissions} 次，AC {profile.oj.accepted} 次
          </p>
        )}
      </div>

      <div className="profile-block">
        <strong>概念练习</strong>
        {!records.length && <p>暂无足够记录</p>}
        {records.map(record => {
          const name = conceptNames[record.id];
          const body = (
            <>
              <p>
                接触 {record.exposureCount} · 失败过程 {record.failureEpisodeCount}
              </p>
              <p>
                自主 {record.unassistedFixes} · 提示后 {record.hintGuidedFixes} · 补丁后 {record.patchAssistedFixes}
              </p>
              {record.failureEpisodeCount ? (
                <progress max={1} value={effectiveMastery(record)} aria-label={`${name}掌握度估计`} />
              ) : (
                <span className="muted">暂无足够记录</span>
              )}
            </>
          );
          return record.dismissedAt ? (
            <details key={record.id}>
              <summary>{name} · 已忽略</summary>
              {body}
              <button type="button" onClick={() => void api.profile('restore', record.id)}>
                恢复提醒
              </button>
            </details>
          ) : (
            <section key={record.id}>
              <strong>{name}</strong>
              {body}
              <div>
                <button
                  type="button"
                  title="停止向 AI 提醒该概念，新失败过程可重新激活"
                  onClick={() => void api.profile('dismiss', record.id)}
                >
                  已掌握 / 忽略
                </button>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
