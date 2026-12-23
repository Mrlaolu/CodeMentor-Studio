import { useEffect, useState } from 'react';
import { Search, Trophy } from 'lucide-react';
import { ojLabel, ojProblemKey, type OjContent, type OjProblem, type OjProblemRef } from '../shared/oj';
import type { DesktopAPI } from '../shared/types';

export function fileProblemId(file?: string): number | undefined {
  const id = /(?:^|[\\/])oj-(\d{1,9})\.(?:c|cpp|cc|cxx)$/i.exec(file ?? '')?.[1];
  return Number(id) || undefined;
}

export function mentionedProblem(text: string): number | undefined {
  const match =
    /(?:\bOJ(?:\s*题库)?|题库|题号|题目编号|problem\.php\?id=)\s*[:：#＃-]?\s*(\d{1,9})(?!\d)|(?:^|\s)[#＃](\d{3,9})(?!\d)|第\s*(\d{3,9})\s*题/i.exec(
      text,
    );
  return Number(match?.[1] ?? match?.[2] ?? match?.[3]) || undefined;
}

function plainText(node: OjContent): string {
  return typeof node === 'string' ? node : 'image' in node ? node.alt : node.children.map(plainText).join('');
}

interface TutorProblemPickerProps {
  api: DesktopAPI;
  initial?: OjProblemRef;
  message?: string;
  pendingSend: boolean;
  onQuery: (id: number) => void;
  onConfirm: (problem: OjProblem) => void;
  onSkip: () => void;
}

export default function TutorProblemPicker({
  api,
  initial,
  message,
  pendingSend,
  onQuery,
  onConfirm,
  onSkip,
}: TutorProblemPickerProps) {
  const [number, setNumber] = useState(initial && 'id' in initial ? String(initial.id) : '');
  const [target, setTarget] = useState(initial);
  const [problem, setProblem] = useState<OjProblem>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!target) return;
    let active = true;
    void api.oj.problem(target).then(result => {
      if (!active) return;
      if (!result.ok) setError(result.error);
      else if (ojProblemKey(result.value.ref) !== ojProblemKey(target)) setError('题号不匹配，请重新查询。');
      else setProblem(result.value);
    });
    return () => {
      active = false;
    };
  }, [api, target]);

  const loading = Boolean(target) && !problem && !error;
  const description = problem?.sections.find(s => /题目描述|description/i.test(s.title)) ?? problem?.sections[0];
  const preview = description?.content.map(plainText).join('').replace(/\s+/g, ' ').trim();

  return (
    <div className="tutor-lookup" role="group" aria-label="关联 OJ 题目">
      <form
        onSubmit={event => {
          event.preventDefault();
          const trimmed = number.trim();
          const id = Number(trimmed);
          if (!/^\d{1,9}$/.test(trimmed) || !id) {
            setError('请输入有效的题库编号。');
            return;
          }
          setError('');
          setProblem(undefined);
          if (initial && 'id' in initial && initial.id === id) setTarget({ id });
          onQuery(id);
        }}
      >
        <Trophy size={14} aria-hidden="true" />
        <input
          aria-label="OJ 题号"
          inputMode="numeric"
          value={number}
          maxLength={9}
          placeholder="在做哪道 OJ 题？输入题号"
          onChange={event => {
            setNumber(event.target.value);
            setError('');
            setProblem(undefined);
            setTarget(undefined);
          }}
        />
        <button type="submit" className="secondary" disabled={loading}>
          <Search size={13} />
          查题
        </button>
        <button type="button" className="lookup-skip" onClick={onSkip}>
          {pendingSend ? '不附题面发送' : '跳过'}
        </button>
      </form>

      {message && <small>{message}</small>}
      {loading && <small role="status">正在读取校内 OJ 题面…</small>}
      {error && (
        <small role="alert" className="tutor-error">
          {error}
        </small>
      )}
      {problem && (
        <div className="lookup-confirm">
          <strong>是这道题吗？</strong>
          <span>
            #{problem.problemId ?? ojLabel(problem.ref)} · {problem.title.replace(/^\d+\s*[:：]\s*/, '')}
          </span>
          {preview && (
            <p>
              {preview.slice(0, 110)}
              {preview.length > 110 ? '…' : ''}
            </p>
          )}
          <div>
            <button className="primary" type="button" onClick={() => onConfirm(problem)}>
              {pendingSend ? '确认并发送' : '是这道题'}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setTarget(undefined);
                setProblem(undefined);
                setNumber('');
              }}
            >
              换个题号
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
