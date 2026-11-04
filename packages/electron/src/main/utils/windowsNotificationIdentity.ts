import { createHash } from 'node:crypto';
import path from 'node:path';

const PACKAGED_APP_ID = 'com.nimbalyst.electron';
const PACKAGED_TOAST_ACTIVATOR_CLSID = '{2C6A8F48-4B9C-5D7E-9A1F-6E3D8B7C4A20}';

interface WindowsNotificationIdentityInput {
  isDefaultApp: boolean;
  entryPath: string;
  execPath: string;
  appDataPath: string;
  workingDirectory: string;
  customUserDataDir?: string;
}

interface ShortcutPlan {
  path: string;
  details: {
    target: string;
    args: string;
    cwd: string;
    appUserModelId: string;
    toastActivatorClsid: string;
    description: string;
  };
}

export interface WindowsNotificationIdentityPlan {
  appId: string;
  toastActivatorClsid?: string;
  shortcut?: ShortcutPlan;
}

function toToastActivatorClsid(hex: string): string {
  // Set the UUID version/variant bits so Windows accepts this as a CLSID,
  // while retaining checkout-specific identity for parallel dev instances.
  const uuid = hex.slice(0, 32).split('');
  uuid[12] = '5';
  uuid[16] = ((Number.parseInt(uuid[16], 16) & 0x3) | 0x8).toString(16);
  return `{${uuid.slice(0, 8).join('')}-${uuid.slice(8, 12).join('')}-${uuid.slice(12, 16).join('')}-${uuid.slice(16, 20).join('')}-${uuid.slice(20).join('')}}`;
}

/**
 * Windows toast activation looks up a Start Menu shortcut by AppUserModelID.
 * A bare Electron shortcut launches electron.exe without our app argument and
 * displays Electron's welcome page. Give each dev checkout its own identity
 * and a shortcut that launches the exact entry used by this process.
 */
export function planWindowsNotificationIdentity(input: WindowsNotificationIdentityInput): WindowsNotificationIdentityPlan {
  if (!input.isDefaultApp) {
    return {
      appId: PACKAGED_APP_ID,
      toastActivatorClsid: PACKAGED_TOAST_ACTIVATOR_CLSID,
      shortcut: {
        path: path.win32.join(input.appDataPath, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Nimbalyst.lnk'),
        details: {
          target: input.execPath,
          args: '',
          cwd: input.workingDirectory,
          appUserModelId: PACKAGED_APP_ID,
          toastActivatorClsid: PACKAGED_TOAST_ACTIVATOR_CLSID,
          description: 'Nimbalyst',
        },
      },
    };
  }

  const entryPath = path.win32.resolve(input.entryPath);
  const userDataDir = input.customUserDataDir ? path.win32.resolve(input.customUserDataDir) : '';
  const hash = createHash('sha256')
    .update(`${entryPath.toLowerCase()}\0${userDataDir.toLowerCase()}`)
    .digest('hex')
    .slice(0, 16);
  const appId = `${PACKAGED_APP_ID}.dev.${hash}`;
  const toastActivatorClsid = toToastActivatorClsid(
    createHash('sha256')
      .update(`${entryPath.toLowerCase()}\0${userDataDir.toLowerCase()}\0toast`)
      .digest('hex'),
  );
  const shortcutPath = path.win32.join(input.appDataPath, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `Nimbalyst Dev ${hash}.lnk`);
  const quote = (value: string) => `"${value.replace(/"/g, '\\"')}"`;
  const args = [quote(entryPath)];
  if (userDataDir) args.push(quote(`--user-data-dir=${userDataDir}`));

  return {
    appId,
    toastActivatorClsid,
    shortcut: {
      path: shortcutPath,
      details: {
        target: input.execPath,
        args: args.join(' '),
        cwd: input.workingDirectory,
        appUserModelId: appId,
        toastActivatorClsid,
        description: 'Nimbalyst development notifications',
      },
    },
  };
}

export function registerWindowsNotificationIdentity(
  plan: WindowsNotificationIdentityPlan,
  deps: {
    setAppUserModelId: (appId: string) => void;
    setToastActivatorCLSID: (id: string) => void;
    mkdir: (directory: string) => void;
    exists: (shortcutPath: string) => boolean;
    writeShortcutLink: (shortcutPath: string, operation: 'create' | 'replace', details: ShortcutPlan['details']) => boolean;
  },
): boolean {
  deps.setAppUserModelId(plan.appId);
  if (plan.toastActivatorClsid) {
    deps.setToastActivatorCLSID(plan.toastActivatorClsid);
  }
  if (!plan.shortcut) return true;
  deps.mkdir(path.win32.dirname(plan.shortcut.path));
  // Electron's replace operation fails when the shortcut does not yet exist.
  // Refresh an existing link to repair stale entry args or toast identity.
  const operation = deps.exists(plan.shortcut.path) ? 'replace' : 'create';
  return deps.writeShortcutLink(plan.shortcut.path, operation, plan.shortcut.details);
}
