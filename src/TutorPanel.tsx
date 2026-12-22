import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowLeftRight, Bot, CodeXml, CornerDownLeft, Diff, Gauge, History, Pencil, Plus, Settings2, Square, Trash2, Trophy, X } from 'lucide-react';
import type { DesktopAPI, SandboxCheck, Settings, TutorArchiveItem, TutorCodeAttachment, TutorConfig, TutorConversation, TutorMode, TutorProtocol, TutorRequest, TutorSuggestion, TutorTurn, TutorUsage } from '../shared/types';
import { ojLabel, ojProblemKey, type OjProblemRef, type OjTutorRef } from '../shared/oj';
import { maxTutorSource, tutorCode } from '../shared/tutor';
import TutorHistory from './TutorHistory';
import { compareOutput, followups, starters, verify, type TutorPrompt } from './tutorPrompts';

const TutorReply = lazy(() => import('./TutorReply'));
const TutorCode = lazy(() => import('./TutorCode'));
const stageTip = {
  L1_HINT: '先预测一个变量或条件。想对照运行结果时，选择「验证猜想」。',
  L2_EVIDENCE: '对照样例、诊断或实测结果，找到第一处分歧。需要局部修改时输入 /修改 和目标。',
  L3_PATCH: '只建议一处改动。预览并确认后再应用，记得用原样例复测。',
  CONSOLIDATE: '这次检查已经通过。试试另一个边界输入，确认自己理解了原因。',
};

const codeLabel = (code: TutorCodeAttachment) => code.line === undefined
  ? `当前代码 · ${code.file}` : `选中代码 · ${code.file}:${code.line}`;

function CodeAttachment({ code, theme }: { code: TutorCodeAttachment; theme: Settings['theme'] }) {
  const [expanded, setExpanded] = useState(false);
  return <details className="tutor-attachment" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary title={codeLabel(code)}>{codeLabel(code)}</summary>
    {expanded && <pre><Suspense fallback={<code>{code.text}</code>}><TutorCode text={code.text} language="cpp" theme={theme} /></Suspense></pre>}
  </details>;
}

const tokenCount = new Intl.NumberFormat('zh-CN');

function TokenStats({ usage }: { usage: TutorUsage }) {
  const { input, output, reasoning, tokensPerSecond } = usage;
  return <div className="tutor-usage" role="group" aria-label="本轮 Token 统计">
    <span title="平均速率按输出 Token 数除以本轮请求耗时计算，包含等待时间">
      <Gauge size={13} aria-hidden="true" />{tokensPerSecond?.toFixed(1) ?? '—'} tok/s
    </span>
    <span title="输入 Token 包含命中缓存的部分">输入 <b>{tokenCount.format(input)}</b></span>
    <span title="思考 Token 已计入输出">思考 <b>{reasoning === undefined ? '—' : tokenCount.format(reasoning)}</b></span>
    <span title="输出 Token 总数，包含思考">输出 <b>{tokenCount.format(output)}</b></span>
  </div>;
}

function ThinkingSummary({ text, active }: { text: string; active: boolean }) {
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active && content.current) content.current.scrollTop = content.current.scrollHeight;
  }, [active, text]);

  return <details className="tutor-thinking" open={active}>
    <summary>{active ? '正在思考…' : '思考摘要'}</summary>
    <div ref={content}>{text}</div>
  </details>;
}

type TutorReplyPart = { type: 'text'; key: string; text: string } | { type: 'check'; key: string; check: SandboxCheck };
function tutorReplyParts(reply: string, checks: SandboxCheck[] = []): TutorReplyPart[] {
  const parts: TutorReplyPart[] = [];
  let cursor = 0;
  checks.map((check, index) => ({ check, index,
    offset: Math.max(0, Math.min(reply.length, check.replyOffset ?? reply.length)),
  })).sort((a, b) => a.offset - b.offset || a.index - b.index).forEach(({ check, index, offset }) => {
    if (offset > cursor) parts.push({ type: 'text', key: `text-${cursor}`, text: reply.slice(cursor, offset) });
    parts.push({ type: 'check', key: `check-${index}`, check });
    cursor = Math.max(cursor, offset);
  });
  if (cursor < reply.length) parts.push({ type: 'text', key: `text-${cursor}`, text: reply.slice(cursor) });
  return parts;
}

