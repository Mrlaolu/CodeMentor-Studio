import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Diff, Gauge, LoaderCircle, Pencil, RotateCcw, Settings2 } from 'lucide-react';
import type { SandboxCheck, Settings, TutorCodeAttachment, TutorStage, TutorUsage } from '../../../shared/types';
import { codeLabel, type ProposedEdit, type Turn } from './tutorTypes';

const TutorReply = lazy(() => import('../../TutorReply'));
const TutorCode = lazy(() => import('../../TutorCode'));

const STAGE_LABEL: Record<TutorStage, string> = {
  L1_HINT: 'L1 · 方向启发',
  L2_EVIDENCE: 'L2 · 实证反例',
  L3_PATCH: 'L3 · 局部修改',
  CONSOLIDATE: '巩固迁移',
};

const STAGE_TIP: Record<TutorStage, string> = {
  L1_HINT: '先预测一个变量或条件。想对照运行结果时，选择「验证猜想」。',
  L2_EVIDENCE: '对照样例、诊断或实测结果，找到第一处分歧。需要局部修改时输入 /修改 和目标。',
  L3_PATCH: '预览并确认改动后再应用，记得用原样例复测。',
  CONSOLIDATE: '这次检查已经通过。试试另一个边界输入，确认自己理解了原因。',
};

const SANDBOX_MODE_LABEL: Record<SandboxCheck['mode'], string> = {
  compile: 'GCC 编译',
  run: '编译运行',
  debug: 'GDB 调试',
};

const INPUT_ORIGIN_LABEL: Record<NonNullable<SandboxCheck['inputOrigin']>, string> = {
  trial: '探索输入，未核实题意',
  sample: '公开样例输入',
  local: '本地样例输入',
  question: '提问中的输入',
  empty: '输入',
};

const SANDBOX_SECTION_LABELS: Record<string, string> = {
  GCC: '编译信息',
  RUN: '程序输出',
  GDB: 'GDB 调试',
  STDOUT: '标准输出',
  STDERR: '标准错误',
};

const tokenFormat = new Intl.NumberFormat('zh-CN');

function formatSandboxResult(raw: string): string {
  return raw.replace(/^==([A-Z]+)==\s*$/gm, (_match, tag: string) => {
    const label = SANDBOX_SECTION_LABELS[tag];
    return label ? `【${label}】` : _match;
  });
}

