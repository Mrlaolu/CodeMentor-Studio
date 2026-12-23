import { ojLabel, type OjProblemRef } from '../../../shared/oj';

export const CONTEST_PAGE_SIZE = 40;
export const WEEKLY_CONTEST_RE = /第\s*[\d一二三四五六七八九十]+\s*周|作业|课后练习|上机/i;
export const SAMPLE_HEADING_RE = /样例输入|样例输出|Sample Input|Sample Output/i;

export const titleOf = (ref: OjProblemRef) =>
  'id' in ref ? `题库 #${ref.id}` : `竞赛 #${ref.contestId} · ${ojLabel(ref)}`;

export const catalogLabel = (id: number) => `题库 #${id}`;

export const formatUnits = (value: string, unit: string) =>
  /^\d+$/.test(value) ? `${value} ${unit}` : /^-+$/.test(value) ? '—' : value;

export const contestStatus = (value: string) =>
  value
    .replace(/^Running$/i, '进行中')
    .replace(/^Ended@/i, '已结束 · ')
    .replace(/^Pending$/i, '未开始');
