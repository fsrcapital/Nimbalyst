import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { BrowserHttpAuthCredentials } from '../../shared/browserHttpAuth';

export const STAGING_BROWSER_ORIGIN = 'https://bwtstage.bluewavetrading.com';
export interface BrowserCredentialVault {
  read(target: string): Promise<BrowserHttpAuthCredentials | null>;
  write(target: string, credentials: BrowserHttpAuthCredentials): Promise<void>;
}

export function browserCredentialTarget(origin: string, kind: 'http' | 'wordpress', realm = '', scheme = ''): string | undefined {
  if (origin !== STAGING_BROWSER_ORIGIN) return undefined;
  // Windows target names are case-insensitive, so use a lowercase hex digest.
  return `Nimbalyst/Browser/${origin}/${kind}/${createHash('sha256').update(JSON.stringify([realm, scheme.toLowerCase()])).digest('hex')}`;
}

/** Native Windows vault only. Never fall back to files, settings, or plaintext. */
export class WindowsBrowserCredentials implements BrowserCredentialVault {
  async read(target: string): Promise<BrowserHttpAuthCredentials | null> {
    const result = await invokeWindowsBrowserVault('read', target);
    if (result === null) return null;
    const parsed = JSON.parse(Buffer.from(result, 'base64').toString('utf8'));
    if (!parsed || typeof parsed.username !== 'string' || typeof parsed.password !== 'string') throw new Error('Invalid saved browser credential');
    return parsed;
  }
  async write(target: string, credentials: BrowserHttpAuthCredentials): Promise<void> {
    if (typeof credentials?.username !== 'string' || typeof credentials?.password !== 'string') throw new Error('Invalid browser credential');
    const blob = Buffer.from(JSON.stringify({ username: credentials.username, password: credentials.password }), 'utf8');
    if (blob.length > 2560) throw new Error('Browser credential exceeds Windows vault limit');
    await invokeWindowsBrowserVault('write', target, blob.toString('base64'));
  }
}

// The encoded command contains code only. All data travels over private stdio,
// never process arguments, environment, a script file, or PowerShell history.
const VAULT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NimbalystBrowserVault {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
 public struct Credential {
  public uint Flags, Type;
  public string TargetName, Comment;
  public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
  public uint BlobSize;
  public IntPtr Blob;
  public uint Persist, AttributeCount;
  public IntPtr Attributes;
  public string TargetAlias, UserName;
 }
 [DllImport("advapi32.dll", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
 public static extern bool Read(string target, uint type, uint flags, out IntPtr credential);
 [DllImport("advapi32.dll", EntryPoint="CredWriteW", CharSet=CharSet.Unicode, SetLastError=true)]
 public static extern bool Write(ref Credential credential, uint flags);
 [DllImport("advapi32.dll", EntryPoint="CredDeleteW", CharSet=CharSet.Unicode, SetLastError=true)]
 public static extern bool Delete(string target, uint type, uint flags);
 [DllImport("advapi32.dll")] public static extern void CredFree(IntPtr buffer);
}
'@
$request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
if ($request.operation -eq 'write') {
 $bytes = [Convert]::FromBase64String($request.blob)
 $ptr = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
 try {
  [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)
  $cred = New-Object NimbalystBrowserVault+Credential
  $cred.Type = 1; $cred.TargetName = $request.target; $cred.UserName = 'Nimbalyst Browser'; $cred.Persist = 2
  $cred.BlobSize = $bytes.Length; $cred.Blob = $ptr
  if (-not [NimbalystBrowserVault]::Write([ref]$cred, 0)) { throw 'Write failed' }
  [Console]::Out.Write('null')
 } finally {
  [Array]::Clear($bytes, 0, $bytes.Length)
  for ($i = 0; $i -lt $cred.BlobSize; $i++) { [Runtime.InteropServices.Marshal]::WriteByte($ptr, $i, 0) }
  [Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
 }
} elseif ($request.operation -eq 'read') {
 $ptr = [IntPtr]::Zero
 if (-not [NimbalystBrowserVault]::Read($request.target, 1, 0, [ref]$ptr)) {
  if ([Runtime.InteropServices.Marshal]::GetLastWin32Error() -ne 1168) { throw 'Read failed' }
  [Console]::Out.Write('null')
 } else {
  try {
   $cred = [Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][NimbalystBrowserVault+Credential])
   if ($cred.BlobSize -gt 2560) { throw 'Invalid size' }
   $bytes = New-Object byte[] $cred.BlobSize
   [Runtime.InteropServices.Marshal]::Copy($cred.Blob, $bytes, 0, $bytes.Length)
   [Console]::Out.Write((ConvertTo-Json -Compress -InputObject ([Convert]::ToBase64String($bytes))))
   [Array]::Clear($bytes, 0, $bytes.Length)
  } finally { [NimbalystBrowserVault]::CredFree($ptr) }
 }
} elseif ($request.operation -eq 'delete-test') {
 if (-not $request.target.StartsWith('Nimbalyst/Browser/Test/')) { throw 'Invalid test target' }
 if (-not [NimbalystBrowserVault]::Delete($request.target, 1, 0)) {
  if ([Runtime.InteropServices.Marshal]::GetLastWin32Error() -ne 1168) { throw 'Delete failed' }
 }
 [Console]::Out.Write('null')
} else { throw 'Invalid operation' }
} catch { [Console]::Error.Write('Windows browser credential vault unavailable'); exit 1 }
`;

/** Exported for an isolated native smoke check; no renderer or agent read API. */
export function invokeWindowsBrowserVault(operation: 'read' | 'write' | 'delete-test', target: string, blob?: string): Promise<string | null> {
  if (process.platform !== 'win32' || !target.startsWith('Nimbalyst/Browser/') || target.length > 2048 || target.includes('\0')) {
    return Promise.reject(new Error('Unsupported browser credential target'));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(VAULT_SCRIPT, 'utf16le').toString('base64')],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    const fail = () => reject(new Error('Windows browser credential vault unavailable'));
    const timeout = setTimeout(() => { child.kill(); fail(); }, 15_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; if (output.length > 16_384) child.kill(); });
    // Never propagate child diagnostics or data into logs/exceptions.
    child.stderr.resume();
    child.on('error', () => { clearTimeout(timeout); fail(); });
    child.stdin.on('error', fail);
    child.on('close', code => {
      clearTimeout(timeout);
      if (code !== 0 || output.length > 16_384) { fail(); return; }
      try { resolve(JSON.parse(output)); } catch { fail(); }
      output = '';
    });
    child.stdin.end(Buffer.from(JSON.stringify({ operation, target, blob }), 'utf8').toString('base64'));
  });
}
