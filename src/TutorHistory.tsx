import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, MessageSquare } from 'lucide-react';
import type { OjProblemRef } from '../shared/oj';
import type { DesktopAPI, TutorArchiveItem, TutorConversation } from '../shared/types';

interface TutorHistoryProps {
  api: DesktopAPI;
  problem?: OjProblemRef;
  selected?: string;
  onOpen: (conversation: TutorConversation, active: boolean, item: TutorArchiveItem) => void;
  onClose: () => void;
}

const dateFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

export default function TutorHistory({ api, problem, selected, onOpen, onClose }: TutorHistoryProps) {
  const [items, setItems] = useState<TutorArchiveItem[]>();
  const [opening, setOpening] = useState<string>();
  const [error, setError] = useState('');
  const live = useRef(false);

  useEffect(() => {
    live.current = true;
    void api.tutorArchive(problem).then(result => {
      if (!live.current) return;
      if (result.ok) setItems(result.value);
      else setError(result.error);
    });
    return () => {
      live.current = false;
    };
  }, [api, problem]);

  async function open(item: TutorArchiveItem) {
    setOpening(item.id);
    setError('');
    try {
      const result = await api.tutorArchiveOpen({ id: item.id, scopeKey: item.scopeKey }, problem);
      if (!live.current) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onOpen(result.value.conversation, result.value.active, item);
    } finally {
      if (live.current) setOpening(undefined);
    }
  }

  return (
    <section className="tutor-history" aria-label="历史对话">
      <div className="tutor-history-heading">
        <button type="button" className="icon-button" aria-label="返回当前对话" autoFocus onClick={onClose}>
          <ArrowLeft size={16} />
        </button>
        <strong>历史对话</strong>
      </div>
      {error && (
        <div className="tutor-error" role="alert">
          {error}
        </div>
      )}
      {!items && !error && (
        <p className="muted" role="status">
          正在读取…
        </p>
      )}
      {items?.length === 0 && <p className="muted">这里还没有保存的对话。</p>}
      {items?.length ? (
        <ul>
          {items.map(item => (
            <li key={item.scopeKey + item.id}>
              <button
                type="button"
                title={item.title}
                disabled={opening !== undefined}
                aria-current={selected === item.id}
                onClick={() => void open(item)}
              >
                <MessageSquare size={15} aria-hidden="true" />
                <span>
                  <strong>{item.title}</strong>
                  <time dateTime={item.updatedAt}>
                    {item.context}
                    {item.copyFromGuest && ' · 未登录时'} · {dateFormatter.format(new Date(item.updatedAt))}
                  </time>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
