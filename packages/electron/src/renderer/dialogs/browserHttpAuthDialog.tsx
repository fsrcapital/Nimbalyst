import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import type { BrowserHttpAuthRequest } from '../../shared/browserHttpAuth';
import { registerDialog } from '../contexts/DialogContext';
import { DIALOG_IDS } from './registry';

export function BrowserHttpAuthDialog({ isOpen, onClose, data }: {
  isOpen: boolean;
  onClose: () => void;
  data: BrowserHttpAuthRequest;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [save, setSave] = useState(false);
  if (!isOpen) return null;
  const cancel = () => { setUsername(''); setPassword(''); onClose(); };
  const submit = async (useSaved = false) => {
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const accepted = await window.electronAPI.invoke('browser-session:respond-auth', {
        requestId: data.requestId, credentials: useSaved ? null : { username, password },
        ...(useSaved || save ? { options: useSaved ? { useSaved: true } : { save: true } } : {}),
      });
      setPassword('');
      // Only the request-scoped main-process event may dismiss this dialog.
      if (accepted) setUsername('');
      else setError('This login is unavailable or the request expired. Reload the page to try again.');
    } catch {
      setPassword('');
      setError('Unable to save or complete sign-in. Try again, or uncheck Save to sign in without saving.');
    } finally { setSubmitting(false); }
  };
  return createPortal(
    <div className="browser-http-auth-overlay nim-overlay">
      <form className="browser-http-auth-dialog nim-modal w-[440px] max-w-[90vw] p-6"
        role="dialog" aria-modal="true" aria-labelledby="browser-http-auth-title"
        onSubmit={event => {
          event.preventDefault();
          void submit();
        }}>
        <h2 id="browser-http-auth-title" className="text-lg font-semibold text-nim mb-3">{data.kind === 'wordpress' ? 'WordPress Sign-In' : 'Website Sign-In'}</h2>
        <p className="text-sm text-nim break-all mb-2">{data.origin}</p>
        {data.realm && <p className="text-sm text-nim-muted break-words mb-3">{data.realm}</p>}
        {data.retry && <p className="text-sm text-nim-muted mb-3">The website rejected the previous credentials. Try again.</p>}
        {data.origin.startsWith('http:') && <p className="text-sm text-nim-muted mb-3">This connection is not encrypted.</p>}
        <label className="block text-sm text-nim mb-3">Username
          <input autoFocus autoComplete="off" className="nim-input w-full mt-1" value={username}
            onChange={event => setUsername(event.target.value)} maxLength={4096} />
        </label>
        <label className="block text-sm text-nim mb-3">Password
          <input type="password" autoComplete="off" className="nim-input w-full mt-1" value={password}
            onChange={event => setPassword(event.target.value)} maxLength={4096} />
        </label>
        {data.canSave ? <>
          <label className="flex gap-2 text-sm text-nim mb-3">
            <input type="checkbox" checked={save} disabled={submitting} onChange={event => setSave(event.target.checked)} />
            Save in Windows Credential Manager
          </label>
          <p className="text-xs text-nim-muted mb-4">Saved only for this staging {data.kind === 'wordpress' ? 'WordPress login' : 'website authentication gate'}, separately from the other login. Saving replaces this login's previous saved entry. Each reuse requires Use Saved Login.</p>
        </> : <p className="text-xs text-nim-muted mb-4">Used for this website sign-in. Nimbalyst does not save these credentials.</p>}
        {data.kind === 'wordpress' && <p className="text-xs text-nim-muted mb-4">Cancel to use the WordPress page manually without saving.</p>}
        {error && <p role="alert" className="text-sm text-nim mb-3">{error}</p>}
        <div className="flex gap-3 justify-end">
          <button type="button" className="nim-btn-secondary" onClick={cancel}>Cancel</button>
          {data.savedLogin && <button type="button" className="nim-btn-secondary" disabled={submitting} onClick={() => void submit(true)}>Use Saved Login</button>}
          <button type="submit" className="nim-btn-primary" disabled={submitting}>Sign In</button>
        </div>
      </form>
    </div>, document.body,
  );
}

export function registerBrowserHttpAuthDialog(): void {
  registerDialog<BrowserHttpAuthRequest>({
    id: DIALOG_IDS.BROWSER_HTTP_AUTH, group: 'alert', priority: 400,
    component: props => <BrowserHttpAuthDialog key={props.data.requestId} {...props} />,
  });
}
