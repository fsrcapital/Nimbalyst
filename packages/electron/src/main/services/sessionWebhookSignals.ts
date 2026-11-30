import type { SessionWebhookEventType } from './SessionWebhooks';

let listener: ((sessionId: string, type: SessionWebhookEventType, error?: string) => void) | undefined;
export function setSessionWebhookListener(value: typeof listener) { listener = value; }
/** Keep storage errors out of the agent's lifecycle. The outbox reports capture errors separately. */
export function signalSessionWebhook(sessionId: string, type: SessionWebhookEventType, error?: string) {
  try { listener?.(sessionId, type, error); }
  catch { console.error('[SessionWebhooks] Could not persist lifecycle event.'); }
}
