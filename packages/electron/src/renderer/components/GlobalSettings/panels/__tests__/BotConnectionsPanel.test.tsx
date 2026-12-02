import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotConnectionsPanel } from '../BotConnectionsPanel';

afterEach(() => { vi.unstubAllGlobals(); });

describe('BotConnectionsPanel', () => {
  it('grants selected projects, shows a token only at creation, and revokes access', async () => {
    const connection = { id: 'bot-1', name: 'Grokbot', workspacePaths: ['/chosen'], createdAt: 1, webhooks: [{ sessionId: 'session-1', workspacePath: '/chosen', resultRevision: 1, capturePending: false, status: 'pending', attempts: 1, pendingDeliveries: 1, error: 'HTTP 503' }] };
    let connections: typeof connection[] = [];
    const invoke = vi.fn(async (channel: string, input?: unknown) => {
      if (channel === 'bot-access:list') return { connections, port: 3457 };
      if (channel === 'bot-access:create') { connections = [connection]; return { ...connection, token: 'nb1.secret' }; }
      if (channel === 'bot-access:revoke') { connections = []; return { success: true }; }
      if (channel === 'bot-access:test-webhook') return { registered: true };
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const previous = window.electronAPI;
    window.electronAPI = { invoke } as any;
    try {
      const { unmount } = render(<BotConnectionsPanel projects={[{ path: '/chosen', name: 'Chosen Project' }, { path: '/other', name: 'Other Project' }]} />);
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('bot-access:list'));
      fireEvent.click(screen.getByLabelText('Chosen Project'));
      fireEvent.click(screen.getByRole('button', { name: 'Create Bot Connection' }));
      await screen.findByLabelText('Bot Token');
      expect(invoke).toHaveBeenCalledWith('bot-access:create', { name: 'Grokbot', workspacePaths: ['/chosen'] });
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss Token' }));
      expect(screen.queryByLabelText('Bot Token')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Test Delivery' }));
      await waitFor(() => expect(invoke).toHaveBeenCalledWith('bot-access:test-webhook', { botId: 'bot-1', workspacePath: '/chosen', sessionId: 'session-1' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Test Delivery' }).hasAttribute('disabled')).toBe(false));
      unmount();
      render(<BotConnectionsPanel projects={[]} />);
      await screen.findByRole('button', { name: 'Revoke Grokbot' });
      expect(screen.queryByLabelText('Bot Token')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Revoke Grokbot' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Revoke Grokbot' })).toBeNull());
      expect(invoke).toHaveBeenCalledWith('bot-access:revoke', 'bot-1');
    } finally { window.electronAPI = previous; }
  });
});
