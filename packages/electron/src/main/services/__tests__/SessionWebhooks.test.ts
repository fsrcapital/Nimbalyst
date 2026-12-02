// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { postSessionWebhook } from '../sessionWebhookDelivery';
import { SessionWebhooks, validateSessionWebhook, type SessionWebhookState, type SessionWebhookConfig, type SessionWebhookEvent } from '../SessionWebhooks';

function setup() {
  let state: SessionWebhookState = { registrations: [] };
  let now = 1_800_000_000_000;
  const readResult = vi.fn(async () => ({ state: 'idle', latestResponse: 'Final result', changedFiles: ['a.ts'], tests: { status: 'not_recorded' }, reviews: { status: 'not_recorded' }, errors: [] }));
  const send = vi.fn(async (_config: SessionWebhookConfig, _event: SessionWebhookEvent) => 204);
  const options = {
    read: () => structuredClone(state), write: (value: SessionWebhookState) => { state = structuredClone(value); },
    seal: (value: string) => Buffer.from(value).toString('base64'), open: (value: string) => Buffer.from(value, 'base64').toString(),
    authorized: () => true, readResult, send, now: () => now,
  };
  const service = new SessionWebhooks(options);
  service.register('bot', '/project', 'session', 'request-1', { url: 'https://receiver.example/hook', authentication: { header: 'X-Sender-Key', value: 'private-key' } });
  return { service, options, readResult, send, state: () => state, advance: (ms: number) => { now += ms; } };
}

