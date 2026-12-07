// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { BotAccess, type BotAccessState } from '../../services/BotAccess';
import { createBotGatewayRouter } from '../botGateway';
import type { RemoteGatewayDependencies } from '../remoteGateway';
import { SessionWebhooks, type SessionWebhookState } from '../../services/SessionWebhooks';

function setup() {
  let state: BotAccessState | undefined;
  const access = new BotAccess({ read: () => state, write: (next) => { state = structuredClone(next); } });
  const bot = access.create('Grokbot', ['/project']);
  const other = access.create('Other bot', ['/project']);
  const deps = {
    listSessionCreationOptions: vi.fn(async () => ({ providers: [] })),
    createSession: vi.fn(async () => ({ sessionId: 'session-1', title: 'Task' })),
    getSessionResult: vi.fn(async () => ({ status: 'idle' })),
    getTranscript: vi.fn(async () => ({ messages: [], pendingPrompt: null })),
    sendPrompt: vi.fn(async () => ({ processingTriggered: true })),
    cancelSession: vi.fn(async () => ({ success: true })),
    setCacheWarm: vi.fn(async (_workspace: string, _session: string, enabled: boolean) => ({ cacheWarmEnabled: enabled })),
    respondToPrompt: vi.fn(async () => ({ success: true })),
  } as unknown as RemoteGatewayDependencies;
  const router = createBotGatewayRouter(access, () => deps);
  const request = (path: string, body?: unknown, token = bot.token) => router({
    method: body === undefined ? 'GET' : 'POST', pathname: `/bot/v1${path}`, token, body,
  });
  const create = (requestId = 'task-1') => request('/sessions/create', {
    workspacePath: '/project', provider: 'openai-codex', model: 'model', prompt: 'Build it', requestId,
  });
  return { access, bot, other, deps, router, request, create, state: () => state };
}

