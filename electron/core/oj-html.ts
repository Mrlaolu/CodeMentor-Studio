import type { DefaultTreeAdapterTypes } from 'parse5' with { 'resolution-mode': 'import' };
import { ojLabel, ojTags, type OjContent, type OjProblemRef, type OjProblemRow, type OjSubmission } from '../../shared/oj';

type Node = DefaultTreeAdapterTypes.Node;
type Parent = DefaultTreeAdapterTypes.ParentNode;
export type Element = DefaultTreeAdapterTypes.Element;

export const isElement = (node: Node): node is Element => 'tagName' in node;
export const children = (node: Node) => ('childNodes' in node ? (node as Parent).childNodes : []);
export const attr = (element: Element, name: string) => element.attrs.find(a => a.name === name)?.value ?? '';
export const hasAttr = (element: Element, name: string) => element.attrs.some(a => a.name === name);
export const hasClass = (element: Element, name: string) => attr(element, 'class').split(/\s+/).includes(name);

export function elements(node: Node, tag?: string): Element[] {
  const result: Element[] = [];
  const visit = (current: Node) => {
    for (const child of children(current)) {
      if (isElement(child)) {
        if (!tag || child.tagName === tag) result.push(child);
        visit(child);
      }
    }
  };
  visit(node);
  return result;
}

const IGNORED_TAGS = new Set(['script', 'style', 'template', 'iframe', 'object', 'noscript', 'svg', 'title']);

export function plain(node: Node): string {
  if (node.nodeName === '#text' && 'value' in node) return node.value;
  if (isElement(node) && IGNORED_TAGS.has(node.tagName)) return '';
  if (isElement(node) && node.tagName === 'br') return '\n';
  const inner = children(node).map(plain).join('');
  return isElement(node) && /^(p|div|pre|h[1-6]|li|tr)$/.test(node.tagName) ? `${inner}\n` : inner;
}

export const label = (node: Node) => plain(node).replace(/\s+/g, ' ').trim();
export const byId = (node: Node, id: string) => elements(node).find(el => attr(el, 'id') === id);
export const mainOf = (node: Node) => byId(node, 'main') ?? elements(node, 'body')[0] ?? node;
export const cells = (row: Element) => children(row).filter(isElement).filter(cell => /^(td|th)$/.test(cell.tagName));
export const positive = (value: string | null) => (/^\d{1,9}$/.test(value ?? '') && Number(value) > 0 ? Number(value) : null);

export function within(base: URL, address: string, from = base): URL {
  const url = new URL(address, from);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.username || url.password) {
    throw new Error('OJ 返回了站点范围之外的地址。');
  }
  return url;
}

export function link(base: URL, element: Element, name: string, from = base): URL | null {
  const href = attr(element, 'href');
  if (!href) return null;
  try {
    const url = within(base, href, from);
    return url.pathname === base.pathname + name ? url : null;
  } catch {
    return null;
  }
}

export function problemRef(url: URL): OjProblemRef | null {
  const { searchParams } = url;
  const contestId = positive(searchParams.get('cid'));
  const index = searchParams.get('pid');
  if (contestId !== null && index !== null && /^\d{1,4}$/.test(index)) {
    return { contestId, index: Number(index) };
  }
  const id = positive(searchParams.get('id'));
  return id === null ? null : { id };
}

export function sameProblem(a: OjProblemRef | null, b: OjProblemRef): boolean {
  if (!a) return false;
  return 'id' in b
    ? 'id' in a && a.id === b.id
    : 'contestId' in a && a.contestId === b.contestId && a.index === b.index;
}

export const problemQuery = (ref: OjProblemRef): Record<string, string> =>
  'id' in ref ? { id: String(ref.id) } : { cid: String(ref.contestId), pid: String(ref.index) };

export function pageMessage(main: Node, fallback: string): string {
  const foot = byId(main, 'foot');
  const raw =
    foot && children(main).includes(foot)
      ? children(main)
          .filter(node => node !== foot)
          .map(plain)
          .join('')
      : plain(main);
  const text = raw.replace(/\s+/g, ' ').trim();
  if (/Not Invited|未受邀|没有.*(?:权限|资格)/i.test(text)) {
    return '当前账号未获邀参加这场竞赛。请用有权限的 OJ 账号登录。';
  }
  if (/Please Login|Login First|请先登录|未登录/i.test(text)) return '请先登录 OJ。';
  if (/No Such Problem|不存在|not available|Problem Reserved/i.test(text)) return 'OJ 未开放这道题或该题不存在。';
  return text.length > 0 && text.length <= 220 ? text : fallback;
}

