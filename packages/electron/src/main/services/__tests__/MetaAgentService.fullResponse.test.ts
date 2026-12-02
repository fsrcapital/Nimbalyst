// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'path';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { BotAccess, type BotAccessState } from '../BotAccess';
import { SessionWebhooks, type SessionWebhookState } from '../SessionWebhooks';
import { postSessionWebhook } from '../sessionWebhookDelivery';
import { createBotGatewayHttpHandler } from '../../mcp/botGatewayHttp';
import type { RemoteGatewayDependencies } from '../../mcp/remoteGateway';

// FIX A regression guard: get_session_result (via buildSessionResultData) must
// hand the meta-agent the child's FULL final response, not a 500-char stub. The
// 500-char truncation was the root cause of thin meta-agent synthesis: the model
// was summarizing from a decapitated preview. lastResponse stays the short
// notification preview; fullResponse carries the real content.
//
// Mock surface mirrors MetaAgentService.providerInheritance.test.ts (enough to
// import MetaAgentService without pulling electron-app / node-pty into the graph),
// plus AgentMessagesRepository.list and a real extractMessageText so the result
// builder sees actual message text.
vi.mock('@nimbalyst/runtime/storage/repositories/AISessionsRepository', () => ({
  AISessionsRepository: { create: vi.fn(), updateMetadata: vi.fn(), get: vi.fn() },
}));
vi.mock('@nimbalyst/runtime/storage/repositories/AgentMessagesRepository', () => {
  // Same contract as the real store: list() is oldest-first, listTail() is the
  // newest N rows (oldest-to-newest). Fixtures stub list(); listTail derives from it.
  const list = vi.fn();
  const listTail = vi.fn(async (sessionId: string, limit: number) => ((await list(sessionId)) ?? []).slice(-limit));
  return { AgentMessagesRepository: { list, listTail } };
});
vi.mock('@nimbalyst/runtime/storage/repositories/SessionFilesRepository', () => ({
  SessionFilesRepository: { getFilesBySession: vi.fn().mockResolvedValue([]) },
}));
vi.mock('@nimbalyst/runtime/ai/server', () => ({
  ClaudeCodeProvider: { setMetaAgentServerPort: vi.fn() },
  OpenAICodexProvider: { setMetaAgentServerPort: vi.fn() },
  OpenAICodexACPProvider: { setMetaAgentServerPort: vi.fn() },
  SessionManager: class { async initialize() {} },
}));
vi.mock('@nimbalyst/runtime/ai/server/types', () => ({
  ModelIdentifier: {
    parse: (id: string) => ({ provider: id.split(':')[0], model: id.split(':')[1], combined: id }),
    tryParse: (id: string) => {
      const i = typeof id === 'string' ? id.indexOf(':') : -1;
      return i > 0 ? { provider: id.slice(0, i), model: id.slice(i + 1) } : null;
    },
    getDefaultModelId: (provider: string) => `${provider}:default`,
  },
}));
vi.mock('@nimbalyst/runtime/ai/server/SessionStateManager', () => ({
  getSessionStateManager: () => ({ subscribe: vi.fn() }),
}));
vi.mock('../ai/providerResolution', () => ({
  resolveExtensionAgentRef: () => null,
  isExtensionAgentProvider: () => false,
}));
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../SyncManager', () => ({ getSyncProvider: () => ({ pushChange: vi.fn() }) }));
vi.mock('../../utils/ipcRegistry', () => ({ safeHandle: vi.fn() }));
vi.mock('../../utils/store', () => ({ getDefaultAIModel: () => null }));
vi.mock('../../utils/timestampUtils', () => ({ toMillis: (v: unknown) => v }));
vi.mock('../WorktreeStore', () => ({ createWorktreeStore: vi.fn() }));
vi.mock('../GitWorktreeService', () => ({ GitWorktreeService: class {} }));
vi.mock('../../database/PGLiteDatabaseWorker', () => ({
  database: { query: vi.fn().mockResolvedValue({ rows: [] }) },
}));
vi.mock('../../database/initialize', () => ({ getDatabase: () => null }));
vi.mock('../../file/GitRefWatcher', () => ({ gitRefWatcher: {} }));
vi.mock('./ai/AIService', () => ({ AIService: class {} }));
vi.mock('../../mcp/metaAgentServer', () => ({
  setMetaAgentToolFns: vi.fn(),
}));
vi.mock('../metaAgentNotificationSignature', () => ({ computeNotificationSignature: vi.fn() }));
vi.mock('../ai/claudeCliLauncherSingleton', () => ({
  ClaudeCliLauncherConfig: { setMetaAgentServerPort: vi.fn() },
}));

