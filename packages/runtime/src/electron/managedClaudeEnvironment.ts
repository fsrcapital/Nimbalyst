/** Only OS and networking settings for Claude processes running outside a project. */
export function claudePlatformEnvironment(): NodeJS.ProcessEnv {
  const platformKeys = new Set([
    'PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
    'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'USER', 'LOGNAME', 'SHELL',
    'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
    'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'GIT_SSL_CAINFO',
    'APPDATA', 'LOCALAPPDATA', 'SYSTEMDRIVE', 'HOMEDRIVE', 'HOMEPATH',
    'PROGRAMFILES', 'PROGRAMFILES(X86)', 'NUMBER_OF_PROCESSORS', 'OS',
  ]);
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => platformKeys.has(key.toUpperCase())));
}

/** #1476: app-managed Claude children must never update the pinned executable. */
export function managedClaudeEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, DISABLE_AUTOUPDATER: '1', DISABLE_UPDATES: '1' };
}