function SandboxCheckCard({ check, state }: { check: SandboxCheck; state: Turn['state'] }) {
  return <details className="tutor-attachment tutor-check">
    <summary>C11 沙盒 · {{ compile: 'GCC 编译', run: '编译运行', debug: 'GDB 调试' }[check.mode]}
      {check.line ? ' · 第 ' + check.line + ' 行' : ''} · {check.result ? '查看记录' : state === 'streaming' ? '执行中…' : '已停止'}</summary>
    {check.hiddenTest ? <pre>使用模型构造的测试程序，已隐藏源码</pre>
      : check.code ? <pre>{'测试代码\n' + check.code}</pre> : <pre>使用本轮代码附件</pre>}
    {check.stdin && <pre>{(check.inputOrigin === 'trial' ? '探索输入，未核实题意' : check.inputOrigin === 'sample'
      ? '公开样例输入' : check.inputOrigin === 'local' ? '本地样例输入' : check.inputOrigin === 'question' ? '提问中的输入' : '输入') + '\n' + check.stdin}</pre>}
    {check.result && <pre>{check.result}</pre>}
  </details>;
}

type PanelMode = Exclude<TutorMode, 'hint'>;
const modeLabel: Record<Exclude<PanelMode, 'chat' | 'diagnostics'>, string> = {
  concept: '概念讲解', selection: '讲解选区', revision: '生成修改建议',
};
export interface ProposedEdit { queryId: string; retryCaseId?:string; file: string; base: string; suggestion: TutorSuggestion }
export interface OjTutorDraft { context: OjTutorRef; title: string; accepted?: boolean; hasSample: boolean }
interface Turn extends TutorTurn {
  runEvidenceId?: string;
  state: 'streaming' | 'done' | 'error' | 'cancelled';
  error?: string;
  edit?: ProposedEdit;
}
interface ConversationView { id?: string; turns: Turn[] }
const emptyView: ConversationView = { turns: [] };
interface ArchivedView extends ConversationView { context: string; cwd: string; scopeKey: string; problemKey?: string }
function archiveProblem(key?: string): OjProblemRef | undefined {
  const problem = /^p(\d+)$/.exec(key ?? '');
  if (problem) return { id: Number(problem[1]) };
  const contest = /^c(\d+)-(\d+)$/.exec(key ?? '');
  return contest ? { contestId: Number(contest[1]), index: Number(contest[2]) } : undefined;
}
function archiveProblemLabel(key?: string) {
  const problem = archiveProblem(key);
  if (!problem) return '普通对话';
  return 'id' in problem ? `OJ 题库 #${problem.id}` : `竞赛 #${problem.contestId} · ${ojLabel(problem)} 题`;
}
interface Edit { id: string; mode: PanelMode; draft: string; draftCode?: TutorCodeAttachment }
interface Pending {
  id: string; file?: string; source?: string; scope: string;
  draft?: OjTutorDraft;
  restore?: { view: ConversationView; edit: Edit; question: string; selection?: TutorCodeAttachment };
}
interface Props {
  api: DesktopAPI;
  open: boolean;
  theme: Settings['theme'];
  file?: string;
  attachment?: TutorCodeAttachment;
  exampleId?: string;
  ojDraft?: OjTutorDraft;
  ojAccountRevision: number;
  canExplain: boolean;
  runEvidenceId?: string;
  sampleDraft?: { id: string };
  sampleMismatch: boolean;
  adaptive: boolean;
  onLearning: () => void;
  diagnosticLabel: string;
  hasCurrentRun: boolean;
  getSource: () => string | undefined;
  onClose: () => void;
  onAddInput: (value:string)=>void;
  onPreview: (edit: ProposedEdit) => void;
}

