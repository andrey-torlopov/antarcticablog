import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { stageRelease } from './release.mjs';

await stageRelease();
const server = spawn('astro', ['dev'], { stdio: 'inherit' });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.kill(signal));
server.on('exit', code => process.exit(code ?? 1));

let pending = Promise.resolve();
let timer;
for (const dir of ['data', 'geo']) {
  watch(dir, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      pending = pending.then(stageRelease).catch(error => console.error(error.message));
    }, 150);
  });
}
