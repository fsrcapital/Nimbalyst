// @vitest-environment node
import { expect, it, vi } from 'vitest';
import {
  planWindowsNotificationIdentity,
  registerWindowsNotificationIdentity,
} from '../windowsNotificationIdentity';

const base = {
  isDefaultApp: true,
  entryPath: 'C:\\Code\\Nimbalyst\\packages\\electron',
  execPath: 'C:\\Code\\Nimbalyst\\node_modules\\electron\\dist\\electron.exe',
  appDataPath: 'C:\\Users\\tester\\AppData\\Roaming',
  workingDirectory: 'C:\\Code\\Nimbalyst\\packages\\electron',
};

it('registers a checkout-specific Windows toast shortcut that launches Nimbalyst', () => {
  const plan = planWindowsNotificationIdentity(base);
  expect(plan.appId).toMatch(/^com\.nimbalyst\.electron\.dev\.[a-f0-9]+$/);
  expect(plan.shortcut).toMatchObject({
    path: expect.stringMatching(/Nimbalyst Dev .*\.lnk$/),
    details: {
      target: base.execPath,
      args: `"${base.entryPath}"`,
      appUserModelId: plan.appId,
      toastActivatorClsid: plan.toastActivatorClsid,
      cwd: base.workingDirectory,
    },
  });

  const setAppUserModelId = vi.fn();
  const setToastActivatorCLSID = vi.fn();
  const mkdir = vi.fn();
  const exists = vi.fn(() => false);
  const writeShortcutLink = vi.fn(() => true);
  expect(registerWindowsNotificationIdentity(plan, {
    setAppUserModelId,
    setToastActivatorCLSID,
    mkdir,
    exists,
    writeShortcutLink,
  })).toBe(true);
  expect(setAppUserModelId).toHaveBeenCalledWith(plan.appId);
  expect(setToastActivatorCLSID).toHaveBeenCalledWith(plan.toastActivatorClsid);
  expect(writeShortcutLink).toHaveBeenCalledWith(plan.shortcut?.path, 'create', plan.shortcut?.details);
});

it('replaces an existing toast shortcut on later launches', () => {
  const plan = planWindowsNotificationIdentity(base);
  const writeShortcutLink = vi.fn(() => true);
  registerWindowsNotificationIdentity(plan, {
    setAppUserModelId: vi.fn(),
    setToastActivatorCLSID: vi.fn(),
    mkdir: vi.fn(),
    exists: () => true,
    writeShortcutLink,
  });
  expect(writeShortcutLink).toHaveBeenCalledWith(plan.shortcut?.path, 'replace', plan.shortcut?.details);
});

it('repairs the packaged Start Menu shortcut with the toast activation identity', () => {
  const plan = planWindowsNotificationIdentity({ ...base, isDefaultApp: false });
  expect(plan).toMatchObject({
    appId: 'com.nimbalyst.electron',
    toastActivatorClsid: expect.stringMatching(/^\{[0-9A-F-]+\}$/),
    shortcut: {
      path: expect.stringMatching(/Start Menu\\Programs\\Nimbalyst\.lnk$/),
      details: {
        target: base.execPath,
        args: '',
        appUserModelId: 'com.nimbalyst.electron',
      },
    },
  });
});

it('isolates development checkouts and custom data directories', () => {
  const first = planWindowsNotificationIdentity(base);
  const otherCheckout = planWindowsNotificationIdentity({ ...base, entryPath: 'C:\\Code\\other\\packages\\electron' });
  const otherProfile = planWindowsNotificationIdentity({ ...base, customUserDataDir: 'C:\\Temp\\nimbalyst-user2' });
  expect(first.appId).not.toBe(otherCheckout.appId);
  expect(first.appId).not.toBe(otherProfile.appId);
  expect(otherProfile.shortcut?.details.args).toContain('--user-data-dir=C:\\Temp\\nimbalyst-user2');
});
