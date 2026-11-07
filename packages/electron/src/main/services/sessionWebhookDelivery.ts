import type { SessionWebhookConfig, SessionWebhookEvent } from './SessionWebhooks';

/** Configuration is validated at registration. Never follow a redirect with a sender credential. */
export async function postSessionWebhook(config: SessionWebhookConfig, event: SessionWebhookEvent): Promise<number> {
  const response = await fetch(config.url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', [config.authentication.header]: config.authentication.value },
    body: JSON.stringify(event), redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  await response.body?.cancel();
  return response.status;
}