export default function TutorPanel({ api, open, theme, file, attachment, exampleId, ojDraft, ojAccountRevision, canExplain, diagnosticLabel, hasCurrentRun, getSource, onClose, onPreview, onAddInput, sampleDraft, runEvidenceId, sampleMismatch, adaptive, onLearning }: Props) {
  const [config, setConfig] = useState<TutorConfig>();
  const [configOpen, setConfigOpen] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [protocol, setProtocol] = useState<TutorProtocol>('openai-completions');
  const [model, setModel] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [question, setQuestion] = useState('');
  const [showStarters, setShowStarters] = useState(false);
  const [selection, setSelection] = useState<TutorCodeAttachment>();
  const [omitCode, setOmitCode] = useState(false);
  const [checkedSample, setCheckedSample] = useState<string>();
  const availableSample = !selection && file && !omitCode ? runEvidenceId : undefined;
  const selectedSample = availableSample && checkedSample === availableSample ? availableSample : undefined;
  const [includeOj, setIncludeOj] = useState(false);
  const [error, setError] = useState('');
  const [conversations, setConversations] = useState<Record<string, ConversationView>>({});
  const [historyOpen, setHistoryOpen] = useState(false);
  const [archived, setArchived] = useState<ArchivedView>();
  const [clearing, setClearing] = useState(false);
  const [editing, setEditing] = useState<Edit>();
  const [running, setRunning] = useState(false);
  const pending = useRef<Pending | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const lastDraft = useRef<OjTutorDraft | undefined>(undefined);
  const handledSample = useRef<Props['sampleDraft']>(undefined);
  const ojContext = includeOj ? ojDraft?.context : undefined;
  const scope = ojContext ? ojProblemKey(ojContext.problem) : 'general';
  const view = archived ?? conversations[scope] ?? emptyView;
  const blocked = running || clearing;
  const last = view.turns.at(-1);
  const replaySample = availableSample && last?.runEvidenceId === availableSample ? availableSample : undefined;
  const verifyLabel = replaySample ? '用原样例验证' : verify.label;
  const canContinue = !selection && last?.state === 'done' && last.mode !== 'concept' && last.submissionId === ojContext?.submissionId &&
    (!last.code || last.code.file === file);
  const showPrompts = !!config?.model && !editing && !blocked && !question.trim();
  const prompts = canContinue && !showStarters ? followups(last) : starters({
    selection: !!selection, oj: !!ojContext, hasSample: ojDraft?.hasSample,
    accepted: ojContext ? ojDraft?.accepted : undefined, diagnostics: canExplain && !sampleMismatch,
    sampleMismatch: sampleMismatch && !!runEvidenceId, file: !!file && !omitCode,
  });
  const commandPrefix = !editing && !selection && /^\/\S*$/.test(question) ? question : '';
  const conceptDraft = editing ? editing.mode === 'concept' : /^\/概念(?:\s|$)/.test(question.trim());
  const commands = [
    { name: '/概念', label: '讲解 C / 数据结构概念', disabled: false, tip: '独立提问，不附题面和代码' },
    { name: '/报错', label: diagnosticLabel, disabled: !canExplain, tip: canExplain ? diagnosticLabel : '请先编译或运行样例' },
    { name: '/修改', label: '预览局部改动', disabled: !file || omitCode, tip: '附上当前代码并填写修改目标' },
  ].filter(item => commandPrefix && item.name.startsWith(commandPrefix));
  const incompleteCommand = commands.length > 0 && !commands.some(item => item.name === commandPrefix);

  useEffect(() => {
    if (!attachment) return;
    setSelection(attachment);
    setOmitCode(false);
    setError('');
    setHistoryOpen(false);
    setArchived(undefined);
    if (!configOpen) requestAnimationFrame(() => composer.current?.focus());
  }, [attachment]);

  useEffect(() => { setOmitCode(false); }, [file]);
  useEffect(() => { setCheckedSample(undefined); }, [runEvidenceId, scope, view.id, ojAccountRevision, editing, selection]);
  function prepareSampleDraft() {
    if (!runEvidenceId || !file || blocked || editing || selection || archived || savingConfig) {
      setError('请先结束当前操作、退出只读对话或移除选区，再讨论当前样例。');
      return;
    }
    setHistoryOpen(false);
    setError('');
    setOmitCode(false);
    setCheckedSample(runEvidenceId);
    if (!question.trim()) setQuestion(sampleMismatch
      ? '/报错 ' + compareOutput.question
      : '请根据这组本地样例，带我核对一个关键变量的变化。');
    if (!config?.model) {
      if (!configOpen) openConfig();
      return;
    }
    if (configOpen && (endpoint !== config.endpoint || protocol !== config.protocol ||
        model !== config.model || keyInput || clearKey)) return;
    setConfigOpen(false);
    requestAnimationFrame(() => composer.current?.focus());
  }

  // Wait for the initial settings read. Returning from settings must not replay a consumed click.
  useEffect(() => {
    if (!config || !sampleDraft || handledSample.current === sampleDraft) return;
    handledSample.current = sampleDraft;
    if (sampleDraft.id === runEvidenceId) prepareSampleDraft();
  }, [sampleDraft, config]);
  useEffect(() => { setArchived(undefined); setHistoryOpen(false); }, [ojAccountRevision]);

  function updateView(key: string, update: (previous: ConversationView) => ConversationView) {
    setConversations(previous => ({ ...previous, [key]: update(previous[key] ?? emptyView) }));
  }

  useEffect(() => {
    if (lastDraft.current === ojDraft) return;
    lastDraft.current = ojDraft;
    setIncludeOj(Boolean(ojDraft));
    setQuestion('');
    setShowStarters(true);
    setSelection(undefined);
    setOmitCode(false);
    setEditing(undefined);
    setHistoryOpen(false);
    setArchived(undefined);
    setError('');
    if (ojDraft) composer.current?.focus();
    else {
      setConversations(previous => ({ general: previous.general ?? emptyView }));
      const active = pending.current;
      if (active && active.scope !== 'general') {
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
      if (event.kind === 'stage') {
        updateView(request.scope, current => ({ ...current, turns: current.turns.map(turn => {
          if (turn.id !== event.id) return turn;
          const routed = turn.mode === 'concept' ? { mode: 'chat' as const, label: turn.question } : {};
          return { ...turn, ...routed, stage: event.stage, observation: event.observation };
        }) }));
        return;
      }
      if (event.kind === 'sandbox') {
        updateView(request.scope, current => ({ ...current, turns: current.turns.map(turn =>
          turn.id === event.id ? { ...turn, checks: event.checks } : turn) }));
        return;
      }
      if (event.kind === 'delta' || event.kind === 'thinking') {
        const field = event.kind === 'delta' ? 'reply' : 'thinking';
        updateView(request.scope, current => ({ ...current, turns: current.turns.map(turn =>
          turn.id === event.id ? { ...turn, [field]: (turn[field] ?? '') + event.text } : turn) }));
        return;
      }
      if (event.kind !== 'done') {
        if (event.kind === 'error') endFailed(request, event.message, event.usage);
        else endFailed(request);
        return;
      }
      pending.current = null;
      setRunning(false);
      const edit = event.suggestion && request.file && request.source !== undefined
        ? { queryId: event.queryId ?? request.id, retryCaseId:event.retryCaseId, file: request.file, base: request.source, suggestion: event.suggestion }
        : undefined;
      updateView(request.scope, current => ({ id: event.conversationId, turns: current.turns.map(turn =>
        turn.id === event.id ? { ...turn, id: event.turnId, state: 'done', edit, usage: event.usage, choices: event.choices, suggestedInput:event.suggestedInput } : turn) }));
    });
    return () => {
      unsubscribe();
      if (pending.current) void api.tutorCancel(pending.current.id);
      pending.current = null;
    };
  }, [api]);

  useEffect(() => {
    if (open && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [open, historyOpen, view]);

  function endFailed(request: Pending, message?: string, usage?: TutorUsage) {
    pending.current = null;
    setRunning(false);
    if (request.restore) {
      const { view, edit, question, selection } = request.restore;
      updateView(request.scope, () => view);
      // A different OJ draft can arrive while the edited reply is streaming.
      if (lastDraft.current === request.draft) {
        setEditing(edit);
        setQuestion(question);
        setSelection(selection);
        setError(message || '已停止生成。');
      }
      return;
    }
    updateView(request.scope, current => ({ ...current, turns: current.turns.map(turn => turn.id === request.id
      ? { ...turn, state: message ? 'error' : 'cancelled', error: message, usage } : turn) }));
  }

  function closeHistory() {
    setHistoryOpen(false);
  }

  function startNew() {
    setCheckedSample(undefined);
    setArchived(undefined);
    updateView(scope, () => emptyView);
    setEditing(undefined);
    setQuestion('');
    setSelection(undefined);
    setOmitCode(false);
    setError('');
    composer.current?.focus();
  }

  async function clearConversation() {
    if (blocked) return;
    if (!view.id) { startNew(); return; }
    setClearing(true);
    setError('');
    const draft = lastDraft.current;
    try {
      const result = await api.tutorClear(view.id, ojContext?.problem);
      if (!result.ok) throw new Error(result.error);
      if (result.value) {
        if (lastDraft.current === draft) startNew();
        else updateView(scope, () => emptyView);
      }
    } catch (cause) { if (lastDraft.current === draft) setError((cause as Error).message); }
    finally { setClearing(false); }
  }

  function openConversation(conversation: TutorConversation, active: boolean, item: TutorArchiveItem) {
    setShowStarters(false);
    if (!active) {
      setArchived({ ...conversation, ...item, turns: conversation.turns.map(turn => ({ ...turn, state: 'done' })) });
      closeHistory();
      return;
    }
    setArchived(undefined);
    updateView(scope, current => ({
      ...conversation, turns: conversation.turns.map(turn => ({
        ...turn, state: 'done', edit: current.id === conversation.id ? current.turns.find(item => item.id === turn.id)?.edit : undefined,
      })),
    }));
    setEditing(undefined);
    setQuestion('');
    setSelection(undefined);
    setOmitCode(false);
    setError('');
    closeHistory();
  }

  async function continueArchived() {
    if (!archived || blocked) return;
    setClearing(true);
    setError('');
    const saved = archived;
    const problem = archiveProblem(saved.problemKey);
    try {
      if (problem && (!ojDraft || ojProblemKey(ojDraft.context.problem) !== saved.problemKey)) {
        setError(`请先在校内 OJ 打开原题“${archiveProblemLabel(saved.problemKey)}”，点击“问 AI”带入题目上下文，再回来继续。`);
        return;
      }
      const result = await api.tutorArchiveOpen({ id: saved.id!, scopeKey: saved.scopeKey }, problem);
      if (!result.ok) throw new Error(result.error);
      if (!result.value.active) {
        setError(`当前工程或题目还未匹配。请切换到原工程“${saved.cwd}”，并打开${archiveProblemLabel(saved.problemKey)}后再继续。`);
        return;
      }
      const targetScope = problem ? ojProblemKey(problem) : 'general';
      setArchived(undefined);
      setIncludeOj(Boolean(problem));
      setShowStarters(false);
      setEditing(undefined);
      setQuestion('');
      setSelection(undefined);
      setOmitCode(false);
      updateView(targetScope, current => ({
        ...result.value.conversation,
        turns: result.value.conversation.turns.map(turn => ({ ...turn, state: 'done',
          edit: current.id === result.value.conversation.id ? current.turns.find(item => item.id === turn.id)?.edit : undefined,
        })),
      }));
      setError('');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setClearing(false);
    }
  }

  function editTurn(turn: Turn) {
    if (turn.mode === 'hint') return;
    setEditing({ id: turn.id, mode: turn.mode, draft: editing?.draft ?? question, draftCode: editing ? editing.draftCode : selection });
    setQuestion(turn.question || turn.label);
    setSelection(turn.code?.line === undefined ? undefined : turn.code);
    setOmitCode(false);
    setError('');
    composer.current?.focus();
  }

  function cancelEdit() {
    if (!editing) return;
    setQuestion(editing.draft);
    setSelection(editing.draftCode);
    setEditing(undefined);
    setError('');
  }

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
      if (config?.endpoint !== result.value.endpoint || config.model !== result.value.model || config.protocol !== result.value.protocol) {
        setConversations({});
        setEditing(undefined);
        setOmitCode(false);
      }
      setConfig(result.value);
      setKeyInput('');
      setConfigOpen(false);
      if (selectedSample) requestAnimationFrame(() => composer.current?.focus());
    } catch (cause) { setError((cause as Error).message); }
    finally { setSavingConfig(false); }
  }

  async function send(prompt?: TutorPrompt) {
    if (pending.current || clearing || archived || (!prompt && incompleteCommand)) return;
    if (!config?.model) { openConfig(); return; }
    setError('');
    const command = !prompt && !editing && /^\/(报错|修改|概念)(?:\s|$)/.exec(question.trim());
    const mode = editing?.mode ?? (prompt?.diagnostics ? 'diagnostics' :
      command ? (command[1] === '概念' ? 'concept' : command[1] === '报错' ? 'diagnostics' : 'revision') : selection ? 'selection' : 'chat');
    const excerpt = mode === 'selection' && selection && selection.line !== undefined
      ? { text: selection.text, line: selection.line } : undefined;
    if (mode === 'selection' && !excerpt) {
      setError('请在编辑器里选择代码并加入 AI 对话。');
      return;
    }
    if (mode === 'diagnostics' && !canExplain) {
      setError('没有当前报错可解释，请先编译或调试。');
      return;
    }
    const draft = prompt?.question ?? (command ? question.trim().slice(command[0].length).trim() : question.trim());
    if ((mode === 'chat' || mode === 'revision') && !draft) {
      setError(mode === 'chat' ? '请输入问题。' : '请先写下希望怎样修改代码。');
      return;
    }
    if (mode === 'concept' && !draft) { setError('请输入想了解的概念。'); return; }
    if (selection && mode !== 'selection' && mode !== 'concept') {
      setError('使用该指令前，请先移除选区附件。');
      return;
    }
    if (mode === 'revision' && omitCode) {
      setError('生成修改建议需要附上当前代码。');
      return;
    }
    const current = mode !== 'concept' && file && !excerpt && !omitCode ? getSource() : undefined;
    const source = current?.trim() ? current : undefined;
    if ((excerpt?.text.length ?? source?.length ?? 0) > maxTutorSource) {
      setError(excerpt ? '选区超过 AI 上下文上限，请缩小选区。' : '当前文件超过 AI 上下文上限，请添加选区或移除本次代码附件。');
      return;
    }
    const id = crypto.randomUUID();
    const localSample = mode === 'concept' ? undefined : selectedSample ?? (prompt === verify ? replaySample : undefined);
    const label = (localSample ? '本地样例 · ' : '') +
      (mode === 'chat' ? draft : [mode === 'diagnostics' ? diagnosticLabel : modeLabel[mode], draft].filter(Boolean).join(' · '));
    const request: TutorRequest = {
      id, mode, guidance: prompt?.guidance, question: draft, label, conversationId: view.id, editTurnId: editing?.id,
      file: excerpt ? selection?.file : source !== undefined ? file : undefined,
      activityFile: excerpt ? selection?.file : file,
      source, selection: excerpt, exampleId: mode === 'concept' || ojContext ? undefined : exampleId,
      includeEvidence: mode !== 'concept' && hasCurrentRun && (!ojContext || mode === 'diagnostics' || !!localSample),
      runEvidenceId: localSample,
      oj: ojContext && (mode === 'concept' || mode === 'diagnostics' || localSample ? { problem: ojContext.problem } : ojContext),
    };
    const editingIndex = editing ? view.turns.findIndex(turn => turn.id === editing.id) : -1;
    if (editing && editingIndex === -1) { setError('找不到可编辑的提问。'); return; }
    const task: Pending = { id, file: request.file, source, scope, draft: lastDraft.current,
      restore: editing ? { view, edit: editing, question: draft, selection } : undefined };
    pending.current = task;
    setCheckedSample(undefined);
    setRunning(true);
    const previous = editing ? view.turns.slice(0, editingIndex).filter(turn => turn.state === 'done') : view.turns;
    updateView(scope, () => ({ id: view.id, turns: [...previous, { id, label, question: draft, mode, reply: '', code: tutorCode(request),
      runEvidenceId: localSample, submissionId: request.oj?.submissionId, state: 'streaming' }] }));
    setShowStarters(false);
    setEditing(undefined);
    setQuestion('');
    setSelection(undefined);
    setOmitCode(false);
    const markFailed = (message: string) => {
      if (pending.current?.id !== id) return;
      endFailed(task, message);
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
      <button className="icon-button" aria-label="配置 AI 模型" title="配置 AI 模型" disabled={blocked} onClick={() => { closeHistory(); openConfig(); }}><Settings2 size={15} /></button>
      <button className="icon-button" aria-label="关闭 AI 侧栏" onClick={onClose}><X size={16} /></button>
    </div>
    {configOpen ? <form className="tutor-config" onSubmit={event => { event.preventDefault(); void saveConfig(); }}>
      {selectedSample && <small role="status">{config?.model
        ? '样例草稿已备好。请保存或取消配置修改，返回对话确认发送。'
        : '请先配置模型。保存后可继续编辑样例问题，确认发送前不会提交样例。'}</small>}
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
    </form> : historyOpen ? <TutorHistory key={scope} api={api} problem={ojContext?.problem}
      selected={view.id} onOpen={openConversation} onClose={closeHistory} /> : <>
      <div className="tutor-session">
        <span title={archived?.context || (config?.model ? `问题和所选上下文发往 ${config.endpoint}` : undefined)}>
          {archived?.context || config?.model || '未配置模型'}
        </span>
        <div className="tutor-session-actions">
          <button type="button" className="icon-button" aria-label="历史对话" title="历史对话" disabled={blocked} onClick={() => setHistoryOpen(true)}><History size={15} /></button>
          {archived ? <button type="button" className="icon-button" aria-label="返回当前对话" title="返回当前对话" onClick={() => setArchived(undefined)}><ArrowLeft size={15} /></button> : <>
          <button type="button" className="icon-button" aria-label="新建对话" title="新建对话" disabled={blocked} onClick={startNew}><Plus size={16} /></button>
          <button type="button" className="icon-button" aria-label="清空对话" title="清空对话" disabled={blocked || !view.turns.length} onClick={() => void clearConversation()}><Trash2 size={14} /></button>
          </>}
        </div>
      </div>
      <div className="tutor-transcript" ref={transcript} aria-label="AI 对话">
        {!view.turns.length && !config?.model && <div className="tutor-empty">
          <button className="secondary" onClick={openConfig}>配置模型</button>
        </div>}
        {!view.turns.length && config?.model && !archived && <button type="button" className="tutor-reattach" onClick={onLearning}>
          {adaptive ? '已启用行为辅导 · 查看学习记录' : '根据最近的编辑和检查调整提示 · 去开启'}
        </button>}
        {view.turns.map(turn => {
          const parts = tutorReplyParts(turn.reply, turn.checks);
          return <div className="tutor-turn" key={turn.id}>
          <div className="tutor-question-row">
            {!archived && turn.state === 'done' && turn.mode !== 'hint' && <button type="button" className="icon-button tutor-question-edit"
              aria-label="编辑提问" title="编辑提问" disabled={blocked} onClick={() => editTurn(turn)}><Pencil size={13} /></button>}
            <div className="tutor-question">{turn.label}</div>
          </div>
          {turn.code && <CodeAttachment code={turn.code} theme={theme} />}
          {turn.observation && <small className="muted">本轮观察 · {turn.observation}</small>}
          {turn.mode === 'concept' && <small className="tutor-stage">概念讲解</small>}
          {turn.stage && <small className="tutor-stage" title={stageTip[turn.stage]}>{{ L1_HINT: 'L1 · 方向启发', L2_EVIDENCE: 'L2 · 实证反例',
            L3_PATCH: 'L3 · 局部修改', CONSOLIDATE: '巩固迁移' }[turn.stage]}</small>}
          {turn.thinking && <ThinkingSummary text={turn.thinking} active={turn.state === 'streaming' && !turn.reply} />}
          {parts.map(part => part.type === 'check' ? <SandboxCheckCard key={part.key} check={part.check} state={turn.state} />
            : <Suspense key={part.key} fallback={<div className="tutor-reply">{part.text}</div>}>
              <TutorReply text={part.text} theme={theme} />
            </Suspense>)}
          {turn.state === 'streaming' && !turn.checks?.some(check => !check.result) && (turn.reply || !turn.thinking) &&
            <small role="status">{turn.stage ? '正在生成并检查提示…' : turn.reply ? '正在接收…' : '等待模型回复…'}</small>}
          {turn.state === 'cancelled' && <small>已停止生成</small>}
          {turn.error && <div className="tutor-error" role="alert">{turn.error}</div>}
          {turn.suggestedInput && <button className="secondary" type="button" disabled={!!archived}
            title={archived?'只读历史不能写入当前用例':turn.suggestedInput}
            onClick={()=>onAddInput(turn.suggestedInput!)}>加入样例测试 · {turn.suggestedInput.slice(0,22).replaceAll('\n',' ↵ ')}{turn.suggestedInput.length>22?'…':''}</button>}
          {turn.edit && <div className="tutor-edit-card"><p>{turn.edit.suggestion.explanation || '模型提出一处局部修改。'}</p><button className="secondary" disabled={turn.edit.file !== file} onClick={() => onPreview(turn.edit!)}><Diff size={14} />预览修改</button></div>}
          {turn.usage && <TokenStats usage={turn.usage} />}
        </div>;
        })}
      </div>
      {archived ? <div className="tutor-compose tutor-archive-resume">
        <div className="muted">这段历史对话暂时以只读方式打开。</div>
        <div className="tutor-archive-target"><span>原工程</span><code title={archived.cwd}>{archived.cwd}</code></div>
        <div className="tutor-archive-target"><span>原题目</span><code>{archiveProblemLabel(archived.problemKey)}</code></div>
        {error && <div className="tutor-error" role="alert">{error}</div>}
        <button type="button" className="primary" disabled={blocked} onClick={() => void continueArchived()}>
          {clearing ? '正在检查工程和题目…' : '检查当前位置并继续'}
        </button>
      </div> : <div className="tutor-compose">
        {showPrompts && <div className="tutor-prompts" role="group" aria-label="快捷提问与回答">
          {prompts.map(item => <button key={item.question} type="button" className="tutor-prompt"
            title={item.previewSample ? '预填问题并附上当前代码和样例，确认后发送' : '点击发送：' + item.question}
            onClick={() => item.previewSample ? prepareSampleDraft() : void send(item)}>{item === verify ? verifyLabel : item.label}</button>)}
          {canContinue && !showStarters && last.stage === 'L1_HINT' && last.choices?.length === 2 &&
            <button type="button" className="tutor-prompt" title={'L2 · 点击发送：' + verify.question}
              onClick={() => void send(verify)}>{verifyLabel}</button>}
          {canContinue && <button type="button" className="icon-button" title={showStarters ? '继续上一问' : '换个切入点'}
            aria-label={showStarters ? '继续上一问' : '换个切入点'} onClick={() => setShowStarters(value => !value)}><ArrowLeftRight size={13} /></button>}
        </div>}
        {editing ? <div className="tutor-editing">
          <span>使用当前附件，重发后另存为新对话</span><button type="button" onClick={cancelEdit}>取消编辑</button>
        </div> : null}
        {error && <div className="tutor-error" role="alert">{error}</div>}
        <form className="tutor-form" onSubmit={event => { event.preventDefault(); void send(); }}>
          {conceptDraft ? <small className="muted">概念讲解 · 不附题面、代码和运行记录</small> : <>
          {ojDraft && <label className="tutor-oj-context" title={`${ojDraft.title} · 发送时附上题面、公开样例${ojDraft.context.submissionId ? '和选中的判题结果' : ''}`}>
            <input type="checkbox" aria-label="附上 OJ 上下文" checked={includeOj} onChange={event => { setIncludeOj(event.target.checked); setShowStarters(false); }} disabled={blocked || Boolean(editing)} />
            <Trophy size={13} aria-hidden="true" />
            <span>{ojDraft.title}{ojDraft.context.submissionId ? ` · 判题 #${ojDraft.context.submissionId}` : ''}</span>
          </label>}
          {(selection || file && !omitCode) && <div className="tutor-source-chip">
            <CodeXml size={13} />
            <span title={selection ? codeLabel(selection) : file}>{selection ? codeLabel(selection) : `当前代码 · ${file}`}</span>
            <button type="button" className="icon-button" aria-label="移除本次代码附件" title="移除本次代码附件" disabled={blocked}
              onClick={() => { setSelection(undefined); setOmitCode(true); setCheckedSample(undefined); }}><X size={13} /></button>
          </div>}
          {!selection && file && omitCode && <button className="tutor-reattach" type="button" disabled={blocked}
            onClick={() => { setOmitCode(false); setError(''); }}><Plus size={13} />附上当前代码</button>}
          {availableSample && <label className="tutor-check" title="勾选后随本次提问发送输入、预期（如有）、实际输出、标准错误及判定，保留在对话历史中。">
            <input type="checkbox" disabled={blocked} checked={!!selectedSample} onChange={e => setCheckedSample(e.target.checked ? availableSample : undefined)} />
            附上本地样例{sampleMismatch ? ' · 输出不符' : ''}
          </label>}
          </>}
          {commands.length > 0 && <div className="tutor-prompts" role="group" aria-label="提问指令">
            {commands.map(item => <button key={item.name} type="button" className="tutor-prompt" disabled={item.disabled} title={item.tip}
              onClick={() => { setQuestion(item.name + ' '); composer.current?.focus(); }}>{item.name} · {item.label}</button>)}
          </div>}
          <textarea ref={composer} aria-label="向教学 AI 提问" disabled={!config?.model} value={question} onChange={event => setQuestion(event.target.value)} maxLength={3000}
            placeholder={!config?.model ? '请先配置模型' : editing ? '编辑提问…' : '输入你的想法，或键入 / 查看指令'} title="输入 /报错 解释当前诊断，输入 /修改 加上目标生成修改建议" onKeyDown={event => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }} />
          <div className="tutor-actions">
            {config?.model && !running && <small className="muted">Ctrl+Enter 发送</small>}
            <span className="spacer" />
            {running ? <button type="button" className="secondary" onClick={() => { if (pending.current) void api.tutorCancel(pending.current.id); }}><Square size={13} />停止生成</button> : <button className="primary" type="submit" disabled={!config?.model || clearing || incompleteCommand || !question.trim() && !selection} title="Ctrl+Enter">{editing ? '编辑并重发' : '发送'}<CornerDownLeft size={13} /></button>}
          </div>
        </form>
      </div>}
    </>}
  </aside>;
}