import { AgentMessagesRepository } from '@nimbalyst/runtime/storage/repositories/AgentMessagesRepository';
import { AISessionsRepository } from '@nimbalyst/runtime/storage/repositories/AISessionsRepository';
import { database } from '../../database/PGLiteDatabaseWorker';
import { SessionFilesRepository } from '@nimbalyst/runtime/storage/repositories/SessionFilesRepository';
import { MetaAgentService } from '../MetaAgentService';

const PREFETCHED = {
  title: 'Child: research',
  provider: 'antigravity-gemini-agent',
  model: 'antigravity-gemini-agent:gemini-3-flash-agent',
  status: 'idle',
  lastActivity: 1,
  createdAt: 1,
  updatedAt: 2,
  worktreeId: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(AgentMessagesRepository.listTail).mockImplementation(async (sessionId, limit) =>
    ((await AgentMessagesRepository.list(sessionId)) ?? []).slice(-limit)
  );
});

describe('bot session result projection', () => {
  it('waits for persisted Codex rows and serves GET and POST immediately inside completion delivery', async () => {
    const reply = 'Nimbalyst webhook smoke test passed.';
    const reminder = { promptType: 'system_reminder', reminderKind: 'session_naming' };
    vi.mocked(AISessionsRepository.get).mockResolvedValue({ id: 'bot-session', workspacePath: '/ws' } as any);
    vi.mocked(database.query).mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM ai_sessions') ? [{ status: 'idle' }] : sql.includes('ORDER BY created_at DESC LIMIT 1') ? [{ status: 'completed' }] : [] }) as any);
    vi.mocked(SessionFilesRepository.getFilesBySession).mockResolvedValue([]);
    let persist!: (value: any) => void;
    const persisted = new Promise<any>((resolve) => { persist = resolve; });
    vi.mocked(AgentMessagesRepository.listTail).mockImplementation(() => persisted);
    let botState: BotAccessState | undefined;
    const access = new BotAccess({ read: () => botState, write: (value) => { botState = structuredClone(value); } });
    const bot = access.create('Receiver', ['/ws']);
    const foreign = access.create('Other', ['/ws']);
    access.grantSession(bot.id, '/ws', 'bot-session');
    let saved: SessionWebhookState | undefined;
    const results: any[] = [];
    const servers: Server[] = [];
    const listen = async (server: Server) => {
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    try {
      let gatewayUrl = '';
      const receiver = createServer(async (req, res) => {
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk);
          const event = JSON.parse(Buffer.concat(chunks).toString());
          expect(req.headers.authorization).toBe('Bearer receiver-secret');
          expect(event).toMatchObject({ type: 'completed', requestId: 'request-1', resultRevision: 1 });
          expect(JSON.stringify(event)).not.toMatch(/receiver-secret|smoke test passed/);
          expect(saved?.registrations[0].result?.latestResponse).toBe(reply);
          for (const method of ['GET', 'POST']) {
            const response = await fetch(`${gatewayUrl}/bot/v1/sessions/bot-session/result${method === 'GET' ? '?workspacePath=%2Fws' : ''}`, {
              method, headers: { Authorization: `Bearer ${bot.token}`, 'Content-Type': 'application/json' },
              ...(method === 'POST' ? { body: JSON.stringify({ workspacePath: '/ws' }) } : {}),
            });
            expect(response.status).toBe(200);
            const result = await response.json();
            expect(result).toMatchObject({ latestResponse: reply, resultRevision: 1, requestId: 'request-1', eventResult: { latestResponse: reply, resultRevision: 1 } });
            expect(JSON.stringify(result)).not.toMatch(/SYSTEM_REMINDER|Session metadata updated/);
            results.push(result);
          }
          res.writeHead(204); res.end();
        } catch (error) { results.push(error); res.writeHead(500); res.end(); }
      });
      const receiverUrl = await listen(receiver);
      const send = vi.fn((config, event) => postSessionWebhook({ ...config, url: receiverUrl }, event));
      const service = MetaAgentService.getInstance();
      const hooks = new SessionWebhooks({
        read: () => saved, write: (value) => { saved = structuredClone(value); }, seal: (v) => v, open: (v) => v,
        authorized: (botId, workspace, id) => access.ownsSession(botId, workspace, id),
        readResult: (workspace, id) => service.getBotSessionResult(workspace, id), send,
      });
      hooks.register(bot.id, '/ws', 'bot-session', 'request-1', { url: 'https://receiver.example', authentication: { header: 'Authorization', value: 'Bearer receiver-secret' } });
      const handler = createBotGatewayHttpHandler(() => access, () => ({
        getSessionResult: async (workspace: string, id: string) => {
          const live = await service.getBotSessionResult(workspace, id);
          const snapshot = hooks.snapshot(id);
          return { ...live, resultRevision: snapshot?.resultRevision ?? 0, requestId: snapshot?.requestId, eventResult: snapshot };
        },
      } as RemoteGatewayDependencies), () => hooks);
      gatewayUrl = await listen(createServer((req, res) => { void handler(req, res, new URL(req.url!, 'http://localhost').pathname); }));
      hooks.signal('bot-session', 'completed');
      const delivering = hooks.drain();
      await vi.waitFor(() => expect(AgentMessagesRepository.listTail).toHaveBeenCalled());
      expect(send).not.toHaveBeenCalled();
      persist([
        { direction: 'input', content: 'Reply exactly: Nimbalyst webhook smoke test passed.' },
        { direction: 'output', content: JSON.stringify({ method: 'item/completed', params: { item: { type: 'agentMessage', text: reply, phase: 'final_answer' } } }) },
        { direction: 'input', content: '<SYSTEM_REMINDER>Name the session.</SYSTEM_REMINDER>', metadata: reminder },
        { direction: 'output', content: JSON.stringify({ method: 'item/completed', params: { item: { type: 'agentMessage', text: 'Session metadata updated.' } } }), metadata: reminder },
      ]);
      await delivering;
      expect(results).toHaveLength(2);
      expect(results[0].latestResponse).toBe(reply);
      expect(results[1].latestResponse).toBe(reply);
      expect(send).toHaveBeenCalledTimes(1);
      hooks.signal('bot-session', 'completed'); await hooks.drain();
      expect(send).toHaveBeenCalledTimes(1);
      for (const [token, workspace, status] of [[foreign.token, '/ws', 403], [bot.token, '/foreign', 403], ['', '/ws', 401]] as const) {
        const denied = await fetch(`${gatewayUrl}/bot/v1/sessions/bot-session/result?workspacePath=${encodeURIComponent(workspace)}`, { headers: { Authorization: `Bearer ${token}` } });
        expect(denied.status).toBe(status);
      }
    } finally {
      for (const server of servers) { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); }
    }
  });
  it('captures the Codex final answer before a trailing session-naming reminder without reviving an older user turn', async () => {
    vi.mocked(AISessionsRepository.get).mockResolvedValue({ id: 'bot-session', workspacePath: '/ws' } as any);
    vi.mocked(database.query).mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM ai_sessions') ? [{ status: 'idle' }] : sql.includes('ORDER BY created_at DESC LIMIT 1') ? [{ status: 'completed' }] : [] }) as any);
    vi.mocked(SessionFilesRepository.getFilesBySession).mockResolvedValue([]);
    // Same persisted shapes/order as the real smoke-test session: Codex saved
    // the final answer, then ran its internal session-naming reminder turn.
    const reminder = { promptType: 'system_reminder', reminderKind: 'session_naming' };
    const messages = [
      { direction: 'input', content: 'Reply exactly: Nimbalyst webhook smoke test passed.' },
      { direction: 'output', content: JSON.stringify({ method: 'item/completed', params: { item: { type: 'agentMessage', text: 'Nimbalyst webhook smoke test passed.', phase: 'final_answer' } } }) },
      { direction: 'output', content: JSON.stringify({ method: 'turn/completed', params: { turn: { status: 'completed' } } }) },
      { direction: 'input', content: '<SYSTEM_REMINDER>Name the session.</SYSTEM_REMINDER>', metadata: reminder },
      { direction: 'output', content: JSON.stringify({ method: 'item/completed', params: { item: { type: 'agentMessage', text: 'Session metadata updated.', phase: 'final_answer' } } }), metadata: reminder },
    ];
    vi.mocked(AgentMessagesRepository.listTail).mockResolvedValue(messages as any);
    const service = MetaAgentService.getInstance();
    const result = await service.getBotSessionResult('/ws', 'bot-session');
    expect(result.latestResponse).toBe('Nimbalyst webhook smoke test passed.');
    expect(JSON.stringify(result)).not.toMatch(/SYSTEM_REMINDER|Session metadata updated/);
    vi.mocked(AgentMessagesRepository.listTail).mockResolvedValue([...messages, { direction: 'input', content: 'A genuine new request with no reply' }, ...messages.slice(3)] as any);
    expect((await service.getBotSessionResult('/ws', 'bot-session')).latestResponse).toBeNull();
    vi.mocked(AgentMessagesRepository.listTail).mockResolvedValue(messages.slice(3) as any);
    expect((await service.getBotSessionResult('/ws', 'bot-session')).latestResponse).toBeNull();
  });
  it('reads the newest turn without exposing inputs, deduplicates files, and reports missing evidence honestly', async () => {
    vi.mocked(AISessionsRepository.get).mockResolvedValue({ id: 'bot-session', workspacePath: '/ws' } as any);
    vi.mocked(database.query).mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM ai_sessions') ? [{ status: 'idle' }] : sql.includes('ORDER BY created_at DESC LIMIT 1') ? [{ status: 'completed' }] : [] }) as any);
    vi.mocked(AgentMessagesRepository.listTail).mockResolvedValue([
      { direction: 'output', content: 'Old response' },
      { direction: 'input', content: 'Private prompt' },
      { direction: 'output', content: 'Latest response' },
    ] as any);
    vi.mocked(SessionFilesRepository.getFilesBySession).mockResolvedValue([{ filePath: '/ws/a.ts' }, { filePath: '/ws/a.ts' }] as any);
    const result = await MetaAgentService.getInstance().getBotSessionResult('/ws', 'bot-session');
    expect(result).toMatchObject({ latestResponse: 'Latest response', changedFiles: ['a.ts'], tests: { status: 'not_recorded' }, reviews: { status: 'not_recorded' }, hasQueuedWork: false });
    expect(JSON.stringify(result)).not.toMatch(/Private prompt|Old response/);
    vi.mocked(AgentMessagesRepository.listTail).mockResolvedValue([{ direction: 'output', content: 'Old' }, { direction: 'input', content: 'New task' }] as any);
    expect((await MetaAgentService.getInstance().getBotSessionResult('/ws', 'bot-session')).latestResponse).toBeNull();
    await expect(MetaAgentService.getInstance().getBotSessionResult('/other', 'bot-session')).rejects.toThrow('Session not found');
  });
});

