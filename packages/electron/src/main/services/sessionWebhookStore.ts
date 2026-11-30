import { safeStorage } from 'electron';
import { getSessionStateManager } from '@nimbalyst/runtime/ai/server/SessionStateManager';
import PrivateSettingsStore from '../utils/privateSettingsStore';
import { getBotAccess } from './botAccessStore';
import { SessionWebhooks, type SessionWebhookState, type SessionWebhookEventType, type WebhookResult } from './SessionWebhooks';
import { setSessionWebhookListener } from './sessionWebhookSignals';
import { runWhenFirstUsable } from './startupMaintenanceGate';
import { postSessionWebhook } from './sessionWebhookDelivery';

let service: SessionWebhooks | undefined;
let unsubscribe: (() => void) | undefined;
export function startSessionWebhooks(readResult: (workspacePath: string, sessionId: string, type: SessionWebhookEventType) => Promise<WebhookResult | null>): SessionWebhooks {
  if (service) { service.start(); return service; }
  const store = new PrivateSettingsStore<{ outbox?: SessionWebhookState }>({ name: 'session-webhooks' });
  service = new SessionWebhooks({
    read: () => store.get('outbox'), write: (value) => store.set('outbox', value),
    seal: (value) => {
      if (!safeStorage.isEncryptionAvailable() || safeStorage.getSelectedStorageBackend?.() === 'basic_text') throw new Error('Secure credential storage is required for webhooks.');
      return safeStorage.encryptString(value).toString('base64');
    },
    open: (value) => safeStorage.decryptString(Buffer.from(value, 'base64')),
    authorized: (botId, workspacePath, sessionId) => getBotAccess().ownsSession(botId, workspacePath, sessionId),
    readResult,
    send: postSessionWebhook,
  });
  setSessionWebhookListener((sessionId, type, error) => service!.signal(sessionId, type, error));
  unsubscribe = getSessionStateManager().subscribe((event) => {
    // Do not treat generic idle/completed (including compaction) as task completion.
    try {
      if (event.type === 'session:error') service!.signal(event.sessionId, 'failed', event.error);
      if (event.type === 'session:waiting') service!.signal(event.sessionId, 'needs_input');
    } catch { console.error('[SessionWebhooks] Could not persist lifecycle event.'); }
    // interruptSession also represents crashes. Explicit Cancel is signalled by AIService.
  });
  service.start();
  const current = service;
  runWhenFirstUsable('session-webhook-recovery', async () => { if (service === current) await current.recover(); });
  return service;
}
export function getSessionWebhooks(): SessionWebhooks {
  if (!service) throw new Error('Session webhooks are not ready.');
  return service;
}
export function listBotWebhooks(botId: string) { return service?.listForBot(botId) ?? []; }
export function stopSessionWebhooks() { service?.stop(); unsubscribe?.(); unsubscribe = undefined; setSessionWebhookListener(undefined); service = undefined; }
