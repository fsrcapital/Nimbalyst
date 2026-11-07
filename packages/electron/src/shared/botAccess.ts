/** Public metadata only; bearer tokens are shown once at creation. */
export interface BotConnection {
  id: string;
  name: string;
  workspacePaths: string[];
  createdAt: number;
}

export interface CreatedBotConnection extends BotConnection {
  token: string;
}

export interface BotWebhookSummary {
  sessionId: string;
  workspacePath: string;
  resultRevision: number;
  capturePending: boolean;
  status: string;
  attempts: number;
  pendingDeliveries: number;
  error: string | null;
}
