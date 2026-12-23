import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { OjProblemRef, OjReceipt } from '../../shared/oj';
import type { AppContext } from './context';

export function registerOjIPC(ctx: AppContext): void {
  async function trackSubmission(ref: OjProblemRef, request: () => Promise<OjReceipt>): Promise<OjReceipt> {
    const revision = ctx.accountRevision;
    const receipt = await request();
    const row = receipt.submission;
    if (revision === ctx.accountRevision && ctx.oj.account() && row && !row.pending) {
      let title = '';
      try {
        title = ctx.oj.tutorProblem(ref).title;
      } catch {
        // Problem may have left the in-memory cache; title is optional for profile counting.
      }
      ctx.observations.profiles.submission(row.id, row.accepted, title);
    }
    return receipt;
  }

  ctx.handle('oj:account', () => ctx.oj.account());
  ctx.handle('oj:login', (username, password) => ctx.oj.login(username, password));
  ctx.handle('oj:logout', () => ctx.oj.logout());
  ctx.handle('oj:problems', (page, search) => ctx.oj.problems(page, search));
  ctx.handle('oj:contests', () => ctx.oj.contests());
  ctx.handle('oj:contest', async id => {
    const contest = await ctx.oj.contest(id);
    await ctx.rememberProblemHistory(contest.rows.map(row => row.ref));
    return contest;
  });
  ctx.handle('oj:problem', async ref => {
    const problem = await ctx.oj.problem(ref);
    await ctx.rememberProblemHistory([problem.ref]);
    return problem;
  });
  ctx.handle('oj:image', file => ctx.oj.image(file));
  ctx.handle('oj:prepare', ref => ctx.oj.prepare(ref));
  ctx.handle('oj:submit', (ref, language, source, verification) =>
    trackSubmission(ref, () => ctx.oj.submit(ref, language, source, verification)),
  );
  ctx.handle('oj:submissions', ref => ctx.oj.submissions(ref));
  ctx.handle('oj:follow', ref => trackSubmission(ref, () => ctx.oj.follow(ref)));
  ctx.handle('oj:details', id => ctx.oj.details(id));

  ctx.handle('oj:workspace', async () => {
    ctx.assertIdle();
    if (ctx.workspace) return ctx.workspaceInfo();
    const root = path.join(ctx.store.root, 'OJ 练习');
    await fs.mkdir(root, { recursive: true });
    return ctx.workspace ? ctx.workspaceInfo() : ctx.activateWorkspace(root);
  });
}
