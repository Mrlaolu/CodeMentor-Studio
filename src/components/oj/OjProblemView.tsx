import { createElement, useEffect, useState, type ReactNode } from 'react';
import { Bot, FilePlus2, Send } from 'lucide-react';
import { isOjSubmitSource } from '../../../shared/files';
import {
  ojProblemKey,
  ojVerdict,
  type OjAPI,
  type OjContent,
  type OjProblem,
  type OjProblemRef,
  type OjReceipt,
  type OjSubmission,
} from '../../../shared/oj';
import { catalogLabel, formatUnits, SAMPLE_HEADING_RE, titleOf } from './ojFormat';

function OjImage({ api, path, alt }: { api: OjAPI; path: string; alt: string }) {
  const [source, setSource] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    void api.image(path).then(result => {
      if (!current) return;
      if (result.ok) setSource(result.value);
      else setFailed(true);
    });
    return () => {
      current = false;
    };
  }, [api, path]);

  if (source) return <img src={source} alt={alt} />;
  if (failed) return <span className="muted">{alt || '题面图片加载失败'}</span>;
  return null;
}

function renderContent(nodes: OjContent[], api: OjAPI): ReactNode[] {
  return nodes.map((node, key): ReactNode => {
    if (typeof node === 'string') return node;
    if ('image' in node) return <OjImage key={key} api={api} path={node.image} alt={node.alt} />;
    return createElement(node.tag, { key }, ...renderContent(node.children, api));
  });
}

interface OjProblemViewProps {
  api: OjAPI;
  problem: OjProblem;
  contestTitle: string;
  account: string | null;
  source?: { path: string; content: string };
  newKind: 'c' | 'cpp';
  working: boolean;
  running: boolean;
  receipt?: OjReceipt;
  watching: boolean;
  watch?: OjProblemRef;
  onKindChange: (kind: 'c' | 'cpp') => void;
  onShowHistory: (ref: OjProblemRef) => void;
  onOpenSource: (problemId: number, kind: 'c' | 'cpp') => void;
  onAsk: (problem: OjProblem, submission?: OjSubmission) => void;
  onStartSubmit: () => void;
  onRefreshReceipt: () => void;
  onViewDetails: (id: number) => void;
  onLoadSample: (input: string, output: string | undefined, problemId: number | null, index: number) => void;
}

