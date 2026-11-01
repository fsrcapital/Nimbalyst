import * as fs from 'fs';
import * as path from 'path';
import { safeHandle } from '../utils/ipcRegistry';
import { getBotAccess } from '../services/botAccessStore';

export function registerBotAccessHandlers(): void {
  safeHandle('bot-access:list', () => ({
    connections: getBotAccess().list(),
    port: (global as { mcpServerPort?: number }).mcpServerPort ?? null,
  }));
  safeHandle('bot-access:create', (_event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Bot configuration is required.');
    const { name, workspacePaths } = input as Record<string, unknown>;
    if (typeof name !== 'string' || !Array.isArray(workspacePaths) || workspacePaths.length > 100) throw new Error('Bot name and projects are required.');
    const projects = workspacePaths.map((value) => {
      if (typeof value !== 'string' || !path.isAbsolute(value) || !fs.statSync(value).isDirectory()) throw new Error('Each project must be an existing absolute directory.');
      return path.resolve(value);
    });
    return getBotAccess().create(name, projects);
  });
  safeHandle('bot-access:revoke', (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) throw new Error('Bot connection ID is required.');
    getBotAccess().revoke(id);
    return { success: true };
  });
}
