import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  mergeQueueQuery,
  normalizePullRequest,
  normalizeSize,
  parseMergeQueue,
  parseOptionalChecks,
  parseRequestTimes,
  type RawPullRequest,
  requestTimesQuery,
  requiredChecksQuery,
} from '../src/core/github.ts';

const raw = JSON.parse(readFileSync(new URL('fixtures/gh-pr.json', import.meta.url), 'utf8')) as RawPullRequest;

test('check runs and status contexts map to one state each', () => {
  const pr = normalizePullRequest('acme/app', raw);
  assert.deepEqual(pr.checks.map((check) => [check.name, check.state]), [
    ['Test', 'failure'],
    ['Lint', 'pending'],
    ['E2E', 'skipped'],
    ['sandbox_create', 'success'],
  ]);
});

test('reviews and comments merge into one timeline, oldest first', () => {
  const pr = normalizePullRequest('acme/app', raw);
  assert.deepEqual(pr.activity.map((item) => [item.author, item.kind]), [
    ['bot', 'comment'],
    ['rev', 'review'],
  ]);
});

test('team review requests keep their slug', () => {
  assert.deepEqual(normalizePullRequest('acme/app', raw).reviewRequests, ['rev', 'team-a']);
});

test('an empty review decision stays empty', () => {
  assert.equal(normalizePullRequest('acme/app', { ...raw, reviewDecision: '' }).reviewDecision, '');
});

test('checks that do not block merging are marked optional', () => {
  assert.match(requiredChecksQuery('org/app', [7]), /pr7: pullRequest\(number: 7\).*isRequired\(pullRequestNumber: 7\)/s);
  const optional = parseOptionalChecks({ data: { repository: { pr7: { commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [
    { name: 'WDIO', isRequired: false },
    { name: 'Test', isRequired: true },
    { context: 'ci/legacy', isRequired: false },
  ] } } } }] } } } } });
  assert.deepEqual([...optional.get(7)!], ['WDIO', 'ci/legacy']);
  const pr = normalizePullRequest('org/app', {
    number: 7, title: 't', url: 'u', isDraft: false, createdAt: '', updatedAt: '', headRefName: 'b',
    statusCheckRollup: [{ name: 'WDIO', status: 'COMPLETED', conclusion: 'FAILURE' }, { name: 'Test', status: 'COMPLETED', conclusion: 'FAILURE' }],
  }, optional.get(7));
  assert.deepEqual(pr.checks.map((check) => [check.name, check.required]), [['WDIO', false], ['Test', true]]);
});

test('size comes from the additions, deletions and file list', () => {
  const size = normalizeSize({ additions: 12, deletions: 3, files: [{ path: 'a.ts', additions: 12, deletions: 3 }] });
  assert.deepEqual(size, { additions: 12, deletions: 3, files: [{ path: 'a.ts', additions: 12, deletions: 3 }] });
  assert.equal(normalizeSize({}), undefined);
});

test('a merge queue entry wins over auto-merge, and a PR with neither is not queued', () => {
  assert.match(mergeQueueQuery('org/app', [7]), /pr7: pullRequest\(number: 7\) \{ mergeQueueEntry/);
  const queued = parseMergeQueue({ data: { repository: {
    pr7: { mergeQueueEntry: { enqueuedAt: '2026-12-16T16:35:17Z' }, autoMergeRequest: { enabledAt: '2026-12-16T16:00:00Z' } },
    pr8: { mergeQueueEntry: null, autoMergeRequest: { enabledAt: '2026-12-16T16:00:00Z' } },
    pr9: { mergeQueueEntry: null, autoMergeRequest: null },
  } } });
  assert.deepEqual([...queued], [
    [7, { via: 'merge-queue', at: '2026-12-16T16:35:17Z' }],
    [8, { via: 'auto-merge', at: '2026-12-16T16:00:00Z' }],
  ]);
});

test('the latest request for you wins, and a team request counts when none names you', () => {
  const event = (createdAt: string, actor: string, reviewer: { login?: string; slug?: string }) => ({ createdAt, actor: { login: actor }, requestedReviewer: reviewer });
  const times = parseRequestTimes({ data: { repository: {
    pr5: { timelineItems: { nodes: [event('2026-12-01T00:00:00Z', 'pat', { login: 'me' }), event('2026-12-02T00:00:00Z', 'pat', { login: 'other' }), event('2026-12-03T00:00:00Z', 'sam', { login: 'me' })] } },
    pr6: { timelineItems: { nodes: [event('2026-12-04T00:00:00Z', 'pat', { slug: 'web' })] } },
    pr7: { timelineItems: { nodes: [] } },
    pr8: {
      timelineItems: { nodes: [event('2026-12-05T00:00:00Z', 'pat', { login: 'me' })] },
      comments: { nodes: [{ createdAt: '2026-12-04T00:00:00Z', author: { login: 'me' } }, { createdAt: '2026-12-06T00:00:00Z', author: { login: 'me' } }, { createdAt: '2026-12-07T00:00:00Z', author: { login: 'pat' } }] },
    },
    pr9: {
      timelineItems: { nodes: [event('2026-12-05T00:00:00Z', 'pat', { login: 'me' })] },
      comments: { nodes: [{ createdAt: '2026-12-04T00:00:00Z', author: { login: 'me' } }] },
    },
  } } }, 'me');
  assert.deepEqual(times.get(5), { at: '2026-12-03T00:00:00Z', by: 'sam' });
  assert.deepEqual(times.get(6), { at: '2026-12-04T00:00:00Z', by: 'pat' });
  assert.equal(times.has(7), false);
  assert.equal(times.get(8)?.answeredAt, '2026-12-06T00:00:00Z');
  assert.equal(times.get(9)?.answeredAt, undefined);
  assert.match(requestTimesQuery('acme/app', [5, 6]), /pr5: pullRequest\(number: 5\)[\s\S]*pr6: pullRequest\(number: 6\)/);
});
