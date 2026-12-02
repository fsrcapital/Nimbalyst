export const RESTARTED_PROMPT_ERROR =
  'Not executed after Nimbalyst restarted. Send the prompt again to run it.';

export interface BootQueueRecoveryDeps {
  listSessionIdsWithPending(): Promise<string[]>;
  failPendingExceptAgentReports(sessionId: string, errorMessage: string): Promise<number>;
  hasPending(sessionId: string): Promise<boolean>;
  getWorkspacePath(sessionId: string): Promise<string | null | undefined>;
  requestDrive(sessionId: string, workspacePath: string): void;
  logInfo(message: string): void;
  logWarn(message: string): void;
}

/** Recover durable agent reports and statuses. Other prompts need an explicit retry after restart. */
export async function driveStrandedQueuesOnBoot(deps: BootQueueRecoveryDeps): Promise<number> {
  const sessionIds = await deps.listSessionIdsWithPending();
  let driven = 0;
  for (const sessionId of sessionIds) {
    const failed = await deps.failPendingExceptAgentReports(sessionId, RESTARTED_PROMPT_ERROR);
    if (failed > 0) {
      deps.logInfo(`[Main] Boot recovery: quarantined ${failed} pending prompt(s) for session ${sessionId}`);
    }
    if (!(await deps.hasPending(sessionId))) continue;
    const workspacePath = await deps.getWorkspacePath(sessionId);
    if (!workspacePath) {
      deps.logWarn(`[Main] Boot recovery: session ${sessionId} has no workspacePath; skipping`);
      continue;
    }
    deps.requestDrive(sessionId, workspacePath);
    driven += 1;
  }
  return driven;
}
