// A separate Node-mode Electron process contains potentially slow Windows CreateProcess calls.
// The desktop remains responsive and can kill this entire process tree during startup.
import { Runner } from './runner';
import { Workspace } from './workspace';
import type { RunRequest, Settings } from '../../shared/types';
let runner: Runner;
process.on('message', async (message: { type: string; root: string; buildRoot: string; request: RunRequest; settings: Settings; text: string; end: boolean; consoleRunner?: string }) => {
  try {
    if (message.type === 'start') {
      const workspace = await Workspace.open(message.root, message.buildRoot);
      runner = new Runner(message.buildRoot, event => {
        if (event.kind === 'done') {
          process.send?.({type:'event',event}, undefined, undefined, () => { if (process.connected) process.disconnect?.(); });
        } else process.send?.({type:'event',event});
      },message.consoleRunner);
      await runner.start(workspace, message.request, message.settings);
      process.send?.({ type: 'accepted' });
    } else if (message.type === 'input') runner.input(message.text, message.end);
  } catch (error) {
    process.send?.({ type: message.type === 'start' ? 'error' : 'input-error', error: (error as Error).message });
    if (message.type === 'start') process.disconnect?.();
  }
});
