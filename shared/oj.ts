import type { Result } from './types';

export const OJ_HOME = 'http://10.21.11.101/JudgeOnline/';

export type OjProblemRef = { id: number } | { contestId: number; index: number };
export const ojLabel = (problem: OjProblemRef) => 'id' in problem
  ? String(problem.id)
  : problem.index < 26 ? String.fromCharCode(65 + problem.index) : String(problem.index + 1);
export const ojProblemKey = (problem: OjProblemRef) => 'id' in problem ? `p${problem.id}` : `c${problem.contestId}-${problem.index}`;

export interface OjTutorRef {
  problem: OjProblemRef;
  submissionId?: number;
}

export interface OjTutorContext {
  problem: Pick<OjProblem, 'ref' | 'title' | 'limits' | 'samples'> & { problemId?: number | null; statement: string };
  submission?: Pick<OjSubmission, 'id' | 'verdict' | 'pending' | 'accepted' | 'time' | 'memory' | 'language'> & { diagnostics?: string };
}

export interface OjProblemRow {
  ref: OjProblemRef;
  problemId: number | null;
  title: string;
  solved: boolean;
}

export interface OjContestRow {
  id: number;
  title: string;
  status: string;
  private: boolean;
}

export type OjCatalog = { rows: OjProblemRow[]; lastPage: number };
export type OjContest = { title: string; schedule: string; rows: OjProblemRow[] };

export type OjContent = string
  | { tag: OjTag; children: OjContent[] }
  | { image: string; alt: string };

export const ojTags = ['p','div','span','br','pre','code','strong','b','em','i','s','u','sub','sup','ul','ol','li','dl','dt','dd','blockquote','table','thead','tbody','tfoot','tr','th','td','hr','h3','h4','h5','h6'] as const;
export type OjTag = typeof ojTags[number];

export interface OjProblem {
  ref: OjProblemRef;
  problemId: number | null;
  title: string;
  limits: string;
  sections: { title: string; content: OjContent[] }[];
  samples: { input: string; output?: string }[];
  submittable: boolean;
  suggestedLanguage: 'c' | 'cpp';
}

export interface OjSubmission {
  id: number;
  problem: string;
  ref: OjProblemRef | null;
  verdict: string;
  pending: boolean;
  accepted: boolean;
  memory: string;
  time: string;
  language: string;
  submittedAt: string;
  hasDetails: boolean;
}

export const ojVerdict = (row: Pick<OjSubmission, 'verdict'>) => row.verdict.replace(/^\s*\*\s*/, '').replace(/-\d+$/, '');

export interface OjLanguage {
  id: string;
  label: string;
  kind: 'c' | 'cpp';
}

export interface OjSubmitForm {
  languages: OjLanguage[];
  challenge?: string;
}

export interface OjReceipt {
  id?: number;
  submission?: OjSubmission;
  warning?: string;
}

export interface OjAPI {
  account(): Promise<Result<string | null>>;
  login(username: string, password: string): Promise<Result<string>>;
  logout(): Promise<Result<void>>;
  problems(page: number, search: string): Promise<Result<OjCatalog>>;
  contests(): Promise<Result<OjContestRow[]>>;
  contest(contestId: number): Promise<Result<OjContest>>;
  problem(ref: OjProblemRef): Promise<Result<OjProblem>>;
  image(path: string): Promise<Result<string>>;
  prepare(ref: OjProblemRef): Promise<Result<OjSubmitForm>>;
  submit(ref: OjProblemRef, language: string, source: string, verification: string): Promise<Result<OjReceipt>>;
  submissions(ref?: OjProblemRef): Promise<Result<OjSubmission[]>>;
  follow(ref: OjProblemRef): Promise<Result<OjReceipt>>;
  details(id: number): Promise<Result<string>>;
}
