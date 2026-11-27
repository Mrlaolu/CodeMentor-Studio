import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Bot, CodeXml, CornerDownLeft, Diff, Settings2, Square, Trophy, X } from 'lucide-react';
import type { DesktopAPI, TutorConfig, TutorMode, TutorProtocol, TutorRequest, TutorSuggestion } from '../shared/types';
import { ojProblemKey, type OjTutorRef } from '../shared/oj';
import { maxTutorSource } from '../shared/tutor';

const TutorReply = lazy(() => import('./TutorReply'));

type PanelMode = Exclude<TutorMode, 'hint'>;
const modeLabel: Record<Exclude<PanelMode, 'chat' | 'diagnostics'>, string> = {
  selection: '讲解选区', revision: '生成修改建议',
};
export interface ProposedEdit { file: string; base: string; suggestion: TutorSuggestion }
export interface OjTutorDraft { context: OjTutorRef; title: string; question: string }
interface Turn {
  id: string;
  question: string;
  reply: string;
  state: 'streaming' | 'done' | 'error' | 'cancelled';
  error?: string;
  edit?: ProposedEdit;
  ojScope?: string;
}
interface Props {
  api: DesktopAPI;
  open: boolean;
  file?: string;
  exampleId?: string;
  ojDraft?: OjTutorDraft;
  canExplain: boolean;
  diagnosticLabel: string;
  hasCurrentRun: boolean;
  getSource: () => string | undefined;
  getSelection: () => TutorRequest['selection'];
  onClose: () => void;
  onPreview: (edit: ProposedEdit) => void;
}

