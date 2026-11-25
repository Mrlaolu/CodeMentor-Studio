import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

interface MenuItem {
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  run: () => void;
}

export default function ExplorerMenu({ x, y, trigger, items, onDismiss }: {
  x: number;
  y: number;
  trigger: HTMLElement;
  items: MenuItem[];
  onDismiss: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const enabledItems = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []);
  useLayoutEffect(() => {
    const element = menu.current!;
    const margin = 4;
    element.style.left = Math.max(margin, Math.min(x, window.innerWidth - element.offsetWidth - margin)) + 'px';
    element.style.top = Math.max(margin, Math.min(y, window.innerHeight - element.offsetHeight - margin)) + 'px';
    (enabledItems()[0] ?? element).focus({ preventScroll: true });
  }, [x, y, trigger]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) onDismiss();
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
    };
  }, [onDismiss]);

  const close = () => {
    onDismiss();
    trigger.focus({ preventScroll: true });
  };

  return <div ref={menu} className="explorer-menu" role="menu" aria-label="资源管理器操作" tabIndex={-1}
    onContextMenu={event => event.preventDefault()}
    onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.stopPropagation();
        if (event.key === 'Escape') event.preventDefault();
        close();
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const buttons = enabledItems();
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (!buttons.length) return;
      if (event.key === 'Home') buttons[0].focus();
      if (event.key === 'End') buttons.at(-1)?.focus();
      if (event.key === 'ArrowDown') buttons[(index + 1) % buttons.length].focus();
      if (event.key === 'ArrowUp') buttons[(index <= 0 ? buttons.length : index) - 1].focus();
    }}>
    {items.map(item => <button type="button" key={item.label} role="menuitem" tabIndex={-1}
      disabled={item.disabled} className={item.danger ? 'danger' : undefined}
      onClick={() => { close(); item.run(); }}>
      {item.icon}{item.label}
    </button>)}
  </div>;
}
