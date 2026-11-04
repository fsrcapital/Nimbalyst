// @vitest-environment node
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { BrowserHttpAuth } from '../BrowserHttpAuth';
import { browserCredentialTarget } from '../WindowsBrowserCredentials';

function fixture() {
  const events = new EventEmitter();
  const wc = Object.assign(events, { id: 10, isDestroyed: () => false, getURL: vi.fn(() => 'https://staging.example/private?secret=hidden') });
  const owner = Object.assign(new EventEmitter(), { id: 20, isDestroyed: () => false, send: vi.fn() });
  const auth = new BrowserHttpAuth();
  const dispose = auth.bind(wc as unknown as WebContents, () => owner as unknown as WebContents);
  const challenge = (overrides = {}, detailsOverrides = {}) => {
    const preventDefault = vi.fn();
    const callback = vi.fn();
    events.emit('login', { preventDefault }, {
      url: 'https://staging.example/private?secret=hidden', isRequestForNavigation: true, firstAuthAttempt: true, ...detailsOverrides,
    }, { host: 'staging.example', port: 443, scheme: 'basic', realm: 'Staging', isProxy: false, ...overrides }, callback);
    return { preventDefault, callback };
  };
  return { auth, events, wc, owner, dispose, challenge };
}

describe('BrowserHttpAuth', () => {
  it.each(['dispose', 'navigate'])('does not prompt after %s while WordPress form verification is pending', async reason => {
    let verify!: (value: boolean) => void;
    const vault = { read: vi.fn().mockResolvedValue(null), write: vi.fn() };
    const auth = new BrowserHttpAuth(vault);
    const wc = Object.assign(new EventEmitter(), { id: 50, isDestroyed: () => false,
      getURL: () => 'https://bwtstage.bluewavetrading.com/wp-login.php',
      executeJavaScript: vi.fn(() => new Promise<boolean>(resolve => { verify = resolve; })) });
    const owner = Object.assign(new EventEmitter(), { id: 60, isDestroyed: () => false, send: vi.fn() });
    const dispose = auth.bind(wc as unknown as WebContents, () => owner as unknown as WebContents);
    wc.emit('did-finish-load');
    if (reason === 'dispose') dispose();
    else wc.emit('did-start-navigation', {}, 'https://other.example/', false, true);
    verify(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(owner.send).not.toHaveBeenCalled();
    expect(vault.read).not.toHaveBeenCalled();
    dispose();
  });
  it('keeps saved secrets in main, binds reuse to the requesting renderer, and rejects a stale vault result', async () => {
    const secret = { username: 'fixture-user', password: 'fixture-vault-secret' };
    let resolveRead!: (value: typeof secret) => void;
    const vault = { read: vi.fn().mockImplementation(() => new Promise(resolve => { resolveRead = resolve; })), write: vi.fn().mockResolvedValue(undefined) };
    const auth = new BrowserHttpAuth(vault);
    const wc = Object.assign(new EventEmitter(), { id: 50, isDestroyed: () => false });
    const owner = Object.assign(new EventEmitter(), { id: 60, isDestroyed: () => false, send: vi.fn() });
    const callback = vi.fn();
    auth.request(wc as unknown as WebContents, () => owner as unknown as WebContents,
      { origin: 'https://bwtstage.bluewavetrading.com', realm: '', retry: false, kind: 'wordpress' }, callback,
      browserCredentialTarget('https://bwtstage.bluewavetrading.com', 'wordpress'));
    // Resolving the availability check exposes metadata only.
    resolveRead(secret);
    await new Promise(resolve => setImmediate(resolve));
    const request = owner.send.mock.calls[0][1];
    expect(request).toMatchObject({ savedLogin: true, canSave: true, kind: 'wordpress' });
    expect(JSON.stringify(request)).not.toContain(secret.password);
    expect(await auth.submit(request.requestId, 999, null, { useSaved: true })).toBe(false);
    expect(vault.read).toHaveBeenCalledTimes(1);
    const pending = auth.submit(request.requestId, owner.id, null, { useSaved: true });
    expect(await auth.submit(request.requestId, owner.id, null)).toBe(true);
    resolveRead(secret);
    expect(await pending).toBe(false);
    expect(callback).toHaveBeenCalledExactlyOnceWith();
  });

  it('saves only with explicit opt-in and preserves the prompt when the OS vault fails', async () => {
    const vault = { read: vi.fn().mockResolvedValue(null), write: vi.fn().mockRejectedValue(new Error('OS unavailable')) };
    const auth = new BrowserHttpAuth(vault);
    const wc = Object.assign(new EventEmitter(), { id: 50, isDestroyed: () => false });
    const owner = Object.assign(new EventEmitter(), { id: 60, isDestroyed: () => false, send: vi.fn() });
    const callback = vi.fn();
    auth.request(wc as unknown as WebContents, () => owner as unknown as WebContents,
      { origin: 'https://bwtstage.bluewavetrading.com', realm: '', retry: false }, callback,
      browserCredentialTarget('https://bwtstage.bluewavetrading.com', 'http', 'Staging', 'basic'));
    await new Promise(resolve => setImmediate(resolve));
    const request = owner.send.mock.calls[0][1];
    const secret = { username: 'test', password: 'fixture' };
    await expect(auth.submit(request.requestId, 60, secret, { save: true })).rejects.toThrow();
    expect(callback).not.toHaveBeenCalled();
    expect(await auth.submit(request.requestId, 60, secret)).toBe(true);
    expect(vault.write).toHaveBeenCalledTimes(1);
  });
  it('holds the challenge for the user and accepts credentials only from its owning renderer, once', () => {
    const { auth, owner, challenge } = fixture();
    const { preventDefault, callback } = challenge();
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(callback).not.toHaveBeenCalled();
    const request = owner.send.mock.calls[0][1];
    expect(request).toMatchObject({ origin: 'https://staging.example', realm: 'Staging' });
    expect(JSON.stringify(request)).not.toContain('secret');
    expect(auth.respond(request.requestId, 99, { username: 'tester', password: 'example-password' })).toBe(false);
    expect(callback).not.toHaveBeenCalled();
    expect(auth.respond(request.requestId, owner.id, { username: 'tester', password: 'example-password' })).toBe(true);
    expect(callback).toHaveBeenCalledExactlyOnceWith('tester', 'example-password');
    expect(auth.respond(request.requestId, owner.id, null)).toBe(false);
  });

  it.each(['navigation', 'disposal', 'cancellation'])('cancels on %s and rejects stale answers', reason => {
    const { auth, events, owner, challenge, dispose } = fixture();
    const { callback } = challenge();
    const request = owner.send.mock.calls[0][1];
    if (reason === 'navigation') events.emit('did-start-navigation', {}, 'https://other.example', false, true);
    if (reason === 'disposal') dispose();
    if (reason === 'cancellation') auth.respond(request.requestId, owner.id, null);
    expect(callback).toHaveBeenCalledExactlyOnceWith();
    expect(auth.respond(request.requestId, owner.id, { username: 'tester', password: 'stale' })).toBe(false);
    expect(owner.send).toHaveBeenCalledWith('browser-session:auth-dismissed', { requestId: request.requestId });
  });

  it.each([{ isProxy: true }, { host: 'other.example' }, { scheme: 'ntlm' }])('does not prompt for a mismatched or unsupported challenge: %j', overrides => {
    const { owner, challenge } = fixture();
    const { callback } = challenge(overrides);
    expect(owner.send).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledExactlyOnceWith();
  });

  it('supports Electron 43 URL-only challenges and flags a rejected credential retry', () => {
    const { auth, owner, challenge } = fixture();
    challenge({}, { isRequestForNavigation: undefined, firstAuthAttempt: undefined });
    const first = owner.send.mock.calls[0][1];
    auth.respond(first.requestId, owner.id, { username: 'tester', password: 'incorrect' });
    challenge({}, { isRequestForNavigation: undefined, firstAuthAttempt: undefined });
    expect(owner.send.mock.calls.at(-1)?.[1]).toMatchObject({ retry: true });
  });

  it('rejects subresource challenges and cancels when the owning renderer closes', () => {
    const { wc, owner, challenge } = fixture();
    wc.getURL.mockReturnValueOnce('https://staging.example/different-page');
    expect(challenge().callback).toHaveBeenCalledExactlyOnceWith();
    expect(owner.send).not.toHaveBeenCalled();
    const next = challenge();
    owner.emit('destroyed');
    expect(next.callback).toHaveBeenCalledExactlyOnceWith();
  });

  it('holds an early challenge until its own browser view attaches', () => {
    const events = new EventEmitter();
    const wc = Object.assign(events, { id: 30, isDestroyed: () => false, getURL: () => '' });
    let owner: WebContents | null = null;
    const auth = new BrowserHttpAuth();
    auth.bind(wc as unknown as WebContents, () => owner);
    const callback = vi.fn();
    events.emit('did-start-navigation', {}, 'https://staging.example/', false, true);
    events.emit('login', { preventDefault() {} }, { url: 'https://staging.example/' },
      { host: 'staging.example', port: 443, scheme: 'basic', realm: '', isProxy: false }, callback);
    expect(callback).not.toHaveBeenCalled();
    const renderer = Object.assign(new EventEmitter(), { id: 40, isDestroyed: () => false, send: vi.fn() });
    owner = renderer as unknown as WebContents;
    auth.showPending(wc as unknown as WebContents);
    expect(renderer.send).toHaveBeenCalledWith('browser-session:auth-required', expect.objectContaining({ origin: 'https://staging.example' }));
    auth.respond(renderer.send.mock.calls[0][1].requestId, 40, null);
  });
});
