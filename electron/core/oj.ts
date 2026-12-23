import { CookieJar } from 'tough-cookie';
import {
  OJ_HOME,
  ojLabel,
  ojProblemKey,
  type OjContent,
  type OjContestRow,
  type OjLanguage,
  type OjProblem,
  type OjProblemRef,
  type OjReceipt,
  type OjSubmission,
  type OjTutorContext,
  type OjTutorRef,
} from '../../shared/oj';
import { CodedError } from '../../shared/result';
import { stripCCommentsAndLiterals } from './code-readiness';
import {
  attr,
  byId,
  cells,
  children,
  elements,
  hasAttr,
  hasClass,
  hasImageNode,
  isElement,
  label,
  link,
  mainOf,
  pageMessage,
  picturePath,
  plain,
  positive,
  problemQuery,
  problemRef,
  problemRows,
  sameProblem,
  statementContent,
  statusRows,
  within,
  type Element,
} from './oj-html';

const MAX_PROBLEM_ID = 999_999_999;
const MAX_CONTEST_INDEX = 9_999;
const MAX_HTML_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 1024 * 1024;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_REDIRECT_HOPS = 5;

function parseProblemTarget(input: OjProblemRef): OjProblemRef {
  if (input && typeof input === 'object') {
    if ('id' in input && Number.isInteger(input.id) && input.id >= 1 && input.id <= MAX_PROBLEM_ID) {
      return { id: input.id };
    }
    if (
      'contestId' in input &&
      Number.isInteger(input.contestId) &&
      input.contestId >= 1 &&
      input.contestId <= MAX_PROBLEM_ID &&
      Number.isInteger(input.index) &&
      input.index >= 0 &&
      input.index <= MAX_CONTEST_INDEX
    ) {
      return { contestId: input.contestId, index: input.index };
    }
  }
  throw new Error('无效的 OJ 题号。');
}

const createSession = () => ({
  jar: new CookieJar(),
  account: null as string | null,
  contestProblemIds: new Map<number, Map<string, number>>(),
});

type Session = ReturnType<typeof createSession>;
type SubmissionWatch = { ref: OjProblemRef; language: OjLanguage; before: number; id?: number };
type Form = { action: URL; fields: URLSearchParams; controls: Element[] };

const FORM_CONTROLS = new Set(['input', 'select', 'textarea', 'button', 'img']);
const VERIFICATION_NAME_RE = /^(?:vcode|verifycode|captcha|verification_code)$/i;
const BLOCK_TAG_RE = /^(p|div|br|pre|li|tr|td|th|blockquote|h[3-6])$/;

function statementText(node: OjContent): string {
  if (typeof node === 'string') return node;
  if ('image' in node) return node.alt ? `[题图：${node.alt}]` : '[题图]';
  const text = node.children.map(statementText).join('');
  return BLOCK_TAG_RE.test(node.tag) ? `${text}\n` : text;
}

