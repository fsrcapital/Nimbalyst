// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  target: vi.fn(),
  commit: vi.fn(async () => ({ success: false, error: 'test stopped at Git boundary' })),
  create: vi.fn(async (_row: any) => {}),
  send: vi.fn(),
  autoCommitEnabled: true,
  editedFiles: vi.fn(async () => [{ filePath: '/worktree/shared.txt' }]),
  windowId: vi.fn(async () => 1 as number | null),
  fromId: vi.fn(() => ({ isDestroyed: () => false, webContents: { send: vi.fn() } }) as any),
}));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return { BrowserWindow: { fromId: mocks.fromId }, ipcMain: new EventEmitter() };
});
vi.mock('../../utils/privateSettingsStore', () => ({ default: class { get() { return mocks.autoCommitEnabled; } } }));
vi.mock('../../services/gitCommitProposalTarget', () => ({ resolveGitCommitProposalTarget: mocks.target }));
vi.mock('../../services/GitCommitService', () => ({ executeGitCommitAcrossRepos: mocks.commit, createGitCommitProposalResponse: (r: any) => ({ action: 'error', error: r.error }) }));
vi.mock('@nimbalyst/runtime/storage/repositories/AgentMessagesRepository', () => ({ AgentMessagesRepository: { create: mocks.create } }));
vi.mock('@nimbalyst/runtime/storage/repositories/AISessionsRepository', () => ({ AISessionsRepository: { get: async () => ({ title: 'Test' }) } }));
vi.mock('@nimbalyst/runtime/storage/repositories/SessionFilesRepository', () => ({ SessionFilesRepository: { getFilesBySession: mocks.editedFiles } }));
vi.mock('../../database/PGLiteDatabaseWorker', () => ({ database: { query: async () => ({ rows: [] }) } }));
vi.mock('../mcpWorkspaceResolver', () => ({ findWindowIdForWorkspacePath: mocks.windowId }));
vi.mock('../tools/codexToolCallResolver', () => ({ resolveToolUseIdFromMcpRequest: async () => 'tool-1' }));
vi.mock('../../services/gitEnv', () => ({ getGitSubprocessEnv: () => ({}) }));
vi.mock('../../services/ai/pendingPromptPersistence', () => ({ setSessionPendingPrompt: async () => {} }));
vi.mock('../tools/askUserQuestionHandler', () => ({}));
vi.mock('@nimbalyst/runtime/ai/server/SessionStateManager', () => ({}));
vi.mock('../../services/NotificationService', () => ({ notificationService: { showBlockedNotification: vi.fn() } }));
vi.mock('../tools/interactivePromptTranscript', () => ({}));
vi.mock('../tools/interactivePromptSettleState', () => ({}));
vi.mock('../../services/ai/claudeCliToolResultSeen', () => ({}));
vi.mock('../../services/ai/claudeCliToolPermission', () => ({}));
vi.mock('../../services/ai/claudeCliPermissionCache', () => ({}));
vi.mock('../../services/ai/claudeCliUserPromptLog', () => ({}));
vi.mock('../../services/ClaudeSettingsManager', () => ({}));
vi.mock('../../services/PermissionService', () => ({}));
vi.mock('../../services/SessionCommitService', () => ({}));

import { handleGitCommitProposal } from '../tools/interactiveToolHandlers';
import { ipcMain } from 'electron';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.autoCommitEnabled = true;
  mocks.editedFiles.mockResolvedValue([{ filePath: '/worktree/shared.txt' }]);
  mocks.create.mockResolvedValue(undefined);
  mocks.windowId.mockResolvedValue(1);
  mocks.fromId.mockImplementation(() => ({ isDestroyed: () => false, webContents: { send: mocks.send } }));
  mocks.target.mockResolvedValue({ workspacePath: '/worktree', repoPath: '/worktree', files: ['/worktree/shared.txt'] });
});

