import { createHash, randomUUID } from 'crypto';

export type SessionWebhookEventType = 'completed' | 'failed' | 'needs_input' | 'cancelled';
export interface SessionWebhookConfig {
  url: string;
  authentication: { header: string; value: string };
}
export interface SessionWebhookEvent {
  eventId: string;
  sessionId: string;
  requestId: string;
  type: SessionWebhookEventType | 'test';
  timestamp: string;
  resultRevision: number;
}
export interface WebhookResult {
  state: string;
  latestResponse?: string | null;
  changedFiles?: string[];
  tests?: unknown;
  reviews?: unknown;
  errors?: string[];
  queueOutcome?: string | null;
}
interface Delivery {
  event: SessionWebhookEvent;
  status: 'pending' | 'delivered' | 'disabled';
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  deliveredAt?: string;
}
interface Registration {
  botId: string;
  workspacePath: string;
  sessionId: string;
  requestId: string;
  protectedConfig: string;
  revision: number;
  generation: number;
  terminal: boolean;
  capture?: { type: SessionWebhookEventType; timestamp: string; nextAttemptAt: number; attempts: number; error?: string };
  result?: WebhookResult;
  resultRequestId?: string;
  signature?: string;
  captureError?: string;
  deliveries: Delivery[];
}
export interface SessionWebhookState { registrations: Registration[] }
interface Dependencies {
  read(): SessionWebhookState | undefined;
  write(state: SessionWebhookState): void;
  seal(value: string): string;
  open(value: string): string;
  authorized(botId: string, workspacePath: string, sessionId: string): boolean;
  // null means the provider/queue has not finished persisting its result yet.
  readResult(workspacePath: string, sessionId: string, type: SessionWebhookEventType): Promise<WebhookResult | null>;
  send(config: SessionWebhookConfig, event: SessionWebhookEvent): Promise<number>;
  now?: () => number;
}

