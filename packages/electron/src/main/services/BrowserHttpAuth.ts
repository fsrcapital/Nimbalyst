import { randomUUID } from 'node:crypto';
import type { AuthInfo, Event, LoginAuthenticationResponseDetails, WebContents } from 'electron';
import type { BrowserHttpAuthCredentials, BrowserHttpAuthRequest, BrowserLoginOptions } from '../../shared/browserHttpAuth';
import { browserCredentialTarget, type BrowserCredentialVault } from './WindowsBrowserCredentials';
import { isStagingWordPressLogin, wordPressLoginScript } from './browserWordPressLogin';

interface PendingAuth {
  wc: WebContents;
  getOwner: () => WebContents | null;
  owner: WebContents | null;
  request: BrowserHttpAuthRequest;
  callback: (username?: string, password?: string) => void;
  timer: ReturnType<typeof setTimeout>;
  ownerDestroyed: () => void;
  recordAttempt: () => void;
  target?: string;
  busy?: boolean;
}

/** Owns user login requests. Secrets stay in main and the Windows vault. */
export class BrowserHttpAuth {
  private pending = new Map<string, PendingAuth>();
  constructor(private readonly vault?: BrowserCredentialVault) {}

  bind(wc: WebContents, getOwner: () => WebContents | null): () => void {
    let navigationUrl = '';
    const attempted = new Set<string>();
    let navigationVersion = 0;
    const cancel = () => this.cancelFor(wc);
    const login = (event: Event, details: LoginAuthenticationResponseDetails, authInfo: AuthInfo,
      callback: (username?: string, password?: string) => void): void => {
      event.preventDefault();
      cancel();
      let url: URL;
      try { url = new URL(details.url); } catch { callback(); return; }
      // Electron 43 supplies only `url`; newer Electron builds add explicit
      // navigation/retry flags. Match the tracked top-level URL on both.
      const extended = details as typeof details & { isRequestForNavigation?: boolean; firstAuthAttempt?: boolean };
      const topLevelUrl = navigationUrl || wc.getURL();
      let sameDocument = false;
      try {
        const expected = new URL(topLevelUrl);
        expected.hash = '';
        url.hash = '';
        sameDocument = expected.href === url.href;
      } catch { /* Not a top-level web navigation. */ }
      const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
      if (!sameDocument || extended.isRequestForNavigation === false || authInfo.isProxy ||
          !['basic', 'digest'].includes(authInfo.scheme.toLowerCase()) ||
          !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
          url.hostname.toLowerCase() !== authInfo.host.toLowerCase() || port !== authInfo.port) {
        callback();
        return;
      }
      const challengeKey = JSON.stringify([url.origin, authInfo.realm, authInfo.scheme]);
      this.request(wc, getOwner,
        { origin: url.origin, realm: authInfo.realm.slice(0, 300), retry: extended.firstAuthAttempt === false || attempted.has(challengeKey), kind: 'http' },
        callback, browserCredentialTarget(url.origin, 'http', authInfo.realm, authInfo.scheme), () => attempted.add(challengeKey));
    };
    const navigate = (_event: Event, url: string, _inPlace: boolean, isMainFrame: boolean): void => {
      if (isMainFrame) { cancel(); navigationUrl = url; attempted.clear(); navigationVersion++; }
    };
    const redirect = (_event: Event, url: string, _inPlace: boolean, isMainFrame: boolean): void => {
      if (isMainFrame) { cancel(); navigationUrl = url; navigationVersion++; }
    };
    const wordpress = async () => {
      if (!this.vault || wc.isDestroyed() || !isStagingWordPressLogin(wc.getURL())) return;
      const version = navigationVersion;
      try {
        const valid = await wc.executeJavaScript(wordPressLoginScript());
        if (!valid || wc.isDestroyed() || version !== navigationVersion || !isStagingWordPressLogin(wc.getURL())) return;
        this.request(wc, getOwner, { origin: new URL(wc.getURL()).origin, realm: 'WordPress', kind: 'wordpress', retry: false },
          (username, password) => {
            if (username === undefined || password === undefined || wc.isDestroyed() || version !== navigationVersion || !isStagingWordPressLogin(wc.getURL())) return;
            // Called directly in main, never through agent tools or a renderer.
            void wc.executeJavaScript(wordPressLoginScript({ username, password })).catch(() => {});
          }, browserCredentialTarget(new URL(wc.getURL()).origin, 'wordpress'));
      } catch { /* Ordinary manual page sign-in remains available. */ }
    };
    wc.on('login', login);
    wc.on('did-start-navigation', navigate);
    wc.on('did-redirect-navigation', redirect);
    wc.on('did-finish-load', wordpress);
    wc.once('destroyed', cancel);
    wc.on('render-process-gone', cancel);
    return () => {
      navigationVersion++;
      cancel();
      wc.off('login', login);
      wc.off('did-start-navigation', navigate);
      wc.off('did-redirect-navigation', redirect);
      wc.off('did-finish-load', wordpress);
      wc.off('destroyed', cancel);
      wc.off('render-process-gone', cancel);
    };
  }

