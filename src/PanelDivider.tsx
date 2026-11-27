import { useRef, type KeyboardEvent, type PointerEvent } from 'react';

type Props = {
  label: string;
  controls: string;
  width: number;
  min: number;
  max: number;
  direction: 1 | -1;
  onPreview: (width?: number) => void;
  onCommit: (width: number) => void;
};

export default function PanelDivider({ label, controls, width, min, max, direction, onPreview, onCommit }: Props) {
  const drag = useRef<{ id: number; x: number; width: number } | null>(null);
  const bound = (value: number) => Math.max(min, Math.min(max, Math.round(value)));

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, width };
  }

  function move(event: PointerEvent<HTMLDivElement>, finish = false) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const next = bound(start.width + (event.clientX - start.x) * direction);
    if (finish) {
      drag.current = null;
      onPreview();
      if (next !== start.width) onCommit(next);
    } else if (event.clientX !== start.x || width !== start.width) onPreview(next);
  }

  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    onPreview();
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 48 : 12;
    const next = event.key === 'Home' ? min
      : event.key === 'End' ? max
      : event.key === 'ArrowLeft' ? width - step * direction
      : event.key === 'ArrowRight' ? width + step * direction
      : undefined;
    if (next === undefined) return;
    event.preventDefault();
    if (bound(next) !== width) onCommit(bound(next));
  }

  return <div className="panel-divider" role="separator" tabIndex={0} aria-label={label}
    aria-orientation="vertical" aria-controls={controls} aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
    title={`${label}，拖动调宽，双击恢复默认`}
    onPointerDown={start} onPointerMove={event => move(event)} onPointerUp={event => move(event, true)}
    onPointerCancel={cancel} onLostPointerCapture={cancel} onKeyDown={keyDown} onDoubleClick={() => onCommit(0)} />;
}
