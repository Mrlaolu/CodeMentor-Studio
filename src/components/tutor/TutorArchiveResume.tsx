import { archiveProblemLabel, type ArchivedView } from './tutorTypes';

interface TutorArchiveResumeProps {
  archived: ArchivedView;
  clearing: boolean;
  blocked: boolean;
  error: string;
  onContinue: () => void;
}

export default function TutorArchiveResume({
  archived,
  clearing,
  blocked,
  error,
  onContinue,
}: TutorArchiveResumeProps) {
  const hint = archived.copyFromGuest
    ? '这段对话创建时未登录。继续会在本机为当前 OJ 账号创建副本，原记录保留。'
    : archived.problemKey
      ? '继续时会自动读取原题面，恢复这段对话。'
      : '这段历史对话暂时以只读方式打开。';

  return (
    <div className="tutor-compose tutor-archive-resume">
      <div className="muted">{hint}</div>
      <div className="tutor-archive-target">
        <span>原工程</span>
        <code title={archived.cwd}>{archived.cwd}</code>
      </div>
      <div className="tutor-archive-target">
        <span>原题目</span>
        <code>{archiveProblemLabel(archived.problemKey)}</code>
      </div>
      {error && (
        <div className="tutor-error" role="alert">
          {error}
        </div>
      )}
      <button type="button" className="primary" disabled={blocked} onClick={onContinue}>
        {clearing ? '正在检查工程和题目…' : archived.copyFromGuest ? '复制到当前账号并继续' : '检查当前位置并继续'}
      </button>
    </div>
  );
}
