// @vitest-environment node
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotAccess, type BotAccessState } from '../../services/BotAccess';
import { createBotGatewayHttpHandler } from '../botGatewayHttp';
import type { RemoteGatewayDependencies } from '../remoteGateway';

let server: Server | undefined;
afterEach(async () => { if (server) { server.closeAllConnections(); await new Promise<void>((resolve) => server!.close(() => resolve())); server = undefined; } });

describe('bot HTTP conversation', () => {
  it('exchanges tasks, questions and results over HTTP, then denies a revoked token', async () => {
    let state: BotAccessState | undefined;
    const access = new BotAccess({ read: () => state, write: (value) => { state = structuredClone(value); } });
    const bot = access.create('Workstation', ['/project']);
    let pending: unknown = null;
    const createSession = vi.fn(async () => ({ sessionId: 'task-session' }));
    const sendPrompt = vi.fn(async () => ({ processingTriggered: true }));
    const respondToPrompt = vi.fn(async () => { pending = null; return { success: true }; });
    const handler = createBotGatewayHttpHandler(() => access, () => ({
      createSession, sendPrompt, respondToPrompt,
      getTranscript: async () => ({ messages: [{ id: 'reply', kind: 'assistant', text: 'Which branch?' }], pendingPrompt: pending }),
      getSessionResult: async () => ({ status: pending ? 'waiting_for_input' : 'idle', lastResponse: 'Done' }),
    } as unknown as RemoteGatewayDependencies));
    server = createServer((req, res) => { void handler(req, res, new URL(req.url!, 'http://localhost').pathname); });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/bot/v1`;
    const request = async (route: string, body?: unknown, headers?: Record<string, string>) => {
      const response = await fetch(`${url}${route}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${bot.token}`, 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, headers: response.headers, body: await response.json() };
    };
    const task = { workspacePath: '/project', provider: 'claude-code', model: 'model', prompt: 'Fix the tests', requestId: 'task-1' };
    expect(await request('/sessions/create', task)).toMatchObject({ status: 200, body: { sessionId: 'task-session' } });
    expect(await request('/sessions/create', task)).toMatchObject({ status: 200 });
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(await request('/sessions/task-session/result?workspacePath=%2Fproject')).toMatchObject({ status: 200, body: { lastResponse: 'Done' } });
    expect((await request('/sessions/task-session/result?workspacePath=%2Fforeign')).status).toBe(403);
    pending = { promptId: 'q1', promptType: 'ask_user_question_request', questions: [{ question: 'Which branch?' }] };
    expect(await request('/sessions/task-session/events', { workspacePath: '/project' })).toMatchObject({ status: 200, body: { changed: true, transcript: { pendingPrompt: { promptId: 'q1' } } } });
    expect(await request('/prompts/respond', { workspacePath: '/project', sessionId: 'task-session', promptId: 'q1', promptType: 'ask_user_question_request', response: { answers: { Branch: 'main' } } })).toMatchObject({ status: 200 });
    expect(respondToPrompt).toHaveBeenCalledTimes(1);
    const follow = { workspacePath: '/project', requestId: 'follow-1', prompt: 'Run the tests again' };
    await request('/sessions/task-session/prompts', follow);
    await request('/sessions/task-session/prompts', follow);
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    expect(await request('/sessions/task-session/events', { workspacePath: '/project' })).toMatchObject({ body: { result: { lastResponse: 'Done' }, transcript: { pendingPrompt: null } } });
    expect((await request('/health', undefined, { Origin: 'https://example.com' })).status).toBe(403);
    const valid = await request('/health');
    expect(valid.headers.get('cache-control')).toBe('no-store');
    expect(valid.headers.has('access-control-allow-origin')).toBe(false);
    const malformed = await fetch(`${url}/sessions/create`, { method: 'POST', headers: { Authorization: `Bearer ${bot.token}` }, body: '{broken' });
    expect(malformed.status).toBe(400);
    const oversized = await fetch(`${url}/sessions/create`, { method: 'POST', headers: { Authorization: `Bearer ${bot.token}` }, body: 'x'.repeat(256 * 1024 + 1) });
    expect(oversized.status).toBe(413);
    access.revoke(bot.id);
    expect((await request('/health')).status).toBe(401);
  });
});
