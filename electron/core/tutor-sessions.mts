import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, rmSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { SessionManager, type SessionEntry } from '@earendil-works/pi-coding-agent';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { TutorArchiveItem, TutorConversation, TutorMessage, TutorRequest, TutorTurn, TutorUsage, SandboxCheck } from '../../shared/types.js';
import { confusion, type PreviousGuide } from './pedagogy.js';
import type { OjTutorContext } from '../../shared/oj.js';
import { ojLabel, ojProblemKey } from '../../shared/oj.js';
import { tutorCode } from '../../shared/tutor.js';
import type { ScaffoldState } from './scaffolding.js';

interface Scope { cwd: string; oj?: { problem: string; account: string | null } }
const scopeKey = (scope: Scope) => createHash('sha256').update(JSON.stringify(scope)).digest('hex');
const scopeKeyPattern = /^[a-f0-9]{64}$/;
const storage = (root: string) => path.join(root, 'tutor-sessions');
const turnMeta = 'codementor-turn';
type ReplyDetails = Pick<TutorTurn, 'deadlockEscape' | 'posture' | 'codeShape' | 'evidenceState' | 'thinking' | 'checks' | 'choices' | 'suggestedInput' | 'observation' | 'profileIncluded' | 'profileRuleVersion'> & { scaffold?: ScaffoldState };
type TurnMeta = ReplyDetails & Pick<TutorTurn, 'question' | 'mode' | 'code' | 'submissionId'> & {
  prompt?: string;
  includesSource?: boolean;
  ojProblemSig?: string;
  cacheKey?: string;
};
type SavedTurn = TutorTurn & Pick<TurnMeta, 'prompt' | 'includesSource' | 'ojProblemSig' | 'cacheKey' | 'scaffold'>;
const historyBytes = 48_000;
const title = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 80);

export function tutorUsage({ usage, durationMs }: AssistantMessage): TutorUsage | undefined {
  if (!usage) return;
  // Pi separates cached input from fresh input. Reasoning is already part of output.
  const input = usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  const output = usage.output;
  if (!Number.isSafeInteger(input) || !Number.isSafeInteger(output) || input < 0 || output < 0 || input + output === 0) return;
  return {
    input, output, reasoning: usage.reasoning,
    tokensPerSecond: durationMs && durationMs > 0 ? output * 1000 / durationMs : undefined,
  };
}

function readTurns(entries: SessionEntry[]): SavedTurn[] {
  const turns: SavedTurn[] = [];
  for (const [index, entry] of entries.entries()) {
    if (entry.type !== 'message' || entry.message.role !== 'user' || typeof entry.message.content !== 'string') continue;
    const metadata = entries[index - 1];
    const answer = entries[index + 1];
    if (metadata?.type !== 'custom' || metadata.customType !== turnMeta ||
        answer?.type !== 'message' || answer.message.role !== 'assistant') continue;
    const data = metadata.data as TurnMeta | undefined;
    if (typeof data?.question !== 'string' || typeof data.mode !== 'string') continue;
    const reply = answer.message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('');
    turns.push({ id: entry.id, label: entry.message.content, question: data.question, mode: data.mode, code: data.code, reply,
      usage: tutorUsage(answer.message), checks: data.checks, scaffold: data.scaffold,
      deadlockEscape: data.deadlockEscape, posture: data.posture, codeShape: data.codeShape, evidenceState: data.evidenceState,
      choices: data.choices, suggestedInput:data.suggestedInput, submissionId: data.submissionId,
      observation: typeof data.observation === 'string' ? data.observation : undefined,
      thinking: typeof data.thinking === 'string' ? data.thinking : undefined,
      prompt: data.prompt, ojProblemSig: data.ojProblemSig, includesSource: data.includesSource, cacheKey: data.cacheKey });
  }
  return turns;
}

// Never mutate the archive when replaying history with adaptation off.
function withoutLearning(prompt: string) {
  try {
    const data = JSON.parse(prompt);
    if (data && typeof data === 'object' && Object.hasOwn(data, 'learning')) {
      delete data.learning;
      return JSON.stringify(data);
    }
  } catch { /* Legacy plain-text user message. */ }
  return prompt;
}

