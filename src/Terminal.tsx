import { useEffect, useRef } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

export default function Terminal({ output, visible, onInput, onEnd, active }: { output: string; visible: boolean; active: boolean; onInput: (text: string) => void; onEnd: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<XTerm | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const written = useRef('');
  const input = useRef('');
  const callbacks = useRef({ onInput, onEnd, active }); callbacks.current = { onInput, onEnd, active };
  useEffect(() => {
    const t = new XTerm({ fontFamily: 'Consolas, monospace', fontSize: 13, lineHeight: 1.5, cursorBlink: true, convertEol: true, scrollback: 4000, theme: { background: '#12151a', foreground: '#ced5df', cursor: '#8ed9c5', selectionBackground: '#304b57' } });
    const addon = new FitAddon(); t.loadAddon(addon); t.open(host.current!); terminal.current = t; fit.current = addon;
    const sub = t.onData(data => {
      if (!callbacks.current.active) return;
      if (data === '\r') { callbacks.current.onInput(input.current + '\n'); input.current = ''; t.write('\r\n'); }
      else if (data === '\x04' || data === '\x1a') { callbacks.current.onEnd(); input.current = ''; }
      else if (data === '\x7f') { if (input.current) { input.current = input.current.slice(0,-1); t.write('\b \b'); } }
      else if (!data.startsWith('\x1b') && /^[\x20-\uffff\r\n\t]+$/.test(data)) {
        const normalized = data.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const lines = normalized.split('\n');
        for (let i = 0; i < lines.length; i++) {
          input.current += lines[i]; t.write(lines[i]);
          if (i < lines.length - 1) { callbacks.current.onInput(input.current + '\n'); input.current = ''; t.write('\r\n'); }
        }
      }
    });
    const observer = new ResizeObserver(() => { if (host.current?.clientWidth) addon.fit(); }); observer.observe(host.current!);
    return () => { observer.disconnect(); sub.dispose(); t.dispose(); terminal.current = null; };
  }, []);
  useEffect(() => {
    if (!terminal.current) return;
    if (!output.startsWith(written.current)) { terminal.current.reset(); written.current = ''; input.current = ''; }
    terminal.current.write(output.slice(written.current.length)); written.current = output;
  }, [output]);
  useEffect(() => { if (visible && host.current?.clientWidth) fit.current?.fit(); }, [visible]);
  useEffect(() => { if (!active) input.current = ''; }, [active]);
  return <div ref={host} className="terminal-host" data-testid="terminal" aria-label="运行终端，按回车发送一行，Ctrl+D 结束输入" />;
}
