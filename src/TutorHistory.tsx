import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, MessageSquare } from 'lucide-react';
import type { DesktopAPI, TutorConversation, TutorConversationInfo } from '../shared/types';
import type { OjProblemRef } from '../shared/oj';

interface Props {
  api: DesktopAPI;
  problem?: OjProblemRef;
  selected?: string;
  onOpen: (conversation: TutorConversation) => void;
  onClose: () => void;
}

const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

export default function TutorHistory({ api, problem, selected, onOpen, onClose }: Props) {
  const [items, setItems] = useState<TutorConversationInfo[]>();
  const [opening, setOpening] = useState<string>();
  const [error, setError] = useState('');
  const live = useRef(false);

  useEffect(() => {
    live.current = true;
    void api.tutorHistory(problem).then(result => {
      if (!live.current) return;
      if (result.ok) setItems(result.value);
      else setError(result.error);
    }).catch(() => { if (live.current) setError('无法读取对话历史。'); });
    return () => { live.current = false; };
  }, [api, problem]);

  async function open(id: string) {
    setOpening(id);
    setError('');
    try {
      const result = await api.tutorOpen(id, problem);
      if (!live.current) return;
      if (!result.ok) throw new Error(result.error);
      onOpen(result.value);
    } catch (cause) {
      if (live.current) setError((cause as Error).message);
    } finally {
      if (live.current) setOpening(undefined);
    }
  }

  return <section className="tutor-history" aria-label="历史对话">
    <div className="tutor-history-heading">
      <button type="button" className="icon-button" aria-label="返回当前对话" autoFocus onClick={onClose}><ArrowLeft size={16} /></button>
      <strong>历史对话</strong>
    </div>
    {error && <div className="tutor-error" role="alert">{error}</div>}
    {!items && !error && <p className="muted" role="status">正在读取…</p>}
    {items?.length === 0 && <p className="muted">这里还没有保存的对话。</p>}
    {items?.length ? <ul>{items.map(item => <li key={item.id}>
      <button type="button" title={item.title} disabled={opening !== undefined} aria-current={selected === item.id}
        onClick={() => void open(item.id)}>
        <MessageSquare size={15} aria-hidden="true" />
        <span><strong>{item.title}</strong><time dateTime={item.updatedAt}>{date.format(new Date(item.updatedAt))}</time></span>
      </button>
    </li>)}</ul> : null}
  </section>;
}
