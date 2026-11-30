// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { browserCredentialTarget, WindowsBrowserCredentials } from '../WindowsBrowserCredentials';

describe('staging browser credential vault', () => {
  it('separates authentication layers and realms and refuses other origins', () => {
    const origin = 'https://bwtstage.bluewavetrading.com';
    const http = browserCredentialTarget(origin, 'http', 'Staging', 'basic');
    expect(http).not.toBe(browserCredentialTarget(origin, 'wordpress'));
    expect(http).not.toBe(browserCredentialTarget(origin, 'http', 'Other', 'basic'));
    for (const url of ['http://bwtstage.bluewavetrading.com', `${origin}:8443`, `${origin}.evil.test`, 'https://bluewavetrading.com']) {
      expect(browserCredentialTarget(url, 'wordpress')).toBeUndefined();
    }
  });

  it('rejects arbitrary vault targets before touching the OS', async () => {
    const vault = new WindowsBrowserCredentials();
    await expect(vault.read('OtherApplication/password')).rejects.toThrow();
    await expect(vault.write('OtherApplication/password', { username: 'test', password: 'test' })).rejects.toThrow();
  });
});
