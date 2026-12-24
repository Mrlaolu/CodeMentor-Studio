import type { RefObject } from 'react';
import { ArrowLeftRight, CodeXml, CornerDownLeft, Plus, Square, Trophy, X } from 'lucide-react';
import type { OjProblem, OjProblemRef } from '../../../shared/oj';
import type { DesktopAPI, TutorCodeAttachment, TutorConfig } from '../../../shared/types';
import TutorProblemPicker from '../../TutorProblemPicker';
import { verify, type TutorPrompt } from '../../tutorPrompts';
import { codeLabel, type EditState, type OjTutorDraft, type ProblemLookup, type Turn } from './tutorTypes';

interface SlashCommand {
  name: string;
  label: string;
  disabled: boolean;
  tip: string;
}

interface TutorComposerProps {
  api: DesktopAPI;
  open: boolean;
  config?: TutorConfig;
  file?: string;
  ojAccountRevision: number;
  blocked: boolean;
  running: boolean;
  clearing: boolean;
  editing?: EditState;
  question: string;
  error: string;
  selection?: TutorCodeAttachment;
  omitCode: boolean;
  availableSample?: string;
  selectedSample?: string;
  sampleMismatch: boolean;
  ojDraft?: OjTutorDraft;
  includeOj: boolean;
  ojContextActive: boolean;
  checkedId?: number;
  conceptDraft: boolean;
  showPrompts: boolean;
  prompts: TutorPrompt[];
  canContinue: boolean;
  showStarters: boolean;
  lastTurn?: Turn;
  verifyLabel: string;
  commands: SlashCommand[];
  incompleteCommand: boolean;
  lookup?: ProblemLookup;
  offerLookup: boolean;
  lookupRef?: OjProblemRef;
  hasWaitingSend: boolean;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  onQuestionChange: (value: string) => void;
  onSend: (prompt?: TutorPrompt, confirmed?: OjTutorDraft | null) => void;
  onCancelStream: () => void;
  onCancelEdit: () => void;
  onPrepareSampleDraft: () => void;
  onToggleStarters: () => void;
  onToggleIncludeOj: (checked: boolean) => void;
  onRemoveCode: () => void;
  onReattachCode: () => void;
  onToggleSample: (checked: boolean) => void;
  onOpenLookup: () => void;
  onLookupQuery: (id: number) => void;
  onLookupConfirm: (problem: OjProblem) => void;
  onLookupSkip: () => void;
}

