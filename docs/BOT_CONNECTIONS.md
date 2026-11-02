# Bot Connections

An external bot can delegate coding to Claude or Codex running inside Nimbalyst, then read results, answer questions, and send follow-ups to the same session. The bot runs on its own workstation; code execution happens on the desktop running Nimbalyst. Sessions appear in the desktop and can be followed from the paired Web App.

## Connect a Bot

1. Open **Settings → Web App → Bot Connections** on the desktop.
2. Enter a bot name, select the projects it may use, and click **Create Bot Connection**.
3. Copy the token while it is displayed. Nimbalyst saves only its hash; dismissing the token removes the only retrievable copy. Revoke the connection and create another if the token is lost.
4. On the bot workstation, save a private JSON configuration file:

   ```json
   {
     "gatewayUrl": "https://your-desktop.your-tailnet.ts.net",
     "token": "nb1.REPLACE_WITH_THE_COPIED_BOT_TOKEN"
   }
   ```

5. Use the desktop's existing Tailscale HTTPS gateway address. Bot traffic shares the PWA gateway's listener and HTTPS forwarding configuration, using `/bot/v1` instead of `/remote/v1`. The settings panel shows the desktop listener's actual port. No public ingress or cloud sync account is required for this API.

Keep the desktop awake, Nimbalyst running, and the bot able to reach it over Tailscale. The bot does not need Claude or Codex credentials: it uses the desktop's configured providers and project permissions. Project access here is independent of the PWA and mobile sync project selections. It limits which projects and sessions the API can address; it does not replace the coding provider's filesystem permissions or sandbox.

**Revoke** immediately rejects subsequent API requests with that credential. It does not delete or cancel sessions already created. To change project access, revoke the connection and create a replacement. Connections do not transfer ownership of earlier sessions.

## Workstation Client

Copy [`scripts/nimbalyst-bot-client.mjs`](../scripts/nimbalyst-bot-client.mjs) onto the bot workstation. It needs Node.js 22 or later and has no npm dependencies. Supply credentials through the JSON file, keeping it outside the repository and readable only by the workstation user.

The command-line form accepts a configuration file, an API route, and an optional JSON request file. With no request file it sends GET; with one it sends POST:

```sh
node nimbalyst-bot-client.mjs bot-config.json /workspaces
node nimbalyst-bot-client.mjs bot-config.json /session-options project.json
node nimbalyst-bot-client.mjs bot-config.json /sessions/create task.json
```

Use the exact desktop project path returned by `/workspaces`. For example, `project.json`:

```json
{ "workspacePath": "C:\\Code\\MyProject" }
```

Get the available provider/model identifiers from `/session-options`, then save `task.json` with one of those model identifiers:

```json
{
  "workspacePath": "C:\\Code\\MyProject",
  "requestId": "fix-login-001",
  "provider": "openai-codex",
  "model": "REPLACE_WITH_AN_AVAILABLE_MODEL_ID",
  "prompt": "Investigate the login failure, fix it, and run the relevant tests."
}
```

The response contains `sessionId`. New tasks use an isolated Git worktree by default. Set `useWorktree: false` explicitly to work in the original project directory, including non-Git projects. Optional `title` overrides the default title, which includes the bot name.

For an application integration, import the client:

```js
import { readFile } from 'node:fs/promises';
import { NimbalystBotClient } from './nimbalyst-bot-client.mjs';

const config = JSON.parse(await readFile('/private/bot-config.json', 'utf8'));
const nim = new NimbalystBotClient(config);
const { workspaces } = await nim.workspaces();
const workspacePath = workspaces[0].path;
const { providers } = await nim.options(workspacePath);
const provider = providers.find((entry) => entry.id === 'openai-codex');
const task = await nim.start(workspacePath, {
  requestId: 'fix-login-001',
  provider: provider.id,
  model: provider.models[0].id,
  prompt: 'Fix the login failure and run the relevant tests.'
});

// Poll periodically (for example every 3 seconds), retaining the last revision.
let revision;
const update = await nim.poll(workspacePath, task.sessionId, revision);
if (update.changed) {
  revision = update.revision;
  // Send update.result and update.transcript to the bot's reasoning loop.
}

// A later message continues the same coding session.
await nim.follow(workspacePath, task.sessionId,
  'Also cover expired login links.', 'fix-login-follow-001');
```

Persist the returned session ID and your own task-to-session mapping on the bot workstation. `/sessions/list` can recover session IDs owned by the connection after a reconnect. These ownership records and completed request receipts survive desktop restarts.

## Conversation Polling and Questions

POST `/sessions/SESSION_ID/events` with `workspacePath` and an optional `revision`. The first response, or a changed snapshot, contains:

