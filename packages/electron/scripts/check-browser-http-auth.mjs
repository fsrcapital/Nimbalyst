// Real Electron/Chromium HTTP-auth check, isolated from Nimbalyst's profiles and database.
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

const require = createRequire(import.meta.url);
const electron = require('electron');
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporaryRoot = await mkdtemp(join(tmpdir(), 'nimbalyst-http-auth-check-'));
try {
  const main = join(temporaryRoot, 'main.cjs');
  await build({
    stdin: { resolveDir: packageRoot, loader: 'ts', contents: `
      import { app, BrowserWindow, WebContentsView } from 'electron';
      import { createServer } from 'node:http';
      import assert from 'node:assert/strict';
      import { BrowserHttpAuth } from './src/main/services/BrowserHttpAuth';
      app.setPath('userData', ${JSON.stringify(join(temporaryRoot, 'user-data'))});
      app.disableHardwareAcceleration();
      const deadline = setTimeout(() => { console.error('HTTP-auth fixture timed out'); app.exit(1); }, 15000);
      app.whenReady().then(async () => {
        const expected = 'Basic ' + Buffer.from('fixture-user:fixture-password').toString('base64');
        let authenticated = 0;
        const server = createServer((request, response) => {
          if (request.headers.authorization !== expected) {
            response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Local Test"' });
            response.end('Authentication required');
          } else { authenticated++; response.end('<h1>Authenticated Fixture</h1>'); }
        });
        await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
        const port = (server.address() as { port: number }).port;
        const owner = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
        await owner.loadURL('data:text/html,<title>HTTP Auth Fixture</title>');
        for (const mode of ['accept', 'cancel', 'retry']) {
          let prompts = 0;
          const auth = new BrowserHttpAuth();
          const view = new WebContentsView({ webPreferences: {
            sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'http-auth-fixture-' + mode,
          } });
          owner.contentView.addChildView(view);
          const dispose = auth.bind(view.webContents, () => owner.webContents);
          owner.webContents.send = (channel, request) => {
            if (channel !== 'browser-session:auth-required') return;
            prompts++;
            assert.ok(prompts <= 2, 'Unexpected repeated authentication prompts');
            assert.equal(request.origin, 'http://127.0.0.1:' + port);
            assert.equal(auth.respond(request.requestId, -1, { username: 'fixture-user', password: 'fixture-password' }), false);
            assert.ok(!JSON.stringify(request).includes('fixture-password'));
            setImmediate(() => auth.respond(request.requestId, owner.webContents.id,
              mode === 'cancel' ? null : { username: 'fixture-user', password: mode === 'retry' && prompts === 1 ? 'incorrect' : 'fixture-password' }));
          };
          await view.webContents.loadURL('http://127.0.0.1:' + port + '/' + mode).catch(error => {
            if (mode !== 'cancel') throw error;
          });
          const content = await view.webContents.executeJavaScript('document.body.innerText');
          assert.equal(content.includes('Authenticated Fixture'), mode !== 'cancel');
          assert.equal(prompts, mode === 'retry' ? 2 : 1);
          dispose();
          owner.contentView.removeChildView(view);
          view.webContents.close();
        }
        assert.equal(authenticated, 2);
        owner.destroy();
        server.close();
        clearTimeout(deadline);
        console.log('PASS: real Chromium authentication accepts, cancels, retries, and rejects a foreign renderer.');
        app.exit(0);
      }).catch(error => { console.error(error.message); app.exit(1); });
    ` },
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: main,
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((done, reject) => {
    const child = spawn(electron, [main], { env, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', done);
  });
  process.exitCode = code === 0 ? 0 : 1;
} finally {
  // Only the directory freshly created above, never an existing app profile.
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
