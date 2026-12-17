import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { parseLog, updateStatus } from '../src/core/update.ts';
import { applyUpdate, checkForUpdate } from '../src/sources/git-update.ts';

const facts = { behind: 2, ahead: 0, dirty: false, latest: 'abc', log: 'a1\tfeat: one\nb2\tfix: two\n' };

test('a checkout behind its upstream can update', () => {
  assert.deepEqual(updateStatus(facts), {
    state: 'available', behind: 2, latest: 'abc', commits: [{ sha: 'a1', subject: 'feat: one' }, { sha: 'b2', subject: 'fix: two' }],
  });
});

test('nothing to fetch is current, even with local commits or edits', () => {
  assert.deepEqual(updateStatus({ ...facts, behind: 0, ahead: 3, dirty: true }), { state: 'current' });
});

test('local commits or edits block the update', () => {
  assert.equal(updateStatus({ ...facts, ahead: 1 }).state, 'blocked');
  assert.equal(updateStatus({ ...facts, dirty: true }).state, 'blocked');
});

test('a subject may hold tabs', () => {
  assert.deepEqual(parseLog('a1\tone\ttwo'), [{ sha: 'a1', subject: 'one\ttwo' }]);
});

// Real git, against throwaway repos: an upstream, a clone that runs Work Corner, and a clone that
// publishes new commits.

const root = mkdtempSync(join(tmpdir(), 'wc-update-'));
after(() => rmSync(root, { recursive: true, force: true }));

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim();
}

function setup(name: string): { local: string; publish: (file: string) => void } {
  const upstream = join(root, `${name}.git`);
  const local = join(root, `${name}-local`);
  const other = join(root, `${name}-other`);
  execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', upstream]);
  execFileSync('git', ['clone', '--quiet', upstream, other], { stdio: 'ignore' });
  writeFileSync(join(other, 'README.md'), 'v1\n');
  git(other, 'add', 'README.md');
  git(other, 'commit', '--quiet', '-m', 'first');
  git(other, 'push', '--quiet', 'origin', 'HEAD:main');
  execFileSync('git', ['clone', '--quiet', upstream, local], { stdio: 'ignore' });
  return {
    local,
    publish: (file) => {
      writeFileSync(join(other, file), `${file}\n`);
      git(other, 'add', file);
      git(other, 'commit', '--quiet', '-m', `add ${file}`);
      git(other, 'push', '--quiet', 'origin', 'HEAD:main');
    },
  };
}

test('git: up to date, then behind, then updated by fast-forward', async () => {
  const { local, publish } = setup('plain');
  assert.equal((await checkForUpdate(local)).state, 'current');
  publish('a.txt');
  publish('b.txt');
  const status = await checkForUpdate(local);
  assert.equal(status.state, 'available');
  assert.deepEqual(status.state === 'available' && status.commits.map((commit) => commit.subject), ['add b.txt', 'add a.txt']);
  await applyUpdate(local);
  assert.equal(git(local, 'rev-parse', 'HEAD'), git(local, 'rev-parse', '@{u}'));
  assert.equal((await checkForUpdate(local)).state, 'current');
  await assert.rejects(applyUpdate(local), /Already up to date/);
});

test('git: local commits and uncommitted edits block, and nothing changes', async () => {
  const { local, publish } = setup('blocked');
  publish('a.txt');
  writeFileSync(join(local, 'README.md'), 'my edit\n');
  const before = git(local, 'rev-parse', 'HEAD');
  assert.match((await checkForUpdate(local)).state, /blocked/);
  await assert.rejects(applyUpdate(local), /uncommitted changes/);
  assert.equal(git(local, 'rev-parse', 'HEAD'), before);
  git(local, 'commit', '--quiet', '-am', 'mine');
  await assert.rejects(applyUpdate(local), /commits of its own/);
});

test('git: untracked files do not block', async () => {
  const { local, publish } = setup('untracked');
  publish('a.txt');
  writeFileSync(join(local, 'notes.html'), 'scratch\n');
  assert.equal((await checkForUpdate(local)).state, 'available');
});

test('git: no checkout, no upstream, or an unreachable remote', async () => {
  assert.equal((await checkForUpdate(root)).state, 'off');
  const { local } = setup('nobranch');
  git(local, 'checkout', '--quiet', '-b', 'loose');
  assert.equal((await checkForUpdate(local)).state, 'off');
  git(local, 'checkout', '--quiet', 'main');
  git(local, 'remote', 'set-url', 'origin', join(root, 'missing.git'));
  await assert.rejects(checkForUpdate(local));
});
