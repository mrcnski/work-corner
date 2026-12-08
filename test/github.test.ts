import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { normalizePullRequest, normalizeSize, parseOptionalChecks, type RawPullRequest, requiredChecksQuery } from '../src/core/github.ts';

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
