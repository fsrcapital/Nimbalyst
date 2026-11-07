import React, { useEffect, useState } from 'react';
import type { BotConnection, CreatedBotConnection, BotWebhookSummary } from '../../../../shared/botAccess';

interface Project { path: string; name: string }

export function BotConnectionsPanel({ projects }: { projects: Project[] }) {
  const [connections, setConnections] = useState<Array<BotConnection & { webhooks?: BotWebhookSummary[] }>>([]);
  const [name, setName] = useState('Grokbot');
  const [selected, setSelected] = useState<string[]>([]);
  const [created, setCreated] = useState<CreatedBotConnection | null>(null);
  const [port, setPort] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const reload = async () => {
    const result: { connections: BotConnection[]; port: number | null } = await window.electronAPI.invoke('bot-access:list');
    setConnections(result.connections);
    setPort(result.port);
  };
  useEffect(() => { void reload().catch((e) => setError(String(e))); }, []);

  const create = async () => {
    setBusy(true); setError(null); setCopied(false);
    try {
      const connection: CreatedBotConnection = await window.electronAPI.invoke('bot-access:create', { name, workspacePaths: selected });
      setCreated(connection);
      await reload();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const revoke = async (id: string) => {
    setBusy(true); setError(null);
    try {
      await window.electronAPI.invoke('bot-access:revoke', id);
      if (created?.id === id) setCreated(null);
      await reload();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const testWebhook = async (botId: string, webhook: BotWebhookSummary) => {
    setBusy(true); setError(null);
    try {
      await window.electronAPI.invoke('bot-access:test-webhook', { botId, workspacePath: webhook.workspacePath, sessionId: webhook.sessionId });
      await reload();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  return (
    <section className="bot-connections-panel provider-panel-section mb-4 border-b border-nim py-4">
      <h4 className="m-0 text-[15px] font-semibold text-nim">Bot Connections</h4>
      <p className="mt-1 text-[12px] text-nim-muted">
        Let a bot on your private network start Claude or Codex tasks and exchange follow-ups.
        Each connection can access only its selected projects and the sessions it creates.
        Permission and plan approvals stay with you. Existing project permissions still apply.
      </p>
      <p className="text-[12px] text-nim-muted">
        Use your desktop&apos;s Tailscale HTTPS address with <code>/bot/v1</code>.
        {port ? ` The desktop gateway listens on port ${port}.` : ' The desktop gateway is not ready yet.'}
        {' '}Keep Nimbalyst running and the computer awake for bot work.
      </p>
      {connections.length > 0 && (
        <div className="bot-connection-status">
        <button type="button" disabled={busy} onClick={() => void reload().catch((e) => setError(String(e)))} className="rounded border border-nim px-2 py-1 text-[12px] text-nim">Refresh Delivery Status</button>
        <ul className="bot-connection-list my-3 list-none p-0">
          {connections.map((connection) => (
            <li key={connection.id} className="bot-connection-row flex items-center justify-between gap-3 border-b border-nim py-2">
              <div className="min-w-0">
                <span className="text-[13px] font-medium text-nim">{connection.name}</span>
                <p className="m-0 break-all text-[11px] text-nim-muted">{connection.workspacePaths.join(', ')}</p>
                {(connection.webhooks ?? []).map((webhook) => (
                  <div key={webhook.sessionId} className="bot-webhook-status my-2 border-t border-nim pt-2 text-[12px] text-nim-muted">
                    <p className="m-0">Session {webhook.sessionId.slice(0, 8)}: {webhook.status}; {webhook.pendingDeliveries} pending; {webhook.attempts} attempts; revision {webhook.resultRevision}{webhook.capturePending ? '; saving result' : ''}</p>
                    {webhook.error && <p className="bot-webhook-error m-0 select-text text-nim-error">{webhook.error}</p>}
                    <button type="button" disabled={busy} onClick={() => void testWebhook(connection.id, webhook)} className="mt-1 rounded border border-nim px-2 py-1 text-nim">Test Delivery</button>
                  </div>
                ))}
              </div>
              <button type="button" disabled={busy} onClick={() => void revoke(connection.id)} className="rounded border border-nim px-2 py-1 text-[12px] text-nim-error disabled:opacity-50" aria-label={`Revoke ${connection.name}`}>Revoke</button>
            </li>
          ))}
        </ul>
        </div>
      )}
      {created ? (
        <div className="bot-connection-credential rounded border border-nim bg-nim-secondary p-3">
          <p className="mt-0 text-[12px] text-nim">Save this token on your bot&apos;s workstation. It is shown only here and cannot be retrieved later.</p>
          <label className="block text-[12px] text-nim">Bot Token
            <input readOnly type="password" value={created.token} autoComplete="off" className="mt-1 w-full rounded border border-nim bg-nim px-2 py-1 font-mono text-[12px] text-nim" />
          </label>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => {
              void navigator.clipboard.writeText(created.token).then(() => setCopied(true)).catch((e) => setError(String(e)));
            }} className="rounded border border-nim px-2 py-1 text-[12px] text-nim">{copied ? 'Copied' : 'Copy Token'}</button>
            <button type="button" onClick={() => setCreated(null)} className="rounded border border-nim px-2 py-1 text-[12px] text-nim">Dismiss Token</button>
          </div>
        </div>
      ) : (
        <div className="bot-connection-form space-y-2">
          <label className="block text-[12px] text-nim">Bot Name
            <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} className="mt-1 w-full rounded border border-nim bg-nim-secondary px-2 py-1 text-[13px] text-nim" />
          </label>
          <fieldset className="rounded border border-nim p-2">
            <legend className="px-1 text-[12px] text-nim">Allowed Projects</legend>
            {projects.length === 0 && <p className="m-0 text-[12px] text-nim-muted">Open a project in Nimbalyst to add it here.</p>}
            {projects.map((project) => (
              <label key={project.path} className="flex items-center gap-2 py-1 text-[12px] text-nim" title={project.path}>
                <input type="checkbox" checked={selected.includes(project.path)} onChange={(e) => setSelected((current) => e.target.checked ? [...current, project.path] : current.filter((p) => p !== project.path))} />
                {project.name}
              </label>
            ))}
          </fieldset>
          <button type="button" onClick={() => void create()} disabled={busy || !name.trim() || !selected.length || !port} className="rounded bg-nim-primary px-3 py-1.5 text-[12px] text-white disabled:opacity-50">Create Bot Connection</button>
        </div>
      )}
      {error && <p role="alert" className="bot-connection-error select-text text-[12px] text-nim-error">{error}</p>}
    </section>
  );
}
