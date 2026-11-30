// @vitest-environment node

import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getWebAppAccessConfig: vi.fn(),
}));

vi.mock('../../utils/store', () => ({
  getWebAppAccessConfig: mocks.getWebAppAccessConfig,
}));

import { listRemoteGatewayWorkspaces } from '../remoteGatewayWorkspaceAccess';

describe('remote gateway workspace authorization', () => {
  beforeEach(() => {
    mocks.getWebAppAccessConfig.mockReset();
  });

  it('lists only independently authorized Web App projects', () => {
    const workspacePath = path.resolve('Code', 'Nimbalyst');
    mocks.getWebAppAccessConfig.mockReturnValue({
      enabledProjects: [workspacePath, workspacePath],
      preventSleepMode: 'off',
    });

    expect(listRemoteGatewayWorkspaces()).toEqual([
      { path: workspacePath, name: 'Nimbalyst' },
    ]);
    expect(mocks.getWebAppAccessConfig).toHaveBeenCalledOnce();
  });
});