describe('MetaAgentService buildSessionResultData full child response (FIX A)', () => {
  it('returns the full final response in fullResponse while lastResponse stays a 500-char preview', async () => {
    // A long, substantive child report (the kind the meta-agent must synthesize).
    const longReport = 'R'.repeat(2000);
    vi.mocked(AgentMessagesRepository.list).mockResolvedValue([
      { direction: 'input', content: 'do the research', metadata: null },
      { direction: 'output', content: longReport, metadata: null },
    ] as never);

    const service = MetaAgentService.getInstance();
    const data = await (service as any).buildSessionResultData('child-1', '/ws', PREFETCHED);

    // lastResponse: the short notification preview - truncated at 500 + ellipsis.
    expect(data.lastResponse).not.toBeNull();
    expect(data.lastResponse.length).toBe(503);
    expect(data.lastResponse.endsWith('...')).toBe(true);

    // fullResponse: the meta-agent's real material - the complete 2000 chars,
    // NOT truncated, NOT ending in an ellipsis.
    expect(data.fullResponse).toBe(longReport);
    expect(data.fullResponse.length).toBe(2000);
    expect(data.fullResponse.endsWith('...')).toBe(false);
  });

  it('does not truncate a response already under the preview cap (full == preview)', async () => {
    const shortReport = 'concise finding at file.ts:42';
    vi.mocked(AgentMessagesRepository.list).mockResolvedValue([
      { direction: 'output', content: shortReport, metadata: null },
    ] as never);

    const service = MetaAgentService.getInstance();
    const data = await (service as any).buildSessionResultData('child-2', '/ws', PREFETCHED);

    expect(data.lastResponse).toBe(shortReport);
    expect(data.fullResponse).toBe(shortReport);
  });

  it('captures the full final turn (all output messages since the last input), not just the last message', async () => {
    vi.mocked(AgentMessagesRepository.list).mockResolvedValue([
      { direction: 'input', content: 'do the research', metadata: null },
      { direction: 'output', content: 'PART_ONE_narration reading fileA.ts:10', metadata: null },
      { direction: 'output', content: 'PART_TWO_final the answer is X', metadata: null },
    ] as never);

    const service = MetaAgentService.getInstance();
    const data = await (service as any).buildSessionResultData('child-3', '/ws', PREFETCHED);

    // fullResponse concatenates the whole turn - both output messages present.
    expect(data.fullResponse).toContain('PART_ONE_narration');
    expect(data.fullResponse).toContain('PART_TWO_final');
    // lastResponse preview is only the single last message (decapitated) -
    // which is exactly why fullResponse is needed for synthesis.
    expect(data.lastResponse).toContain('PART_TWO_final');
    expect(data.lastResponse).not.toContain('PART_ONE_narration');
  });

  // NIM-7428: list() is oldest-first, so a child past one page of rows reported a
  // response from mid-session. Coordinators read that as "the child stopped
  // mid-task" and re-sent work the child had already finished and reported.
  it('reports the newest turn for a child longer than one page of messages', async () => {
    const rows = [
      { id: 1, direction: 'input', content: 'original task', metadata: null },
      ...Array.from({ length: 598 }, (_, i) => ({ id: i + 2, direction: 'output', content: `progress ${i}`, metadata: null })),
      { id: 600, direction: 'input', content: 'coordinator follow-up', metadata: null },
      { id: 601, direction: 'output', content: 'FINAL REPORT: all tests pass', metadata: null },
    ];
    vi.mocked(AgentMessagesRepository.list).mockImplementation((async (_id: string, opts?: { limit?: number; offset?: number }) => {
      const offset = opts?.offset ?? 0;
      return rows.slice(offset, opts?.limit === undefined ? undefined : offset + opts.limit);
    }) as never);

    const service = MetaAgentService.getInstance();
    const data = await (service as any).buildSessionResultData('child-long', '/ws', PREFETCHED);

    expect(data.lastResponse).toBe('FINAL REPORT: all tests pass');
    expect(data.fullResponse).toBe('FINAL REPORT: all tests pass');
    expect(data.recentMessages.at(-1)?.text).toBe('FINAL REPORT: all tests pass');
    expect(data.originalPrompt).toBe('original task');
    expect(data.userPrompts).toEqual(['original task', 'coordinator follow-up']);
  });
});

