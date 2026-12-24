import { isCodeFile, isCSource, isSuccessVerdict } from '../../../shared/files';
import { ojVerdict, type OjSubmission } from '../../../shared/oj';
import type { CompilerInfo, RunEvent, Settings, WorkspaceInfo } from '../../../shared/types';
import { VERDICT_TEXT, explainExitCode } from '../../utils/verdicts';
import type { Tab } from './workbenchTypes';

interface StatusBarProps {
  workspace: WorkspaceInfo | null;
  active?: Tab;
  busy: boolean;
  phase: string;
  result: RunEvent | null;
  evidenceStale: boolean;
  usesCpp: boolean;
  compilers: CompilerInfo | null;
  settings: Settings;
  ojVerdictRow: OjSubmission | null;
  saving: boolean;
  dirtyCount: number;
  position: [number, number];
  onShowRunDetails: () => void;
  onShowOjHistory: () => void;
  onCommand: (command: string) => void;
}

export default function StatusBar({
  workspace,
  active,
  busy,
  phase,
  result,
  evidenceStale,
  usesCpp,
  compilers,
  settings,
  ojVerdictRow,
  saving,
  dirtyCount,
  position,
  onShowRunDetails,
  onShowOjHistory,
  onCommand,
}: StatusBarProps) {
  const verdict = result?.verdict;
  const exitHint = verdict === 'runtime-error' ? explainExitCode(result?.exitCode) : undefined;
  const runStatus = busy ? phase : verdict ? VERDICT_TEXT[verdict] : '就绪';
  const runMetrics = result
    ? `${result.durationMs ?? '—'} ms · 退出码 ${result.exitCode ?? '—'}${exitHint ? ` (${exitHint.label})` : ''}`
    : '';
  const staleRun = Boolean(result && evidenceStale);
  const runStatusDetails = [runStatus, exitHint?.detail, runMetrics, staleRun && '代码已修改，请重新运行', '点击查看详情']
    .filter(Boolean)
    .join(' · ');
  const runStatusColor =
    verdict === 'compile-error' || verdict === 'runtime-error'
      ? 'error'
      : busy || (verdict && !isSuccessVerdict(verdict))
        ? 'working'
        : '';

  const languageLabel = active
    ? isCSource(active.path)
      ? 'C'
      : isCodeFile(active.path)
        ? 'C++'
        : '文本'
    : '';

  return (
    <footer className="status-bar">
      <div className="run-status" aria-live="polite">
        {workspace ? (
          <button
            type="button"
            className="execution-state"
            aria-label={runStatusDetails}
            title={runStatusDetails}
            onClick={onShowRunDetails}
          >
            <span className={`status-dot ${runStatusColor}`} aria-hidden="true" />
            <span>{runStatus}</span>
            {runMetrics && <span className="run-metrics">· {runMetrics}</span>}
            {staleRun && <span className="run-stale">· 待重跑</span>}
          </button>
        ) : (
          <span className="workbench-state">
            <span className="status-dot" aria-hidden="true" />
            就绪
          </span>
        )}
      </div>

      <span className="compiler-state">
        {usesCpp
          ? compilers?.cpp
            ? `G++ (${settings.standard.toUpperCase()})`
            : '配置 G++'
          : compilers?.c
            ? `GCC (${(settings.cStandard ?? 'c11').toUpperCase()})`
            : '配置 GCC'}
      </span>

      {ojVerdictRow && (
        <button
          type="button"
          className="oj-status"
          title={`OJ #${ojVerdictRow.id} · 点击查看提交记录`}
          onClick={onShowOjHistory}
        >
          <span
            aria-hidden="true"
            className={`status-dot ${ojVerdictRow.pending ? 'working' : ojVerdictRow.accepted ? '' : 'error'}`}
          />
          OJ {ojVerdict(ojVerdictRow)}
        </button>
      )}

      {(saving || dirtyCount > 0) && (
        <span className="save-status">{saving ? '正在保存…' : `${dirtyCount} 个文件未保存`}</span>
      )}

      <span className="spacer" />

      {active && (
        <>
          <span>
            行 {position[0]}，列 {position[1]}
          </span>
          <span className="status-encoding">UTF-8</span>
          <span>{languageLabel}</span>
        </>
      )}

      <div className="font-controls">
        <button
          type="button"
          aria-label="减小编辑器字号"
          title="减小编辑器字号"
          disabled={settings.fontSize <= 11}
          onClick={() => onCommand('font-out')}
        >
          A−
        </button>
        <span>{settings.fontSize}</span>
        <button
          type="button"
          aria-label="增大编辑器字号"
          title="增大编辑器字号"
          disabled={settings.fontSize >= 32}
          onClick={() => onCommand('font-in')}
        >
          A+
        </button>
      </div>

      <div className="zoom-controls">
        <button
          type="button"
          aria-label="缩小界面"
          title="缩小界面 (Ctrl+-)"
          disabled={settings.uiZoom <= 75}
          onClick={() => onCommand('zoom-out')}
        >
          −
        </button>
        <button
          type="button"
          aria-label="重置界面缩放"
          title="重置界面缩放 (Ctrl+0)"
          onClick={() => onCommand('zoom-reset')}
        >
          {settings.uiZoom}%
        </button>
        <button
          type="button"
          aria-label="放大界面"
          title="放大界面 (Ctrl++)"
          disabled={settings.uiZoom >= 150}
          onClick={() => onCommand('zoom-in')}
        >
          +
        </button>
      </div>
    </footer>
  );
}
