import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { NimbalystBotClient } from '../nimbalyst-bot-client.mjs';

test('client exchanges requests over HTTP and retains status errors', async () => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ url: req.url, token: req.headers.authorization, method: req.method, body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined });
    if (req.url.endsWith('/cancel')) res.writeHead(403);
    if (req.url.endsWith('/redirect')) { res.writeHead(302, { Location: '/unexpected' }); res.end(); return; }
    res.end(JSON.stringify(req.url.endsWith('/cancel') ? { error: 'Access denied' } : { ok: true }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = new NimbalystBotClient({ gatewayUrl: `http://127.0.0.1:${server.address().port}`, token: 'nb1.test-token' });
    await client.workspaces();
    await client.start('/project', { provider: 'openai-codex', model: 'model', prompt: 'Build', requestId: 'task-1' });
    await client.follow('/project', 'session-1', 'Continue', 'follow-1');
    await client.poll('/project', 'session-1', 'revision-1');
    await client.answer('/project', 'session-1', 'question-1', { Branch: 'main' });
    assert.equal(requests[0].url, '/bot/v1/workspaces');
    assert.equal(requests[0].method, 'GET');
    assert.equal(requests[1].token, 'Bearer nb1.test-token');
    assert.deepEqual(requests[2].body, { workspacePath: '/project', prompt: 'Continue', requestId: 'follow-1' });
    assert.equal(requests[3].body.revision, 'revision-1');
    assert.equal(requests[4].body.promptType, 'ask_user_question_request');
    await client.result('/project with spaces', 'session-1');
    await client.webhookStatus('/project', 'session-1');
    await client.testWebhook('/project', 'session-1');
    assert.equal(requests[5].method, 'GET');
    assert.equal(new URL(requests[5].url, 'http://localhost').searchParams.get('workspacePath'), '/project with spaces');
    assert.match(requests[6].url, /\/webhook\?workspacePath=/);
    assert.deepEqual(requests[7].body, { workspacePath: '/project' });
    await assert.rejects(client.cancel('/project', 'session-1'), { message: 'Access denied', status: 403 });
    await assert.rejects(client.request('/redirect'));
    assert.equal(requests.some((req) => req.url === '/unexpected'), false);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('client refuses remote HTTP, URL credentials, paths, and PWA tokens', () => {
  for (const gatewayUrl of ['http://remote.example', 'https://user:secret@remote.example', 'https://remote.example/other', 'https://remote.example?token=secret']) {
    assert.throws(() => new NimbalystBotClient({ gatewayUrl, token: 'nb1.test' }));
  }
  assert.throws(() => new NimbalystBotClient({ gatewayUrl: 'https://remote.example', token: 'mobile-pairing-token' }));
});