function normalizeForDedup(text: string): string {
  return text.replace(/[`\s*_]/g, '').toLowerCase();
}

function CodeAttachment({ code, theme }: { code: TutorCodeAttachment; theme: Settings['theme'] }) {
  const [expanded, setExpanded] = useState(false);
  const label = codeLabel(code);
  return (
    <details className="tutor-attachment" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary title={label}>{label}</summary>
      {expanded && (
        <pre>
          <Suspense fallback={<code>{code.text}</code>}>
            <TutorCode text={code.text} language="cpp" theme={theme} />
          </Suspense>
        </pre>
      )}
    </details>
  );
}

function TokenStats({ usage }: { usage: TutorUsage }) {
  const { input, output, reasoning, tokensPerSecond } = usage;
  return (
    <div className="tutor-usage" role="group" aria-label="本轮 Token 统计">
      <span title="平均速率按输出 Token 数除以本轮请求耗时计算，包含等待时间">
        <Gauge size={13} aria-hidden="true" />
        {tokensPerSecond?.toFixed(1) ?? '—'} tok/s
      </span>
      <span title="输入 Token 包含命中缓存的部分">
        输入 <b>{tokenFormat.format(input)}</b>
      </span>
      <span title="思考 Token 已计入输出">
        思考 <b>{reasoning === undefined ? '—' : tokenFormat.format(reasoning)}</b>
      </span>
      <span title="输出 Token 总数，包含思考">
        输出 <b>{tokenFormat.format(output)}</b>
      </span>
    </div>
  );
}

function ThinkingSummary({ text, active }: { text: string; active: boolean }) {
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active && content.current) content.current.scrollTop = content.current.scrollHeight;
  }, [active, text]);

  return (
    <details className="tutor-thinking" open={active}>
      <summary>{active ? '正在思考…' : '思考摘要'}</summary>
      <div ref={content}>{text}</div>
    </details>
  );
}

type TutorReplyPart = { type: 'text'; key: string; text: string } | { type: 'check'; key: string; check: SandboxCheck };

function splitReplyParts(reply: string, checks: SandboxCheck[] = []): TutorReplyPart[] {
  const parts: TutorReplyPart[] = [];
  let cursor = 0;
  checks
    .map((check, index) => ({
      check,
      index,
      offset: Math.max(0, Math.min(reply.length, check.replyOffset ?? reply.length)),
    }))
    .sort((a, b) => a.offset - b.offset || a.index - b.index)
    .forEach(({ check, index, offset }) => {
      if (offset > cursor) parts.push({ type: 'text', key: `text-${cursor}`, text: reply.slice(cursor, offset) });
      parts.push({ type: 'check', key: `check-${index}`, check });
      cursor = Math.max(cursor, offset);
    });
  if (cursor < reply.length) parts.push({ type: 'text', key: `text-${cursor}`, text: reply.slice(cursor) });
  return parts;
}

function SandboxCheckCard({ check, state }: { check: SandboxCheck; state: Turn['state'] }) {
  const statusText = check.result ? '查看记录' : state === 'streaming' ? '执行中…' : '已停止';
  const inputHeading = check.inputOrigin ? INPUT_ORIGIN_LABEL[check.inputOrigin] : '输入';

  return (
    <details className="tutor-attachment tutor-check">
      <summary>
        C11 沙盒 · {SANDBOX_MODE_LABEL[check.mode]}
        {check.line ? ` · 第 ${check.line} 行` : ''} · {statusText}
      </summary>
      {check.hiddenTest ? (
        <pre>使用模型构造的测试程序，已隐藏源码</pre>
      ) : check.code ? (
        <pre>{`测试代码\n${check.code}`}</pre>
      ) : (
        <pre>使用本轮代码附件</pre>
      )}
      {check.stdin && <pre>{`${inputHeading}\n${check.stdin}`}</pre>}
      {check.result && <pre>{formatSandboxResult(check.result)}</pre>}
    </details>
  );
}

interface TutorTurnCardProps {
  turn: Turn;
  theme: Settings['theme'];
  activeFile?: string;
  archived: boolean;
  blocked: boolean;
  onEdit: (turn: Turn) => void;
  onRetry?: (turn: Turn) => void;
  onOpenConfig?: () => void;
  onAddInput: (value: string) => void;
  onPreview: (edit: ProposedEdit) => void;
}

export default function TutorTurnCard({
  turn,
  theme,
  activeFile,
  archived,
  blocked,
  onEdit,
  onRetry,
  onOpenConfig,
  onAddInput,
  onPreview,
}: TutorTurnCardProps) {
  const parts = splitReplyParts(turn.reply, turn.checks);
  const runningSandbox = Boolean(turn.checks?.some(check => !check.result));
  const waitingForText =
    turn.state === 'streaming' && (Boolean(turn.statusText) || (!runningSandbox && Boolean(turn.reply || !turn.thinking)));

  const editExplanation = turn.edit?.suggestion.explanation?.trim() || '模型提出一处局部修改。';
  const isDuplicateExplanation =
    Boolean(turn.edit) &&
    Boolean(turn.reply.trim()) &&
    normalizeForDedup(turn.reply).includes(normalizeForDedup(editExplanation));

  return (
    <div className="tutor-turn">
      <div className="tutor-question-row">
        {!archived && turn.state === 'done' && turn.mode !== 'hint' && (
          <button
            type="button"
            className="icon-button tutor-question-edit"
            aria-label="编辑提问"
            title="编辑提问"
            disabled={blocked}
            onClick={() => onEdit(turn)}
          >
            <Pencil size={13} />
          </button>
        )}
        <div className="tutor-question">{turn.label}</div>
      </div>

      {turn.code && <CodeAttachment code={turn.code} theme={theme} />}
      {turn.observation && <small className="tutor-observation muted">本轮观察 · {turn.observation}</small>}
      {turn.mode === 'concept' && <small className="tutor-stage">概念讲解</small>}
      {turn.stage && (
        <div className="tutor-stage-row">
          <small className="tutor-stage" title={STAGE_TIP[turn.stage]}>
            {STAGE_LABEL[turn.stage]}
          </small>
          {turn.posture === 'DIAGNOSE' && (
            <small className="tutor-posture" title="根据当前代码起步状态，先确认你最需要哪一步帮助">
              先确认卡点
            </small>
          )}
          {turn.posture === 'SYNTAX_TEACH' && (
            <small
              className="tutor-posture"
              title={
                turn.deadlockEscape
                  ? '根据你的反馈，改用通用示例直接讲解上一步'
                  : '讲解通用 C 语法写法，不直接代写本题代码'
              }
            >
              基础语法示范
            </small>
          )}
        </div>
      )}

      {turn.thinking && <ThinkingSummary text={turn.thinking} active={turn.state === 'streaming' && !turn.reply} />}

      {parts.map(part =>
        part.type === 'check' ? (
          <SandboxCheckCard key={part.key} check={part.check} state={turn.state} />
        ) : (
          <Suspense key={part.key} fallback={<div className="tutor-reply">{part.text}</div>}>
            <TutorReply text={part.text} theme={theme} />
          </Suspense>
        ),
      )}

      {waitingForText && (
        <small role="status" className="tutor-progress-status">
          <LoaderCircle size={12} className="spin" aria-hidden="true" />
          {turn.statusText || (turn.stage ? '正在生成并检查提示…' : turn.reply ? '正在接收…' : '等待模型回复…')}
        </small>
      )}
      {turn.state === 'cancelled' && <small>已停止生成</small>}
      {turn.error && (
        <div className="tutor-error" role="alert">
          <div>{turn.error}</div>
          {!archived && (onRetry || onOpenConfig) && (
            <div className="tutor-error-actions">
              {onRetry && (
                <button type="button" className="secondary" disabled={blocked} onClick={() => onRetry(turn)}>
                  <RotateCcw size={12} />
                  重试
                </button>
              )}
              {onOpenConfig && (
                <button type="button" className="secondary" disabled={blocked} onClick={onOpenConfig}>
                  <Settings2 size={12} />
                  修改配置
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {turn.suggestedInput && (
        <button
          className="secondary tutor-suggested-input"
          type="button"
          disabled={archived}
          title={archived ? '只读历史不能写入当前用例' : turn.suggestedInput}
          onClick={() => onAddInput(turn.suggestedInput!)}
        >
          加入样例测试 · {turn.suggestedInput.slice(0, 22).replaceAll('\n', ' ↵ ')}
          {turn.suggestedInput.length > 22 ? '…' : ''}
        </button>
      )}

      {turn.edit && (
        <div className="tutor-edit-card">
          {isDuplicateExplanation ? (
            <p className="muted">已生成局部修改预览，点击核对具体差异后决定是否应用。</p>
          ) : (
            <div className="tutor-edit-explanation">
              <Suspense fallback={<p>{editExplanation}</p>}>
                <TutorReply text={editExplanation} theme={theme} />
              </Suspense>
            </div>
          )}
          <button
            type="button"
            className="secondary"
            disabled={turn.edit.file !== activeFile}
            onClick={() => onPreview(turn.edit!)}
          >
            <Diff size={14} />
            预览修改
          </button>
        </div>
      )}

      {turn.usage && <TokenStats usage={turn.usage} />}
    </div>
  );
}
