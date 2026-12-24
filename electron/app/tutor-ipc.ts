import { dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import { ojProblemKey, type OjProblemRef } from '../../shared/oj';
import type { TutorArchiveItem, TutorConfigUpdate, TutorRequest } from '../../shared/types';
import { activityKey } from '../core/learning';
import { caseScope } from '../core/sample-cases';
import { conceptRoute } from '../core/tutor-policy';
import { hashText } from '../core/workspace';
import type { AppContext } from './context';

export function registerTutorIPC(ctx: AppContext): void {
  ctx.handle('tutor:config', (input?: TutorConfigUpdate) =>
    input === undefined ? ctx.tutorConfig.status() : ctx.tutorConfig.update(input),
  );

  ctx.handle('tutor:history', async (problem?: OjProblemRef) => {
    const guard = ctx.captureSessionGuard(problem);
    const sessions = await ctx.getTutorSessions(problem);
    const history = await sessions.list();
    guard.assertCurrent('会话已切换，请重试。');
    return history;
  });

  ctx.handle('tutor:open', async (id: string, problem?: OjProblemRef) => (await ctx.getTutorSessions(problem)).open(id));

  ctx.handle('tutor:archive', async (problem?: OjProblemRef) => {
    const account = ctx.oj.account();
    const current = await ctx.getTutorSessions(problem).catch(() => undefined);
    const TutorSessions = await ctx.loadTutorSessions();
    const archived = await TutorSessions.archive(ctx.store.root, account, current);
    if (account !== ctx.oj.account()) throw new Error('OJ 账号已切换，请重新打开历史。');
    return archived;
  });

  ctx.handle('tutor:archive-open', async (item: Pick<TutorArchiveItem, 'id' | 'scopeKey'>, problem?: OjProblemRef) => {
    const guard = ctx.captureSessionGuard();
    const current = await ctx.getTutorSessions(problem).catch(() => undefined);
    const TutorSessions = await ctx.loadTutorSessions();
    const result = await TutorSessions.openArchive(ctx.store.root, guard.account, item, current);
    guard.assertCurrent('会话已切换，请重新打开历史。');
    return result;
  });

  ctx.handle(
    'tutor:archive-resume',
    async (item: Pick<TutorArchiveItem, 'id' | 'scopeKey' | 'copyFromGuest'>, ref?: OjProblemRef, fileId?: number) => {
      const guard = ctx.captureSessionGuard();
      const cwd = guard.opened?.root ?? ctx.store.root;
      const TutorSessions = await ctx.loadTutorSessions();
      guard.assertCurrent('会话已切换，请重新打开历史。');

      const copy = item.copyFromGuest === true;
      if (copy && (!guard.account || !ref)) throw new Error('请登录 OJ 后再复制未登录对话。');

      // Match the exact archive owner and task before loading anything from the OJ.
      const source = new TutorSessions(ctx.store.root, {
        cwd,
        ...(ref ? { oj: { problem: ojProblemKey(ref), account: copy ? null : guard.account } } : {}),
      });
      if (source.key !== item.scopeKey) {
        throw new Error('请切换到上方的原工程，并确认 OJ 登录状态与原对话一致。');
      }
      if (!ref) return { conversation: source.open(item.id) };

      const problem = await ctx.oj.restoreTutorProblem(ref);
      guard.assertCurrent('会话已切换，请重新打开历史。');
      if (ojProblemKey(problem.ref) !== ojProblemKey(ref)) throw new Error('原题编号与返回的题面不符。');
      if (fileId && problem.problemId && fileId !== problem.problemId) {
        throw new Error(`当前文件是 #${fileId}，请切换到原题 #${problem.problemId} 的解题文件后继续。`);
      }

      const destination = copy ? new TutorSessions(ctx.store.root, ctx.sessionScope(problem.ref)) : source;
      const conversation = copy ? destination.copyGuestConversation(item.id, source) : source.open(item.id);
      if (copy) await destination.remember();
      guard.assertCurrent('会话已切换，请重新打开历史。');

      return {
        conversation,
        problem: { ref: problem.ref, problemId: problem.problemId, title: problem.title, hasSample: Boolean(problem.samples.length) },
      };
    },
  );

  ctx.handle('tutor:clear', async (id: string, problem?: OjProblemRef) => {
    const guard = ctx.captureSessionGuard(problem);
    const sessions = await ctx.getTutorSessions(problem);
    if (ctx.tutor?.busy || !guard.isCurrent()) throw new Error('请等待当前操作结束。');
    sessions.open(id);

    const decision = await dialog.showMessageBox(ctx.window, {
      type: 'warning',
      title: '清空对话',
      message: '要清空当前对话吗？',
      detail: '这段对话将从本机历史中删除。',
      buttons: ['取消', '清空对话'],
      defaultId: 0,
      cancelId: 0,
    });
    if (decision.response !== 1) return false;
    if (ctx.tutor?.busy || !guard.isCurrent()) throw new Error('会话已切换，请重试。');
    sessions.clear(id);
    return true;
  });

  ctx.handle('tutor:ask', async (request: TutorRequest) => {
    const connection = ctx.tutorConfig.connection();
    const guard = ctx.captureSessionGuard();
    const service = await ctx.getTutor().catch(() => {
      throw new Error('无法加载 Pi，请检查 IDE 安装。');
    });

    if (request?.oj !== undefined && !request.oj?.problem) {
      throw new Error('无效的 OJ 教学上下文。');
    }
    const sessions = await ctx.getTutorSessions(request?.oj?.problem);
    guard.assertCurrent('会话已切换，请重新提问。');

    const problem = request.oj && ctx.oj.tutorProblem(request.oj.problem);
    const key = problem
      ? `oj:${problem.problemId ?? ojProblemKey(problem.ref)}`
      : activityKey(request.activityFile ?? request.file);

    if (request.mode === 'concept') {
      const route = conceptRoute(request.question, request.activityFile ?? request.file, Boolean(problem) || key.startsWith('oj:'));
      if (route === 'reject') throw new Error('请改问具体概念，或去掉 /概念 后使用常规问答或 /修改。');
      if (route === 'chat') {
        if (request.editTurnId) throw new Error('请新发一条题目提问。');
        request = {
          id: request.id,
          question: request.question,
          conversationId: request.conversationId,
          activityFile: request.activityFile ?? request.file,
          oj: request.oj && { problem: request.oj.problem },
          mode: 'chat',
          guidance: 'explore',
          label: request.question,
        };
      }
    }

    const queryId = randomUUID();
    const trace =
      request.mode === 'concept' || request.editTurnId ? undefined : ctx.learning.tutor(key, request.conversationId, queryId);
    const adaptive = ctx.store.value.adaptiveTutor !== false && request.mode !== 'concept';
    const level = adaptive ? ctx.observations.profiles.data.level : undefined;
    const query = ctx.observations.beginQuery(key, request.mode, queryId, Boolean(request.runEvidenceId), request, level);
    const evidence =
      request.runEvidenceId && guard.opened && request.file
        ? ctx.samples.find(caseScope(guard.account, guard.opened.root, request.file), request.runEvidenceId, ctx.store.value)
        : ctx.runState.latestEvidence;

    try {
      await service.ask(
        request,
        guard.opened,
        connection,
        sessions,
        event => {
          if (event.kind === 'done') {
            event.queryId = queryId;
            if (event.suggestion) event.retryCaseId = query.retryCaseId;
          }
          query.emit(event);
          if (event.kind === 'done') trace?.reply(event.conversationId);
          ctx.send('tutor:event', event);
        },
        request?.includeEvidence === true ? evidence : undefined,
        request?.oj === undefined ? undefined : () => ctx.oj.tutorContext(request.oj!),
        trace,
        hashText(JSON.stringify([guard.account, key, ctx.store.value.adaptiveTutor !== false])),
        {
          adaptive,
          level,
          semanticGuardrail: ctx.store.value.semanticGuardrail === true,
          flags: query.flags,
          summary: info =>
            adaptive && guard.revision === ctx.accountRevision && ctx.store.value.adaptiveTutor !== false
              ? ctx.observations.profiles.summary(Date.now(), info)
              : '',
        },
      );
    } catch (error) {
      query.emit({ kind: 'error', message: '提问未完成', id: request.id });
      throw error;
    }
  });

  ctx.handle('tutor:cancel', async (id: string) => {
    if (typeof id === 'string') (await ctx.getTutor()).cancel(id);
  });
}
