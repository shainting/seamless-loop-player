import { spawn } from 'node:child_process';
import { createServer } from 'vite';

const server = await createServer({
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
});

await server.listen();
const devUrl = server.resolvedUrls?.local[0] ?? 'http://127.0.0.1:5173/';
console.log(`[dev-electron] Vite ready at ${devUrl}`);

const electronBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const child = spawn(electronBin, ['electron', '.'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    VITE_DEV_SERVER_URL: devUrl,
  },
});

child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
