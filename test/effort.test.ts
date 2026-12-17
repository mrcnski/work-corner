import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildBoard } from '../src/core/board.ts';
import { type Config, DEFAULT_CONFIG } from '../src/core/config.ts';
import { estimateEffort, isIgnoredPath, type PrSize } from '../src/core/effort.ts';
import { makeConfig, makePr, makeSnapshot, makeTicket } from './helpers.ts';

function size(files: [string, number, number][], extra = { additions: 0, deletions: 0 }): PrSize {
  const listed = files.map(([path, additions, deletions]) => ({ path, additions, deletions }));
  return {
    additions: listed.reduce((sum, file) => sum + file.additions, 0) + extra.additions,
    deletions: listed.reduce((sum, file) => sum + file.deletions, 0) + extra.deletions,
    files: listed,
  };
}

test('a one-line change is the smallest bucket', () => {
  const effort = estimateEffort(size([['src/a.ts', 1, 0]]), DEFAULT_CONFIG);
  assert.deepEqual([effort.bucket, effort.minutes], ['XS', 5]);
});

test('each section can turn the estimate off', () => {
  const size = { additions: 70, deletions: 10, files: [{ path: 'a.ts', additions: 70, deletions: 10 }] };
  const request = { repo: 'acme/app', number: 9, title: 'Fix it', url: 'https://example.com/9', author: 'sam', isDraft: false, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', size };
  const build = (effort: Partial<Config['effort']>) => {
    const config = makeConfig({ effort: { ...DEFAULT_CONFIG.effort, ...effort } });
    const board = buildBoard(makeSnapshot({ myTickets: [makeTicket()], prs: [makePr({ size })], reviewRequests: [request] }), config, [], new Date('2026-12-02T12:00:00Z'));
    return [board.flags.find((flag) => flag.rule === 'review-request')?.effort, board.groups[0]?.items[0]?.prs[0]?.effort];
  };
  assert.deepEqual(build({}).map(Boolean), [true, true]);
  assert.deepEqual(build({ showInNeedsYou: false }).map(Boolean), [false, true]);
  assert.deepEqual(build({ showInYourWork: false }).map(Boolean), [true, false]);
});

test('lockfiles and snapshots do not count toward effort', () => {
  const plain = estimateEffort(size([['src/a.ts', 20, 5]]), DEFAULT_CONFIG);
  const noisy = estimateEffort(size([['src/a.ts', 20, 5], ['yarn.lock', 4000, 3000], ['test/__snapshots__/a.snap', 300, 0]]), DEFAULT_CONFIG);
  assert.deepEqual(noisy, plain);
});

test('lines beyond the capped file list still count', () => {
  const capped = estimateEffort(size([['src/a.ts', 10, 0]], { additions: 500, deletions: 0 }), DEFAULT_CONFIG);
  assert.equal(capped.lines, 510);
  assert.equal(capped.bucket, 'L');
});

test('buckets grow with size', () => {
  const buckets = [10, 100, 300, 700, 2000].map((lines) => estimateEffort(size([['src/a.ts', lines, 0]]), DEFAULT_CONFIG).bucket);
  assert.deepEqual(buckets, ['XS', 'S', 'M', 'L', 'XL']);
});

test('the rate setting scales the estimate', () => {
  const slow = { ...DEFAULT_CONFIG, effort: { ...DEFAULT_CONFIG.effort, minutesPer100Lines: 30 } };
  const pr = size([['src/a.ts', 200, 0]]);
  assert.ok(estimateEffort(pr, slow).minutes > estimateEffort(pr, DEFAULT_CONFIG).minutes);
});

test('globs: a bare name matches anywhere, ** crosses folders, * stays in one', () => {
  assert.ok(isIgnoredPath('web/yarn.lock', ['yarn.lock']));
  assert.ok(isIgnoredPath('a/b/generated/c.ts', ['**/generated/**']));
  assert.ok(isIgnoredPath('src/a.min.js', ['*.min.js']));
  assert.ok(!isIgnoredPath('src/yarn.lock.ts', ['yarn.lock']));
  assert.ok(!isIgnoredPath('a/b/c.ts', ['a/*.ts']));
});