// Limit removal to recognizable reference programs; trailing constraints belong to the problem.
function cleanHint(text: string): string {
  const marker =
    /Here is a sample solution for problem\s+\d+\s+using\b[^\n:]*(?::|$)|Old program for jdk[^\n:]*:?|#\s*include\s*<[^>\n]+>|\bpublic\s+class\s+Main\b|\bprogram\s+p\d+\s*\(/gim;
  const output: string[] = [];
  let from = 0;
  let match: RegExpExecArray | null;

  while ((match = marker.exec(text))) {
    const start = match.index;
    const chunk = text
      .slice(start, start + 8192)
      .split(/\n(?=\s*(?:Here is a sample|Old program for jdk|It's important|Q:))/i, 1)[0];
    const pascal = /\bprogram\s+p\d+\s*\(/i.exec(chunk);
    const entry = /\b(?:class\s+Main\b|(?:int|void|signed)\s+main\s*\([^{};]*\))[^{};]*\{/.exec(chunk);
    let end = 0;

    if (pascal && (!entry || pascal.index < entry.index)) {
      const stop = /\bend\s*\./i.exec(chunk);
      if (stop && stop.index > pascal.index) end = stop.index + stop[0].length;
    } else if (entry) {
      const code = stripCCommentsAndLiterals(chunk);
      let depth = 1;
      for (let j = entry.index + entry[0].length; j < code.length; j++) {
        if (code[j] === '{') depth++;
        if (code[j] === '}' && --depth === 0) {
          end = j + 1;
          break;
        }
      }
    }
    if (!end) continue;

    const removed = chunk.slice(0, end);
    // Ambiguous boundaries or embedded prose: leave this example intact.
    if (
      /[\u4e00-\u9fff]|\\\r?\n|(?:^|\n)\s*(?:Q:|It's important|Note:|Precision:|Limits?:)/im.test(removed) ||
      /\b(?:precision|constraints?|tolerance|range|until\s+EOF|end\s+of\s+file)\b/i.test(removed)
    ) {
      continue;
    }
    output.push(text.slice(from, start), '[已省略题面附带的参考程序示例]');
    from = start + end;
    marker.lastIndex = from;
  }

  return output.join('') + text.slice(from);
}

export function sanitizeTutorStatement(sections: OjProblem['sections'], hasSamples: boolean): string {
  return sections
    .filter(section => !hasSamples || !/样例|sample/i.test(section.title))
    .map(section => {
      const text = section.content.map(statementText).join('').replace(/\r\n?/g, '\n').trim();
      const body = /^(?:提示|hint)\s*[:：]?$/i.test(section.title.trim()) ? cleanHint(text) : text;
      return `${section.title}\n${body}`;
    })
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n');
}

async function readBody(response: Response, limit: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      throw new Error('OJ 响应超过了读取上限。');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

export class OjService {
  private readonly base: URL;
  private session = createSession();
  private changingAccount = false;
  private submitting = false;
  private prepared?: { ref: OjProblemRef; form: Form; page: URL; languages: OjLanguage[]; verification?: string };
  private readonly watches = new Map<string, SubmissionWatch>();
  private readonly logs = new Map<number, URL>();
  private readonly openedProblems = new Map<string, OjTutorContext['problem'] & Pick<OjProblem, 'problemId'>>();
  private readonly ownSubmissions = new Map<number, OjSubmission>();

  constructor(
    base = OJ_HOME,
    private readonly accountChanged?: (account: string | null) => void,
  ) {
    this.base = new URL(base);
  }

  account(): string | null {
    return this.session.account;
  }

  private assertSession(session: Session, message = 'OJ 会话已切换。'): void {
    if (session !== this.session) throw new Error(message);
  }

  private url(relativePath: string, query?: Record<string, string>): URL {
    const url = within(this.base, relativePath);
    if (query) url.search = new URLSearchParams(query).toString();
    return url;
  }

  private async request(session: Session, address: URL, form?: URLSearchParams, from?: URL) {
    let url = within(this.base, address.href);
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);

    for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop++) {
      const headers = new Headers();
      const cookie = await session.jar.getCookieString(url.href);
      if (cookie) headers.set('cookie', cookie);
      if (form) headers.set('origin', this.base.origin);
      if (from) headers.set('referer', from.href);

      let response: Response;
      try {
        response = await fetch(url, { method: form ? 'POST' : 'GET', headers, body: form, signal, redirect: 'manual' });
      } catch {
        throw new Error('无法连接校内 OJ，请检查校园网连接后重试。');
      }

      for (const value of response.headers.getSetCookie()) {
        await session.jar.setCookie(value, url.href, { ignoreError: true });
      }

      const location = response.headers.get('location');
      if (location && [301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        if (form && response.status >= 307) throw new Error('OJ 要求重新发送表单，请检查网站状态。');
        from = url;
        url = within(this.base, location, url);
        form = undefined;
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`OJ 返回 HTTP ${response.status}。`);
      }
      return { response, url };
    }
    throw new Error('OJ 页面跳转次数过多。');
  }

  private async page(address: URL, session = this.session, form?: URLSearchParams, from?: URL) {
    const { response, url } = await this.request(session, address, form, from);
    const bytes = await readBody(response, MAX_HTML_BYTES);
    const encoding = /charset\s*=\s*["']?([a-zA-Z0-9_-]+)/i.exec(response.headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
    let raw: string;
    try {
      raw = new TextDecoder(encoding).decode(bytes);
    } catch {
      raw = new TextDecoder().decode(bytes);
    }
    const { parse } = await import('parse5');
    const document = parse(raw);
    return { url, document, main: mainOf(document) };
  }

  private form(page: Awaited<ReturnType<OjService['page']>>, action: string): Form | undefined {
    for (const form of elements(page.main, 'form')) {
      if (attr(form, 'method').toLowerCase() !== 'post') continue;
      const url = within(this.base, attr(form, 'action'), page.url);
      if (url.pathname !== this.base.pathname + action) continue;
      const controls = elements(form).filter(node => FORM_CONTROLS.has(node.tagName) && !hasAttr(node, 'disabled'));
      const fields = new URLSearchParams();
      for (const node of controls) {
        if (node.tagName === 'input' && /^(hidden|submit)$/i.test(attr(node, 'type'))) {
          const name = attr(node, 'name');
          if (name) fields.append(name, attr(node, 'value'));
        }
      }
      return { action: url, controls, fields };
    }
  }

  private assertAccount(page: Awaited<ReturnType<OjService['page']>>, session = this.session): void {
    const profile = byId(page.document, 'profile');
    if (profile && elements(profile, 'a').some(a => link(this.base, a, 'loginpage.php'))) {
      if (this.session === session) this.clearSession();
      throw new Error('OJ 登录已失效，请重新登录。');
    }
  }

  private clearSession(): void {
    const previous = this.session.account;
    this.session = createSession();
    this.prepared = undefined;
    this.watches.clear();
    this.logs.clear();
    this.openedProblems.clear();
    this.ownSubmissions.clear();
    if (previous) this.accountChanged?.(null);
  }

  async login(username: string, password: string): Promise<string> {
    if (
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      !username.trim() ||
      !password ||
      username.length > 80 ||
      password.length > 256 ||
      /[\x00-\x1f]/.test(username)
    ) {
      throw new Error('请输入有效的 OJ 账号和密码。');
    }
    if (this.changingAccount || this.submitting || this.session.account) {
      throw new Error('请等待当前操作结束，或先退出 OJ。');
    }

    this.changingAccount = true;
    try {
      const session = createSession();
      const page = await this.page(this.url('loginpage.php'), session);
      const form = this.form(page, 'login.php');
      if (
        !form?.controls.some(c => attr(c, 'name') === 'user_id') ||
        !form.controls.some(c => attr(c, 'name') === 'password')
      ) {
        throw new Error('OJ 登录表单已变化，无法登录。');
      }
      if (form.controls.some(c => VERIFICATION_NAME_RE.test(attr(c, 'name')))) {
        throw new Error('OJ 登录要求额外的网页验证。');
      }

      form.fields.set('user_id', username.trim());
      form.fields.set('password', password);
      await this.page(form.action, session, form.fields, page.url);

      const probe = await this.page(this.url('problemset.php'), session);
      const profile = byId(probe.document, 'profile');
      const links = profile ? elements(profile, 'a') : [];
      const account = links.map(a => link(this.base, a, 'userinfo.php')?.searchParams.get('user')).find(Boolean);
      if (!account || !links.some(a => link(this.base, a, 'logout.php'))) {
        throw new Error('OJ 未接受登录，请检查账号和密码。');
      }
      if (account.toLowerCase() !== username.trim().toLowerCase()) {
        throw new Error('登录后显示的账号与输入的账号不一致。');
      }

      session.account = account;
      this.session = session;
      this.accountChanged?.(account);
      return account;
    } finally {
      this.changingAccount = false;
    }
  }

  async logout(): Promise<void> {
    if (this.changingAccount || this.submitting) throw new Error('请等待当前 OJ 操作结束。');
    const session = this.session;
    this.clearSession();
    if (!session.account) return;
    this.changingAccount = true;
    try {
      await this.page(this.url('logout.php'), session).catch(() => {});
    } finally {
      this.changingAccount = false;
    }
  }

  async problems(pageNumber: number, search: string) {
    if (
      !Number.isInteger(pageNumber) ||
      pageNumber < 1 ||
      pageNumber > 10_000 ||
      typeof search !== 'string' ||
      search.length > 120
    ) {
      throw new Error('无效的题库搜索条件。');
    }
    const page = await this.page(
      this.url('problemset.php', { page: String(pageNumber), ...(search.trim() ? { search: search.trim() } : {}) }),
    );
    if (!byId(page.main, 'problemset')) throw new Error(pageMessage(page.main, '无法读取 OJ 题库。'));
    const pages = elements(page.main, 'a').map(
      a => positive(link(this.base, a, 'problemset.php')?.searchParams.get('page') ?? null) ?? 0,
    );
    return { rows: problemRows(page.main, this.base), lastPage: search.trim() ? 1 : Math.max(pageNumber, ...pages) };
  }

  async contests(): Promise<OjContestRow[]> {
    const page = await this.page(this.url('contest.php'));
    const rows: OjContestRow[] = [];
    for (const row of elements(page.main, 'tr')) {
      const data = cells(row);
      if (data.length !== 4) continue;
      for (const anchor of elements(data[1], 'a')) {
        const parsed = link(this.base, anchor, 'contest.php');
        const id = parsed && positive(parsed.searchParams.get('cid'));
        if (id) {
          rows.push({
            id,
            title: label(anchor),
            status: label(data[2]),
            private: /Private|私有/i.test(label(data[3])),
          });
          break;
        }
      }
    }
    if (!rows.length) throw new Error(pageMessage(page.main, '无法读取 OJ 竞赛列表。'));
    return rows;
  }

  async contest(id: number) {
    if (!Number.isInteger(id) || id < 1 || id > MAX_PROBLEM_ID) throw new Error('无效的 OJ 竞赛编号。');
    const session = this.session;
    const page = await this.page(this.url('contest.php', { cid: String(id) }), session);
    const title = elements(page.main, 'h3')[0] ?? elements(page.main, 'h2')[0];
    const rows = problemRows(page.main, this.base, id);
    if (!rows.length) throw new Error(pageMessage(page.main, 'OJ 暂未开放这场竞赛的题目。'));
    this.assertSession(session);

    const ids = new Map<string, number>();
    for (const row of rows) {
      if (row.problemId !== null) ids.set(ojProblemKey(row.ref), row.problemId);
    }
    session.contestProblemIds.delete(id);
    session.contestProblemIds.set(id, ids);
    if (session.contestProblemIds.size > 20) {
      session.contestProblemIds.delete(session.contestProblemIds.keys().next().value!);
    }

    const start = /Start Time:\s*([\d-]+ [\d:]+)/i.exec(label(page.main))?.[1];
    const end = /End Time:\s*([\d-]+ [\d:]+)/i.exec(label(page.main))?.[1];
    return {
      title: title ? label(title).replace(/^Contest\s*-\s*/i, '') : String(id),
      schedule: start && end ? `${start} 至 ${end}` : '',
      rows,
    };
  }

  private submissionPage(page: Awaited<ReturnType<OjService['page']>>, ref: OjProblemRef): URL | undefined {
    return (
      elements(page.main, 'a')
        .map(a => link(this.base, a, 'submitpage.php', page.url))
        .find((url): url is URL => Boolean(url && sameProblem(problemRef(url), ref)))
    );
  }

  async problem(input: OjProblemRef): Promise<OjProblem> {
    const ref = parseProblemTarget(input);
    const session = this.session;
    const page = await this.page(this.url('problem.php', problemQuery(ref)), session);
    const heading = elements(page.main, 'h2')[0];
    const sections: OjProblem['sections'] = [];
    const samples: OjProblem['samples'] = [];
    const budget = { remaining: 12 };
    const body = children(page.main).filter(isElement);

    for (const [index, node] of body.entries()) {
      const content = body[index + 1];
      if (!/^h[2-4]$/.test(node.tagName) || !content || /^(center|h[1-6])$/.test(content.tagName) || attr(content, 'id') === 'foot') {
        continue;
      }
      const title = label(node);
      const rendered = statementContent(content, this.base, page.url, budget);
      const sampleEl = elements(content).find(el => hasClass(el, 'sampledata')) ?? content;
      const sampleText = children(sampleEl).map(plain).join('').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
      if (/样例输入|Sample Input/i.test(title)) samples.push({ input: sampleText });
      if (/样例输出|Sample Output/i.test(title) && samples.at(-1)) samples.at(-1)!.output = sampleText;
      if (label(content) || hasImageNode(rendered)) sections.push({ title, content: rendered });
    }

    if (!heading || !sections.length) throw new Error(pageMessage(page.main, '无法读取这道 OJ 题目的题面。'));
    const limits =
      label(heading.parentNode ?? heading).match(/(?:时间限制|Time Limit)\s*[:：]\s*.*?(?=\s*(?:提交|Submit|解决|Solved|\[)|$)/i)?.[0] ??
      '';
    const submission = this.submissionPage(page, ref);
    const languageMask = Number(submission?.searchParams.get('langmask') ?? 0);
    const statusProblemIds = new Set(
      elements(heading.parentNode ?? heading, 'a')
        .map(anchor => positive(link(this.base, anchor, 'problemstatus.php', page.url)?.searchParams.get('id') ?? null))
        .filter((id): id is number => id !== null),
    );
    const [statusProblemId] = statusProblemIds;
    const problemId =
      'id' in ref
        ? ref.id
        : (statusProblemIds.size === 1 ? statusProblemId : undefined) ??
          session.contestProblemIds.get(ref.contestId)?.get(ojProblemKey(ref)) ??
          null;

    const title = label(heading);
    this.assertSession(session);
    const statement = sanitizeTutorStatement(sections, samples.length > 0);
    const key = ojProblemKey(ref);
    this.openedProblems.delete(key);
    this.openedProblems.set(key, {
      ref,
      problemId,
      title: title.slice(0, 300),
      limits: limits.slice(0, 160),
      statement: statement.slice(0, 7000),
      samples: samples.slice(0, 3).map(sample => ({
        input: sample.input.slice(0, 500),
        output: sample.output?.slice(0, 500),
      })),
    });
    if (this.openedProblems.size > 20) {
      this.openedProblems.delete(this.openedProblems.keys().next().value!);
    }

    return {
      ref,
      problemId,
      title,
      limits,
      sections,
      samples,
      submittable: Boolean(submission),
      suggestedLanguage: languageMask & 1 ? 'cpp' : 'c',
    };
  }

  async tutorContext(input: OjTutorRef): Promise<OjTutorContext> {
    if (!input || typeof input !== 'object') throw new Error('无效的 OJ 教学上下文。');
    const problem = this.tutorProblem(input.problem);
    if (input.submissionId === undefined) return { problem };
    if (!Number.isInteger(input.submissionId)) throw new Error('无效的 OJ 运行编号。');

    const session = this.session;
    const row = this.ownSubmissions.get(input.submissionId);
    if (!session.account || !row || !sameProblem(row.ref, problem.ref) || row.pending) {
      throw new Error('请打开当前账号这道题的已完成判题记录，再让 AI 解释。');
    }
    const diagnostics = row.hasDetails ? await this.details(row.id).catch(() => undefined) : undefined;
    this.assertSession(session, 'OJ 会话已切换，请重新打开判题记录。');

    const { id, verdict, pending, accepted, time, memory, language } = row;
    return {
      problem,
      submission: {
        id,
        verdict: verdict.slice(0, 160),
        pending,
        accepted,
        time: time.slice(0, 40),
        memory: memory.slice(0, 40),
        language: language.slice(0, 80),
        diagnostics: diagnostics?.slice(0, 3500),
      },
    };
  }

  tutorProblem(input: OjProblemRef) {
    const problem = this.openedProblems.get(ojProblemKey(parseProblemTarget(input)));
    if (!problem) throw new CodedError('请重新打开 OJ 题面，再使用教学 AI。', 'OJ_PROBLEM_EXPIRED');
    return problem;
  }

  async restoreTutorProblem(input: OjProblemRef) {
    const ref = parseProblemTarget(input);
    const key = ojProblemKey(ref);
    if (!this.openedProblems.has(key)) await this.problem(ref);
    const cached = this.openedProblems.get(key);
    if (!cached) throw new CodedError('请重新打开 OJ 题面，再使用教学 AI。', 'OJ_PROBLEM_EXPIRED');
    return cached;
  }

  private async picture(url: URL, session = this.session): Promise<string> {
    const { response } = await this.request(session, url);
    const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(png|jpeg|gif|webp|bmp|avif)$/.test(mime)) {
      await response.body?.cancel();
      throw new Error('OJ 没有返回可显示的图片。');
    }
    return `data:${mime};base64,${(await readBody(response, MAX_IMAGE_BYTES)).toString('base64')}`;
  }

  async image(imagePath: string): Promise<string> {
    if (typeof imagePath !== 'string' || imagePath.length > 500 || !imagePath.startsWith(this.base.pathname)) {
      throw new Error('无效的 OJ 图片地址。');
    }
    const url = this.url(imagePath);
    if (!picturePath.test(url.pathname)) throw new Error('OJ 图片格式未受支持。');
    return this.picture(url);
  }

  async prepare(input: OjProblemRef) {
    const ref = parseProblemTarget(input);
    const session = this.session;
    if (!session.account) throw new Error('请先登录 OJ。');
    if (this.submitting || this.changingAccount) throw new Error('请等待当前 OJ 操作结束。');
    this.prepared = undefined;

    const problem = await this.page(this.url('problem.php', problemQuery(ref)), session);
    const address = this.submissionPage(problem, ref);
    if (!address) throw new Error(pageMessage(problem.main, '这道题没有开放提交入口。'));

    const page = await this.page(address, session);
    this.assertAccount(page, session);
    this.assertSession(session);

    const form = this.form(page, 'submit.php');
    if (!form?.controls.some(c => attr(c, 'name') === 'source')) {
      const message = pageMessage(page.main, 'OJ 提交表单不可用。');
      if (message === '请先登录 OJ。') this.clearSession();
      throw new Error(message);
    }

    for (const [field, value] of Object.entries(problemQuery(ref))) {
      if (form.fields.get(field) !== value) throw new Error('OJ 提交表单上的题目与当前题目不一致。');
    }
    if ('id' in ref ? form.fields.has('cid') || form.fields.has('pid') : form.fields.has('id')) {
      throw new Error('OJ 提交表单的题目类型不明确。');
    }

    const selector = form.controls.find(c => c.tagName === 'select' && attr(c, 'name') === 'language');
    const languages = selector
      ? elements(selector, 'option').flatMap(option => {
          const name = label(option);
          const id = attr(option, 'value');
          if (hasAttr(option, 'disabled') || !/^\d{1,3}$/.test(id) || !/^(?:(?:GNU\s*)?C\+\+|G\+\+|C(?:$|\s|\d)|GCC)/i.test(name)) {
            return [];
          }
          return [{ id, label: name, kind: /\+\+/.test(name) ? ('cpp' as const) : ('c' as const) }];
        })
      : [];
    if (!languages.length) throw new Error('这道题未开放 C 或 C++ 提交。');

    const verification = form.controls.map(c => attr(c, 'name')).find(name => VERIFICATION_NAME_RE.test(name));
    let challenge: string | undefined;
    if (verification) {
      const image = form.controls.find(
        c => c.tagName === 'img' && /vcode|captcha|verifycode/i.test(`${attr(c, 'id')} ${attr(c, 'src')}`),
      );
      if (!image || !attr(image, 'src')) throw new Error('OJ 提交需要额外的网页验证。');
      challenge = await this.picture(within(this.base, attr(image, 'src'), page.url), session);
    }

    this.assertSession(session);
    this.prepared = { ref, form, page: page.url, languages, verification };
    return { languages, challenge };
  }

  private async ownRows(session: Session, ref?: OjProblemRef): Promise<OjSubmission[]> {
    const account = session.account;
    if (!account) throw new Error('请先登录 OJ。');
    const query = { user_id: account };
    const params = !ref
      ? query
      : 'id' in ref
        ? { ...query, problem_id: String(ref.id) }
        : { ...query, cid: String(ref.contestId) };

    const page = await this.page(this.url('status.php', params), session);
    this.assertAccount(page, session);
    this.assertSession(session);
    if (!elements(page.main, 'tr').some(row => cells(row).length >= 9)) {
      throw new Error(pageMessage(page.main, '无法读取 OJ 判题记录。'));
    }

    const rows = statusRows(page.main, this.base, account);
    const submissions: OjSubmission[] = [];
    for (const { submission, details } of rows) {
      if (ref && !sameProblem(submission.ref, ref) && (submission.ref || submission.problem !== ojLabel(ref))) {
        continue;
      }
      if (ref && !submission.ref) submission.ref = ref;
      if (!submission.ref) submission.ref = this.ownSubmissions.get(submission.id)?.ref ?? null;
      this.ownSubmissions.delete(submission.id);
      this.ownSubmissions.set(submission.id, submission);
      if (details) this.logs.set(submission.id, details);
      submissions.push(submission);
    }

    while (this.ownSubmissions.size > 120) {
      const oldest = this.ownSubmissions.keys().next().value!;
      this.ownSubmissions.delete(oldest);
      this.logs.delete(oldest);
    }
    return submissions;
  }

  submissions(input?: OjProblemRef): Promise<OjSubmission[]> {
    return this.ownRows(this.session, input ? parseProblemTarget(input) : undefined);
  }

  private async match(session: Session, watch: SubmissionWatch): Promise<OjReceipt> {
    const rows = await this.ownRows(session, watch.ref);
    if (watch.id !== undefined) {
      return { id: watch.id, submission: rows.find(row => row.id === watch.id) };
    }
    const fresh = rows.filter(
      row => row.id > watch.before && row.language.toLowerCase() === watch.language.label.toLowerCase(),
    );
    if (fresh.length > 1) return { warning: '发现多条新记录，无法确认本次运行编号。请在「我的提交」中核对。' };
    if (fresh.length === 0) return {};
    watch.id = fresh[0].id;
    return { id: watch.id, submission: fresh[0] };
  }

  async submit(input: OjProblemRef, languageId: string, source: string, verification: string): Promise<OjReceipt> {
    const ref = parseProblemTarget(input);
    if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > MAX_SOURCE_BYTES) {
      throw new Error('请选择非空且在 2 MB 以内的 C/C++ 源码。');
    }
    if (typeof verification !== 'string' || verification.length > 40) throw new Error('验证码无效。');

    const prepared = this.prepared;
    const session = this.session;
    const language = prepared?.languages.find(item => item.id === languageId);
    if (!session.account || !prepared || !sameProblem(prepared.ref, ref) || !language || this.submitting || this.changingAccount) {
      throw new Error('请重新打开提交表单。');
    }
    if (prepared.verification && !verification.trim()) throw new Error('请输入 OJ 显示的验证码。');

    this.submitting = true;
    this.prepared = undefined;
    try {
      const previous = await this.ownRows(session, ref);
      const watch: SubmissionWatch = { ref, language, before: Math.max(0, ...previous.map(row => row.id)) };
      const fields = new URLSearchParams(prepared.form.fields);
      fields.set('language', language.id);
      fields.set('source', source.replace(/\r?\n|\r/g, '\r\n'));
      if (prepared.verification) fields.set(prepared.verification, verification.trim());
      this.watches.set(ojProblemKey(ref), watch);

      try {
        const receipt = await this.page(prepared.form.action, session, fields, prepared.page);
        this.assertAccount(receipt, session);
        const message = pageMessage(receipt.main, '');
        if (
          /验证码|verification code|password|too (?:short|long|frequent)|代码.{0,12}(?:太短|太长)|未获邀|请先登录|比赛.{0,8}(?:结束|开始)|contest.{0,20}(?:ended|not started)/i.test(
            message,
          )
        ) {
          this.watches.delete(ojProblemKey(ref));
          return { warning: message };
        }
        return await this.match(session, watch);
      } catch {
        return { warning: '提交结果暂未确认。请先刷新「我的提交」核对记录，再决定是否重提。' };
      }
    } finally {
      this.submitting = false;
    }
  }

  async follow(input: OjProblemRef): Promise<OjReceipt> {
    const ref = parseProblemTarget(input);
    const watch = this.watches.get(ojProblemKey(ref));
    return watch ? this.match(this.session, watch) : {};
  }

  async details(id: number): Promise<string> {
    const address = this.logs.get(id);
    if (!address || !this.session.account) throw new Error('该记录没有公开给当前账号的诊断详情。');
    const session = this.session;
    const page = await this.page(address, session);
    this.assertSession(session);
    const pre = elements(page.main, 'pre')[0] ?? elements(page.main, 'textarea')[0];
    if (!pre) throw new Error(pageMessage(page.main, 'OJ 没有返回可显示的诊断详情。'));
    return plain(pre).trim().slice(0, 60_000);
  }
}
