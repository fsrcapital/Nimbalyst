// Native Windows vault + real Chromium WordPress check, with synthetic credentials only.
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

if (process.platform !== 'win32') throw new Error('This check requires Windows Credential Manager');
const require = createRequire(import.meta.url);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporaryRoot = await mkdtemp(join(tmpdir(), 'nimbalyst-browser-vault-check-'));
try {
  const main = join(temporaryRoot, 'main.cjs');
  await build({ stdin: { resolveDir: packageRoot, loader: 'ts', contents: `
    import { app, BrowserWindow, WebContentsView } from 'electron';
    import assert from 'node:assert/strict';
    import { randomUUID, createHash } from 'node:crypto';
    import { BrowserHttpAuth } from './src/main/services/BrowserHttpAuth';
    import { WindowsBrowserCredentials, browserCredentialTarget, invokeWindowsBrowserVault, STAGING_BROWSER_ORIGIN } from './src/main/services/WindowsBrowserCredentials';
    app.setPath('userData', ${JSON.stringify(join(temporaryRoot, 'user-data'))});
    app.disableHardwareAcceleration();
    app.on('window-all-closed', () => {});
    const targets = new Set<string>();
    const prefix = 'Nimbalyst/Browser/Test/' + randomUUID() + '/';
    const remap = (target: string) => {
      const mapped = prefix + createHash('sha256').update(target).digest('hex');
      targets.add(mapped); return mapped;
    };
    const vault = { read: (target: string) => new WindowsBrowserCredentials().read(remap(target)),
      write: (target: string, value: any) => new WindowsBrowserCredentials().write(remap(target), value) };
    const secret = { username: 'fixture-user', password: 'fixture-password-unicode-✓' };
    const deadline = setTimeout(() => app.exit(1), 60000);
    app.whenReady().then(async () => {
      const owner = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
      await owner.loadURL('data:text/html,<title>Credential Fixture</title>');
      const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'isolated-vault-fixture' } });
      owner.contentView.addChildView(view);
      let wordpressPosted = false;
      // Intercept only this isolated test partition. No staging network requests.
      await view.webContents.session.protocol.handle('https', async request => {
        assert.equal(new URL(request.url).origin, STAGING_BROWSER_ORIGIN);
        if (request.method === 'POST') {
          const body = new URLSearchParams(await request.text());
          assert.equal(body.get('log'), secret.username); assert.equal(body.get('pwd'), secret.password);
          wordpressPosted = true;
          return new Response('<h1>Authenticated WordPress Fixture</h1>', { headers: { 'content-type': 'text/html' } });
        }
        return new Response('<!doctype html><meta charset="utf-8"><form id="loginform" method="post" action="/wp-login.php"><input name="log"><input name="pwd" type="password"></form>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
      });
      const httpTarget = browserCredentialTarget(STAGING_BROWSER_ORIGIN, 'http', 'Fixture', 'basic')!;
      const wpTarget = browserCredentialTarget(STAGING_BROWSER_ORIGIN, 'wordpress')!;
      assert.notEqual(httpTarget, wpTarget);
      const auth = new BrowserHttpAuth(vault);
      let phase = 'save-http';
      let finish!: () => void;
      let reject!: (error: unknown) => void;
      const prompted = () => new Promise<void>((resolve, fail) => { finish = resolve; reject = fail; });
      owner.webContents.send = (channel, request) => {
        if (channel !== 'browser-session:auth-required') return;
        void (async () => {
          assert.ok(!JSON.stringify(request).includes(secret.password));
          assert.equal(await auth.submit(request.requestId, -999, null, { useSaved: true }), false);
          if (phase === 'save-http') {
            assert.equal(request.savedLogin, false);
            assert.equal(await auth.submit(request.requestId, owner.webContents.id, secret, { save: true }), true);
          } else {
            assert.equal(request.kind, 'wordpress'); assert.equal(request.savedLogin, true);
            assert.equal(await auth.submit(request.requestId, owner.webContents.id, null, { useSaved: true }), true);
          }
          finish();
        })().catch(reject);
      };
      let done = prompted();
      let callbackValue: unknown;
      auth.request(view.webContents, () => owner.webContents, { origin: STAGING_BROWSER_ORIGIN, realm: 'Fixture', retry: false },
        (username, password) => { callbackValue = { username, password }; }, httpTarget);
      await done; assert.deepEqual(callbackValue, secret);
      // Separate WordPress entry; each read/write starts a fresh native helper.
      await vault.write(wpTarget, secret);
      assert.deepEqual(await vault.read(httpTarget), secret);
      phase = 'use-wordpress'; done = prompted();
      const dispose = auth.bind(view.webContents, () => owner.webContents);
      await view.webContents.loadURL(STAGING_BROWSER_ORIGIN + '/wp-login.php');
      await done;
      for (let i = 0; i < 100 && !wordpressPosted; i++) await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(wordpressPosted, true);
      dispose(); owner.contentView.removeChildView(view); view.webContents.close(); owner.destroy();
    }).then(async () => {
      for (const target of targets) await invokeWindowsBrowserVault('delete-test', target);
      clearTimeout(deadline);
      console.log('PASS: native vault persistence, separate login entries, metadata-only saved reuse, renderer ownership, and real Chromium WordPress submission.');
      app.exit(0);
    }).catch(async () => {
      for (const target of targets) await invokeWindowsBrowserVault('delete-test', target).catch(() => {});
      console.error('FAIL: isolated browser credential check'); app.exit(1);
    });
  ` }, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: main });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((done, reject) => {
    const child = spawn(require('electron'), [main], { env, stdio: 'inherit', windowsHide: true });
    child.once('error', reject); child.once('exit', done);
  });
  process.exitCode = code === 0 ? 0 : 1;
} finally {
  // Verify the freshly created absolute path before recursive Windows cleanup.
  if (dirname(resolve(temporaryRoot)) !== resolve(tmpdir()) || !temporaryRoot.includes('nimbalyst-browser-vault-check-')) throw new Error('Unexpected fixture directory');
  await rm(temporaryRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