```json
{
  "changed": true,
  "revision": "opaque-snapshot-hash",
  "result": { "status": "waiting_for_input" },
  "transcript": { "messages": [], "pendingPrompt": null }
}
```

An unchanged response contains only `changed: false` and `revision`. This endpoint polls the latest persisted conversation state; it is not an event replay log and does not guarantee delivery of every intermediate streaming update. Transcripts use the PWA's bounded message projection and report `truncated` when necessary. Results include the agent's recent response and status. The connection is not held open and there are no webhooks.

For a pending `ask_user_question_request`, send the exact `promptId` and an answer map. The keys are the question strings from `pendingPrompt.questions`, and the values are answer strings (join multiple selections with a comma and space):

```js
await nim.answer(workspacePath, sessionId, pendingPrompt.promptId, {
  'Which branch should I target?': 'main'
});
```

Only the currently pending question can be answered. A stale/already-resolved question returns 409. Permission requests and plan approvals return 403 and must be handled by a person in Nimbalyst or the paired Web App. Rich structured input forms and commit proposals continue to use the desktop's existing interactive UI; the bot API's answer endpoint supports simple AskUserQuestion prompts. Existing project permission rules and any previously configured automation still apply to the coding agent.

## Prompt-Cache Warming

After creating a session, POST `/bot/v1/sessions/SESSION_ID/cache-warm` with the bot bearer token and a JSON body such as:

```json
{ "workspacePath": "C:\\Code\\MyProject", "enabled": true }
```

This controls the same **Keep warm until unchecked** setting as the desktop session workflow form. Send `enabled: false` to turn it off. The response includes `cacheWarmEnabled` and `cacheWarmNextAt`. Only sessions owned by this bot connection in an allowed project are accessible. Use `/bot/v1`, not the paired-browser `/remote/v1` endpoint, and omit the `Origin` header.

The desktop must stay awake with Nimbalyst running for automatic refreshes, scheduled every 50 minutes. Refreshes use provider tokens; savings depend on later cache reuse. Warming stays enabled until turned off; archived sessions are not refreshed.

## API Contract

All routes are relative to `/bot/v1`. Send `Authorization: Bearer BOT_TOKEN` on every request. POST bodies are JSON and are limited to 256 KiB. Machine requests must omit the browser `Origin` header. The API does not permit browser CORS access or accept PWA pairing tokens.

| Method | Route | Body / behavior |
| --- | --- | --- |
| GET | `/health` | Authenticated health and bot identity |
| GET | `/workspaces` | Projects granted to this connection |
| POST | `/session-options` | `workspacePath`; available Claude/Codex models |
| POST | `/sessions/create` | `workspacePath`, `requestId`, `provider`, `model`, `prompt`; optional `title`, `useWorktree` |
| POST | `/sessions/list` | `workspacePath`; this bot's session IDs |
| POST | `/sessions/:id/events` | `workspacePath`, optional `revision`; conversation snapshot |
| POST | `/sessions/:id/result` | `workspacePath`; current result/status |
| POST | `/sessions/:id/transcript` | `workspacePath`; bounded transcript and supported pending prompt |
| POST | `/sessions/:id/prompts` | `workspacePath`, `requestId`, `prompt`; enqueue a follow-up |
| POST | `/sessions/:id/cancel` | `workspacePath`; cancel current work |
| POST | `/sessions/:id/cache-warm` | `workspacePath`, `enabled` (boolean); enable or disable prompt-cache warming for this bot's session |
| POST | `/prompts/respond` | `workspacePath`, `sessionId`, `promptId`, `promptType: "ask_user_question_request"`, `response: { answers: {...} }` |

Use a distinct `requestId` for each new task or follow-up (1–200 ASCII letters, numbers, dots, colons, underscores or hyphens). Retry the same operation with the same ID and body after a network interruption; Nimbalyst reuses the saved response instead of executing it again. IDs are scoped to a bot connection across all its operations. Reusing an ID with different input returns 409.

Nimbalyst records an operation before executing it. If the desktop exits between that write and saving the outcome, retries return 409 with an uncertain-outcome message. Inspect the desktop and `/sessions/list` before deciding whether to issue a new ID. Do not automatically retry an uncertain operation with a fresh ID. There is a limit of 10,000 saved task/follow-up requests per connection; create a replacement connection when that history is full.

The client refuses non-HTTPS remote URLs, redirects, and PWA credentials. HTTP is supported only for loopback development. HTTP errors expose a `status` property on the thrown client error. A connection failure or client timeout does not imply that desktop work stopped: retry using the original request ID or poll the known session.
