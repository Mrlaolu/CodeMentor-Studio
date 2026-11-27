import { useRef, type KeyboardEvent, type PointerEvent } from 'react';

type Props = {
  label: string;
  controls: string;
  width: number;
  min: number;
  max: number;
  direction: 1 | -1;
  horizontal?: boolean;
  onPreview: (width?: number) => void;
  onCommit: (width: number) => void;
};

export default function PanelDivider({ label, controls, width, min, max, direction, horizontal = false, onPreview, onCommit }: Props) {
  const drag = useRef<{ id: number; start: number; width: number } | null>(null);
  const bound = (value: number) => Math.max(min, Math.min(max, Math.round(value)));
  const coordinate = (event: PointerEvent<HTMLDivElement>) => horizontal ? event.clientY : event.clientX;

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, start: coordinate(event), width };
  }

  function move(event: PointerEvent<HTMLDivElement>, finish = false) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const delta = coordinate(event) - start.start;
    const next = bound(start.width + delta * direction);
    if (finish) {
      drag.current = null;
      onPreview();
      if (next !== start.width) onCommit(next);
    } else if (delta !== 0 || width !== start.width) onPreview(next);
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
      : event.key === (horizontal ? 'ArrowUp' : 'ArrowLeft') ? width - step * direction
      : event.key === (horizontal ? 'ArrowDown' : 'ArrowRight') ? width + step * direction
      : undefined;
    if (next === undefined) return;
    event.preventDefault();
    if (bound(next) !== width) onCommit(bound(next));
  }

  return <div className="panel-divider" role="separator" tabIndex={0} aria-label={label}
    aria-orientation={horizontal ? 'horizontal' : 'vertical'} aria-controls={controls} aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
    title={`${label}，拖动调整，双击恢复默认`}
    onPointerDown={start} onPointerMove={event => move(event)} onPointerUp={event => move(event, true)}
    onPointerCancel={cancel} onLostPointerCapture={cancel} onKeyDown={keyDown} onDoubleClick={() => onCommit(0)} />;
}
