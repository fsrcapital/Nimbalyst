// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../../contexts/DialogContext';
import { initBrowserHttpAuthListeners } from '../../store/listeners/browserHttpAuthListeners';
import { registerBrowserHttpAuthDialog } from '../browserHttpAuthDialog';

let dispose: (() => void) | undefined;
const originalApi = window.electronAPI;
afterEach(() => {
  act(() => dispose?.());
  cleanup();
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: originalApi });
  vi.restoreAllMocks();
});

function setup() {
  const events = new Map<string, (data: any) => void>();
  const invoke = vi.fn().mockResolvedValue(true);
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: {
    invoke, on: (name: string, callback: (data: any) => void) => {
      events.set(name, callback); return () => { events.delete(name); };
    },
  } });
  registerBrowserHttpAuthDialog();
  render(<DialogProvider><div /></DialogProvider>);
  dispose = initBrowserHttpAuthListeners();
  const request = { requestId: 'request-one', origin: 'https://staging.example', realm: 'Staging', retry: false };
  act(() => events.get('browser-session:auth-required')!(request));
  return { invoke, events, request };
}

describe('browser HTTP authentication dialog', () => {
  it('uses saved credentials without requesting or receiving the password through renderer IPC', async () => {
    const { invoke, events } = setup();
    act(() => events.get('browser-session:auth-required')!({ requestId: 'saved', origin: 'https://bwtstage.bluewavetrading.com', realm: 'WordPress', retry: false, kind: 'wordpress', canSave: true, savedLogin: true }));
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Use Saved Login' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('browser-session:respond-auth', {
      requestId: 'saved', credentials: null, options: { useSaved: true },
    }));
  });

  it('sends persistence opt-in only when the user selects Save', async () => {
    const { invoke, events } = setup();
    act(() => events.get('browser-session:auth-required')!({ requestId: 'save', origin: 'https://bwtstage.bluewavetrading.com', realm: '', retry: false, canSave: true }));
    fireEvent.click(screen.getByLabelText('Save in Windows Credential Manager'));
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'fixture-user' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-password' } });
    fireEvent.submit(screen.getByRole('dialog'));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('browser-session:respond-auth', {
      requestId: 'save', credentials: { username: 'fixture-user', password: 'fixture-password' }, options: { save: true },
    }));
  });
  it('submits through user IPC, closes, and clears fields before another origin prompts', async () => {
    const { invoke, events } = setup();
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'tester' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-password' } });
    fireEvent.submit(screen.getByRole('dialog'));
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith('browser-session:respond-auth', {
      requestId: 'request-one', credentials: { username: 'tester', password: 'fixture-password' },
    });
    act(() => events.get('browser-session:auth-dismissed')!({ requestId: 'request-one' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => events.get('browser-session:auth-required')!({ requestId: 'request-two', origin: 'https://other.example', realm: '', retry: false }));
    expect((screen.getByLabelText('Username') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
  });

  it('ignores another request dismissal and cancels its own challenge on Escape', () => {
    const { invoke, events } = setup();
    act(() => events.get('browser-session:auth-dismissed')!({ requestId: 'other-request' }));
    expect(screen.getByRole('dialog')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(invoke).toHaveBeenCalledWith('browser-session:respond-auth', { requestId: 'request-one', credentials: null });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not let a late submission response close a newer challenge', async () => {
    const { invoke, events } = setup();
    let finish!: (accepted: boolean) => void;
    invoke.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
    fireEvent.submit(screen.getByRole('dialog'));
    act(() => {
      events.get('browser-session:auth-dismissed')!({ requestId: 'request-one' });
      events.get('browser-session:auth-required')!({ requestId: 'request-two', origin: 'https://other.example', realm: '', retry: false });
    });
    await act(async () => finish(true));
    expect(screen.getByRole('dialog').textContent).toContain('https://other.example');
  });
});
