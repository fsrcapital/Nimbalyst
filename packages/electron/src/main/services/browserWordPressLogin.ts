import type { BrowserHttpAuthCredentials } from '../../shared/browserHttpAuth';
import { STAGING_BROWSER_ORIGIN } from './WindowsBrowserCredentials';

export function isStagingWordPressLogin(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.origin === STAGING_BROWSER_ORIGIN && parsed.pathname === '/wp-login.php' &&
      !parsed.username && !parsed.password && !parsed.searchParams.has('action');
  } catch { return false; }
}

/** Runs in the main document only; never returns fields, passwords, or page data. */
export function wordPressLoginScript(credentials?: BrowserHttpAuthCredentials): string {
  return `(() => {
    if (location.origin !== ${JSON.stringify(STAGING_BROWSER_ORIGIN)} || location.pathname !== '/wp-login.php' || new URL(location.href).searchParams.has('action')) return false;
    const form = document.querySelector('form#loginform');
    const user = form?.querySelector('input[name="log"]');
    const pass = form?.querySelector('input[name="pwd"][type="password"]');
    if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== 'post' ||
        !(user instanceof HTMLInputElement) || !(pass instanceof HTMLInputElement) || user.form !== form || pass.form !== form) return false;
    const action = new URL(form.action, location.href);
    if (action.origin !== location.origin || action.pathname !== '/wp-login.php' || action.username || action.password || action.searchParams.has('action')) return false;
    ${credentials ? `user.value = ${JSON.stringify(credentials.username)}; pass.value = ${JSON.stringify(credentials.password)};
    HTMLFormElement.prototype.submit.call(form);` : ''}
    return true;
  })()`;
}
