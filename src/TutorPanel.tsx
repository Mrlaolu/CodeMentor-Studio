import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Bot, History, LoaderCircle, Plus, Settings2, Trash2, X } from 'lucide-react';
import { ojProblemKey } from '../shared/oj';
import { maxTutorSource, tutorCode } from '../shared/tutor';
import type {
  DesktopAPI,
  Settings,
  TutorArchiveItem,
  TutorCodeAttachment,
  TutorConfig,
  TutorConversation,
  TutorRequest,
  TutorUsage,
} from '../shared/types';
import TutorArchiveResume from './components/tutor/TutorArchiveResume';
import TutorComposer from './components/tutor/TutorComposer';
import TutorConfigForm from './components/tutor/TutorConfigForm';
import TutorTurnCard from './components/tutor/TutorTurnCard';
import {
  archiveProblem,
  EMPTY_VIEW,
  MODE_LABEL,
  type ArchivedView,
  type ConversationView,
  type EditState,
  type OjTutorDraft,
  type ProblemLookup,
  type ProposedEdit,
  type Turn,
} from './components/tutor/tutorTypes';
import TutorHistory from './TutorHistory';
import { fileProblemId, mentionedProblem } from './TutorProblemPicker';
import { compareOutput, followups, starters, verify, type TutorPrompt } from './tutorPrompts';

export type { OjTutorDraft, ProposedEdit } from './components/tutor/tutorTypes';

interface PendingRequest {
  id: string;
  file?: string;
  title?: string;
  source?: string;
  scope: string;
  draft?: OjTutorDraft;
  restore?: { view: ConversationView; edit: EditState; question: string; selection?: TutorCodeAttachment };
}

interface ActivePendingSummary {
  id: string;
  scope: string;
  file?: string;
  title?: string;
}

interface TutorPanelProps {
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
  onSwitchFile?: (file: string) => void;
  onClose: () => void;
  onAddInput: (value: string) => void;
  onPreview: (edit: ProposedEdit) => void;
}

const MISSING_PROBLEM_REPLY_RE =
  /(?:缺少|没有|看不到|没看到|找不到|未附|请.{0,6}提供|请.{0,6}发|告诉我).{0,12}(?:题面|题号|题目要求|题目描述)|(?:题号|题库编号).{0,6}(?:多少|是什么)/;