const SAFE_TAGS = new Set<string>(ojTags);
export const picturePath = /\.(?:png|jpe?g|gif|webp|bmp|avif)$/i;

export function hasImageNode(nodes: OjContent[]): boolean {
  return nodes.some(node => typeof node !== 'string' && ('image' in node || hasImageNode(node.children)));
}

export function statementContent(element: Element, base: URL, page: URL, imageBudget: { remaining: number }): OjContent[] {
  const visit = (node: Node, depth: number): OjContent[] => {
    if (node.nodeName === '#text' && 'value' in node) return [node.value];
    if (!isElement(node) || IGNORED_TAGS.has(node.tagName) || depth > 40) return [];
    if (node.tagName === 'img') {
      const alt = attr(node, 'alt').slice(0, 200);
      try {
        const source = within(base, attr(node, 'src'), page);
        if (picturePath.test(source.pathname) && imageBudget.remaining > 0) {
          imageBudget.remaining--;
          return [{ image: source.pathname + source.search, alt }];
        }
      } catch {
        // Leave images from other origins as their alternative text.
      }
      return alt ? [alt] : [];
    }
    const inside = children(node).flatMap(child => visit(child, depth + 1));
    if (SAFE_TAGS.has(node.tagName)) return [{ tag: node.tagName as (typeof ojTags)[number], children: inside }];
    return inside;
  };
  return children(element).flatMap(node => visit(node, 0));
}

export function problemRows(main: Node, base: URL, contest?: number): OjProblemRow[] {
  return elements(main, 'tr').flatMap(row => {
    const data = cells(row);
    let anchor: Element | undefined;
    let targetUrl: URL | null = null;
    if (data[2]) {
      for (const candidate of elements(data[2], 'a')) {
        const parsed = link(base, candidate, 'problem.php');
        if (parsed) {
          anchor = candidate;
          targetUrl = parsed;
          break;
        }
      }
    }
    const ref = targetUrl && problemRef(targetUrl);
    if (!ref || (contest === undefined ? !('id' in ref) : !('contestId' in ref) || ref.contestId !== contest)) {
      return [];
    }

    const numbered = /^(\d{1,9})(?:\s+Problem\s+([A-Z0-9]+))?$/i.exec(label(data[1]));
    const problemId =
      'id' in ref
        ? ref.id
        : numbered && (!numbered[2] || numbered[2].toUpperCase() === ojLabel(ref))
          ? positive(numbered[1])
          : null;
    const marker = label(data[0]);
    const solved =
      /^(?:[*✓✔√Y]|AC|正确|完成|Solved)$/i.test(marker) ||
      elements(data[0]).some(el => /^(?:accepted|solved)$/i.test(attr(el, 'class')));

    return [{ ref, problemId, title: label(anchor!) || ojLabel(ref), solved }];
  });
}

export function statusRows(main: Node, base: URL, account: string) {
  const rows: { submission: OjSubmission; user: string; details: URL | null }[] = [];
  for (const row of elements(main, 'tr')) {
    const data = cells(row);
    if (data.length < 9) continue;
    const id = positive(label(data[0]));
    const user = label(data[1]);
    if (id === null || user.toLowerCase() !== account.toLowerCase()) continue;

    const targetLink = elements(data[2], 'a')
      .map(a => link(base, a, 'problem.php'))
      .find(Boolean);
    const ref = targetLink ? problemRef(targetLink) : null;
    const verdict = label(data[3]);
    const resultText = verdict.replace(/^\s*\*\s*/, '');
    const pending = /^(?:等待|排队|编译中|运行并评判|评判中|判题中|运行中|Pending|Waiting|Queued|Compiling|Running|Judging)/i.test(
      resultText,
    );
    const accepted = /^(?:正确|通过|Accepted|AC)(?:$|[\s\d-])/i.test(resultText);
    const details =
      elements(data[3], 'a')
        .flatMap(a => [
          link(base, a, 'ceinfo.php'),
          link(base, a, 'reinfo.php'),
          link(base, a, 'compileinfo.php'),
          link(base, a, 'runtimeinfo.php'),
        ])
        .find(url => url && positive(url.searchParams.get('sid') ?? url.searchParams.get('id')) === id) ?? null;

    rows.push({
      user,
      details,
      submission: {
        id,
        problem: label(data[2]),
        ref,
        verdict,
        pending,
        accepted,
        memory: label(data[4]),
        time: label(data[5]),
        language: label(data[6]),
        submittedAt: label(data[8]),
        hasDetails: details !== null,
      },
    });
  }
  return rows;
}