function recentMessages(turns: SavedTurn[], currentPrompt: string, file?: string) {
  const messages: TutorMessage[] = [];
  let bytes = Buffer.byteLength(currentPrompt);
  let previousSource: string | undefined;
  let previousProblem: string | undefined;
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    if (!turn.reply) continue;
    const prompt = turn.prompt ?? turn.label.slice(0, 3000);
    const reply = turn.prompt === undefined ? turn.reply.slice(0, 3000) : turn.reply;
    bytes += Buffer.byteLength(prompt) + Buffer.byteLength(reply) + 64;
    if (bytes > historyBytes) break;
    previousProblem ??= turn.ojProblemSig;
    if (previousSource === undefined && turn.includesSource && turn.code?.file === file) previousSource = turn.code?.text;
    messages.push({ role: 'assistant', text: reply }, { role: 'user', text: prompt });
  }
  return { history: messages.reverse(), previousSource, previousProblem };
}

// Restoring either snapshot may push the other out of the history window.
export function planMessages(turns: SavedTurn[], request: TutorRequest, context: { code?: string; oj?: OjTutorContext }) {
  const problem = context.oj?.problem;
  const sig = problem && createHash('sha256').update(JSON.stringify([ojProblemKey(problem.ref), problem.problemId,
    problem.title, problem.limits, problem.statement, problem.samples])).digest('hex');
  let reuseSource = request.mode === 'chat' && !!context.code;
  let reuseProblem = !!problem && !request.refreshProblem;
  for (;;) {
    const prompt = JSON.stringify({
      ...context,
      ...(reuseSource && { code: undefined, codeRef: 'previous' }),
      ...(reuseProblem && problem && { oj: { ...context.oj, problem: {
        ref: problem.ref, problemId: problem.problemId, title: problem.title, problemRef: 'previous',
      } } }),
    });
    const recent = recentMessages(turns, prompt, request.file);
    if (reuseSource && recent.previousSource !== context.code) { reuseSource = false; continue; }
    if (reuseProblem && recent.previousProblem !== sig) { reuseProblem = false; continue; }
    return { prompt, history: recent.history, reuseSource, ojProblemSig: reuseProblem ? undefined : sig };
  }
}

// Require the worker's completed command report, excluding termination and timeouts.
export function matchingCheck(items: SandboxCheck[] | undefined, check: SandboxCheck) {
  if (check.code || check.hiddenTest || !items) return;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item.code && !item.hiddenTest && item.mode === check.mode &&
      item.stdin === check.stdin && (item.line ?? 0) === (check.line ?? 0) &&
      item.result && /\[沙盒命令退出码 (?!137\]|152\])\d+\]$/.test(item.result)) return item;
  }
}

export class TutorSessions {
  private readonly directory: string;
  readonly key: string;
  constructor(root: string, private readonly scope: Scope) {
    this.key = scopeKey(scope);
    this.directory = path.join(storage(root), this.key);
  }

  async remember() {
    if (!this.scope.oj) return;
    const files = await fs.readdir(this.directory).catch(() => []);
    if (!files.some(name => name.endsWith('.jsonl'))) return;
    const { cwd, oj: { problem } } = this.scope;
    await fs.writeFile(path.join(this.directory, 'scope.json'), JSON.stringify({ cwd, problem }), { flag: 'wx' })
      .catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  }

  private static async fromArchive(root: string, key: string, account: string | null) {
    if (typeof key !== 'string' || !scopeKeyPattern.test(key)) return;
    const directory = path.join(storage(root), key);
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    const file = entries.find(entry => entry.isFile() && entry.name.endsWith('.jsonl'));
    if (!file) return;
    const metadata = entries.some(entry => entry.isFile() && entry.name === 'scope.json');
    let scope: Scope;
    try {
      if (metadata) {
        const { cwd, problem } = JSON.parse(await fs.readFile(path.join(directory, 'scope.json'), 'utf8')) as { cwd: string; problem: string };
        if (typeof cwd !== 'string' || typeof problem !== 'string') return;
        const anonymous = { cwd, oj: { problem, account: null } };
        scope = scopeKey(anonymous) === key ? anonymous : { cwd, oj: { problem, account } };
      } else {
        const cwd = SessionManager.open(path.join(directory, file.name), directory).getHeader()?.cwd;
        if (!cwd) return;
        scope = { cwd };
      }
      if (scopeKey(scope) !== key) return;
    } catch { return; }
    return new TutorSessions(root, scope);
  }

