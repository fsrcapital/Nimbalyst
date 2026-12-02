// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { driveStrandedQueuesOnBoot, RESTARTED_PROMPT_ERROR } from '../bootQueueRecovery';
import { QueueDriveService } from '../QueueDriveService';
import { runQueueDriveAttempt } from '../queueDriveAttempt';

type DepOverrides = Partial<Parameters<typeof driveStrandedQueuesOnBoot>[0]>;

function createDeps(overrides: DepOverrides = {}) {
  return {
    listSessionIdsWithPending: vi.fn(async () => [] as string[]),
    failPendingExceptAgentReports: vi.fn(async () => 1),
    hasPending: vi.fn(async () => false),
    getWorkspacePath: vi.fn(async () => '/workspace'),
    requestDrive: vi.fn<(id: string, workspacePath: string) => void>(),
    logWarn: vi.fn(),
    logInfo: vi.fn(),
    ...overrides,
  };
}

describe('driveStrandedQueuesOnBoot', () => {
  it('recovers held report/status rows after restart without a transcript or an in-memory timer', async () => {
    const pending = ['report', 'status'].map((messageKind) => ({
      id: messageKind,
      documentContext: { promptProvenance: { actor: 'agent', origin: 'session-orchestration', messageKind } },
    }));
    const dispatch = vi.fn(async () => { pending.splice(0); return true; });
    const driver = new QueueDriveService({
      attempt: (input) => runQueueDriveAttempt({
        listPendingIds: async () => pending.map((row) => row.id),
        isChainActive: () => false, isSessionBusy: () => false,
        resolveWindow: async () => ({ kind: 'window', window: {}, opened: false }),
        failAllPending: async () => 0, dispatch, logWarn: vi.fn(),
      }, input),
      onWindowAvailable: () => () => {}, onSessionIdle: () => () => {},
      logInfo: vi.fn(), logWarn: vi.fn(), logError: vi.fn(),
    });
    const attempts: Promise<unknown>[] = [];
    const deps = createDeps({
      listSessionIdsWithPending: vi.fn(async () => ['idle-recipient']),
      failPendingExceptAgentReports: vi.fn(async () => 0),
      hasPending: vi.fn(async () => pending.length > 0),
      requestDrive: (id, workspacePath) => { attempts.push(driver.drive(id, workspacePath, 'boot-recovery')); },
    });
    expect(await driveStrandedQueuesOnBoot(deps)).toBe(1);
    await Promise.all(attempts);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(pending).toEqual([]);
    driver.dispose();
  });
  it('quarantines each pre-restart queue instead of executing it', async () => {
    const deps = createDeps({
      listSessionIdsWithPending: vi.fn(async () => ['s1', 's2', 's3']),
    });

    const quarantined = await driveStrandedQueuesOnBoot(deps);

    expect(quarantined).toBe(0);
    expect(deps.requestDrive).not.toHaveBeenCalled();
    expect(deps.failPendingExceptAgentReports).toHaveBeenNthCalledWith(1, 's1', RESTARTED_PROMPT_ERROR);
    expect(deps.failPendingExceptAgentReports).toHaveBeenNthCalledWith(2, 's2', RESTARTED_PROMPT_ERROR);
    expect(deps.failPendingExceptAgentReports).toHaveBeenNthCalledWith(3, 's3', RESTARTED_PROMPT_ERROR);
  });

  it('drives nothing when the boot sweep left no pending rows', async () => {
    // Rows the sweep resolved (delivered-and-answered, or delivered-but-
    // unanswered) are no longer 'pending', so they must not be re-sent.
    // NIM-615 / #783.
    const deps = createDeps();

    expect(await driveStrandedQueuesOnBoot(deps)).toBe(0);
    expect(deps.failPendingExceptAgentReports).not.toHaveBeenCalled();
    expect(deps.logInfo).not.toHaveBeenCalled();
  });

  it('quarantines ordinary prompts before finding a workspace for retained reports', async () => {
    const order: string[] = [];
    const deps = createDeps({
      listSessionIdsWithPending: vi.fn(async () => ['mixed']),
      failPendingExceptAgentReports: vi.fn(async () => { order.push('quarantine'); return 1; }),
      hasPending: vi.fn(async () => true),
      getWorkspacePath: vi.fn(async () => { order.push('resolve'); return '/workspace'; }),
    });
    expect(await driveStrandedQueuesOnBoot(deps)).toBe(1);
    expect(order).toEqual(['quarantine', 'resolve']);
    expect(deps.requestDrive).toHaveBeenCalledExactlyOnceWith('mixed', '/workspace');
  });
});
