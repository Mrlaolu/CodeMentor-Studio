// A separate Node-mode Electron process isolates potentially slow Windows CreateProcess calls.
// The desktop stays responsive and can kill this entire process tree during startup.
import { Runner } from './runner';
import type { HostToWorkerMessage, WorkerToHostMessage } from './runner-host';
import { Workspace } from './workspace';

let runner: Runner;

function send(message: WorkerToHostMessage, onSent?: () => void): void {
  if (onSent) process.send?.(message, undefined, undefined, onSent);
  else process.send?.(message);
}

process.on('message', async (message: HostToWorkerMessage) => {
  try {
    if (message.type === 'start') {
      const workspace = await Workspace.open(message.root, message.buildRoot);
      runner = new Runner(
        message.buildRoot,
        event => {
          if (event.kind === 'done') {
            send({ type: 'event', event }, () => {
              if (process.connected) process.disconnect?.();
            });
          } else {
            send({ type: 'event', event });
          }
        },
        message.consoleRunner,
      );
      await runner.start(workspace, message.request, message.settings);
      send({ type: 'accepted' });
    } else if (message.type === 'input') {
      runner.input(message.text, message.end);
    }
  } catch (error) {
    const errorMessage = (error as Error).message;
    send({ type: message.type === 'start' ? 'error' : 'input-error', error: errorMessage });
    if (message.type === 'start') process.disconnect?.();
  }
});
