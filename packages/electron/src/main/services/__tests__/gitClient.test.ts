// @vitest-environment node

/**
 * simple-git 4 strips every inherited GIT_* variable (and EDITOR, PAGER, ...)
 * from git's environment and rejects any it is handed through `.env()`, unless
 * the instance allows it by name. git in Nimbalyst must see the same
 * environment it sees in the user's terminal (GIT_SSH_COMMAND, GIT_ASKPASS),
 * and our own GIT_OPTIONAL_LOCKS / GIT_INDEX_FILE must not throw.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGit } from '../gitClient';
import { assertGitSandbox, FIXTURE_AUTHOR, gitSandboxEnv } from '../testSupport/gitTestSandbox';

let repo: string;
const AMBIENT = { GIT_AUTHOR_NAME: FIXTURE_AUTHOR.name, GIT_AUTHOR_EMAIL: FIXTURE_AUTHOR.email };
const expectedAuthor = `${FIXTURE_AUTHOR.name} <${FIXTURE_AUTHOR.email}>`;

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'nim-git-client-')));
  const env = gitSandboxEnv();
  for (const key of new Set([...Object.keys(process.env), ...Object.keys(env)])) {
    if (env[key] !== process.env[key]) vi.stubEnv(key, env[key]);
  }
  execFileSync('git', ['init', '-q'], { cwd: repo, env });
  for (const [key, value] of [
    ['user.name', 'Config Author'],
    ['user.email', FIXTURE_AUTHOR.email],
    ['commit.gpgsign', 'false'],
  ]) {
    assertGitSandbox(repo);
    execFileSync('git', ['config', key, value], { cwd: repo, env });
  }
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repo, { recursive: true, force: true });
});

const author = () => execFileSync('git', ['log', '-1', '--format=%an <%ae>'], {
  cwd: repo, env: gitSandboxEnv(), encoding: 'utf8',
}).trim();

describe('createGit', () => {
  it('lets git see GIT_* variables inherited from the app environment', async () => {
    for (const [key, value] of Object.entries(AMBIENT)) vi.stubEnv(key, value);
    const git = createGit(repo);
    assertGitSandbox(repo);
    await git.add('a.txt');
    assertGitSandbox(repo);
    await git.commit('first');
    expect(author()).toBe(expectedAuthor);
  });

  it('passes an explicit environment, including our own GIT_OPTIONAL_LOCKS, without rejecting the task', async () => {
    const git = createGit(repo, {}, { ...process.env, ...AMBIENT, GIT_OPTIONAL_LOCKS: '0' });
    assertGitSandbox(repo);
    await git.add('a.txt');
    assertGitSandbox(repo);
    await git.commit('first');
    expect(author()).toBe(expectedAuthor);
    expect((await git.status()).isClean()).toBe(true);
  });

  it('accepts the user-owned variables the unsafe guard used to refuse', async () => {
    const git = createGit(repo, {}, { ...process.env, GIT_ASKPASS: '/usr/bin/true', GIT_EDITOR: 'true', GIT_PAGER: 'cat' });
    expect((await git.status()).files.map(f => f.path)).toEqual(['a.txt']);
  });
});
