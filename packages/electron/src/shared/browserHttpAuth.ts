/** Metadata only. Credentials never enter navigation state or agent tool results. */
export interface BrowserHttpAuthRequest {
  requestId: string;
  origin: string;
  realm: string;
  retry: boolean;
  kind?: 'http' | 'wordpress';
  canSave?: boolean;
  savedLogin?: boolean;
}

export interface BrowserLoginOptions { save?: boolean; useSaved?: boolean }

export interface BrowserHttpAuthCredentials {
  username: string;
  password: string;
}
