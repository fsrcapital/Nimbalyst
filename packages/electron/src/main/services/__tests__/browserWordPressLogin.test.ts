// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isStagingWordPressLogin, wordPressLoginScript } from '../browserWordPressLogin';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });
const origin = 'https://bwtstage.bluewavetrading.com';
function fixture(action = `${origin}/wp-login.php`) {
  vi.stubGlobal('location', new URL(`${origin}/wp-login.php`));
  document.body.innerHTML = `<form id="loginform" method="post"><input name="log"><input name="pwd" type="password"></form>`;
  const form = document.querySelector('form')!;
  form.action = action;
  return { form, submit: vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {}) };
}

describe('staging WordPress saved login', () => {
  it('accepts only the staging HTTPS login path, excluding reset/registration actions and lookalike hosts', () => {
    expect(isStagingWordPressLogin(`${origin}/wp-login.php?redirect_to=%2Fwp-admin%2F`)).toBe(true);
    for (const url of [`${origin}/wp-login.php?action=lostpassword`, `${origin}/wp-admin/`, 'http://bwtstage.bluewavetrading.com/wp-login.php', `${origin}.evil.test/wp-login.php`]) {
      expect(isStagingWordPressLogin(url)).toBe(false);
    }
  });

  it('submits to the verified main-document form and returns only a boolean', () => {
    const { submit } = fixture();
    expect(eval(wordPressLoginScript())).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    expect(eval(wordPressLoginScript({ username: 'fixture-user', password: 'fixture-password' }))).toBe(true);
    expect(submit).toHaveBeenCalledOnce();
    expect((document.querySelector('[name="pwd"]') as HTMLInputElement).value).toBe('fixture-password');
  });

  it.each([`${origin}.evil.test/wp-login.php`, `${origin}/other`, `${origin}/wp-login.php?action=register`, `https://bluewavetrading.com/wp-login.php`])('refuses a changed form action %s without filling secrets', action => {
    const { submit } = fixture(action);
    expect(eval(wordPressLoginScript({ username: 'fixture', password: 'fixture-password' }))).toBe(false);
    expect(submit).not.toHaveBeenCalled();
    expect((document.querySelector('[name="pwd"]') as HTMLInputElement).value).toBe('');
  });
});
