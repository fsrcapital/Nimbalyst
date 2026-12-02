import type { IncomingMessage, ServerResponse } from 'http';
import type { BotAccess } from '../services/BotAccess';
import type { BotConnection } from '../../shared/botAccess';
import type { RemoteGatewayDependencies } from './remoteGateway';
import { createBotGatewayRouter } from './botGateway';
import type { SessionWebhooks } from '../services/SessionWebhooks';

const MAX_BODY_BYTES = 256 * 1024;

export function createBotGatewayHttpHandler(getAccess: () => BotAccess, dependencies: (bot: BotConnection) => RemoteGatewayDependencies, webhooks?: () => SessionWebhooks) {
  return async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const access = getAccess();
      const token = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
      // Authenticate before reading any body or consulting workspace services.
      if (req.headers.origin !== undefined) { send(403, { error: 'Bot connections are for server clients, not browsers.' }); return; }
      if (!access.authenticate(token)) { send(401, { error: 'Invalid or revoked bot credential.' }); return; }
      let body: unknown;
      if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of req) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytes += buffer.length;
          if (bytes > MAX_BODY_BYTES) { send(413, { error: 'Bot request body exceeds 256 KiB.' }); return; }
          chunks.push(buffer);
        }
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { send(400, { error: 'A JSON request body is required.' }); return; }
      }
      if (req.method === 'GET') body = { workspacePath: new URL(req.url ?? '/', 'http://localhost').searchParams.get('workspacePath') };
      const response = await createBotGatewayRouter(access, dependencies, webhooks)({ method: req.method ?? 'GET', pathname, token, body });
      send(response.status, response.body);
    } catch (caught) {
      console.error('[BotGateway] HTTP request failed');
      if (!res.headersSent) send(500, { error: 'Desktop bot gateway could not complete the request.' });
      else res.end();
    }
  };
}
