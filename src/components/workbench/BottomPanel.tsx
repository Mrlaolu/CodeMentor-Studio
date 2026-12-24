import { CircleAlert, PanelBottomClose, PanelBottomOpen, Play, Trash2 } from 'lucide-react';
import type { SampleCase } from '../../../shared/sample';
import type {
  Diagnostic,
  Example,
  LiveDiagnostic,
  RunEvent,
  RunRequest,
  RuntimeFailure,
} from '../../../shared/types';
import SampleOutput from '../../SampleOutput';
import type { SampleCasesController } from '../../useSampleCases';
import { VERDICT_TEXT, explainExitCode } from '../../utils/verdicts';
import type { CompilerTab } from './workbenchTypes';

interface BottomPanelProps {
  open: boolean;
  tab: CompilerTab;
  height: number;
  hasActiveTab: boolean;
  busy: boolean;
  completionEnabled: boolean;
  externalRun: boolean;
  consoleTitle: string;
  lastRunAction: RunRequest['action'];
  diagnostics: Diagnostic[];
  liveDiagnostics: LiveDiagnostic[];
  runtimeFailure: RuntimeFailure | null;
  result: RunEvent | null;
  evidenceStale: boolean;
  output: string;
  cases: SampleCasesController;
  sample?: Example;
  retry?: { queryId: string; item: SampleCase };
  onSelectTab: (tab: CompilerTab) => void;
  onToggleOpen: () => void;
  onClearOutput: () => void;
  onJump: (target: { file?: string; line?: number; column?: number }) => void;
  onLocateCrash: (frameIndex?: number) => void;
  onRunSample: (action: RunRequest['action'], tests?: SampleCase[]) => void;
  onDiscussSample: (evidenceId: string) => void;
}