export function validateSessionWebhook(value: unknown): SessionWebhookConfig {
  const input = value as Partial<SessionWebhookConfig> | null;
  if (!input || typeof input !== 'object' || typeof input.url !== 'string' || input.url.length > 8192) throw new Error('Invalid webhook configuration.');
  let url: URL;
  try { url = new URL(input.url); } catch { throw new Error('Webhook URL must be a valid HTTPS URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Webhook URL must use HTTPS without embedded credentials or a fragment.');
  const auth = input.authentication;
  if (!auth || typeof auth.header !== 'string' || !/^(authorization|x-[a-z0-9-]{1,96})$/i.test(auth.header)
    || typeof auth.value !== 'string' || !auth.value || auth.value.length > 8192 || /[\x00-\x1f\x7f]/.test(auth.value)) {
    throw new Error('Webhook authentication requires Authorization or an X- header and a nonempty, single-line value.');
  }
  return { url: url.href, authentication: { header: auth.header, value: auth.value } };
}

const backoff = (attempt: number) => Math.min(3_600_000, 1000 * 2 ** Math.min(attempt, 12));

/** Durable outbox. Only the six-field event envelope leaves the desktop.
 * Result + outbox are saved in one atomic settings write before any HTTP POST.
 * The receiver must deduplicate eventId: a crash after its ACK can cause replay. */
export class SessionWebhooks {
  private running?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly deps: Dependencies) {}
  private now() { return this.deps.now?.() ?? Date.now(); }
  private read(): SessionWebhookState { return { registrations: this.deps.read()?.registrations ?? [] }; }
  private update(sessionId: string, fn: (registration: Registration) => void) {
    const state = this.read();
    const registration = state.registrations.find((r) => r.sessionId === sessionId);
    if (registration) { fn(registration); this.deps.write(state); }
  }

  register(botId: string, workspacePath: string, sessionId: string, requestId: string, input: unknown) {
    const config = validateSessionWebhook(input);
    const state = this.read();
    if (state.registrations.some((r) => r.sessionId === sessionId)) throw new Error('This session already has a webhook.');
    state.registrations.push({ botId, workspacePath, sessionId, requestId, protectedConfig: this.deps.seal(JSON.stringify(config)), revision: 0, generation: 0, terminal: false, deliveries: [] });
    this.deps.write(state);
  }

  beginRequest(sessionId: string, requestId: string) {
    this.update(sessionId, (r) => {
      if (r.capture || !r.terminal) throw new Error('The previous session request has not settled. Retry this follow-up later.');
      r.requestId = requestId; r.terminal = false; r.generation++; r.signature = undefined;
    });
  }

  signal(sessionId: string, type: SessionWebhookEventType, error?: string) {
    this.update(sessionId, (r) => {
      if (r.terminal) return;
      // Errors/cancellation are authoritative even when endSession then emits idle.
      if (r.capture?.type === 'cancelled' || (r.capture?.type === 'failed' && type !== 'cancelled')) return;
      r.generation++;
      r.capture = { type, timestamp: new Date(this.now()).toISOString(), nextAttemptAt: this.now(), attempts: 0, ...(error ? { error: error.slice(0, 4000) } : {}) };
    });
  }

  status(sessionId: string) {
    const r = this.read().registrations.find((entry) => entry.sessionId === sessionId);
    if (!r) return { registered: false };
    return { registered: true, resultRevision: r.revision, capturePending: !!r.capture, captureError: r.captureError ?? null,
      deliveries: r.deliveries.map(({ event, status, attempts, lastError, nextAttemptAt, deliveredAt }) => ({ ...event, status, attempts, lastError, nextAttemptAt: status === 'pending' ? new Date(nextAttemptAt).toISOString() : null, deliveredAt: deliveredAt ?? null })) };
  }

  snapshot(sessionId: string) {
    const r = this.read().registrations.find((entry) => entry.sessionId === sessionId);
    return r?.result ? { ...r.result, resultRevision: r.revision, requestId: r.resultRequestId ?? r.requestId, sessionId } : null;
  }

  listForBot(botId: string) {
    return this.read().registrations.filter((r) => r.botId === botId).map((r) => {
      const latest = r.deliveries.find((d) => d.status === 'pending' && d.lastError) ?? r.deliveries.at(-1);
      return { sessionId: r.sessionId, workspacePath: r.workspacePath, resultRevision: r.revision,
        capturePending: !!r.capture, error: r.captureError ?? latest?.lastError ?? null,
        status: latest?.status ?? 'registered', attempts: latest?.attempts ?? 0,
        pendingDeliveries: r.deliveries.filter((d) => d.status === 'pending').length };
    });
  }

  test(sessionId: string) {
    this.update(sessionId, (r) => { r.deliveries.push(this.delivery(r, 'test', new Date(this.now()).toISOString())); });
    return this.status(sessionId);
  }
  private delivery(r: Registration, type: SessionWebhookEvent['type'], timestamp: string): Delivery {
    return { event: { eventId: randomUUID(), sessionId: r.sessionId, requestId: r.requestId, type, timestamp, resultRevision: r.revision }, status: 'pending', attempts: 0, nextAttemptAt: this.now(), lastError: null };
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.drain().catch(() => console.error('[SessionWebhooks] Outbox storage unavailable; delivery will retry.')); }, 1000);
    this.timer.unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
  /** One recovery pass after repositories are ready; not scheduled result polling. */
  async recover() {
    for (const r of this.read().registrations) {
      if (r.terminal || r.capture || !this.deps.authorized(r.botId, r.workspacePath, r.sessionId)) continue;
      const result = await this.deps.readResult(r.workspacePath, r.sessionId, 'completed');
      const latest = this.read().registrations.find((entry) => entry.sessionId === r.sessionId);
      if (!latest || latest.generation !== r.generation || latest.capture || latest.terminal) continue;
      if (!result) continue; // Recovered queued work will signal when it settles.
      if (result.state === 'waiting_for_input') this.signal(r.sessionId, 'needs_input');
      else if (result.queueOutcome === 'completed') this.signal(r.sessionId, 'completed');
      else if (result.queueOutcome === 'failed' || result.state === 'error') this.signal(r.sessionId, 'failed');
    }
  }
  drain(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.flush().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async flush() {
    for (const entry of this.read().registrations) {
      const { sessionId } = entry;
      if (!entry.capture && !entry.deliveries.some((d) => d.status === 'pending')) continue;
      if (!this.deps.authorized(entry.botId, entry.workspacePath, sessionId)) {
        this.update(sessionId, (r) => { delete r.capture; for (const d of r.deliveries) if (d.status === 'pending') { d.status = 'disabled'; d.lastError = 'Bot access revoked.'; } });
        continue;
      }
      const capture = entry.capture;
      if (capture && capture.nextAttemptAt <= this.now()) {
        try {
          const result = await this.deps.readResult(entry.workspacePath, sessionId, capture.type);
          if (!result) throw new Error('Result not ready');
          if (capture.error) result.errors = [...new Set([...(result.errors ?? []), capture.error])];
          this.update(sessionId, (r) => {
            if (r.generation !== entry.generation) return;
            delete r.capture; delete r.captureError;
            if (capture.type === 'needs_input' && result.state !== 'waiting_for_input') return;
            const type = capture.type === 'completed' && (result.queueOutcome === 'failed' || result.state === 'error') ? 'failed' : capture.type;
            const signature = createHash('sha256').update(JSON.stringify({ type, result, requestId: r.requestId })).digest('hex');
            if (r.signature === signature) return;
            r.revision++; r.result = result; r.resultRequestId = r.requestId; r.signature = signature;
            r.terminal = type !== 'needs_input';
            r.deliveries.push(this.delivery(r, type, capture.timestamp));
            // Keep all undelivered events and a bounded visible ACK history.
            const acknowledged = r.deliveries.filter((d) => d.status !== 'pending').slice(-50);
            r.deliveries = [...acknowledged, ...r.deliveries.filter((d) => d.status === 'pending')];
          });
        } catch {
          this.update(sessionId, (r) => {
            if (r.generation !== entry.generation || !r.capture) return;
            r.captureError = 'Session result is not available yet; capture will retry.';
            r.capture.nextAttemptAt = this.now() + backoff(++r.capture.attempts);
          });
        }
      }
      const current = this.read().registrations.find((r) => r.sessionId === sessionId)!;
      for (const delivery of current.deliveries.filter((d) => d.status === 'pending' && d.nextAttemptAt <= this.now())) {
        if (!this.deps.authorized(current.botId, current.workspacePath, sessionId)) break;
        // Persist attempt before sending. If interrupted, replay the same event.
        this.update(sessionId, (r) => {
          const d = r.deliveries.find((d) => d.event.eventId === delivery.event.eventId)!;
          d.attempts++; d.nextAttemptAt = this.now() + backoff(d.attempts);
        });
        let status: number | undefined;
        try { status = await this.deps.send(JSON.parse(this.deps.open(current.protectedConfig)), delivery.event); } catch { /* Never expose URLs, header values, or response bodies in errors. */ }
        this.update(sessionId, (r) => {
          const d = r.deliveries.find((d) => d.event.eventId === delivery.event.eventId)!;
          if (status !== undefined && status >= 200 && status < 300) {
            d.status = 'delivered'; d.lastError = null; d.deliveredAt = new Date(this.now()).toISOString();
          } else { d.lastError = status === undefined ? 'Delivery failed (network, timeout, or credential storage unavailable).' : `HTTP ${status}`; }
        });
      }
    }
  }
}
