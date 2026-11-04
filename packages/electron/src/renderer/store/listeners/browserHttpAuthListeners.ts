import type { BrowserHttpAuthRequest } from '../../../shared/browserHttpAuth';
import { dialogRef } from '../../contexts/DialogContext';
import { DIALOG_IDS } from '../../dialogs/registry';

/** One user-only listener per app window; no credentials are stored in shared atoms. */
export function initBrowserHttpAuthListeners(): () => void {
  let activeRequestId: string | null = null;
  const cancel = (requestId: string) => {
    void window.electronAPI.invoke('browser-session:respond-auth', { requestId, credentials: null }).catch(() => {});
  };
  const required = window.electronAPI?.on('browser-session:auth-required', (request: BrowserHttpAuthRequest) => {
    if (!dialogRef.current) { cancel(request.requestId); return; }
    // A new challenge replaces the old dialog and its onDismiss cancels the old callback.
    dialogRef.current.close(DIALOG_IDS.BROWSER_HTTP_AUTH);
    activeRequestId = request.requestId;
    dialogRef.current.open(DIALOG_IDS.BROWSER_HTTP_AUTH, {
      ...request,
      onDismiss: () => {
        if (activeRequestId === request.requestId) activeRequestId = null;
        cancel(request.requestId);
      },
    });
  });
  const dismissed = window.electronAPI?.on('browser-session:auth-dismissed', ({ requestId }: { requestId: string }) => {
    if (activeRequestId !== requestId) return;
    activeRequestId = null;
    dialogRef.current?.close(DIALOG_IDS.BROWSER_HTTP_AUTH);
  });
  return () => {
    required?.();
    dismissed?.();
    if (activeRequestId) cancel(activeRequestId);
    dialogRef.current?.close(DIALOG_IDS.BROWSER_HTTP_AUTH);
  };
}
