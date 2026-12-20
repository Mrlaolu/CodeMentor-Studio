import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSandbox } from '../dist-electron/electron/core/sandbox.js';

test('GCC uses C11, receives stdin and has no host files or environment', async () => {
  process.env.CM_TEST_SECRET = 'host-only';
  try {
    const report = await runSandbox({ mode: 'run', stdin: '42\n', code: `#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
int main(void) {
  int n;
  if (getenv("CM_TEST_SECRET") || !getuid() || !access("/mnt/c",F_OK) || !access("package.json", F_OK)) return 3;
  if (scanf("%d",&n)!=1) return 4;
  printf("%ld %d\\n", (long)__STDC_VERSION__, n);
  return 0;
}` });
    assert.match(report, /201112 42/);
    assert.match(report, /退出码 0/);
  } finally { delete process.env.CM_TEST_SECRET; }
});

test('GDB gets signal, frame and input-dependent locals from attached code', async () => {
  const report = await runSandbox({ mode: 'debug', stdin: '42\n' }, `#include <stdio.h>
int main(void) {
  int x=1;
  scanf("%d",&x);
  volatile int *p=0;
  *p=x;
  return 0;
}`);
  assert.match(report, /SIGSEGV/);
  assert.match(report, /main\.c:6/);
  assert.match(report, /x = 42/);
});

test('GCC errors stay in the sandbox', async () => {
  const result = await runSandbox({ mode: 'compile', stdin: '', code: 'int main(void){return missing;}' });
  assert.match(result, /main\.c:1.*error:/);
  assert.doesNotMatch(result, /==RUN==/);
});

test('termination, resource limits and invalid input', async () => {
  const job = { mode: 'run', stdin: '', code: 'int main(void){while(1){} }' };
  const stop = new AbortController();
  const pending = runSandbox(job, undefined, stop.signal);
  setTimeout(() => stop.abort(), 200);
  assert.match(await pending, /已取消/);
  assert.match(await runSandbox({ ...job, stdin: 'x'.repeat(8200) }), /参数无效/);
  assert.match(await runSandbox(job), /退出码 (137|152)|超时/);
});

test('GDB stops on the requested line before the statement', async () => {
  const result = await runSandbox({ mode: 'debug', stdin: '', line: 3, code: 'int main(void){\n  int n=11;\n  n+=20;\n  return n;\n}' });
  assert.match(result, /Breakpoint 1, .*main\.c:3/);
  assert.match(result, /n = 11/);
});