it('uses the resolved checkout for auto-commit, durable proposals, and voice events', async () => {
  await handleGitCommitProposal({ filesToStage: ['shared.txt'], commitMessage: 'test', reasoning: 'test', commitMode: 'unattended', authorization: 'User requested a commit' }, 'session', '/parent', {});
  expect(mocks.target).toHaveBeenCalledWith('session', '/parent', ['shared.txt'], undefined);
  expect(mocks.windowId).toHaveBeenCalledWith('/worktree');
  expect(mocks.commit).toHaveBeenCalledWith('/worktree', 'test', ['/worktree/shared.txt'], expect.objectContaining({ repoPath: '/worktree' }));
  const proposals = mocks.create.mock.calls.map(([row]) => JSON.parse(row.content));
  expect(proposals.find(row => row.type === 'git_commit_proposal')).toMatchObject({ workspacePath: '/worktree', repoPath: '/worktree', filesToStage: ['/worktree/shared.txt'] });
  expect(proposals.find(row => row.type === 'nimbalyst_tool_use').input).toMatchObject({ repoPath: '/worktree', filesToStage: ['/worktree/shared.txt'] });
  expect(mocks.send).toHaveBeenCalledWith('ai:gitCommitProposal', expect.objectContaining({ workspacePath: '/worktree', filesToStage: ['/worktree/shared.txt'] }));
  expect(proposals.find(row => row.type === 'git_commit_proposal')).toMatchObject({ commitMode: 'unattended', authorization: 'User requested a commit' });
});

it('returns a useful error without publishing when the session has no live window', async () => {
  mocks.windowId.mockResolvedValue(null);
  const result = await handleGitCommitProposal({ filesToStage: ['shared.txt'], commitMessage: 'test', reasoning: 'test' }, 'session', '/parent', {});
  expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/Reopen the project window/) }] });
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.commit).not.toHaveBeenCalled();
});

it('keeps interactive review as the default even when Auto-Commit is enabled', async () => {
  const pending = handleGitCommitProposal({ filesToStage: ['shared.txt'], commitMessage: 'test', reasoning: 'test' }, 'session', '/parent', {});
  await vi.waitFor(() => expect(ipcMain.listenerCount('git-commit-proposal-response:session:tool-1')).toBe(1));
  expect(mocks.commit).not.toHaveBeenCalled();
  const proposal = mocks.create.mock.calls.map(([row]) => JSON.parse(row.content)).find(row => row.type === 'git_commit_proposal');
  expect(proposal).toMatchObject({ autoApproved: false, commitMode: 'interactive' });
  ipcMain.emit('git-commit-proposal-response:session:tool-1', {}, { action: 'cancelled' });
  expect((await pending).content[0].text).toMatch(/cancelled/);
});

it('rejects unattended commits unless enabled and limited to session-edited files', async () => {
  const args = { filesToStage: ['shared.txt'], commitMessage: 'test', reasoning: 'test', commitMode: 'unattended', authorization: 'User requested a commit' };
  mocks.autoCommitEnabled = false;
  const disabled = await handleGitCommitProposal(args, 'session', '/parent', {});
  expect(disabled.isError).toBe(true);
  expect(disabled.content[0].text).toMatch(/Auto-Commit setting/);

  mocks.autoCommitEnabled = true;
  mocks.editedFiles.mockResolvedValue([{ filePath: '/worktree/other.txt' }]);
  const unverified = await handleGitCommitProposal(args, 'session', '/parent', {});
  expect(unverified.isError).toBe(true);
  expect(unverified.content[0].text).toMatch(/session-edited/);
  expect(mocks.commit).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});

it('does not start an unattended commit when its audit proposal cannot be saved', async () => {
  mocks.create.mockRejectedValue(new Error('database unavailable'));
  const result = await handleGitCommitProposal({ filesToStage: ['shared.txt'], commitMessage: 'test', reasoning: 'test', commitMode: 'unattended', authorization: 'User requested a commit' }, 'session', '/parent', {});
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toMatch(/audit record could not be saved/);
  expect(mocks.commit).not.toHaveBeenCalled();
});

it('does not publish or execute a proposal when target validation fails', async () => {
  mocks.target.mockRejectedValue(new Error('workingDirectory is unsupported'));
  const result = await handleGitCommitProposal({ workingDirectory: '/other', filesToStage: ['shared.txt'], commitMessage: 'test' }, 'session', '/parent', {});
  expect(result.isError).toBe(true);
  expect(mocks.target).toHaveBeenCalledWith('session', '/parent', ['shared.txt'], '/other');
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.commit).not.toHaveBeenCalled();
});
