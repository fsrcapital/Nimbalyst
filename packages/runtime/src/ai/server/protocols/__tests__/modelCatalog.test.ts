// @vitest-environment node
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listCodexCatalogModels, parseCodexModelListPage } from '../codexAppServer/modelCatalog';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

function fakeServer(reply: (method: string, params: unknown) => unknown) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, killed: false,
    kill: vi.fn(() => { child.killed = true; child.emit('exit', 0); return true; }),
  });
  const requests: Array<{ method: string; params: unknown }> = [];
  child.stdin.on('data', (chunk) => {
    const request = JSON.parse(chunk.toString());
    requests.push(request);
    if (request.id === undefined) return;
    const result = reply(request.method, request.params);
    child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
  });
  vi.mocked(spawn).mockReturnValue(child as unknown as ChildProcessWithoutNullStreams);
  return { child, requests };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Codex model catalog', () => {
  it('reads paginated runnable ids and shuts down without inheriting ambient API keys', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'ambient-openai-key');
    vi.stubEnv('CODEX_API_KEY', 'ambient-codex-key');
    const { child, requests } = fakeServer((method, params) => {
      if (method === 'initialize') return {};
      return (params as { cursor?: string }).cursor
        ? { data: [{ id: 'second' }] }
        : { data: [{ id: 'catalog-key', model: 'runnable-id', isDefault: true }], nextCursor: 'next' };
    });
    const models = await listCodexCatalogModels({ binaryPath: '/missing/codex' });
    expect(models.map((model) => model.id)).toEqual(['runnable-id', 'second']);
    expect(requests.map((request) => request.method)).toEqual(['initialize', 'initialized', 'model/list', 'model/list']);
    expect(requests[3].params).toEqual({ cursor: 'next' });
    const options = vi.mocked(spawn).mock.calls[0][2]!;
    expect(options.env).not.toHaveProperty('OPENAI_API_KEY');
    expect(options.env).not.toHaveProperty('CODEX_API_KEY');
    expect(child.kill).toHaveBeenCalledOnce();

    fakeServer(() => ({}));
    await listCodexCatalogModels({ binaryPath: '/missing/codex', apiKey: 'configured-key' });
    expect(vi.mocked(spawn).mock.lastCall?.[2]?.env?.CODEX_API_KEY).toBe('configured-key');
  });

  it('bounds pagination even when a server repeats its cursor', async () => {
    const { child, requests } = fakeServer(() => ({ data: [], nextCursor: 'repeated' }));
    await listCodexCatalogModels({ binaryPath: '/missing/codex' });
    expect(requests.filter((request) => request.method === 'model/list')).toHaveLength(10);
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('releases the child when the server stops responding', async () => {
    const { child } = fakeServer(() => ({}));
    child.stdin.removeAllListeners('data');
    await expect(listCodexCatalogModels({ binaryPath: '/missing/codex', timeoutMs: 5 })).rejects.toThrow('request timeout');
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('ignores malformed entries while retaining hidden flags and the next cursor', () => {
    expect(parseCodexModelListPage({ data: [
      { id: 'catalog-key', model: ' runnable ', displayName: ' Name ', isDefault: true },
      { id: 'hidden', hidden: true }, null, {}, { id: ' ' },
    ], nextCursor: 'next' })).toEqual({ models: [
      { id: 'runnable', displayName: 'Name', hidden: false, isDefault: true },
      { id: 'hidden', displayName: undefined, hidden: true, isDefault: false },
    ], nextCursor: 'next' });
    expect(parseCodexModelListPage(undefined)).toEqual({ models: [], nextCursor: null });
  });
});