export default function OjProblemView({
  api,
  problem,
  contestTitle,
  account,
  source,
  newKind,
  working,
  running,
  receipt,
  watching,
  watch,
  onKindChange,
  onShowHistory,
  onOpenSource,
  onAsk,
  onStartSubmit,
  onRefreshReceipt,
  onViewDetails,
  onLoadSample,
}: OjProblemViewProps) {
  const submission = receipt?.submission;
  const problemMeta = [
    problem.problemId === null ? titleOf(problem.ref) : catalogLabel(problem.problemId),
    contestTitle,
  ]
    .filter(Boolean)
    .join(' · ');

  const firstExample = problem.samples.length
    ? problem.sections.findIndex(section => SAMPLE_HEADING_RE.test(section.title))
    : -1;

  const canSubmit = Boolean(
    account && problem.submittable && source && isOjSubmitSource(source.path) && source.content.trim(),
  );

  return (
    <>
      <header className="oj-problem-head">
        <div className="oj-problem-meta">
          <span title={problemMeta}>{problemMeta}</span>
          {account && (
            <button type="button" disabled={working} onClick={() => onShowHistory(problem.ref)}>
              本题提交
            </button>
          )}
        </div>
        <h2>{problem.title}</h2>
        {problem.limits && <p className="oj-context">{problem.limits}</p>}
        <div className="oj-problem-actions">
          <div className="oj-file-controls">
            <select
              aria-label="解题文件语言"
              value={newKind}
              disabled={working}
              onChange={event => onKindChange(event.target.value as 'c' | 'cpp')}
            >
              <option value="cpp">C++</option>
              <option value="c">C</option>
            </select>
            <span title={problem.problemId === null ? 'OJ 暂未提供题库编号' : undefined}>
              <button
                type="button"
                aria-label="打开解题文件"
                title={problem.problemId === null ? undefined : '创建或打开解题文件'}
                disabled={working || running || problem.problemId === null}
                onClick={() => onOpenSource(problem.problemId!, newKind)}
              >
                <FilePlus2 size={14} />
                写代码
              </button>
            </span>
          </div>
          <button className="oj-ask" type="button" disabled={working} onClick={() => onAsk(problem)}>
            <Bot size={15} />
            问 AI
          </button>
          <span
            className={!account ? 'oj-submit-locked' : undefined}
            tabIndex={!account ? 0 : undefined}
            aria-label={!account ? '未登录 OJ，请先登录后提交' : undefined}
          >
            <button
              type="button"
              className="primary"
              disabled={working || !canSubmit}
              aria-label="提交当前文件"
              title={account ? (!problem.submittable ? 'OJ 未开放提交' : '提交当前编辑器中的 C/C++ 源码') : undefined}
              onClick={onStartSubmit}
            >
              <Send size={14} />
              提交
            </button>
            {!account && (
              <span className="oj-submit-tooltip" role="tooltip">
                未登录 OJ，请先登录后提交
              </span>
            )}
          </span>
        </div>
      </header>

      {receipt && (
        <div className="oj-receipt" role="status">
          <div>
            {submission ? (
              <>
                <strong
                  title={submission.verdict}
                  className={submission.accepted ? 'oj-ok' : submission.pending ? 'muted' : 'oj-bad'}
                >
                  {ojVerdict(submission)}
                </strong>
                <small>
                  #{submission.id} · {formatUnits(submission.time, 'ms')} · {formatUnits(submission.memory, 'KB')}
                </small>
              </>
            ) : (
              <span>{receipt.warning || (watching ? '正在查找运行编号…' : '尚未确认判题记录')}</span>
            )}
          </div>
          <div className="oj-history-actions">
            {!watching && watch && (!submission || submission.pending) && (
              <button type="button" disabled={working} onClick={onRefreshReceipt}>
                刷新结果
              </button>
            )}
            {submission?.hasDetails && (
              <button type="button" disabled={working} onClick={() => onViewDetails(submission.id)}>
                诊断详情
              </button>
            )}
            {submission && !submission.pending && (
              <button type="button" disabled={working} onClick={() => onAsk(problem, submission)}>
                <Bot size={14} />
                解释判题
              </button>
            )}
          </div>
        </div>
      )}

      <article className="oj-statement" key={ojProblemKey(problem.ref)}>
        {problem.sections.map((section, index) => {
          if (index === firstExample) {
            return (
              <section key={index} className="oj-examples">
                <h3>样例</h3>
                {problem.samples.map((sample, sampleIndex) => (
                  <div className="oj-example" key={sampleIndex}>
                    <div className="oj-example-grid">
                      <div>
                        <span>输入</span>
                        <pre>{sample.input}</pre>
                      </div>
                      {sample.output !== undefined && (
                        <div>
                          <span>输出</span>
                          <pre>{sample.output}</pre>
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={running}
                      onClick={() => onLoadSample(sample.input, sample.output, problem.problemId, sampleIndex)}
                    >
                      {problem.samples.length > 1 ? `载入样例 ${sampleIndex + 1}` : '载入样例'}
                    </button>
                  </div>
                ))}
              </section>
            );
          }
          if (firstExample >= 0 && SAMPLE_HEADING_RE.test(section.title)) return null;
          return (
            <section key={index} className="oj-section">
              <h3>{section.title}</h3>
              <div className="oj-section-content">{renderContent(section.content, api)}</div>
            </section>
          );
        })}
      </article>
    </>
  );
}