export default function BottomPanel({
  open,
  tab,
  height,
  hasActiveTab,
  busy,
  completionEnabled,
  externalRun,
  consoleTitle,
  lastRunAction,
  diagnostics,
  liveDiagnostics,
  runtimeFailure,
  result,
  evidenceStale,
  output,
  cases,
  sample,
  retry,
  onSelectTab,
  onToggleOpen,
  onClearOutput,
  onJump,
  onLocateCrash,
  onRunSample,
  onDiscussSample,
}: BottomPanelProps) {
  const listedDiagnostics = tab === 'live' ? liveDiagnostics : diagnostics;
  const { input, expected, compareExpected, caseId } = cases.current;
  const outcome = cases.results[caseId];
  const sampleResult = outcome?.event;
  const sampleStdout = sampleResult?.stdout ?? '';
  const sampleStderr = sampleResult?.stderr ?? '';
  const currentSample = !busy && Boolean(sampleResult) && !outcome?.stale;
  const evidenceId = currentSample ? sampleResult?.runEvidenceId : undefined;
  const sampleExitHint =
    currentSample && sampleResult?.verdict === 'runtime-error' ? explainExitCode(sampleResult.exitCode) : undefined;

  return (
    <section
      id="compiler-panel"
      className={`compiler-panel ${open ? '' : 'collapsed'}`}
      aria-label="编译信息"
      style={open ? { height } : undefined}
    >
      <div className="bottom-heading">
        <button
          type="button"
          aria-pressed={open && tab === 'diagnostics'}
          className={open && tab === 'diagnostics' ? 'active' : ''}
          onClick={() => onSelectTab('diagnostics')}
        >
          编译结果
          {diagnostics.length > 0 && (
            <span className={`count ${diagnostics.some(d => d.severity === 'error') ? 'error' : ''}`}>
              {diagnostics.length}
            </span>
          )}
        </button>
        <button
          type="button"
          aria-pressed={open && tab === 'live'}
          className={open && tab === 'live' ? 'active' : ''}
          onClick={() => onSelectTab('live')}
        >
          实时问题
          {liveDiagnostics.length > 0 && (
            <span className={`count ${liveDiagnostics.some(d => d.severity === 'error') ? 'error' : ''}`}>
              {liveDiagnostics.length}
            </span>
          )}
        </button>
        {runtimeFailure && (
          <button
            type="button"
            aria-pressed={open && tab === 'runtime'}
            className={open && tab === 'runtime' ? 'active' : ''}
            onClick={() => onSelectTab('runtime')}
          >
            运行异常
          </button>
        )}
        <button
          type="button"
          aria-pressed={open && tab === 'log'}
          className={open && tab === 'log' ? 'active' : ''}
          onClick={() => onSelectTab('log')}
        >
          编译日志
        </button>
        <button
          type="button"
          aria-pressed={open && tab === 'input'}
          className={open && tab === 'input' ? 'active' : ''}
          onClick={() => onSelectTab('input')}
        >
          样例测试
        </button>
        <span className="spacer" />
        {open && tab === 'log' && (
          <button
            type="button"
            className="icon-button"
            aria-label="清空编译日志"
            title="清空编译日志"
            disabled={!output}
            onClick={onClearOutput}
          >
            <Trash2 size={13} />
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-expanded={open}
          aria-label={open ? '折叠编译面板' : '展开编译面板'}
          title={open ? '折叠编译面板' : '展开编译面板'}
          onClick={onToggleOpen}
        >
          {open ? <PanelBottomClose size={15} /> : <PanelBottomOpen size={15} />}
        </button>
      </div>

      {open && (tab === 'diagnostics' || tab === 'live') && (
        <>
          <div className="compile-summary" data-testid={tab === 'live' ? 'live-summary' : 'compile-summary'}>
            <span className={listedDiagnostics.some(d => d.severity === 'error') ? 'text-error' : ''}>
              {listedDiagnostics.filter(d => d.severity === 'error').length} 个错误
            </span>
            <span className={listedDiagnostics.some(d => d.severity === 'warning') ? 'text-warning' : ''}>
              {listedDiagnostics.filter(d => d.severity === 'warning').length} 个警告
            </span>
            <span className="spacer" />
            {tab === 'live' && !completionEnabled && <span>实时诊断已关闭</span>}
            {tab === 'diagnostics' && externalRun && consoleTitle && (
              <span>
                {busy
                  ? '请在独立控制台中输入'
                  : lastRunAction !== 'debug'
                    ? '独立控制台保留输出，按任意键关闭'
                    : ''}
              </span>
            )}
          </div>
          <div className="diagnostic-list">
            {listedDiagnostics.length > 0 ? (
              <table className="diagnostic-table">
                <colgroup>
                  <col style={{ width: '22%' }} />
                  <col style={{ width: 46 }} />
                  <col style={{ width: 46 }} />
                  <col style={{ width: 66 }} />
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    <th>文件</th>
                    <th>行</th>
                    <th>列</th>
                    <th>类型</th>
                    <th>信息</th>
                  </tr>
                </thead>
                <tbody>
                  {listedDiagnostics.map((item, index) => (
                    <tr
                      key={index}
                      className={`diagnostic ${item.severity}`}
                      tabIndex={0}
                      onClick={() => onJump(item)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') onJump(item);
                      }}
                    >
                      <td title={item.file}>{item.file || '编译器 / 链接器'}</td>
                      <td>{item.line || '—'}</td>
                      <td>{item.column || '—'}</td>
                      <td>
                        <span className={`severity-badge ${item.severity}`}>
                          {item.severity === 'error' ? '错误' : item.severity === 'warning' ? '警告' : '提示'}
                        </span>
                      </td>
                      <td>{item.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : tab === 'diagnostics' && !busy && result?.verdict === 'compile-error' ? (
              <div className="empty-diagnostics">请查看编译日志。</div>
            ) : (
              <div className="empty-diagnostics">
                {tab === 'live'
                  ? completionEnabled
                    ? '当前代码未发现实时诊断问题。'
                    : '实时诊断已关闭，可在设置中启用 clangd 补全模块。'
                  : '暂无编译错误或警告。按 F7 编译或按 F5 启动崩溃调试。'}
              </div>
            )}
          </div>
        </>
      )}

      {open && tab === 'runtime' && runtimeFailure && (
        <section className="runtime-report" aria-label="运行异常详情">
          <div className="runtime-summary">
            <CircleAlert size={15} />
            <strong>{runtimeFailure.message}</strong>
            {runtimeFailure.stack.some(frame => frame.file && frame.line) && (
              <button type="button" className="secondary" title="Shift+F5" onClick={() => onLocateCrash()}>
                定位崩溃
              </button>
            )}
          </div>
          {evidenceStale && <div className="empty-diagnostics">代码已修改，请重新调试。</div>}
          {runtimeFailure.stack.length > 0 && (
            <ol className="runtime-stack" aria-label="调用栈">
              {runtimeFailure.stack.map((frame, index) => (
                <li key={index}>
                  {frame.file && frame.line ? (
                    <button type="button" disabled={evidenceStale} onClick={() => onLocateCrash(index)}>
                      <code>{frame.functionName}</code>
                      <span>
                        {frame.file}:{frame.line}
                      </span>
                    </button>
                  ) : (
                    <span>
                      <code>{frame.functionName}</code>
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {open && tab === 'log' && (
        <pre className="compile-log" data-testid="compile-log">
          {output}
        </pre>
      )}

      {open && tab === 'input' && (
        <div className="sample-panel">
          <div className="case-bar">
            <div className="case-tabs">
              {cases.items.map(item => {
                const row = cases.results[item.caseId];
                const state = row?.stale ? 'previous' : row?.event.verdict;
                return (
                  <button
                    type="button"
                    key={item.caseId}
                    aria-pressed={caseId === item.caseId}
                    data-state={state}
                    disabled={busy}
                    title={state === 'previous' ? '需要重跑' : state ? VERDICT_TEXT[state] : '未运行'}
                    onClick={() => cases.select(item.caseId)}
                  >
                    {item.name}
                  </button>
                );
              })}
              <button type="button" disabled={busy || !cases.scope} onClick={() => cases.insert()}>
                + 新增
              </button>
              {cases.items.length > 1 && (
                <button type="button" disabled={busy} onClick={cases.remove}>
                  删除当前
                </button>
              )}
            </div>
            {cases.summary && <small role="status">{cases.summary}</small>}
            {cases.items.length > 1 && (
              <button
                type="button"
                className="secondary"
                disabled={busy || !cases.scope}
                onClick={() => onRunSample(cases.items.some(c => c.compareExpected) ? 'test' : 'run', cases.items)}
              >
                运行全部
              </button>
            )}
          </div>

          {sample && <p className="sample-description">{sample.statement}</p>}

          {sampleExitHint && (
            <div className="sample-crash-hint" role="status">
              <CircleAlert size={14} aria-hidden="true" />
              <span>
                {sampleExitHint.detail}；可按 F5 启动 GDB 定位崩溃行。
              </span>
              {runtimeFailure && (
                <button type="button" className="secondary" onClick={() => onSelectTab('runtime')}>
                  查看运行异常
                </button>
              )}
            </div>
          )}

          <label>
            样例输入
            <textarea
              aria-label="标准输入"
              value={input}
              onChange={event => cases.update({ input: event.target.value })}
              disabled={busy || !cases.scope}
              maxLength={65536}
            />
          </label>
          <label>
            预期输出
            <textarea
              aria-label="预期输出"
              value={expected}
              onChange={event => cases.update({ expected: event.target.value })}
              disabled={busy || !cases.scope}
              maxLength={65536}
              placeholder={cases.current.origin.kind === 'ai' ? '先预测这组输入的输出' : ''}
            />
          </label>
          <div className="sample-output-group">
            <span
              title={
                sampleResult?.verdict
                  ? `${VERDICT_TEXT[sampleResult.verdict]} · 退出码 ${sampleResult.exitCode ?? '—'}`
                  : undefined
              }
            >
              程序输出
              {sampleResult?.verdict && (
                <strong className="sample-verdict" data-verdict={currentSample ? sampleResult.verdict : 'previous'}>
                  {currentSample ? VERDICT_TEXT[sampleResult.verdict] : '上次结果 · 请重新运行'}
                </strong>
              )}
            </span>
            <SampleOutput
              output={sampleStdout}
              expected={sampleResult?.verdict === 'wrong-answer' ? outcome?.expected : undefined}
            />
            {sampleStderr && (
              <pre className="sample-stderr" aria-label="标准错误">
                {sampleStderr}
              </pre>
            )}
          </div>

          <div className="sample-actions">
            {retry && cases.items.includes(retry.item) && (
              <div className="sample-retry">
                <span role="status">已应用修改。你预计哪一行输出会变化？</span>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  title={retry.item.name}
                  onClick={() => {
                    cases.select(retry.item.caseId);
                    onRunSample(retry.item.compareExpected ? 'test' : 'run', [retry.item]);
                  }}
                >
                  复测原样例
                </button>
              </div>
            )}
            {evidenceId && (
              <button
                type="button"
                className="secondary sample-discuss"
                title="在教学 AI 中预填问题，确认发送后才会附上这组样例"
                onClick={() => onDiscussSample(evidenceId)}
              >
                与 AI 讨论样例
              </button>
            )}
            {currentSample && sampleResult?.sampleTooLarge && <span>样例过长，请缩小后再与 AI 讨论</span>}
            <button
              type="button"
              className="primary"
              aria-label="样例编译运行"
              disabled={!hasActiveTab || busy}
              onClick={() => onRunSample(compareExpected ? 'test' : 'run')}
            >
              <Play size={13} fill="currentColor" />
              编译运行
            </button>
            <label className="sample-compare">
              <input
                type="checkbox"
                aria-label="比较预期输出"
                checked={compareExpected}
                onChange={event => cases.update({ compareExpected: event.target.checked })}
                disabled={busy || !cases.scope}
              />
              比较预期输出
            </label>
            <button type="button" disabled={busy} onClick={cases.clear}>
              清空输出
            </button>
            {sample && (
              <button
                type="button"
                disabled={busy}
                onClick={() => cases.update({ input: sample.input, expected: sample.output })}
              >
                恢复练习样例
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