  request(wc: WebContents, getOwner: () => WebContents | null, request: Omit<BrowserHttpAuthRequest, 'requestId'>,
    callback: PendingAuth['callback'], target?: string, recordAttempt = () => {}): void {
    this.cancelFor(wc);
    const requestId = randomUUID();
    const timer = setTimeout(() => this.finish(requestId, null), 120_000);
    timer.unref?.();
    this.pending.set(requestId, { wc, getOwner, request: { ...request, requestId }, callback, timer,
      owner: null, ownerDestroyed: () => this.finish(requestId, null), recordAttempt, target });
    this.showPending(wc);
  }

  /** Initial navigation can challenge before the editor has attached its native view. */
  showPending(wc: WebContents): void {
    for (const pending of this.pending.values()) {
      if (pending.wc !== wc || pending.owner) continue;
      const owner = pending.getOwner();
      if (!owner || owner.isDestroyed()) continue;
      pending.owner = owner;
      owner.once('destroyed', pending.ownerDestroyed);
      const show = (savedLogin = false, canSave = false) => {
        if (this.pending.get(pending.request.requestId) !== pending || owner.isDestroyed() || pending.getOwner()?.id !== owner.id) return;
        owner.send('browser-session:auth-required', { ...pending.request, savedLogin, canSave });
      };
      if (this.vault && pending.target) {
        void this.vault.read(pending.target).then(saved => show(!!saved, true), () => show());
      } else show();
    }
  }

  async submit(requestId: string, senderId: number, credentials: BrowserHttpAuthCredentials | null, options: BrowserLoginOptions = {}): Promise<boolean> {
    const pending = this.pending.get(requestId);
    const owned = () => this.pending.get(requestId) === pending && !!pending?.owner && pending.owner.id === senderId &&
      !pending.owner.isDestroyed() && !pending.wc.isDestroyed() && pending.getOwner()?.id === senderId;
    if (!owned()) return false;
    if (!options || (options.save !== undefined && typeof options.save !== 'boolean') ||
      (options.useSaved !== undefined && typeof options.useSaved !== 'boolean')) return false;
    // Escape/Cancel must remain effective while a vault read is in flight.
    if (credentials === null && !options.save && !options.useSaved) return this.respond(requestId, senderId, null);
    if (pending!.busy) return false;
    if (!options.save && !options.useSaved) return this.respond(requestId, senderId, credentials);
    if (!pending!.target || !this.vault || (options.save && options.useSaved)) return false;
    pending!.busy = true;
    try {
      if (options.useSaved) {
        const saved = await this.vault.read(pending!.target);
        if (!owned() || !saved) return false;
        return this.respond(requestId, senderId, saved);
      }
      if (!credentials || typeof credentials.username !== 'string' || typeof credentials.password !== 'string' ||
        credentials.username.length > 4096 || credentials.password.length > 4096) return false;
      await this.vault.write(pending!.target, credentials);
      if (!owned()) return false;
      return this.respond(requestId, senderId, credentials);
    } finally { pending!.busy = false; }
  }

  respond(requestId: string, senderId: number, credentials: BrowserHttpAuthCredentials | null): boolean {
    const pending = this.pending.get(requestId);
    if (!pending?.owner || pending.owner.id !== senderId || pending.owner.isDestroyed() ||
        pending.wc.isDestroyed() || pending.getOwner()?.id !== senderId) return false;
    if (credentials !== null && (!credentials || typeof credentials.username !== 'string' ||
        typeof credentials.password !== 'string' || credentials.username.length > 4096 || credentials.password.length > 4096)) return false;
    this.finish(requestId, credentials);
    return true;
  }

  private cancelFor(wc: WebContents): void {
    for (const [id, pending] of this.pending) {
      if (pending.wc === wc) this.finish(id, null);
    }
  }

  private finish(requestId: string, credentials: BrowserHttpAuthCredentials | null): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    this.pending.delete(requestId);
    clearTimeout(pending.timer);
    if (pending.owner) {
      pending.owner.off('destroyed', pending.ownerDestroyed);
      if (!pending.owner.isDestroyed()) pending.owner.send('browser-session:auth-dismissed', { requestId });
    }
    if (credentials) { pending.recordAttempt(); pending.callback(credentials.username, credentials.password); }
    else pending.callback();
  }
}