describe('session webhooks', () => {
  it('POSTs the authenticated JSON envelope over a real transport and refuses credential-bearing redirects', async () => {
    const received: Array<{ method?: string; auth?: string; body: unknown }> = [];
    let redirect = false;
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      received.push({ method: req.method, auth: req.headers['x-sender-key'] as string, body: JSON.parse(Buffer.concat(chunks).toString()) });
      if (redirect) { res.writeHead(302, { Location: '/unexpected' }); res.end(); }
      else { res.writeHead(received.length === 1 ? 503 : 204); res.end(); }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const s = setup();
      // Registration still requires HTTPS. Only the receiver's network boundary
      // is local HTTP here, exercising the production POST implementation.
      s.options.send = ((config, event) => postSessionWebhook({ ...config, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook` }, event)) as typeof s.send;
      s.service.signal('session', 'completed');
      await s.service.drain();
      s.advance(60_000);
      await new SessionWebhooks(s.options).drain();
      expect(received).toHaveLength(2);
      expect(received[0]).toMatchObject({ method: 'POST', auth: 'private-key', body: { type: 'completed', requestId: 'request-1' } });
      expect(received[1].body).toEqual(received[0].body);
      redirect = true;
      await expect(postSessionWebhook({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, authentication: { header: 'X-Sender-Key', value: 'secret' } }, received[0].body as SessionWebhookEvent)).rejects.toThrow();
      expect(received).toHaveLength(3);
    } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
  it('persists the result before sending, retries the same event after restart, and never sends result content or credentials in the payload', async () => {
    const s = setup();
    s.service.signal('session', 'completed');
    s.send.mockImplementationOnce(async () => {
      expect(s.state().registrations[0].result?.latestResponse).toBe('Final result');
      return 503;
    });
    await s.service.drain();
    const first = s.send.mock.calls[0];
    expect(first[1]).toMatchObject({ sessionId: 'session', requestId: 'request-1', type: 'completed', resultRevision: 1 });
    expect(Object.keys(first[1]).sort()).toEqual(['eventId', 'requestId', 'resultRevision', 'sessionId', 'timestamp', 'type']);
    expect(JSON.stringify(first[1])).not.toMatch(/private-key|Final result|a.ts/);
    expect(s.service.status('session')).toMatchObject({ deliveries: [expect.objectContaining({ attempts: 1, lastError: 'HTTP 503', status: 'pending' })] });
    const restored = new SessionWebhooks(s.options);
    await restored.drain();
    expect(s.send).toHaveBeenCalledTimes(1);
    s.advance(60_000);
    await restored.drain();
    expect(s.send.mock.calls[1][1]).toEqual(first[1]);
    expect(restored.status('session')).toMatchObject({ deliveries: [expect.objectContaining({ status: 'delivered', attempts: 2 })] });
  });

  it('keeps failures over later idle completion and separates repeated requests and test delivery', async () => {
    const s = setup();
    expect(() => s.service.beginRequest('session', 'too-soon')).toThrow('has not settled');
    s.service.signal('session', 'failed', 'Provider failed');
    s.service.signal('session', 'completed');
    await s.service.drain();
    expect(s.send.mock.calls[0][1].type).toBe('failed');
    expect(s.service.snapshot('session')?.errors).toContain('Provider failed');
    expect(JSON.stringify(s.send.mock.calls[0][1])).not.toContain('Provider failed');
    s.service.signal('session', 'completed');
    await s.service.drain();
    expect(s.send).toHaveBeenCalledTimes(1);
    s.service.beginRequest('session', 'request-2');
    expect(s.service.snapshot('session')?.requestId).toBe('request-1');
    s.service.signal('session', 'completed');
    await s.service.drain();
    expect(s.send.mock.calls[1][1]).toMatchObject({ requestId: 'request-2', resultRevision: 2 });
    s.service.test('session');
    await s.service.drain();
    expect(s.send.mock.calls[2][1]).toMatchObject({ type: 'test', resultRevision: 2 });
  });

  it('recovers a settled queue after interruption and prevents a stale capture from overriding cancellation', async () => {
    const s = setup();
    s.readResult.mockResolvedValueOnce({ state: 'idle', queueOutcome: 'completed', latestResponse: 'Persisted before restart' } as any);
    const restored = new SessionWebhooks(s.options);
    await restored.recover();
    await restored.drain();
    expect(s.send.mock.calls[0][1]).toMatchObject({ type: 'completed', requestId: 'request-1' });
    restored.beginRequest('session', 'request-2');
    restored.signal('session', 'completed');
    let finish!: (value: any) => void;
    s.readResult.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const capture = restored.drain();
    restored.signal('session', 'cancelled');
    finish({ state: 'idle', latestResponse: 'Stale' });
    await capture;
    expect(s.send).toHaveBeenCalledTimes(1);
    await restored.drain();
    expect(s.send.mock.calls[1][1]).toMatchObject({ type: 'cancelled', resultRevision: 2 });
  });

  it('retries unavailable result capture, suppresses transient needs_input, redacts network errors and stops revoked deliveries', async () => {
    const s = setup();
    s.service.signal('session', 'needs_input');
    s.readResult.mockRejectedValueOnce(new Error('not persisted yet'));
    await s.service.drain();
    expect(s.send).not.toHaveBeenCalled();
    s.advance(60_000);
    s.readResult.mockResolvedValueOnce({ state: 'running' } as any);
    await s.service.drain();
    expect(s.send).not.toHaveBeenCalled();
    s.service.signal('session', 'completed');
    s.send.mockRejectedValueOnce(new Error('private-key https://receiver.example/hook'));
    await s.service.drain();
    expect(JSON.stringify(s.service.status('session'))).not.toMatch(/private-key|receiver.example/);
    const revoked = new SessionWebhooks({ ...s.options, authorized: () => false });
    s.advance(60_000);
    await revoked.drain();
    expect(s.send).toHaveBeenCalledTimes(1);
  });

  it('validates HTTPS and authentication without echoing supplied secrets', () => {
    for (const url of ['http://receiver.example', 'https://user:secret@receiver.example', 'invalid-secret', 'https://receiver.example/#secret']) {
      expect(() => validateSessionWebhook({ url, authentication: { header: 'X-Key', value: 'secret' } })).toThrow();
    }
    for (const header of ['Host', 'Cookie', 'Content-Type', 'X-Key\r\nHost']) {
      expect(() => validateSessionWebhook({ url: 'https://receiver.example', authentication: { header, value: 'secret' } })).toThrow();
    }
  });
});