describe('bot gateway', () => {
  it('registers a webhook before execution, preserves idempotency and scopes read-only results and delivery actions', async () => {
    const s = setup();
    let outbox: SessionWebhookState | undefined;
    const send = vi.fn(async () => 204);
    const hooks = new SessionWebhooks({
      read: () => outbox, write: (value) => { outbox = structuredClone(value); }, seal: (value) => value, open: (value) => value,
      authorized: (botId, workspace, id) => s.access.ownsSession(botId, workspace, id),
      readResult: async () => ({ state: 'idle', latestResponse: 'Done' }), send,
    });
    vi.mocked(s.deps.createSession).mockImplementation(async (_workspace, _input, onCreated) => {
      onCreated?.('session-1');
      expect(hooks.status('session-1').registered).toBe(true);
      hooks.signal('session-1', 'completed');
      return { sessionId: 'session-1' };
    });
    const router = createBotGatewayRouter(s.access, () => s.deps, () => hooks);
    const task = { workspacePath: '/project', provider: 'openai-codex', model: 'model', prompt: 'Private task', requestId: 'hook-1', webhook: { url: 'https://receiver.example/event', authentication: { header: 'Authorization', value: 'Bearer private-key' } } };
    const request = (pathname: string, body = { workspacePath: '/project' } as any, method = 'POST', token = s.bot.token) => router({ pathname: `/bot/v1${pathname}`, body, method, token });
    expect((await request('/sessions/create', { ...task, webhook: { ...task.webhook, url: 'http://receiver.example' } })).status).toBe(400);
    expect(s.deps.createSession).not.toHaveBeenCalled();
    expect((await request('/sessions/create', task)).status).toBe(200);
    expect((await request('/sessions/create', task)).status).toBe(200);
    expect(s.deps.createSession).toHaveBeenCalledTimes(1);
    await hooks.drain();
    expect(send).toHaveBeenCalledTimes(1);
    expect((await request('/sessions/session-1/result', undefined, 'GET')).status).toBe(200);
    const status = await request('/sessions/session-1/webhook', undefined, 'GET');
    expect(status).toMatchObject({ status: 200, body: { registered: true, deliveries: [expect.objectContaining({ status: 'delivered' })] } });
    expect(JSON.stringify(status)).not.toMatch(/private-key|receiver.example|Private task/);
    expect((await request('/sessions/session-1/webhook-test')).status).toBe(202);
    expect((await request('/sessions/session-1/webhook', undefined, 'GET', s.other.token)).status).toBe(403);
    expect((await request('/sessions/session-1/result', { workspacePath: '/other' }, 'GET')).status).toBe(403);
  });
  it('toggles cache warming only for an authenticated bot-owned session with a boolean setting', async () => {
    const s = setup();
    await s.create();
    const route = '/sessions/session-1/cache-warm';
    for (const enabled of [true, false]) {
      expect(await s.request(route, { workspacePath: '/project', enabled }))
        .toMatchObject({ status: 200, body: { cacheWarmEnabled: enabled } });
      expect(s.deps.setCacheWarm).toHaveBeenLastCalledWith('/project', 'session-1', enabled);
    }
    vi.mocked(s.deps.setCacheWarm).mockClear();
    for (const enabled of [undefined, null, 'true', 1]) {
      expect((await s.request(route, { workspacePath: '/project', enabled })).status).toBe(400);
    }
    expect((await s.request(route, { workspacePath: '/project', enabled: true }, s.other.token)).status).toBe(403);
    expect((await s.request(route, { workspacePath: '/secret', enabled: true })).status).toBe(403);
    expect((await s.request('/sessions/unknown/cache-warm', { workspacePath: '/project', enabled: true })).status).toBe(403);
    expect((await s.router({ method: 'POST', pathname: `/bot/v1${route}`, origin: 'null', token: s.bot.token, body: { workspacePath: '/project', enabled: true } })).status).toBe(403);
    s.access.revoke(s.bot.id);
    expect((await s.request(route, { workspacePath: '/project', enabled: true })).status).toBe(401);
    expect(s.deps.setCacheWarm).not.toHaveBeenCalled();
  });

  it('persists hashes only, survives restart, and revokes immediately', async () => {
    const s = setup();
    expect(JSON.stringify(s.state())).not.toContain(s.bot.token);
    const restored = new BotAccess({ read: s.state, write: vi.fn() });
    expect(restored.authenticate(s.bot.token)?.id).toBe(s.bot.id);
    expect(s.access.list()[0]).not.toHaveProperty('tokenHash');
    expect((await s.request('/workspaces')).status).toBe(200);
    s.access.revoke(s.bot.id);
    expect((await s.request('/workspaces')).status).toBe(401);
  });

  it('rejects browser requests, missing tokens, and foreign projects before dispatch', async () => {
    const s = setup();
    expect((await s.router({ method: 'GET', pathname: '/bot/v1/workspaces', origin: 'null', token: s.bot.token })).status).toBe(403);
    expect((await s.request('/workspaces', undefined, '')).status).toBe(401);
    expect((await s.request('/sessions/create', { workspacePath: '/secret' })).status).toBe(403);
    expect(s.deps.createSession).not.toHaveBeenCalled();
  });

  it('creates isolated sessions once for concurrent retries and rejects changed requests', async () => {
    const s = setup();
    const [first, retry] = await Promise.all([s.create(), s.create()]);
    expect(first).toMatchObject({ status: 200, body: { sessionId: 'session-1' } });
    expect(retry).toEqual(first);
    expect(s.deps.createSession).toHaveBeenCalledTimes(1);
    expect(s.deps.createSession).toHaveBeenCalledWith('/project', expect.objectContaining({ useWorktree: true }));
    expect((await s.request('/sessions/create', { workspacePath: '/project', provider: 'openai-codex', model: 'model', prompt: 'Changed', requestId: 'task-1' })).status).toBe(409);
    expect((await s.request('/sessions/session-1/prompts', { workspacePath: '/project', prompt: 'Continue', requestId: 'follow-1' })).status).toBe(200);
    expect((await s.request('/sessions/session-1/result', { workspacePath: '/project' }, s.other.token)).status).toBe(403);
    expect((await s.request('/sessions/session-1/result', { workspacePath: '/secret' })).status).toBe(403);
  });

  it('reconnects with persisted ownership and returns revisioned conversation snapshots', async () => {
    const s = setup();
    await s.create();
    const router = createBotGatewayRouter(new BotAccess({ read: s.state, write: vi.fn() }), () => s.deps);
    const poll = (revision?: string) => router({ method: 'POST', pathname: '/bot/v1/sessions/session-1/events', token: s.bot.token, body: { workspacePath: '/project', revision } });
    const first = await poll();
    expect(first).toMatchObject({ status: 200, body: { changed: true, result: { status: 'idle' }, transcript: { messages: [] } } });
    const revision = (first.body as { revision: string }).revision;
    expect(await poll(revision)).toMatchObject({ body: { revision, changed: false } });
    vi.mocked(s.deps.getSessionResult).mockResolvedValue({ status: 'running' });
    expect(await poll(revision)).toMatchObject({ body: { changed: true, result: { status: 'running' } } });
  });

  it('allows answers only to the current question and keeps approvals human-only', async () => {
    const s = setup();
    await s.create();
    const respond = (promptType: string, promptId = 'question-1') => s.request('/prompts/respond', { workspacePath: '/project', sessionId: 'session-1', promptType, promptId, response: { answers: { Choice: 'A' } } });
    expect((await respond('permission_request')).status).toBe(403);
    expect((await respond('exit_plan_mode_request')).status).toBe(403);
    expect((await respond('request_user_input_request')).status).toBe(403);
    expect((await respond('ask_user_question_request')).status).toBe(409);
    vi.mocked(s.deps.getTranscript).mockResolvedValue({ pendingPrompt: { promptType: 'ask_user_question_request', promptId: 'question-1' } });
    expect((await respond('ask_user_question_request', 'stale')).status).toBe(409);
    expect((await respond('ask_user_question_request')).status).toBe(200);
    expect(s.deps.respondToPrompt).toHaveBeenCalledTimes(1);
  });

  it('fails closed for missing saved settings and does not expose PWA-only operations', async () => {
    expect(new BotAccess({ read: () => undefined, write: vi.fn() }).list()).toEqual([]);
    const s = setup();
    expect((await s.request('/usage')).status).toBe(404);
    expect((await s.request('/notifications/subscribe', {})).status).toBe(404);
  });

  it('refuses to duplicate an operation interrupted before its outcome was saved', async () => {
    const s = setup();
    await expect(s.access.once(s.bot.id, 'interrupted', 'same-input', async () => { throw new Error('Process exited'); })).rejects.toThrow('Process exited');
    const restarted = new BotAccess({ read: s.state, write: vi.fn() });
    const operation = vi.fn();
    expect(await restarted.once(s.bot.id, 'interrupted', 'same-input', operation)).toMatchObject({ status: 409 });
    expect(operation).not.toHaveBeenCalled();
  });

  it('does not resurrect credentials revoked while a task was being created', async () => {
    const s = setup();
    let finish!: (value: unknown) => void;
    vi.mocked(s.deps.createSession).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const creating = s.create();
    await vi.waitFor(() => expect(s.deps.createSession).toHaveBeenCalledTimes(1));
    s.access.revoke(s.bot.id);
    finish({ sessionId: 'session-1' });
    await creating;
    expect(s.access.authenticate(s.bot.token)).toBeNull();
    expect(s.access.list().map((bot) => bot.id)).toEqual([s.other.id]);
  });
});
