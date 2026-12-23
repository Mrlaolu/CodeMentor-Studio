import { ArrowLeft, Bot } from 'lucide-react';
import { ojVerdict, type OjProblemRef, type OjSubmission } from '../../../shared/oj';
import { formatUnits } from './ojFormat';

interface OjHistoryViewProps {
  account: string | null;
  historyScope?: OjProblemRef;
  history: OjSubmission[];
  working: boolean;
  onBackToProblem: () => void;
  onOpenProblem: (ref: OjProblemRef) => void;
  onViewDetails: (id: number) => void;
  onExplain: (row: OjSubmission) => void;
}

export default function OjHistoryView({
  account,
  historyScope,
  history,
  working,
  onBackToProblem,
  onOpenProblem,
  onViewDetails,
  onExplain,
}: OjHistoryViewProps) {
  return (
    <div className="oj-history">
      {!account ? (
        <p className="empty-note">登录 OJ 后可查看自己的提交。</p>
      ) : (
        <>
          {historyScope && (
            <button className="oj-back" type="button" onClick={onBackToProblem}>
              <ArrowLeft size={14} />
              返回题面
            </button>
          )}
          {history.map(row => (
            <div className="oj-history-row" key={row.id}>
              <div>
                <span>#{row.id}</span>
                <strong title={row.verdict} className={row.accepted ? 'oj-ok' : row.pending ? 'muted' : 'oj-bad'}>
                  {ojVerdict(row)}
                </strong>
              </div>
              <small>
                {row.problem} · {row.language} · {formatUnits(row.time, 'ms')} · {formatUnits(row.memory, 'KB')} ·{' '}
                {row.submittedAt}
              </small>
              <div className="oj-history-actions">
                {row.ref && (
                  <button type="button" disabled={working} onClick={() => onOpenProblem(row.ref!)}>
                    打开题目
                  </button>
                )}
                {row.hasDetails && (
                  <button type="button" disabled={working} onClick={() => onViewDetails(row.id)}>
                    诊断详情
                  </button>
                )}
                {row.ref && !row.pending && (
                  <button type="button" disabled={working} onClick={() => onExplain(row)}>
                    <Bot size={14} />
                    解释判题
                  </button>
                )}
              </div>
            </div>
          ))}
          {!history.length && !working && <p className="empty-note">暂无提交记录。</p>}
        </>
      )}
    </div>
  );
}