export default function TutorPanel({
  api,
  open,
  theme,
  file,
  attachment,
  exampleId,
  ojDraft: incoming,
  ojAccountRevision,
  canExplain,
  diagnosticLabel,
  hasCurrentRun,
  getSource,
  onSwitchFile,
  onClose,
  onPreview,
  onAddInput,
  sampleDraft,
  runEvidenceId,
  sampleMismatch,
  adaptive,
  onLearning,
}: TutorPanelProps) {
  const [config, setConfig] = useState<TutorConfig>();
  const [configOpen, setConfigOpen] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const configDirtyRef = useRef(false);

  const [question, setQuestion] = useState('');
  const [showStarters, setShowStarters] = useState(false);
  const [selection, setSelection] = useState<TutorCodeAttachment>();
  const [omitCode, setOmitCode] = useState(false);
  const [checkedSample, setCheckedSample] = useState<string>();
  const [includeOj, setIncludeOj] = useState(false);
  const [binding, setBinding] = useState<{ file?: string; draft: OjTutorDraft }>();
  const [lookup, setLookup] = useState<ProblemLookup>();
  const [skipLookup, setSkipLookup] = useState(false);
  const [error, setError] = useState('');
  const [conversations, setConversations] = useState<Record<string, ConversationView>>({});
  const [historyOpen, setHistoryOpen] = useState(false);
  const [archived, setArchived] = useState<ArchivedView>();
  const [clearing, setClearing] = useState(false);
  const [editing, setEditing] = useState<EditState>();
  const [activePending, setActivePending] = useState<ActivePendingSummary | null>(null);

  const refreshProblem = useRef<OjTutorDraft | undefined>(undefined);
  const resumeRevision = useRef(0);
  const pending = useRef<PendingRequest | null>(null);
  const cancelWaiters = useRef<Array<() => void>>([]);
  const transcript = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const lastDraft = useRef<OjTutorDraft | undefined>(undefined);
  const autoOpenedConfigFor = useRef<OjTutorDraft | undefined>(undefined);
  const handledSample = useRef<TutorPanelProps['sampleDraft']>(undefined);
  const lastCheckedReply = useRef<string | undefined>(undefined);

  const ojDraft = binding?.file === file ? binding?.draft : undefined;
  const availableSample = !selection && file && !omitCode ? runEvidenceId : undefined;
  const selectedSample = availableSample && checkedSample === availableSample ? availableSample : undefined;
  const inferred = fileProblemId(file);
  const checkedId = ojDraft?.problemId ?? (ojDraft && 'id' in ojDraft.context.problem ? ojDraft.context.problem.id : undefined);
  const ojContext = includeOj ? ojDraft?.context : undefined;
  const scope = ojContext ? ojProblemKey(ojContext.problem) : 'general';
  const view = archived ?? conversations[scope] ?? EMPTY_VIEW;
  const runningElsewhere = Boolean(
    activePending &&
      (activePending.scope !== scope ||
        (activePending.scope === 'general' && activePending.file && file && activePending.file !== file)),
  );
  const runningHere = Boolean(activePending && !runningElsewhere);
  const blocked = runningHere || clearing;
  const last = view.turns.at(-1);
  const replaySample = availableSample && last?.runEvidenceId === availableSample ? availableSample : undefined;
  const verifyLabel = replaySample ? '用原样例验证' : verify.label;
  const canContinue =
    !selection &&
    last?.state === 'done' &&
    last.mode !== 'concept' &&
    last.submissionId === ojContext?.submissionId &&
    (!last.code || last.code.file === file);

  const showPrompts = Boolean(config?.model) && !editing && !blocked && !question.trim();
  const prompts =
    canContinue && !showStarters
      ? followups(last!)
      : starters({
          selection: Boolean(selection),
          oj: Boolean(ojContext),
          hasSample: ojDraft?.hasSample,
          accepted: ojContext ? ojDraft?.accepted : undefined,
          diagnostics: canExplain && !sampleMismatch,
          sampleMismatch: sampleMismatch && Boolean(runEvidenceId),
          file: Boolean(file) && !omitCode,
        });

  const commandPrefix = !editing && !selection && /^\/\S*$/.test(question) ? question : '';
  const conceptDraft = editing ? editing.mode === 'concept' : /^\/概念(?:\s|$)/.test(question.trim());
  const commands = [
    { name: '/概念', label: '讲解 C / 数据结构概念', disabled: false, tip: '独立提问，不附题面和代码' },
    { name: '/报错', label: diagnosticLabel, disabled: !canExplain, tip: canExplain ? diagnosticLabel : '请先编译或运行样例' },
    { name: '/修改', label: '预览局部改动', disabled: !file || omitCode, tip: '附上当前代码并填写修改目标' },
  ].filter(item => commandPrefix && item.name.startsWith(commandPrefix));

  const offerLookup = !ojDraft && !skipLookup && (Boolean(inferred) || !view.turns.length);
  const lookupRef = lookup ? lookup.ref : inferred ? { id: inferred } : undefined;
  const waiting = lookup?.waiting?.text === question ? lookup?.waiting : undefined;
  const incompleteCommand = commands.length > 0 && !commands.some(item => item.name === commandPrefix);

  const resetDraftFields = () => {
    setEditing(undefined);
    setQuestion('');
    setSelection(undefined);
    setOmitCode(false);
    setError('');
  };

  useEffect(() => {
    resumeRevision.current++;
  }, [file, archived, ojAccountRevision, incoming]);

  useEffect(() => {
    if (!attachment) return;
    setSelection(attachment);
    setOmitCode(false);
    setError('');
    setHistoryOpen(false);
    setArchived(undefined);
    if (!configOpen) requestAnimationFrame(() => composer.current?.focus());
  }, [attachment]);

  useEffect(() => {
    setOmitCode(false);
    setLookup(undefined);
    setSkipLookup(false);
  }, [file]);

  useEffect(() => {
    if (!last || last.state !== 'done' || lastCheckedReply.current === last.id || archived || editing || !open) return;
    lastCheckedReply.current = last.id;
    if (last.mode !== 'chat' || skipLookup || (last.code && last.code.file !== file)) return;
    // Do not false-trigger OJ problem lookup on 2-choice DIAGNOSE starter questions unless an OJ problem ID is requested.
    if (last.posture === 'DIAGNOSE' && last.choices?.length === 2 && !/题号|题库编号|缺少.{0,6}题面/.test(last.reply)) {
      return;
    }
    if (MISSING_PROBLEM_REPLY_RE.test(last.reply)) {
      setLookup({
        ref: ojContext?.problem ?? (inferred ? { id: inferred } : undefined),
        message: '需要核对题面，请确认当前题目或输入题库编号。',
      });
    }
  }, [last, archived, editing, open, file, skipLookup, inferred, ojContext]);

  useEffect(() => {
    setCheckedSample(undefined);
  }, [runEvidenceId, scope, view.id, ojAccountRevision, editing, selection]);

  function openConfig() {
    setError('');
    setConfigOpen(true);
  }

  function prepareSampleDraft() {
    if (!runEvidenceId || !file || blocked || editing || selection || archived || savingConfig) {
      setError('请先结束当前操作、退出只读对话或移除选区，再讨论当前样例。');
      return;
    }
    setHistoryOpen(false);
    setError('');
    setOmitCode(false);
    setCheckedSample(runEvidenceId);
    if (!question.trim()) {
      setQuestion(
        sampleMismatch
          ? `/报错 ${compareOutput.question}`
          : '请根据这组本地样例，带我核对一个关键变量的变化。',
      );
    }
    if (!config?.model) {
      if (!configOpen) openConfig();
      return;
    }
    if (configOpen && configDirtyRef.current) return;
    setConfigOpen(false);
    requestAnimationFrame(() => composer.current?.focus());
  }

  // Wait for the initial settings read; returning from settings must not replay a consumed click.
  useEffect(() => {
    if (!config || !sampleDraft || handledSample.current === sampleDraft) return;
    handledSample.current = sampleDraft;
    if (sampleDraft.id === runEvidenceId) prepareSampleDraft();
  }, [sampleDraft, config]);

  useEffect(() => {
    setArchived(undefined);
    setHistoryOpen(false);
  }, [ojAccountRevision]);

  function updateView(key: string, update: (previous: ConversationView) => ConversationView) {
    setConversations(previous => ({ ...previous, [key]: update(previous[key] ?? EMPTY_VIEW) }));
  }

  const clearPendingState = () => {
    pending.current = null;
    setActivePending(null);
    const waiters = cancelWaiters.current.splice(0);
    for (const resolve of waiters) resolve();
  };

  useEffect(() => {
    if (lastDraft.current === incoming && incoming) return;
    lastDraft.current = incoming;
    setBinding(incoming ? { file, draft: incoming } : undefined);
    setLookup(undefined);
    setSkipLookup(false);
    setIncludeOj(Boolean(incoming));
    setShowStarters(true);
    setHistoryOpen(false);
    setArchived(undefined);
    resetDraftFields();

    if (incoming) {
      if (open) {
        if (config && !config.model) {
          autoOpenedConfigFor.current = incoming;
          setConfigOpen(true);
        } else {
          composer.current?.focus();
        }
      }
    } else {
      setConversations(previous => ({ general: previous.general ?? EMPTY_VIEW }));
      const active = pending.current;
      if (active && active.scope !== 'general') {
        clearPendingState();
        void api.tutorCancel(active.id);
      }
    }
  }, [incoming, api, ojAccountRevision]);

  useEffect(() => {
    if (open && config && !config.model && ojDraft && autoOpenedConfigFor.current !== ojDraft) {
      autoOpenedConfigFor.current = ojDraft;
      setConfigOpen(true);
    }
  }, [open, config, ojDraft]);

  useEffect(() => {
    let live = true;
    if (open && !config) {
      void api.tutorConfig().then(result => {
        if (!live) return;
        if (result.ok) setConfig(result.value);
        else setError(result.error);
      });
    }
    return () => {
      live = false;
    };
  }, [api, open, config]);

  function endFailed(request: PendingRequest, message?: string, usage?: TutorUsage) {
    clearPendingState();
    if (request.restore) {
      const { view: restoredView, edit, question: restoredQuestion, selection: restoredSelection } = request.restore;
      updateView(request.scope, () => restoredView);
      if (lastDraft.current === request.draft) {
        setEditing(edit);
        setQuestion(restoredQuestion);
        setSelection(restoredSelection);
        setError(message || '已停止生成。');
      }
      return;
    }
    updateView(request.scope, current => ({
      ...current,
      turns: current.turns.map(turn =>
        turn.id === request.id
          ? { ...turn, state: message ? 'error' : 'cancelled', statusText: undefined, error: message, usage }
          : turn,
      ),
    }));
  }

  useEffect(() => {
    const unsubscribe = api.onTutor(event => {
      const request = pending.current;
      if (request?.id !== event.id) return;

      if (event.kind === 'stage') {
        updateView(request.scope, current => ({
          ...current,
          turns: current.turns.map(turn => {
            if (turn.id !== event.id) return turn;
            const routed = turn.mode === 'concept' ? { mode: 'chat' as const, label: turn.question } : {};
            return {
              ...turn,
              ...routed,
              stage: event.stage,
              posture: event.posture,
              deadlockEscape: event.deadlockEscape,
              codeShape: event.codeShape,
              evidenceState: event.evidenceState,
              observation: event.observation,
            };
          }),
        }));
        return;
      }

      if (event.kind === 'status') {
        updateView(request.scope, current => ({
          ...current,
          turns: current.turns.map(turn => (turn.id === event.id ? { ...turn, statusText: event.text } : turn)),
        }));
        return;
      }

      if (event.kind === 'sandbox') {
        updateView(request.scope, current => ({
          ...current,
          turns: current.turns.map(turn => (turn.id === event.id ? { ...turn, checks: event.checks } : turn)),
        }));
        return;
      }

      if (event.kind === 'delta' || event.kind === 'thinking') {
        const field = event.kind === 'delta' ? 'reply' : 'thinking';
        updateView(request.scope, current => ({
          ...current,
          turns: current.turns.map(turn =>
            turn.id === event.id ? { ...turn, [field]: (turn[field] ?? '') + event.text } : turn,
          ),
        }));
        return;
      }

      if (event.kind !== 'done') {
        endFailed(request, event.kind === 'error' ? event.message : undefined, event.kind === 'error' ? event.usage : undefined);
        return;
      }

      clearPendingState();
      const edit =
        event.suggestion && request.file && request.source !== undefined
          ? {
              queryId: event.queryId ?? request.id,
              retryCaseId: event.retryCaseId,
              file: request.file,
              base: request.source,
              suggestion: event.suggestion,
            }
          : undefined;
      updateView(request.scope, current => ({
        id: event.conversationId,
        turns: current.turns.map(turn =>
          turn.id === event.id
            ? {
                ...turn,
                id: event.turnId,
                state: 'done',
                statusText: undefined,
                edit,
                usage: event.usage,
                choices: event.choices,
                suggestedInput: event.suggestedInput,
              }
            : turn,
        ),
      }));
    });

    return () => {
      unsubscribe();
      if (pending.current) void api.tutorCancel(pending.current.id);
      pending.current = null;
    };
  }, [api]);

  useEffect(() => {
    if (open && transcript.current) {
      transcript.current.scrollTop = transcript.current.scrollHeight;
    }
  }, [open, historyOpen, view]);

  function startNew() {
    setLookup(undefined);
    setSkipLookup(false);
    setCheckedSample(undefined);
    setArchived(undefined);
    updateView(scope, () => EMPTY_VIEW);
    resetDraftFields();
    composer.current?.focus();
  }

  async function clearConversation() {
    if (blocked) return;
    if (!view.id) {
      startNew();
      return;
    }
    setClearing(true);
    setError('');
    const draft = lastDraft.current;
    try {
      const result = await api.tutorClear(view.id, ojContext?.problem);
      if (!result.ok) {
        if (lastDraft.current === draft) setError(result.error);
        return;
      }
      if (result.value) {
        if (lastDraft.current === draft) startNew();
        else updateView(scope, () => EMPTY_VIEW);
      }
    } finally {
      setClearing(false);
    }
  }

  function activateConversation(conversation: TutorConversation, targetScope: string) {
    setArchived(undefined);
    setLookup(undefined);
    setShowStarters(false);
    updateView(targetScope, current => ({
      ...conversation,
      turns: conversation.turns.map(turn => ({
        ...turn,
        state: 'done',
        edit: current.id === conversation.id ? current.turns.find(item => item.id === turn.id)?.edit : undefined,
      })),
    }));
    resetDraftFields();
    setHistoryOpen(false);
  }

  function openConversation(conversation: TutorConversation, active: boolean, item: TutorArchiveItem) {
    if (!active) {
      setError('');
      setLookup(undefined);
      setArchived({ ...conversation, ...item, turns: conversation.turns.map(turn => ({ ...turn, state: 'done' })) });
      setHistoryOpen(false);
      return;
    }
    activateConversation(conversation, scope);
  }

  async function continueArchived() {
    if (!archived || blocked) return;
    setClearing(true);
    setError('');
    const saved = archived;
    const revision = resumeRevision.current;
    const problem = archiveProblem(saved.problemKey);
    try {
      const result = await api.tutorArchiveResume(
        { id: saved.id!, scopeKey: saved.scopeKey, copyFromGuest: saved.copyFromGuest },
        problem,
        inferred,
      );
      if (revision !== resumeRevision.current) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const restored = result.value.problem;
      if (restored) {
        const same = !saved.copyFromGuest && ojDraft && ojProblemKey(ojDraft.context.problem) === saved.problemKey;
        const draft: OjTutorDraft = {
          context: same ? ojDraft.context : { problem: restored.ref },
          accepted: same ? ojDraft.accepted : undefined,
          title: restored.title,
          problemId: restored.problemId,
          hasSample: restored.hasSample,
        };
        refreshProblem.current = draft;
        setBinding({ file, draft });
      }
      setSkipLookup(false);
      setIncludeOj(Boolean(restored));
      activateConversation(result.value.conversation, restored ? ojProblemKey(restored.ref) : 'general');
      requestAnimationFrame(() => composer.current?.focus());
    } finally {
      setClearing(false);
    }
  }

  function editTurn(turn: Turn) {
    if (turn.mode === 'hint') return;
    setEditing({
      id: turn.id,
      mode: turn.mode,
      draft: editing?.draft ?? question,
      draftCode: editing ? editing.draftCode : selection,
    });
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

  async function send(prompt?: TutorPrompt, confirmed?: OjTutorDraft | null) {
    if (runningHere || clearing || archived || (!prompt && incompleteCommand)) return;
    if (!config?.model) {
      openConfig();
      return;
    }
    setError('');

    // If another file/scope is streaming in the background, cleanly cancel it before starting a request here.
    if (pending.current) {
      const staleId = pending.current.id;
      const settled = new Promise<void>(resolve => {
        cancelWaiters.current.push(resolve);
        window.setTimeout(resolve, 400);
      });
      void api.tutorCancel(staleId);
      await settled;
      if (pending.current?.id === staleId) clearPendingState();
    }

    const command = !prompt && !editing ? /^\/(报错|修改|概念)(?:\s|$)/.exec(question.trim()) : null;
    const mode =
      editing?.mode ??
      (prompt?.diagnostics
        ? 'diagnostics'
        : command
          ? command[1] === '概念'
            ? 'concept'
            : command[1] === '报错'
              ? 'diagnostics'
              : 'revision'
          : selection
            ? 'selection'
            : 'chat');

    const excerpt =
      mode === 'selection' && selection?.line !== undefined ? { text: selection.text, line: selection.line } : undefined;
    if (mode === 'selection' && !excerpt) return setError('请在编辑器里选择代码并加入 AI 对话。');
    if (mode === 'diagnostics' && !canExplain) return setError('没有当前报错可解释，请先编译或调试。');

    const draft = prompt?.question ?? (command ? question.trim().slice(command[0].length).trim() : question.trim());
    if ((mode === 'chat' || mode === 'revision') && !draft) {
      return setError(mode === 'chat' ? '请输入问题。' : '请先写下希望怎样修改代码。');
    }
    if (mode === 'concept' && !draft) return setError('请输入想了解的概念。');
    if (selection && mode !== 'selection' && mode !== 'concept') return setError('使用该指令前，请先移除选区附件。');
    if (mode === 'revision' && omitCode) return setError('生成修改建议需要附上当前代码。');

    // Confirm OJ problem binding before sending code or creating a turn.
    // Pure syntax/respond quick chips (e.g. 不懂读入写法) bypass stale OJ lookup gates.
    if (confirmed === undefined && mode === 'chat' && !editing) {
      const named = mentionedProblem(draft);
      const bareId = /^\d{3,9}$/.test(draft) && (lookup || offerLookup) ? Number(draft) : undefined;
      const wanted = named || bareId;
      const asksAboutTask = /这道题|这题|本题|题面|题号|题库|校内\s*OJ|\bOJ\b/i.test(draft);
      const pureSyntaxRespond =
        prompt?.guidance === 'respond' &&
        !wanted &&
        !/题号|题面|题库|校内\s*OJ|\bOJ\b|题目要求|题意/i.test(draft);

      if (pureSyntaxRespond) {
        if (lookup) setLookup(undefined);
      } else if (
        (wanted && (!ojContext || wanted !== checkedId)) ||
        lookup ||
        (!ojContext && !ojDraft && !skipLookup && (inferred || asksAboutTask))
      ) {
        const ref = wanted ? { id: wanted } : lookup ? lookup.ref : inferred ? { id: inferred } : undefined;
        setLookup({
          ref,
          message: ref ? '确认题目后再发送你的问题。' : '请先提供题号，我会查出题面让你确认。',
          waiting: bareId ? undefined : { text: question, prompt },
        });
        if (bareId) setQuestion('');
        return;
      }
    }

    const activeOj = confirmed === undefined ? ojContext : confirmed?.context;
    const targetScope = activeOj ? ojProblemKey(activeOj.problem) : 'general';
    const targetView = scope === targetScope ? view : conversations[targetScope] ?? EMPTY_VIEW;
    const source = mode !== 'concept' && file && !excerpt && !omitCode ? getSource() : undefined;

    if ((excerpt?.text.length ?? source?.length ?? 0) > maxTutorSource) {
      return setError(
        excerpt ? '选区超过 AI 上下文上限，请缩小选区。' : '当前文件超过 AI 上下文上限，请添加选区或移除本次代码附件。',
      );
    }

    const editingIndex = editing ? view.turns.findIndex(turn => turn.id === editing.id) : -1;
    if (editing && editingIndex === -1) return setError('找不到可编辑的提问。');

    const id = crypto.randomUUID();
    const localSample = mode === 'concept' ? undefined : selectedSample ?? (prompt === verify ? replaySample : undefined);
    const displayText =
      prompt === verify
        ? replaySample
          ? '用原样例验证刚才的判断'
          : (prompt.display ?? draft)
        : (prompt?.display ?? draft);
    const label =
      (localSample ? '本地样例 · ' : '') +
      (mode === 'chat'
        ? displayText
        : [mode === 'diagnostics' ? diagnosticLabel : MODE_LABEL[mode], displayText].filter(Boolean).join(' · '));

    const request: TutorRequest = {
      id,
      mode,
      guidance: prompt?.guidance,
      question: draft,
      label,
      conversationId: targetView.id,
      editTurnId: editing?.id,
      file: excerpt ? selection?.file : source !== undefined ? file : undefined,
      activityFile: excerpt ? selection?.file : file,
      source,
      selection: excerpt,
      exampleId: mode === 'concept' || activeOj ? undefined : exampleId,
      includeEvidence: mode !== 'concept' && hasCurrentRun && (!activeOj || mode === 'diagnostics' || Boolean(localSample)),
      runEvidenceId: localSample,
      oj: activeOj && (mode === 'concept' || mode === 'diagnostics' || localSample ? { problem: activeOj.problem } : activeOj),
    };
    if (activeOj && mode !== 'concept' && (confirmed || (ojDraft && refreshProblem.current === ojDraft))) {
      request.refreshProblem = true;
      refreshProblem.current = undefined;
    }

    const task: PendingRequest = {
      id,
      file: request.file ?? file,
      title: ojDraft?.title,
      source,
      scope: targetScope,
      draft: lastDraft.current,
      restore: editing ? { view, edit: editing, question: draft, selection } : undefined,
    };
    pending.current = task;
    setActivePending({ id, scope: targetScope, file: task.file, title: task.title });
    setCheckedSample(undefined);

    const previousTurns = editing ? view.turns.slice(0, editingIndex).filter(turn => turn.state === 'done') : targetView.turns;
    updateView(targetScope, () => ({
      id: targetView.id,
      turns: [
        ...previousTurns,
        {
          id,
          label,
          question: draft,
          mode,
          reply: '',
          code: tutorCode(request),
          runEvidenceId: localSample,
          submissionId: request.oj?.submissionId,
          state: 'streaming',
        },
      ],
    }));

    setShowStarters(false);
    resetDraftFields();

    const result = await api.tutorAsk(request);
    if (result.ok || pending.current?.id !== id) return;

    const expiredProblem =
      activeOj && !editing && (result.code === 'OJ_PROBLEM_EXPIRED' || /请重新打开 OJ 题面/.test(result.error));
    if (expiredProblem) {
      clearPendingState();
      updateView(targetScope, current => ({ ...current, turns: current.turns.filter(turn => turn.id !== id) }));
      const original = prompt
        ? question
        : mode === 'diagnostics'
          ? `/报错 ${draft}`
          : mode === 'revision'
            ? `/修改 ${draft}`
            : draft;
      setOmitCode(request.source === undefined && !excerpt);
      setSelection(selection);
      setCheckedSample(localSample);
      setQuestion(original);
      setLookup({
        ref: activeOj.problem,
        message: '原题面已失效，重新查到后请确认。',
        waiting: { text: original, prompt },
      });
      return;
    }
    endFailed(task, result.error);
  }

  function retryTurn(turn: Turn) {
    if (blocked || archived) return;
    if (turn.mode === 'chat') {
      void send({ label: turn.label, question: turn.question, display: turn.label, guidance: 'explore' });
      return;
    }
    const prefix = turn.mode === 'concept' ? '/概念 ' : turn.mode === 'diagnostics' ? '/报错 ' : turn.mode === 'revision' ? '/修改 ' : '';
    setQuestion(`${prefix}${turn.question}`);
    composer.current?.focus();
  }

  return (
    <aside className="tutor-panel" hidden={!open} aria-label="教学 AI 侧栏">
      <div className="panel-heading tutor-heading">
        <span>
          <Bot size={16} />
          教学 AI
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="icon-button"
          aria-label="配置 AI 模型"
          title="配置 AI 模型"
          disabled={blocked}
          onClick={() => {
            setHistoryOpen(false);
            openConfig();
          }}
        >
          <Settings2 size={15} />
        </button>
        <button type="button" className="icon-button" aria-label="关闭 AI 侧栏" onClick={onClose}>
          <X size={16} />
        </button>
      </div>

      {configOpen ? (
        <TutorConfigForm
          api={api}
          config={config}
          selectedSample={selectedSample}
          error={error}
          onError={setError}
          onDirtyChange={dirty => {
            configDirtyRef.current = dirty;
          }}
          onSavingChange={setSavingConfig}
          onSaved={nextConfig => {
            if (
              config?.endpoint !== nextConfig.endpoint ||
              config?.model !== nextConfig.model ||
              config?.protocol !== nextConfig.protocol
            ) {
              setConversations({});
              setEditing(undefined);
              setOmitCode(false);
            }
            setConfig(nextConfig);
            setConfigOpen(false);
            if (selectedSample) requestAnimationFrame(() => composer.current?.focus());
          }}
          onCancel={() => {
            setError('');
            setConfigOpen(false);
          }}
        />
      ) : historyOpen ? (
        <TutorHistory
          key={scope}
          api={api}
          problem={ojContext?.problem}
          selected={view.id}
          onOpen={openConversation}
          onClose={() => setHistoryOpen(false)}
        />
      ) : (
        <>
          <div className="tutor-session">
            <span title={archived?.context || (config?.model ? `问题和所选上下文发往 ${config.endpoint}` : undefined)}>
              {archived?.context || config?.model || '未配置模型'}
            </span>
            <div className="tutor-session-actions">
              <button
                type="button"
                className="icon-button"
                aria-label="历史对话"
                title="历史对话"
                disabled={blocked}
                onClick={() => setHistoryOpen(true)}
              >
                <History size={15} />
              </button>
              {archived ? (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="返回当前对话"
                  title="返回当前对话"
                  disabled={blocked}
                  onClick={() => {
                    setArchived(undefined);
                    setError('');
                  }}
                >
                  <ArrowLeft size={15} />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="新建对话"
                    title="新建对话"
                    disabled={blocked}
                    onClick={startNew}
                  >
                    <Plus size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="清空对话"
                    title="清空对话"
                    disabled={blocked || !view.turns.length}
                    onClick={() => void clearConversation()}
                  >
                    <Trash2 size={14} />
                  </button>
                </>
              )}
            </div>
          </div>

          {runningElsewhere && activePending && (
            <div className="tutor-bg-status" role="status">
              <LoaderCircle size={13} className="spin" aria-hidden="true" />
              <span>另一对话（{activePending.file || activePending.title || '其他会话'}）仍在后台生成</span>
              {activePending.file && onSwitchFile && (
                <button type="button" className="secondary" onClick={() => onSwitchFile(activePending.file!)}>
                  返回查看
                </button>
              )}
              <button
                type="button"
                className="secondary"
                onClick={() => void api.tutorCancel(activePending.id)}
              >
                停止
              </button>
            </div>
          )}

          <div className="tutor-transcript" ref={transcript} aria-label="AI 对话">
            {!view.turns.length && !config?.model && (
              <div className="tutor-empty">
                <button type="button" className="secondary" onClick={openConfig}>
                  配置模型
                </button>
              </div>
            )}
            {!view.turns.length && config?.model && !archived && (
              <button type="button" className="tutor-reattach tutor-adaptive-banner" onClick={onLearning}>
                {adaptive ? '已启用行为辅导 · 查看学习记录' : '根据最近的编辑和检查调整提示 · 去设置开启'}
              </button>
            )}
            {view.turns.map(turn => (
              <TutorTurnCard
                key={turn.id}
                turn={turn}
                theme={theme}
                activeFile={file}
                archived={Boolean(archived)}
                blocked={blocked}
                onEdit={editTurn}
                onRetry={retryTurn}
                onOpenConfig={openConfig}
                onAddInput={onAddInput}
                onPreview={onPreview}
              />
            ))}
          </div>

          {archived ? (
            <TutorArchiveResume
              archived={archived}
              clearing={clearing}
              blocked={blocked}
              error={error}
              onContinue={() => void continueArchived()}
            />
          ) : (
            <TutorComposer
              api={api}
              open={open}
              config={config}
              file={file}
              ojAccountRevision={ojAccountRevision}
              blocked={blocked}
              running={runningHere}
              clearing={clearing}
              editing={editing}
              question={question}
              error={error}
              selection={selection}
              omitCode={omitCode}
              availableSample={availableSample}
              selectedSample={selectedSample}
              sampleMismatch={sampleMismatch}
              ojDraft={ojDraft}
              includeOj={includeOj}
              ojContextActive={Boolean(ojContext)}
              checkedId={checkedId}
              conceptDraft={conceptDraft}
              showPrompts={showPrompts}
              prompts={prompts}
              canContinue={canContinue}
              showStarters={showStarters}
              lastTurn={last}
              verifyLabel={verifyLabel}
              commands={commands}
              incompleteCommand={incompleteCommand}
              lookup={lookup}
              offerLookup={offerLookup}
              lookupRef={lookupRef}
              hasWaitingSend={Boolean(waiting)}
              composerRef={composer}
              onQuestionChange={setQuestion}
              onSend={(p, c) => void send(p, c)}
              onCancelStream={() => {
                if (pending.current) void api.tutorCancel(pending.current.id);
              }}
              onCancelEdit={cancelEdit}
              onPrepareSampleDraft={prepareSampleDraft}
              onToggleStarters={() => setShowStarters(value => !value)}
              onToggleIncludeOj={checked => {
                setIncludeOj(checked);
                setSkipLookup(!checked);
                setLookup(undefined);
                setShowStarters(false);
              }}
              onRemoveCode={() => {
                setSelection(undefined);
                setOmitCode(true);
                setCheckedSample(undefined);
              }}
              onReattachCode={() => {
                setOmitCode(false);
                setError('');
              }}
              onToggleSample={checked => setCheckedSample(checked ? availableSample : undefined)}
              onOpenLookup={() => setLookup({})}
              onLookupQuery={id => setLookup(current => ({ ...current, ref: { id } }))}
              onLookupConfirm={problem => {
                const same = ojDraft && ojProblemKey(ojDraft.context.problem) === ojProblemKey(problem.ref);
                const draft: OjTutorDraft = {
                  context: same ? ojDraft.context : { problem: problem.ref },
                  title: problem.title,
                  problemId: problem.problemId,
                  accepted: same ? ojDraft.accepted : undefined,
                  hasSample: problem.samples.length > 0,
                };
                refreshProblem.current = draft;
                setBinding({ file, draft });
                setIncludeOj(true);
                setSkipLookup(false);
                setLookup(undefined);
                setError('');
                setShowStarters(true);
                if (waiting) void send(waiting.prompt, draft);
                else composer.current?.focus();
              }}
              onLookupSkip={() => {
                setLookup(undefined);
                setSkipLookup(true);
                if (waiting) {
                  setIncludeOj(false);
                  void send(waiting.prompt, null);
                }
              }}
            />
          )}
        </>
      )}
    </aside>
  );
}