// #1244: SessionFilesRepository stores one row per edit EVENT on purpose (its
// dedupe is keyed on toolUseId, not on path), so a child that edits one file
// twenty times yields twenty rows. Every consumer of editedFiles wants the set
// of files touched, so the unique-path pass belongs here at the seam.
describe('MetaAgentService buildSessionResultData editedFiles dedupe (#1244)', () => {
  it('reports each edited path once, in first-edit order, however many edit events it has', async () => {
    vi.mocked(AgentMessagesRepository.list).mockResolvedValue([] as never);
    vi.mocked(SessionFilesRepository.getFilesBySession).mockResolvedValue([
      { filePath: '/ws/src/a.ts' },
      { filePath: '/ws/src/b.ts' },
      { filePath: '/ws/src/a.ts' },
      { filePath: '/ws/src/a.ts' },
      { filePath: '/ws/src/b.ts' },
    ] as never);

    const service = MetaAgentService.getInstance();
    const data = await (service as any).buildSessionResultData('child-4', '/ws', PREFETCHED);

    expect(data.editedFiles).toEqual([path.join('src', 'a.ts'), path.join('src', 'b.ts')]);
  });

  it('collapses distinct absolute paths that resolve to the same workspace-relative path', async () => {
    vi.mocked(AgentMessagesRepository.list).mockResolvedValue([] as never);
    vi.mocked(SessionFilesRepository.getFilesBySession).mockResolvedValue([
      { filePath: '/ws/src/a.ts' },
      { filePath: '/ws/./src/a.ts' },
      { filePath: '/ws/src/../src/a.ts' },
    ] as never);

    const service = MetaAgentService.getInstance();
    const data = await (service as any).buildSessionResultData('child-5', '/ws', PREFETCHED);

    expect(data.editedFiles).toEqual([path.join('src', 'a.ts')]);
  });
});