  static async archive(root: string, account: string | null, current?: TutorSessions): Promise<TutorArchiveItem[]> {
    const dirs = await fs.readdir(storage(root), { withFileTypes: true }).catch(() => []);
    const results = await Promise.all(dirs.filter(dir => dir.isDirectory()).map(async dir => {
      const session = dir.name === current?.key ? current : await this.fromArchive(root, dir.name, account);
      if (!session) return [];
      const project = session.scope.cwd === root ? '无工程' : path.basename(session.scope.cwd);
      const problem = session.scope.oj?.problem;
      const position = /^c(\d+)-(\d+)$/.exec(problem ?? '');
      const context = position ? `${project} · 竞赛 #${position[1]} ${ojLabel({ contestId: Number(position[1]), index: Number(position[2]) })}`
        : problem ? `${project} · OJ #${problem.slice(1)}` : project;
      const copyFromGuest = account !== null && session.scope.oj?.account === null;
      return (await session.list()).map(item => ({ ...item, scopeKey: session.key, context, cwd: session.scope.cwd, problemKey: problem, copyFromGuest }));
    }));
    return results.flat().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  static async openArchive(root: string, account: string | null, item: Pick<TutorArchiveItem, 'id' | 'scopeKey'>, current?: TutorSessions) {
    const active = item?.scopeKey === current?.key && current !== undefined;
    const sessions = active ? current : await this.fromArchive(root, item?.scopeKey, account);
    if (!sessions) throw new Error('找不到这段对话，或需要登录原 OJ 账号。');
    return { conversation: sessions.open(item.id), active };
  }

  async list() {
    return (await SessionManager.list(this.scope.cwd, this.directory)).map(session => ({
      id: session.id, title: session.name || title(session.firstMessage) || '对话', updatedAt: session.modified.toISOString(),
    }));
  }

  open(id: string): TutorConversation {
    const session = this.get(id);
    const turns = readTurns(session.getBranch()).map(({ id, label, question, mode, code, reply, thinking, usage, checks, scaffold, observation, choices, suggestedInput, submissionId, deadlockEscape, posture, codeShape, evidenceState }) =>
      ({ id, label, question, mode, code, reply, thinking, usage, checks, stage: scaffold?.stage, deadlockEscape, posture, codeShape, evidenceState, observation, choices, suggestedInput, submissionId }));
    return { id, turns };
  }

  clear(id: string) {
    unlinkSync(this.get(id).getSessionFile()!);
  }

  copyGuestConversation(id: string, guest: TutorSessions) {
    if (!this.scope.oj?.account || guest.scope.oj?.account !== null ||
        guest.scope.oj.problem !== this.scope.oj.problem || guest.scope.cwd !== this.scope.cwd) {
      throw new Error('只能复制本工程同一道题的未登录对话。');
    }
    const copy = SessionManager.forkFrom(guest.get(id).getSessionFile()!, this.scope.cwd, this.directory);
    return this.open(copy.getSessionId());
  }

  branch(request: TutorRequest, includeLearning: boolean) {
    const session = request.conversationId === undefined ? undefined : this.get(request.conversationId);
    const previousLeaf = session?.getLeafId();
    const branch = session?.getBranch() ?? [];
    const editing = request.editTurnId !== undefined;
    const editIndex = editing ? branch.findIndex(entry => entry.id === request.editTurnId) : -1;
    if (editing) {
      const entry = branch[editIndex];
      const meta = branch[editIndex - 1];
      if (entry?.type !== 'message' || entry.message.role !== 'user' ||
          meta?.type !== 'custom' || meta.customType !== turnMeta || (meta.data as TurnMeta | undefined)?.mode !== request.mode) {
        throw new Error('找不到可编辑的提问。');
      }
    }
    const forkPoint = editing ? branch[editIndex - 1].parentId : null;
    const turns = readTurns(editing ? branch.slice(0, editIndex - 1) : branch)
      .filter(turn => (turn.mode === 'concept') === (request.mode === 'concept'));
    if (!includeLearning) {
      for (const turn of turns) if (turn.prompt) turn.prompt = withoutLearning(turn.prompt);
    }
    const parent = turns.at(-1);
    function previousContext(key: string, codeHash?: string): PreviousGuide | undefined {
      if (!parent || parent.scaffold?.key !== key || parent.scaffold.lastCodeHash !== codeHash) return;
      let consecutiveConfused = 0;
      for (let i = turns.length - 1; i >= 0; i--) {
        const turn = turns[i];
        if (turn.scaffold?.key !== key || turn.scaffold.lastCodeHash !== codeHash || !confusion(turn)) break;
        consecutiveConfused++;
      }
      return { posture: parent.posture, stage: parent.scaffold.stage, sameBugTurns: parent.scaffold.sameBugTurns,
        consecutiveConfused, reply: parent.reply };
    }
    function findSandboxCheck(key: string, codeHash: string | undefined, check: SandboxCheck) {
      if (!codeHash) return;
      for (let i = turns.length - 1; i >= 0; i--) {
        const turn = turns[i];
        if (turn.scaffold?.key !== key || turn.scaffold.lastCodeHash !== codeHash) continue;
        const hit = matchingCheck(turn.checks, check);
        if (hit) return hit;
      }
    }
    return { session, previousLeaf, editing, forkPoint, turns, previousContext, findSandboxCheck };
  }

  prepare(request: TutorRequest, context: { code?: string; oj?: OjTutorContext },
    branch: ReturnType<TutorSessions['branch']>) {
    const { session, previousLeaf, editing, forkPoint, turns } = branch;
    const cacheKey = !session || editing ? randomUUID() : turns.at(-1)?.cacheKey ?? session.getSessionId();
    const { prompt, history, reuseSource, ojProblemSig } = planMessages(turns, request, context);
    return {
      cacheKey,
      prompt,
      history,
      previousScaffold: (key: string) => {
        for (let i = turns.length - 1; i >= 0; i--) {
          const state = turns[i].scaffold;
          if (state?.key === key) return state;
        }
      },
      save: (answer: AssistantMessage, reply: string, details: ReplyDetails) => {
        const previous = session && this.get(session.getSessionId());
        if (previous && previous.getLeafId() !== previousLeaf) throw new Error('对话已更新，请重新打开后再发送。');
        const target = !previous || editing && !forkPoint
          ? SessionManager.create(this.scope.cwd, this.directory, { parentSession: previous?.getSessionFile() })
          : previous;
        try {
          if (forkPoint) target.createBranchedSession(forkPoint);
          const label = request.label?.trim() || request.question.trim() || '教学请求';
          if (editing) target.appendSessionInfo('编辑 · ' + title(label));
          target.appendCustomEntry(turnMeta, {
            question: request.question.trim(), mode: request.mode, code: tutorCode(request), prompt, cacheKey, ojProblemSig, ...details,
            submissionId: request.oj?.submissionId,
            includesSource: request.mode !== 'selection' && request.source !== undefined && !reuseSource,
          } satisfies TurnMeta);
          const turnId = target.appendMessage({ role: 'user', content: label, timestamp: Date.now() });
          target.appendMessage({ ...answer, content: [{ type: 'text', text: reply }] });
          return { conversationId: target.getSessionId(), turnId };
        } catch (error) {
          const file = target?.getSessionFile();
          if (file && target?.getSessionId() !== session?.getSessionId()) {
            try { rmSync(file, { force: true }); } catch { /* Preserve the original write error. */ }
          }
          throw error;
        }
      },
    };
  }

  private get(id: string) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) throw new Error('无效的对话编号。');
    const file = SessionManager.findById(this.scope.cwd, id, this.directory);
    if (!file) throw new Error('此处没有找到这段对话。');
    return SessionManager.open(file, this.directory);
  }
}
