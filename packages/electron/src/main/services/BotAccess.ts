import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import type { BotConnection, CreatedBotConnection } from '../../shared/botAccess';

interface SavedBot extends BotConnection {
  tokenHash: string;
  sessions: Array<{ sessionId: string; workspacePath: string }>;
  receipts: Array<{ requestId: string; fingerprint: string; response?: { status: number; body: unknown } }>;
}
export interface BotAccessState { clients: SavedBot[] }
interface Persistence { read(): unknown; write(state: BotAccessState): void }

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Missing/invalid persisted credentials fail closed, including after upgrades. */
function loadState(value: unknown): BotAccessState {
  if (!isRecord(value) || !Array.isArray(value.clients)) return { clients: [] };
  return { clients: value.clients.flatMap((bot): SavedBot[] => {
    if (!isRecord(bot) || typeof bot.id !== 'string' || typeof bot.name !== 'string'
      || typeof bot.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(bot.tokenHash)
      || !Array.isArray(bot.workspacePaths) || !bot.workspacePaths.every((p) => typeof p === 'string')
      || typeof bot.createdAt !== 'number') return [];
    return [{
      id: bot.id, name: bot.name, tokenHash: bot.tokenHash, createdAt: bot.createdAt,
      workspacePaths: bot.workspacePaths as string[],
      sessions: Array.isArray(bot.sessions) ? bot.sessions.filter((s) => isRecord(s) && typeof s.sessionId === 'string' && typeof s.workspacePath === 'string') as SavedBot['sessions'] : [],
      receipts: Array.isArray(bot.receipts) ? bot.receipts.filter((r) => isRecord(r) && typeof r.requestId === 'string' && typeof r.fingerprint === 'string') as SavedBot['receipts'] : [],
    }];
  }) };
}

export class BotAccess {
  private readonly inFlight = new Map<string, Promise<{ status: number; body: unknown }>>();
  constructor(private readonly persistence: Persistence) {}
  private read(): BotAccessState { return loadState(this.persistence.read()); }

  list(): BotConnection[] {
    return this.read().clients.map(({ id, name, workspacePaths, createdAt }) => ({ id, name, workspacePaths, createdAt }));
  }

  create(name: string, workspacePaths: string[]): CreatedBotConnection {
    if (typeof name !== 'string' || !name.trim() || name.length > 100) throw new Error('Bot name is required (up to 100 characters).');
    if (!Array.isArray(workspacePaths) || !workspacePaths.length || workspacePaths.length > 100
      || workspacePaths.some((p) => typeof p !== 'string' || !p.trim() || p.length > 4096)) throw new Error('Select at least one project.');
    const state = this.read();
    if (state.clients.length >= 50) throw new Error('Revoke an unused bot before adding another.');
    const id = randomUUID();
    const token = `nb1.${id}.${randomBytes(32).toString('base64url')}`;
    const bot: SavedBot = { id, name: name.trim(), workspacePaths: [...new Set(workspacePaths)], createdAt: Date.now(), tokenHash: createHash('sha256').update(token).digest('hex'), sessions: [], receipts: [] };
    state.clients.push(bot);
    this.persistence.write(state);
    return { id, name: bot.name, workspacePaths: bot.workspacePaths, createdAt: bot.createdAt, token };
  }

  revoke(id: string): void {
    const state = this.read();
    state.clients = state.clients.filter((bot) => bot.id !== id);
    this.persistence.write(state);
  }

  authenticate(token: string | undefined): BotConnection | null {
    if (!token || token.length > 256) return null;
    const hash = createHash('sha256').update(token).digest();
    const bot = this.read().clients.find((candidate) => timingSafeEqual(hash, Buffer.from(candidate.tokenHash, 'hex')));
    return bot ? { id: bot.id, name: bot.name, workspacePaths: bot.workspacePaths, createdAt: bot.createdAt } : null;
  }

  ownsSession(botId: string, workspacePath: string, sessionId: string): boolean {
    return this.read().clients.find((bot) => bot.id === botId)?.sessions.some((s) => s.sessionId === sessionId && s.workspacePath === workspacePath) ?? false;
  }

  sessions(botId: string, workspacePath: string): string[] {
    return this.read().clients.find((bot) => bot.id === botId)?.sessions.filter((s) => s.workspacePath === workspacePath).map((s) => s.sessionId) ?? [];
  }

  grantSession(botId: string, workspacePath: string, sessionId: string): void {
    const state = this.read();
    const bot = state.clients.find((b) => b.id === botId);
    // Revoking during execution must never resurrect the credential.
    if (!bot) return;
    if (!bot.sessions.some((s) => s.sessionId === sessionId)) bot.sessions.push({ sessionId, workspacePath });
    this.persistence.write(state);
  }

  async once(botId: string, requestId: string, fingerprint: string, operation: () => Promise<{ status: number; body: unknown }>): Promise<{ status: number; body: unknown }> {
    const state = this.read();
    const bot = state.clients.find((b) => b.id === botId);
    if (!bot) return { status: 401, body: { error: 'Bot connection revoked.' } };
    const prior = bot.receipts.find((r) => r.requestId === requestId);
    const key = `${botId}:${requestId}`;
    if (prior) {
      if (prior.fingerprint !== fingerprint) return { status: 409, body: { error: 'requestId was already used with different input.' } };
      if (prior.response) return prior.response;
      return this.inFlight.get(key) ?? { status: 409, body: { error: 'Request outcome is uncertain after interruption. Inspect the desktop before submitting a new requestId.' } };
    }
    if (bot.receipts.length >= 10_000) return { status: 409, body: { error: 'Bot request history is full. Create a new bot connection.' } };
    // Write before executing: after a crash we refuse to silently duplicate work.
    bot.receipts.push({ requestId, fingerprint });
    this.persistence.write(state);
    const running = Promise.resolve().then(operation).then((response) => {
      const latest = this.read();
      const receipt = latest.clients.find((b) => b.id === botId)?.receipts.find((r) => r.requestId === requestId);
      if (receipt) { receipt.response = response; this.persistence.write(latest); }
      return response;
    }).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, running);
    return running;
  }
}