export default function TutorPanel({ api, open, file, exampleId, ojDraft, canExplain, diagnosticLabel, hasCurrentRun, getSource, getSelection, onClose, onPreview }: Props) {
  const [config, setConfig] = useState<TutorConfig>();
  const [configOpen, setConfigOpen] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [protocol, setProtocol] = useState<TutorProtocol>('openai-completions');
  const [model, setModel] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [question, setQuestion] = useState('');
  const [includeSource, setIncludeSource] = useState(false);
  const [includeOj, setIncludeOj] = useState(false);
  const [error, setError] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [running, setRunning] = useState(false);
  const pending = useRef<{ id: string; file?: string; source?: string; ojScope?: string } | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const lastDraft = useRef<OjTutorDraft | undefined>(undefined);
  const ojContext = includeOj ? ojDraft?.context : undefined;
  const ojScope = ojContext ? ojProblemKey(ojContext.problem) : undefined;
  const visibleTurns = turns.filter(turn => turn.ojScope === ojScope);

  useEffect(() => {
    if (lastDraft.current === ojDraft) return;
    lastDraft.current = ojDraft;
    setIncludeOj(Boolean(ojDraft));
    setQuestion(ojDraft?.question ?? '');
    setError('');
    if (ojDraft) composer.current?.focus();
    else {
      setTurns(previous => previous.filter(turn => !turn.ojScope));
      const active = pending.current;
      if (active?.ojScope) {
        pending.current = null;
        setRunning(false);
        void api.tutorCancel(active.id);
      }
    }
  }, [ojDraft, api]);

  useEffect(() => {
    let live = true;
    if (open && !config) void api.tutorConfig().then(result => {
      if (!live) return;
      if (result.ok) setConfig(result.value);
      else setError(result.error);
    });
    return () => { live = false; };
  }, [api, open, config]);

  useEffect(() => {
    const unsubscribe = api.onTutor(event => {
      const request = pending.current;
      if (request?.id !== event.id) return;
      if (event.kind !== 'delta') {
        pending.current = null;
        setRunning(false);
      }
      setTurns(previous => previous.map(turn => {
        if (turn.id !== event.id) return turn;
        if (event.kind === 'delta') return { ...turn, reply: turn.reply + event.text };
        if (event.kind === 'error') return { ...turn, state: 'error', error: event.message };
        if (event.kind === 'cancelled') return { ...turn, state: 'cancelled' };
        const edit = event.suggestion && request.file && request.source !== undefined
          ? { file: request.file, base: request.source, suggestion: event.suggestion }
          : undefined;
        return { ...turn, state: 'done', edit };
      }));
    });
    return () => {
      unsubscribe();
      if (pending.current) void api.tutorCancel(pending.current.id);
      pending.current = null;
    };
  }, [api]);

  useEffect(() => {
    if (open && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [open, turns, ojScope]);

  const openConfig = () => {
    setEndpoint(config?.endpoint ?? 'https://api.openai.com/v1');
    setProtocol(config?.protocol ?? 'openai-completions');
    setModel(config?.model ?? '');
    setKeyInput('');
    setClearKey(false);
    setError('');
    setConfigOpen(true);
  };

  async function saveConfig() {
    setSavingConfig(true);
    setError('');
    try {
      const result = await api.tutorConfig({ endpoint, model, protocol, key: keyInput || undefined, clearKey });
      if (!result.ok) throw new Error(result.error);
      setConfig(result.value);
      setKeyInput('');
      setTurns([]);
      setConfigOpen(false);
    } catch (cause) { setError((cause as Error).message); }
    finally { setSavingConfig(false); }
  }

  async function send(mode: PanelMode) {
    if (pending.current) return;
    if (!config?.model) { openConfig(); return; }
    setError('');
    const selection = mode === 'selection' ? getSelection() : undefined;
    if (mode === 'selection' && !selection?.text.trim()) {
      setError('请在编辑器里选择一段 C/C++ 代码。');
      return;
    }
    const draft = question.trim();
    if ((mode === 'chat' || mode === 'revision') && !draft) {
      setError(mode === 'chat' ? '请输入问题。' : '请先写下希望怎样修改代码。');
      return;
    }
    const source = mode === 'revision' || (mode !== 'selection' && includeSource) ? getSource() : undefined;
    if (source !== undefined && source.length > maxTutorSource) {
      setError('当前文件超过 AI 上下文上限，可改用选区讲解。');
      return;
    }
    const id = crypto.randomUUID();
    const request: TutorRequest = {
      id, mode, question: draft,
      file: source !== undefined || selection ? file : undefined,
      source, selection, exampleId: ojContext ? undefined : exampleId,
      includeEvidence: hasCurrentRun && (!ojContext || mode === 'diagnostics'),
      oj: ojContext && (mode === 'diagnostics' ? { problem: ojContext.problem } : ojContext),
      history: visibleTurns.filter(turn => turn.state === 'done' && turn.reply).slice(-4).flatMap(turn => [
        { role: 'user', text: turn.question.slice(0, 3000) },
        { role: 'assistant', text: turn.reply.slice(0, 3000) },
      ]),
    };
    pending.current = { id, file: request.file, source, ojScope };
    setRunning(true);
    const label = mode === 'chat' ? draft : [mode === 'diagnostics' ? diagnosticLabel : modeLabel[mode], draft].filter(Boolean).join(' · ');
    setTurns(previous => [...previous.slice(-39), { id, question: label, reply: '', state: 'streaming', ojScope }]);
    setQuestion('');
    const markFailed = (message: string) => {
      if (pending.current?.id !== id) return;
      pending.current = null;
      setRunning(false);
      setTurns(previous => previous.map(turn => turn.id === id ? { ...turn, state: 'error', error: message } : turn));
    };
    try {
      const result = await api.tutorAsk(request);
      if (!result.ok) markFailed(result.error);
    } catch {
      markFailed('无法连接教学 AI，请重试。');
    }
  }

  return <aside className="tutor-panel" hidden={!open} aria-label="教学 AI 侧栏">
    <div className="panel-heading tutor-heading">
      <span><Bot size={16} />教学 AI</span>
      <span className="spacer" />
      <button className="icon-button" aria-label="配置 AI 模型" title="配置 AI 模型" disabled={running} onClick={openConfig}><Settings2 size={15} /></button>
      <button className="icon-button" aria-label="关闭 AI 侧栏" onClick={onClose}><X size={16} /></button>
    </div>
    {configOpen ? <form className="tutor-config" onSubmit={event => { event.preventDefault(); void saveConfig(); }}>
      <label>API 类型<select value={protocol} onChange={event => setProtocol(event.target.value as TutorProtocol)}>
        <option value="openai-completions">Chat Completions</option>
        <option value="openai-responses">Responses API</option>
      </select></label>
      <label>API 基础地址<input value={endpoint} onChange={event => setEndpoint(event.target.value)} maxLength={500} title="问题与选中的上下文会发送到此地址。" required /></label>
      <label>模型名称<input value={model} onChange={event => setModel(event.target.value)} placeholder="服务商提供的模型 ID" maxLength={160} required /></label>
      <label>API Key<input autoComplete="off" type="password" value={keyInput} onChange={event => setKeyInput(event.target.value)} maxLength={2000} placeholder={config?.hasKey && endpoint === config.endpoint ? '留空保留现有密钥' : '本机服务可留空'} /></label>
      {config?.hasKey && <label className="tutor-check"><input type="checkbox" checked={clearKey} onChange={event => setClearKey(event.target.checked)} />移除已保存的密钥</label>}
      {error && <div className="tutor-error" role="alert">{error}</div>}
      <div className="tutor-actions"><button type="button" disabled={savingConfig} onClick={() => { setKeyInput(''); setError(''); setConfigOpen(false); }}>取消</button><button type="submit" className="primary" disabled={savingConfig}>保存模型配置</button></div>
    </form> : <>
      <div className="tutor-session"><span title={config?.model ? `问题和所选上下文发往 ${config.endpoint}` : undefined}>{config?.model || '未配置模型'}</span>{visibleTurns.length > 0 && <button disabled={running} onClick={() => { setTurns(previous => previous.filter(turn => turn.ojScope !== ojScope)); setError(''); }}>清空对话</button>}</div>
      <div className="tutor-transcript" ref={transcript} aria-label="AI 对话">
        {!visibleTurns.length && !config?.model && <div className="tutor-empty">
          <button className="secondary" onClick={openConfig}>配置模型</button>
        </div>}
        {visibleTurns.map(turn => <div className="tutor-turn" key={turn.id}>
          <div className="tutor-question">{turn.question}</div>
          {turn.reply && <Suspense fallback={<div className="tutor-reply">{turn.reply}</div>}>
            <TutorReply text={turn.reply} />
          </Suspense>}
          {turn.state === 'streaming' && <small role="status">{turn.reply ? '正在接收…' : '等待模型回复…'}</small>}
          {turn.state === 'cancelled' && <small>已停止生成</small>}
          {turn.error && <div className="tutor-error" role="alert">{turn.error}</div>}
          {turn.edit && <div className="tutor-edit-card"><p>{turn.edit.suggestion.explanation || '模型提出一处局部修改。'}</p><button className="secondary" disabled={turn.edit.file !== file} onClick={() => onPreview(turn.edit!)}><Diff size={14} />预览修改</button></div>}
        </div>)}
      </div>
      <div className="tutor-compose">
        <div className="tutor-shortcuts">
          <button disabled={!file || running} onClick={() => void send('selection')}><CodeXml size={14} />讲解选区</button>
          <button disabled={!canExplain || running} onClick={() => void send('diagnostics')}>{diagnosticLabel}</button>
          <button disabled={!file || running} onClick={() => void send('revision')}><Diff size={14} />生成修改建议</button>
        </div>
        {error && <div className="tutor-error" role="alert">{error}</div>}
        <form className="tutor-form" onSubmit={event => { event.preventDefault(); void send('chat'); }}>
          {ojDraft && <label className="tutor-oj-context" title={`${ojDraft.title} · 发送时附上题面、公开样例${ojDraft.context.submissionId ? '和选中的判题结果' : ''}`}>
            <input type="checkbox" aria-label="附上 OJ 上下文" checked={includeOj} onChange={event => setIncludeOj(event.target.checked)} disabled={running} />
            <Trophy size={13} aria-hidden="true" />
            <span>{ojDraft.title}{ojDraft.context.submissionId ? ` · 判题 #${ojDraft.context.submissionId}` : ''}</span>
          </label>}
          <textarea ref={composer} aria-label="向教学 AI 提问" value={question} onChange={event => setQuestion(event.target.value)} maxLength={3000}
            placeholder="输入问题或想修改的地方…" onKeyDown={event => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send('chat');
              }
            }} />
          <div className="tutor-actions">
            <label className="tutor-check" title={file}><input type="checkbox" checked={includeSource && Boolean(file)} onChange={event => setIncludeSource(event.target.checked)} disabled={!file || running} />附上当前代码</label>
            {running ? <button type="button" className="secondary" onClick={() => { if (pending.current) void api.tutorCancel(pending.current.id); }}><Square size={13} />停止生成</button> : <button className="primary" type="submit" disabled={!question.trim()} title="Ctrl+Enter">发送<CornerDownLeft size={13} /></button>}
          </div>
        </form>
      </div>
    </>}
  </aside>;
}
