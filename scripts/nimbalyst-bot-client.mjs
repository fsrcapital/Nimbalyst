import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/** Small dependency-free client; copy this file onto the bot workstation. */
export class NimbalystBotClient {
  constructor({ gatewayUrl, token }) {
    const url = new URL(gatewayUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('Use a Tailscale HTTPS address (HTTP is allowed only on loopback).');
    if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new Error('gatewayUrl must be the desktop origin without a path, credentials, query or fragment.');
    if (typeof token !== 'string' || !token.startsWith('nb1.')) throw new Error('A dedicated Nimbalyst bot token is required.');
    this.gatewayUrl = url.origin;
    this.token = token;
  }

  async request(route, body, query) {
    if (!/^\/[a-zA-Z0-9/_%.-]+$/.test(route) || route.includes('..')) throw new Error('Invalid bot API route.');
    const queryString = query ? `?${new URLSearchParams(query)}` : '';
    const response = await fetch(`${this.gatewayUrl}/bot/v1${route}${queryString}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error ?? `Desktop gateway returned ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  workspaces() { return this.request('/workspaces'); }
  options(workspacePath) { return this.request('/session-options', { workspacePath }); }
  start(workspacePath, input) { return this.request('/sessions/create', { ...input, workspacePath }); }
  sessions(workspacePath) { return this.request('/sessions/list', { workspacePath }); }
  follow(workspacePath, sessionId, prompt, requestId) { return this.request(`/sessions/${encodeURIComponent(sessionId)}/prompts`, { workspacePath, prompt, requestId }); }
  poll(workspacePath, sessionId, revision) { return this.request(`/sessions/${encodeURIComponent(sessionId)}/events`, { workspacePath, revision }); }
  result(workspacePath, sessionId) { return this.request(`/sessions/${encodeURIComponent(sessionId)}/result`, undefined, { workspacePath }); }
  webhookStatus(workspacePath, sessionId) { return this.request(`/sessions/${encodeURIComponent(sessionId)}/webhook`, undefined, { workspacePath }); }
  testWebhook(workspacePath, sessionId) { return this.request(`/sessions/${encodeURIComponent(sessionId)}/webhook-test`, { workspacePath }); }
  answer(workspacePath, sessionId, promptId, answers) { return this.request('/prompts/respond', { workspacePath, sessionId, promptId, promptType: 'ask_user_question_request', response: { answers } }); }
  cancel(workspacePath, sessionId) { return this.request(`/sessions/${encodeURIComponent(sessionId)}/cancel`, { workspacePath }); }
}

// CLI: node nimbalyst-bot-client.mjs CONFIG.json /route [REQUEST.json]
// Secrets and prompts stay out of command-line arguments and process listings.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [configFile, route, bodyFile] = process.argv.slice(2);
  if (!configFile || !route) {
    console.error('Usage: node nimbalyst-bot-client.mjs CONFIG.json /route [REQUEST.json]');
    process.exitCode = 1;
  } else {
    try {
      const client = new NimbalystBotClient(JSON.parse(await readFile(configFile, 'utf8')));
      const body = bodyFile ? JSON.parse(await readFile(bodyFile, 'utf8')) : undefined;
      console.log(JSON.stringify(await client.request(route, body), null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Bot request failed.');
      process.exitCode = 1;
    }
  }
}
