import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { V86 } from 'v86';
import type { SandboxCheck } from '../../shared/types.js';

// Append fixed paths to the guest's newc archive. No guest path ever becomes a host path.
function entry(name: string, text: string, mode = 0o100644) {
  const data = Buffer.from(text);
  const fields = [0, mode, 0, 0, 1, 0, data.length, 0, 0, 0, 0, name.length + 1, 0];
  const header = '070701' + fields.map(n => n.toString(16).padStart(8, '0')).join('') + name + '\0';
  return Buffer.concat([Buffer.from(header), Buffer.alloc(-header.length & 3), data, Buffer.alloc(-data.length & 3)]);
}

process.on('disconnect', () => process.exit());
process.once('message', ({ root, source, mode, stdin, line }: SandboxCheck & { root: string; source: string }) => {
  const finish = randomUUID();
  const debug = [
    'set pagination off', 'set print elements 16', 'set startup-with-shell off',
    ...(line && Number.isSafeInteger(line) && line > 0 ? ['break main.c:' + line] : []),
    'run', 'if $_isvoid($_exitcode)', 'bt 8', 'info locals', 'else', 'quit $_exitcode', 'end', '',
  ].join('\n');
  const files = [
    readFileSync(path.join(root, 'root.cpio')), entry('work/main.c', source), entry('work/input', stdin),
    entry('mode', mode), entry('finish', finish, 0o100400), entry('debug.gdb', debug), entry('TRAILER!!!', ''),
  ];
  const image = (name: string) => ({ buffer: Uint8Array.from(readFileSync(path.join(root, name))).buffer });
  // No 9p filesystem, host disks, NIC relay, interactive console or shared clipboard.
  const vm = new V86({
    memory_size: 512 << 20, autostart: true, disable_keyboard: true, disable_mouse: true, disable_speaker: true,
    wasm_path: fileURLToPath(new URL('v86.wasm', import.meta.resolve('v86'))),
    bios: image('seabios.bin'), vga_bios: image('vgabios.bin'), bzimage: image('kernel'),
    initrd: { buffer: Buffer.concat(files).buffer as ArrayBuffer },
    cmdline: 'console=ttyS0 quiet tsc=reliable random.trust_cpu=on rdinit=/init',
  });

  let sent = false;
  const send = (text: string) => {
    if (sent) return;
    sent = true;
    process.send?.(text);
  };
  const bytes = Buffer.alloc(8192);
  let count = 0;
  vm.add_listener('serial0-output-byte', byte => {
    if (sent || byte === 13) return;
    bytes[count++] = byte;
    if (count === bytes.length) return send(bytes.toString() + '\n[沙盒输出超过 8 KiB，已停止]');
    if (byte !== 10) return;
    const tail = bytes.toString('ascii', Math.max(0, count - 48), count);
    const marker = tail.match(new RegExp('\\n' + finish + ':(\\d+)\\n$'));
    if (marker) {
      const output = bytes.toString('utf8', 0, count - marker[0].length).replace(/^.*?==READY==\n/s, '');
      const rc = Number(marker[1]);
      send(output + '\n[沙盒命令退出码 ' + rc + (rc === 137 ? '，超时或进程被终止' : '') + ']');
    } else if (tail.includes('Kernel panic')) send('沙盒系统异常退出，未取得完整结果。');
  });
});
