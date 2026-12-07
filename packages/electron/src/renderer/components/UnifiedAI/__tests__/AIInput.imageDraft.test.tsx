import React, { useState } from 'react';
import { createStore, Provider } from 'jotai';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AIInput } from '../AIInput';
import { advancedSettingsAtom } from '../../../store/atoms/appSettings';
import type { ChatAttachment } from '@nimbalyst/runtime/ai/server/types';

const originalArrayBuffer = Object.getOwnPropertyDescriptor(File.prototype, 'arrayBuffer');
const originalElectronAPI = Object.getOwnPropertyDescriptor(window, 'electronAPI');

afterEach(() => {
  vi.restoreAllMocks();
  if (originalArrayBuffer) Object.defineProperty(File.prototype, 'arrayBuffer', originalArrayBuffer);
  else Reflect.deleteProperty(File.prototype, 'arrayBuffer');
  if (originalElectronAPI) Object.defineProperty(window, 'electronAPI', originalElectronAPI);
  else Reflect.deleteProperty(window, 'electronAPI');
});

it('keeps text typed while a pasted image saves and sends both together', async () => {
  let finishSave!: (result: unknown) => void;
  const save = new Promise(resolve => { finishSave = resolve; });
  const invoke = vi.fn((channel: string) => {
    if (channel === 'attachment:validate') return Promise.resolve({ valid: true });
    if (channel === 'attachment:save') return save;
    return Promise.resolve([]);
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { invoke },
  });
  Object.defineProperty(File.prototype, 'arrayBuffer', {
    configurable: true,
    value: async () => new Uint8Array([1]).buffer,
  });
  vi.spyOn(window, 'alert').mockImplementation(() => {});

  const sent: Array<{ text: string; attachments: ChatAttachment[] }> = [];
  function Harness() {
    const [text, setText] = useState('');
    const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
    return <AIInput
      value={text}
      onChange={setText}
      onSend={message => sent.push({ text: message ?? '', attachments })}
      sessionId="session-1"
      workspacePath="C:\\workspace"
      attachments={attachments}
      onAttachmentAdd={attachment => setAttachments(current => [...current, attachment])}
      testId="composer"
    />;
  }

  render(<Harness />);
  const composer = screen.getByTestId('composer') as HTMLTextAreaElement;
  const file = new File([new Uint8Array([1])], 'clipboard.png', { type: 'image/png' });
  fireEvent.paste(composer, {
    clipboardData: { items: [{ type: 'image/png', getAsFile: () => file }] },
  });
  fireEvent.change(composer, { target: { value: 'Please inspect this screenshot' } });
  fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' });
  expect(sent).toHaveLength(0);

  await act(async () => {
    finishSave({ success: true, attachment: { id: 'image-1', filename: 'clipboard.png', filepath: 'C:\\temp\\clipboard.png', mimeType: 'image/png' } });
    await save;
  });

  expect(composer.value).toContain('Please inspect this screenshot');
  expect(sent).toHaveLength(1);
  expect(sent[0].text).toContain('Please inspect this screenshot');
  expect(sent[0].attachments).toHaveLength(1);
});

it('sends an image-only draft with the configured send key or the send button', () => {
  const store = createStore();
  store.set(advancedSettingsAtom, { ...store.get(advancedSettingsAtom), chatSendKey: 'mod-enter' });
  const attachment: ChatAttachment = {
    id: 'image-1',
    filename: 'clipboard.png',
    filepath: 'clipboard.png',
    mimeType: 'image/png',
    size: 1,
    type: 'image',
    addedAt: 0,
  };
  const send = vi.fn();
  render(
    <Provider store={store}>
      <AIInput value="" onChange={vi.fn()} onSend={send} attachments={[attachment]} testId="composer" />
    </Provider>,
  );

  const composer = screen.getByTestId('composer');
  const button = screen.getByRole('button', { name: 'Send message' });
  expect(button.title).toMatch(/(?:Cmd|Ctrl)\+Enter/);

  fireEvent.keyDown(composer, { key: 'Enter' });
  expect(send).not.toHaveBeenCalled();

  fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true });
  expect(send).toHaveBeenCalledTimes(1);

  fireEvent.click(button);
  expect(send).toHaveBeenCalledTimes(2);
});
