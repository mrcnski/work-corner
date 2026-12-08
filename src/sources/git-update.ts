import { type UpdateStatus, updateStatus } from '../core/update.ts';
import { run } from './run.ts';

// Git never prompts here, so a remote that wants credentials fails instead of hanging.

const GIT_ENV = { GIT_TERMINAL_PROMPT: '0' };

async function git(dir: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return (await run('git', ['-C', dir, ...args], { timeoutMs, env: GIT_ENV })).trim();
}

export async function currentVersion(dir: string): Promise<string | null> {
  try {
    return await git(dir, ['rev-parse', 'HEAD']);
  } catch {
    return null;
  }
}

// Fetches the upstream branch, then compares. A copy that isn't a git checkout, or a branch with
// no upstream, can't update itself.

export async function checkForUpdate(dir: string): Promise<UpdateStatus> {
  try {
    await git(dir, ['rev-parse', '--is-inside-work-tree']);
  } catch {
    return { state: 'off', reason: 'This copy of Work Corner is not a git checkout.' };
  }
  try {
    await git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  } catch {
    return { state: 'off', reason: 'The current branch has no upstream to update from.' };
  }
  await git(dir, ['fetch', '--quiet']);
  const [behind, ahead, dirty, latest, log] = await Promise.all([
    git(dir, ['rev-list', '--count', 'HEAD..@{u}']),
    git(dir, ['rev-list', '--count', '@{u}..HEAD']),
    git(dir, ['status', '--porcelain', '--untracked-files=no']),
    git(dir, ['rev-parse', '@{u}']),
    git(dir, ['log', '--format=%h%x09%s', '-n', '30', 'HEAD..@{u}']),
  ]);
  return updateStatus({ behind: Number(behind), ahead: Number(ahead), dirty: dirty !== '', latest, log });
}

// Checks again first, so the update applies only what was just fetched and only as a fast-forward.

export async function applyUpdate(dir: string): Promise<UpdateStatus> {
  const status = await checkForUpdate(dir);
  if (status.state !== 'available') {
    throw new Error(status.state === 'current' ? 'Already up to date.' : status.reason);
  }
  await git(dir, ['merge', '--ff-only', '--quiet', '@{u}']);
  return status;
}
