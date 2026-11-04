import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';

const { handlers, service } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  service: { on: vi.fn(), respondToHttpAuth: vi.fn(() => true) },
}));
vi.mock('../../utils/ipcRegistry', () => ({
  safeHandle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler),
}));
vi.mock('../../services/BrowserSessionService', () => ({
  BrowserSessionService: { getInstance: () => service },
}));

import {
  BROWSER_TRANSCRIPT_IMAGE_DIRNAME,
  getBrowserTranscriptImageDir,
  registerBrowserSessionHandlers,
} from '../BrowserSessionHandlers';

describe('getBrowserTranscriptImageDir', () => {
  it('stores transcript screenshots under a durable .nimbalyst subdirectory', () => {
    const workspacePath = path.join('/tmp', 'workspace');

    expect(getBrowserTranscriptImageDir(workspacePath)).toBe(
      path.resolve(workspacePath, '.nimbalyst', BROWSER_TRANSCRIPT_IMAGE_DIRNAME),
    );
  });

  it('normalizes the workspace path before joining the transcript image directory', () => {
    const workspacePath = path.join('/tmp', 'workspace', '..', 'workspace', '.');

    expect(getBrowserTranscriptImageDir(workspacePath)).toBe(
      path.resolve('/tmp', 'workspace', '.nimbalyst', BROWSER_TRANSCRIPT_IMAGE_DIRNAME),
    );
  });
});

describe('browser authentication IPC', () => {
  it('rejects a subframe and forwards an owning main-frame reply without broadcasting credentials', () => {
    registerBrowserSessionHandlers();
    const respond = handlers.get('browser-session:respond-auth')!;
    const mainFrame = {};
    const sender = { id: 20, mainFrame };
    const payload = { requestId: 'pending', credentials: { username: 'fixture-user', password: 'fixture-password' } };
    expect(respond({ sender, senderFrame: {} }, payload)).toBe(false);
    expect(service.respondToHttpAuth).not.toHaveBeenCalled();
    expect(respond({ sender, senderFrame: mainFrame }, payload)).toBe(true);
    expect(service.respondToHttpAuth).toHaveBeenCalledExactlyOnceWith('pending', 20, payload.credentials);
  });
});