export default function TutorComposer({
  api,
  open,
  config,
  file,
  ojAccountRevision,
  blocked,
  running,
  clearing,
  editing,
  question,
  error,
  selection,
  omitCode,
  availableSample,
  selectedSample,
  sampleMismatch,
  ojDraft,
  includeOj,
  ojContextActive,
  checkedId,
  conceptDraft,
  showPrompts,
  prompts,
  canContinue,
  showStarters,
  lastTurn,
  verifyLabel,
  commands,
  incompleteCommand,
  lookup,
  offerLookup,
  lookupRef,
  hasWaitingSend,
  composerRef,
  onQuestionChange,
  onSend,
  onCancelStream,
  onCancelEdit,
  onPrepareSampleDraft,
  onToggleStarters,
  onToggleIncludeOj,
  onRemoveCode,
  onReattachCode,
  onToggleSample,
  onOpenLookup,
  onLookupQuery,
  onLookupConfirm,
  onLookupSkip,
}: TutorComposerProps) {
  const showVerifyPrompt =
    canContinue &&
    !showStarters &&
    lastTurn?.stage === 'L1_HINT' &&
    lastTurn.posture !== 'DIAGNOSE' &&
    lastTurn.choices?.length === 2;

  return (
    <div className="tutor-compose">
      {open && !blocked && !editing && !conceptDraft && Boolean(config?.model) && (lookup || offerLookup) && (
        <TutorProblemPicker
          key={JSON.stringify([file, ojAccountRevision, lookupRef])}
          api={api}
          initial={lookupRef}
          message={lookup?.message}
          pendingSend={hasWaitingSend}
          onQuery={onLookupQuery}
          onConfirm={onLookupConfirm}
          onSkip={onLookupSkip}
        />
      )}

      {showPrompts && (
        <div className="tutor-prompts" role="group" aria-label="快捷提问与回答">
          {prompts.map(item => (
            <button
              key={item.question}
              type="button"
              className="tutor-prompt"
              title={
                item.previewSample
                  ? '预填问题并附上当前代码和样例，确认后发送'
                  : `点击发送：${item.display ?? item.question}`
              }
              onClick={() => (item.previewSample ? onPrepareSampleDraft() : onSend(item))}
            >
              {item === verify ? verifyLabel : item.label}
            </button>
          ))}
          {showVerifyPrompt && (
            <button
              type="button"
              className="tutor-prompt"
              title={`L2 · 点击发送：${verify.display ?? verify.question}`}
              onClick={() => onSend(verify)}
            >
              {verifyLabel}
            </button>
          )}
          {canContinue && (
            <button
              type="button"
              className="icon-button"
              title={showStarters ? '继续上一问' : '换个切入点'}
              aria-label={showStarters ? '继续上一问' : '换个切入点'}
              onClick={onToggleStarters}
            >
              <ArrowLeftRight size={13} />
            </button>
          )}
        </div>
      )}

      {editing && (
        <div className="tutor-editing">
          <span>使用当前附件，重发后另存为新对话</span>
          <button type="button" onClick={onCancelEdit}>
            取消编辑
          </button>
        </div>
      )}

      {error && (
        <div className="tutor-error" role="alert">
          {error}
        </div>
      )}

      <form
        className="tutor-form"
        onSubmit={event => {
          event.preventDefault();
          onSend();
        }}
      >
        {conceptDraft ? (
          <small className="muted tutor-concept-hint">概念讲解 · 不附题面、代码和运行记录</small>
        ) : (
          <>
            {ojDraft && (
              <label
                className="tutor-oj-context"
                title={`${ojDraft.title} · 发送时附上题面、公开样例${ojDraft.context.submissionId ? '和选中的判题结果' : ''}`}
              >
                <input
                  type="checkbox"
                  aria-label="附上 OJ 上下文"
                  checked={includeOj}
                  onChange={event => onToggleIncludeOj(event.target.checked)}
                  disabled={blocked || Boolean(editing)}
                />
                <Trophy size={13} aria-hidden="true" />
                <span>
                  {checkedId && !ojDraft.title.startsWith(String(checkedId)) ? `#${checkedId} · ` : ''}
                  {ojDraft.title}
                  {ojDraft.context.submissionId ? ` · 判题 #${ojDraft.context.submissionId}` : ''}
                </span>
              </label>
            )}
            {(selection || (file && !omitCode)) && (
              <div className="tutor-source-chip">
                <CodeXml size={13} />
                <span title={selection ? codeLabel(selection) : file}>
                  {selection ? codeLabel(selection) : `当前代码 · ${file}`}
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="移除本次代码附件"
                  title="移除本次代码附件"
                  disabled={blocked}
                  onClick={onRemoveCode}
                >
                  <X size={13} />
                </button>
              </div>
            )}
            {!selection && file && omitCode && (
              <button className="tutor-reattach" type="button" disabled={blocked} onClick={onReattachCode}>
                <Plus size={13} />
                附上当前代码
              </button>
            )}
            {availableSample && (
              <label
                className="tutor-check"
                title="勾选后随本次提问发送输入、预期（如有）、实际输出、标准错误及判定，保留在对话历史中。"
              >
                <input
                  type="checkbox"
                  disabled={blocked}
                  checked={Boolean(selectedSample)}
                  onChange={event => onToggleSample(event.target.checked)}
                />
                附上本地样例{sampleMismatch ? ' · 输出不符' : ''}
              </label>
            )}
          </>
        )}

        {commands.length > 0 && (
          <div className="tutor-prompts" role="group" aria-label="提问指令">
            {commands.map(item => (
              <button
                key={item.name}
                type="button"
                className="tutor-prompt"
                disabled={item.disabled}
                title={item.tip}
                onClick={() => {
                  onQuestionChange(`${item.name} `);
                  composerRef.current?.focus();
                }}
              >
                {item.name} · {item.label}
              </button>
            ))}
          </div>
        )}

        <textarea
          ref={composerRef}
          aria-label="向教学 AI 提问"
          disabled={!config?.model}
          value={question}
          onChange={event => onQuestionChange(event.target.value)}
          maxLength={3000}
          placeholder={!config?.model ? '请先配置模型' : editing ? '编辑提问…' : '输入你的想法，或键入 / 查看指令'}
          title="输入 /报错 解释当前诊断，输入 /修改 加上目标生成修改建议"
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
              event.preventDefault();
              onSend();
            }
          }}
        />

        <div className="tutor-actions">
          {config?.model && !running && <small className="muted">Ctrl+Enter 发送</small>}
          {config?.model && !conceptDraft && !blocked && !editing && !lookup && !offerLookup && (
            <button type="button" className="tutor-reattach" onClick={onOpenLookup}>
              {ojContextActive ? '换题' : '关联 OJ 题目'}
            </button>
          )}
          <span className="spacer" />
          {running ? (
            <button type="button" className="secondary" onClick={onCancelStream}>
              <Square size={13} />
              停止生成
            </button>
          ) : (
            <button
              className="primary"
              type="submit"
              disabled={!config?.model || clearing || incompleteCommand || (!question.trim() && !selection)}
              title="Ctrl+Enter"
            >
              {editing ? '编辑并重发' : '发送'}
              <CornerDownLeft size={13} />
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
