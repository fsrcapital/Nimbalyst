// @vitest-environment node
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { BotAccess, type BotAccessState } from '../../services/BotAccess';

const { handlers, getAccess } = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), getAccess: vi.fn() }));
vi.mock('../../utils/ipcRegistry', () => ({ safeHandle: (channel: string, handler: (...args: any[]) => any) => handlers.set(channel, handler) }));
vi.mock('../../services/botAccessStore', () => ({ getBotAccess: getAccess }));
import { registerBotAccessHandlers } from '../BotAccessHandlers';

describe('bot credential management IPC', () => {
  it('validates projects, returns the secret only on creation, and persists revocation', () => {
    let state: BotAccessState | undefined;
    getAccess.mockReturnValue(new BotAccess({ read: () => state, write: (value) => { state = structuredClone(value); } }));
    registerBotAccessHandlers();
    const create = (input: unknown) => handlers.get('bot-access:create')!({}, input);
    expect(() => create({ name: 'Bot', workspacePaths: ['relative'] })).toThrow();
    expect(() => create({ name: 'Bot', workspacePaths: [] })).toThrow();
    expect(() => create({ name: '', workspacePaths: [process.cwd()] })).toThrow();
    const bot = create({ name: 'Bot', workspacePaths: [process.cwd()] });
    expect(bot.token).toMatch(/^nb1\./);
    const listed = handlers.get('bot-access:list')!({});
    expect(listed.connections[0]).toMatchObject({ id: bot.id, workspacePaths: [path.resolve(process.cwd())] });
    expect(listed.connections[0]).not.toHaveProperty('token');
    expect(listed.connections[0]).not.toHaveProperty('tokenHash');
    handlers.get('bot-access:revoke')!({}, bot.id);
    expect(getAccess().authenticate(bot.token)).toBeNull();
    expect(handlers.get('bot-access:list')!({}).connections).toEqual([]);
  });
});
