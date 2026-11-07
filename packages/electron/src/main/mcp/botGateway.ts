import { createHash } from 'crypto';
import path from 'path';
import type { BotAccess } from '../services/BotAccess';
import type { BotConnection } from '../../shared/botAccess';
import { validateSessionWebhook, type SessionWebhooks } from '../services/SessionWebhooks';
import { dispatchRemoteGatewayRequest, type RemoteGatewayDependencies, type RemoteGatewayRequest, type RemoteGatewayResponse } from './remoteGateway';

export const BOT_GATEWAY_PREFIX = '/bot/v1';
export function isBotGatewayPath(value: string | null | undefined): boolean {
  return value === BOT_GATEWAY_PREFIX || !!value?.startsWith(`${BOT_GATEWAY_PREFIX}/`);
}
const error = (status: number, message: string): RemoteGatewayResponse => ({ status, body: { error: message } });
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stable(v)]));
  return value;
}

/** Machine clients authenticate independently from PWA pairing and never receive CORS access. */
export function createBotGatewayRouter(access: BotAccess, dependencies: (bot: BotConnection) => RemoteGatewayDependencies, webhooks?: () => SessionWebhooks) {
  return async (request: RemoteGatewayRequest): Promise<RemoteGatewayResponse> => {
    if (request.origin !== undefined) return error(403, 'Bot connections are for server clients, not browsers.');
    const bot = access.authenticate(request.token);
    if (!bot) return error(401, 'Invalid or revoked bot credential.');
    const suffix = request.pathname.slice(BOT_GATEWAY_PREFIX.length);
    if (request.method === 'GET' && suffix === '/health') return { status: 200, body: { status: 'ok', botId: bot.id, botName: bot.name } };
    if (request.method === 'GET' && suffix === '/workspaces') return { status: 200, body: { workspaces: bot.workspacePaths.map((p) => ({ path: p, name: path.basename(p) })) } };
    const sessionRoute = suffix.match(/^\/sessions\/([^/]+)\/(result|transcript|events|prompts|cancel|cache-warm|webhook|webhook-test)$/);
    const readOnlyGet = request.method === 'GET' && sessionRoute && ['result', 'webhook'].includes(sessionRoute[2]);
    if ((!readOnlyGet && request.method !== 'POST') || (!sessionRoute && !['/session-options', '/sessions/create', '/sessions/list', '/prompts/respond'].includes(suffix))) return error(404, 'Bot API route not found.');
    const body = { ...record(request.body) };
    const workspacePath = body.workspacePath;
    if (typeof workspacePath !== 'string' || !bot.workspacePaths.includes(workspacePath)) return error(403, 'This project is not enabled for this bot.');
    try {
      const deps = dependencies(bot);
      const sessionId = sessionRoute ? decodeURIComponent(sessionRoute[1]) : body.sessionId;
      if ((sessionRoute || suffix === '/prompts/respond') && (typeof sessionId !== 'string' || !access.ownsSession(bot.id, workspacePath, sessionId))) return error(403, 'This session does not belong to this bot and project.');
      if (sessionRoute?.[2] === 'webhook' || sessionRoute?.[2] === 'webhook-test') {
        if (!webhooks) return error(503, 'Session webhooks are not ready.');
        if (sessionRoute[2] === 'webhook-test') {
          if (request.method !== 'POST') return error(405, 'Test delivery requires POST.');
          if (!webhooks().status(sessionId as string).registered) return error(404, 'No webhook is registered for this session.');
          return { status: 202, body: webhooks().test(sessionId as string) };
        }
        return { status: 200, body: webhooks().status(sessionId as string) };
      }
      if (readOnlyGet) return { status: 200, body: await deps.getSessionResult(workspacePath, sessionId as string) };
      if (suffix === '/sessions/list') return { status: 200, body: { sessions: access.sessions(bot.id, workspacePath).map((id) => ({ sessionId: id })) } };
      if (suffix === '/prompts/respond') {
        if (body.promptType !== 'ask_user_question_request') return error(403, 'Permission and plan approvals require a human in Nimbalyst.');
        const transcript = record(await deps.getTranscript(workspacePath, sessionId as string));
        const pending = record(transcript.pendingPrompt);
        if (pending.promptType !== body.promptType || pending.promptId !== body.promptId) return error(409, 'This question is no longer pending.');
      }
      if (sessionRoute?.[2] === 'events') {
        const transcript = await deps.getTranscript(workspacePath, sessionId as string);
        const result = await deps.getSessionResult(workspacePath, sessionId as string);
        const revision = createHash('sha256').update(JSON.stringify(stable({ transcript, result }))).digest('hex');
        return { status: 200, body: body.revision === revision ? { revision, changed: false } : { revision, changed: true, transcript, result } };
      }
      // Reuse operation validation only after bot authentication and ownership
      // checks; project access comes solely from this connection's allowlist.
      const webhook = suffix === '/sessions/create' && body.webhook !== undefined ? validateSessionWebhook(body.webhook) : undefined;
      if (webhook && !webhooks) return error(503, 'Session webhooks are not ready.');
      const scopedDeps = {
        ...deps,
        listWorkspaces: async () => bot.workspacePaths.map((p) => ({ path: p, name: path.basename(p) })),
        createSession: webhook ? (workspace: string, input: Parameters<RemoteGatewayDependencies['createSession']>[1]) => deps.createSession(workspace, input, (id) => {
          access.grantSession(bot.id, workspace, id);
          if (!access.ownsSession(bot.id, workspace, id)) throw new Error('Bot connection was revoked during session creation.');
          webhooks!().register(bot.id, workspace, id, body.requestId as string, webhook);
        }) : deps.createSession,
      };
      const execute = async (): Promise<RemoteGatewayResponse> => {
        if (sessionRoute?.[2] === 'prompts') {
          if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.trim().length > 50_000) return error(400, 'prompt is required (up to 50,000 characters).');
          webhooks?.().beginRequest(sessionId as string, body.requestId as string);
        }
        const response = await dispatchRemoteGatewayRequest(scopedDeps, { ...request, pathname: `/remote/v1${suffix}`, body });
        if (suffix === '/sessions/create' && response.status === 200) {
          const created = record(response.body);
          if (typeof created.sessionId !== 'string') throw new Error('Session creation returned no sessionId. Inspect the desktop before retrying.');
          access.grantSession(bot.id, workspacePath, created.sessionId);
        }
        return response;
      };
      if (suffix === '/sessions/create' || sessionRoute?.[2] === 'prompts') {
        if (typeof body.requestId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(body.requestId)) return error(400, 'requestId is required (1–200 letters, numbers, dots, colons, underscores or hyphens).');
        if (suffix === '/sessions/create') {
          body.useWorktree ??= true;
          body.title ??= `[${bot.name}] ${typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 80) : 'Bot task'}`;
        }
        const fingerprint = createHash('sha256').update(JSON.stringify(stable({ suffix, body }))).digest('hex');
        return await access.once(bot.id, body.requestId, fingerprint, execute);
      }
      return await execute();
    } catch (caught) {
      // Do not log request data or transport errors containing receiver credentials.
      console.error('[BotGateway] Request failed');
      return error(400, caught instanceof Error ? caught.message : 'Bot request failed.');
    }
  };
}
