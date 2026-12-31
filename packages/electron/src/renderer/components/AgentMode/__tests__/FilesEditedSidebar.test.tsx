// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { projectStateAtom } from '../../../store/atoms/projectState';
import { sessionFileEditsAtom, sessionGitStatusAtom } from '../../../store/atoms/sessionFiles';
import { FilesEditedSidebar } from '../FilesEditedSidebar';

vi.mock('../../../store/listeners/fileStateListeners', () => ({
  loadInitialSessionFileState: vi.fn(),
  registerSessionWorkspace: vi.fn(),
  registerWorktreePath: vi.fn(),
}));
vi.mock('../GitOperationsPanel', () => ({ GitOperationsPanel: () => null }));
vi.mock('../ShellTrackingNotice', () => ({ ShellTrackingNotice: () => null }));
vi.mock('../TrackerPanel', () => ({ TrackerPanel: () => null }));

afterEach(cleanup);

describe('FilesEditedSidebar', () => {
  it.each([
    ['workspace', 'C:\\repos\\app', 'C:\\repos\\app'],
    ['worktree', 'C:\\repos\\app_worktrees\\feature', 'C:/repos/app_worktrees/feature'],
  ])('matches uncommitted session edits to Git status in a Windows %s', (scope, root, storedRoot) => {
    const store = createStore();
    const sessionId = 'test-session';
    store.set(projectStateAtom, (state) => ({
      ...state,
      agentMode: { fileScopeMode: 'current-changes' },
      diffTree: { ...state.diffTree, groupByDirectory: false },
    }));
    store.set(sessionFileEditsAtom(sessionId), ['changed.ts', 'clean.ts'].map((name) => ({
      filePath: `${storedRoot}\\src\\${name}`,
      linkType: 'edited',
      sessionId,
      timestamp: '2026-12-31T12:00:00.000Z',
    })));
    store.set(sessionGitStatusAtom(sessionId), {
      'src/changed.ts': { status: 'modified' },
      'src/clean.ts': { status: 'unchanged' },
    });

    render(
      <Provider store={store}>
        <FilesEditedSidebar
          workstreamId={sessionId}
          activeSessionId={null}
          workspacePath="C:\repos\app"
          worktreeId={scope === 'worktree' ? 'worktree-id' : undefined}
          worktreePath={scope === 'worktree' ? root : undefined}
          onFileClick={vi.fn()}
          isGitRepo
        />
      </Provider>,
    );

    expect(screen.getByText('changed.ts')).toBeDefined();
    expect(screen.queryByText('clean.ts')).toBeNull();
  });
});
