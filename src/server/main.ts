import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { RESTART_CODE } from './restart.ts';

// Runs the app in a child process, so an update can restart it with new code. This process, the
// one a terminal or login item started, keeps running. It stays small and imports nothing else,
// because an update can't reload it.

const APP = fileURLToPath(new URL('./app.ts', import.meta.url));

let child: ChildProcess;
let stopping = false;

// When new code fails right after an update, the log says how to go back. A merge leaves the
// previous commit in ORIG_HEAD.

const EARLY_FAILURE_MS = 30_000;

function start(afterUpdate = false): void {
  const startedAt = Date.now();
  child = spawn(process.execPath, [...process.execArgv, APP], {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    env: { ...process.env, WORK_CORNER_SUPERVISED: '1' },
  });
  child.on('exit', (code) => {
    if (code === RESTART_CODE && !stopping) {
      start(true);
      return;
    }
    if (afterUpdate && !stopping && Date.now() - startedAt < EARLY_FAILURE_MS) {
      const dir = fileURLToPath(new URL('../../', import.meta.url));
      console.error(`Work Corner failed to start after updating. To go back to the previous version, run:\n  git -C ${dir} reset --keep ORIG_HEAD`);
    }
    process.exit(stopping ? 0 : (code ?? 1));
  });
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    stopping = true;
    child.kill(signal);
  });
}

start();
