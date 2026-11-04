// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fromId: vi.fn(),
  findWindow: vi.fn(),
  getByPath: vi.fn(),
}));
vi.mock('electron', () => ({ BrowserWindow: { fromId: mocks.fromId } }));
vi.mock('../../window/WindowManager', () => ({ findWindowByWorkspace: mocks.findWindow }));
vi.mock('../../database/initialize', () => ({ getDatabase: () => ({}) }));
vi.mock('../../services/WorktreeStore', () => ({
  createWorktreeStore: () => ({ getByPath: mocks.getByPath }),
}));

import { findWindowIdForWorkspacePath, registerWorkspaceWindow, unregisterWindow } from '../mcpWorkspaceResolver';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getByPath.mockResolvedValue({ projectPath: '/project' });
  mocks.findWindow.mockReturnValue(null);
});

it('routes a continuing worktree session to a recreated project window', async () => {
  const original = { id: 41, isDestroyed: () => false };
  const replacement = { id: 73, isDestroyed: () => false };
  mocks.fromId.mockImplementation((id: number) => id === 41 ? original : id === 73 ? replacement : null);
  mocks.findWindow.mockImplementation((path: string) => path === '/project' ? original : null);

  expect(await findWindowIdForWorkspacePath('/project_worktrees/matte-flint')).toBe(41);
  registerWorkspaceWindow('/project_worktrees/matte-flint', 41);

  // The original window closes without a final MCP unregister, then the project reopens.
  mocks.fromId.mockImplementation((id: number) => id === 73 ? replacement : null);
  mocks.findWindow.mockImplementation((path: string) => path === '/project' ? replacement : null);
  expect(await findWindowIdForWorkspacePath('/project_worktrees/matte-flint')).toBe(73);

  unregisterWindow(73);
  mocks.fromId.mockReturnValue(null);
  mocks.findWindow.mockReturnValue(null);
  expect(await findWindowIdForWorkspacePath('/project_worktrees/matte-flint')).toBeNull();
});
