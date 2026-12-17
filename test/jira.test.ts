import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  extractKeys,
  linkedTicketsJql,
  missingKeysFromError,
  normalizeProjectStatuses,
  normalizeTicket,
  projectKey,
  type RawIssue,
  teamTicketsJql,
} from '../src/core/jira.ts';

const { issues } = JSON.parse(readFileSync(new URL('fixtures/jira-search.json', import.meta.url), 'utf8')) as { issues: RawIssue[] };

test('a ticket keeps its epic and links to the site', () => {
  const ticket = normalizeTicket('acme.atlassian.net', issues[0]!);
  assert.equal(ticket.url, 'https://acme.atlassian.net/browse/ABC-12');
  assert.deepEqual(ticket.epic, { key: 'ABC-1', summary: 'Widgets epic' });
  assert.equal(ticket.statusCategory, 'indeterminate');
  assert.equal(ticket.assigneeAvatar, 'https://avatars.example/me-48.png');
});

test('a ticket without parent or assignee normalizes to nulls', () => {
  const ticket = normalizeTicket('acme.atlassian.net', issues[1]!);
  assert.equal(ticket.epic, null);
  assert.equal(ticket.assignee, null);
});

test('keys come from titles and branch names, once each', () => {
  assert.deepEqual(extractKeys('[DNM] feat: ABC-12 add', 'ABC-12_add-widget', 'fix: XY2-3 and abc-4'), ['ABC-12', 'XY2-3']);
  assert.deepEqual(extractKeys('ABC-34_branch-name'), ['ABC-34']);
});

test('the linked query adds PR keys and extra JQL only when present', () => {
  assert.equal(linkedTicketsJql([], ''), null);
  assert.equal(linkedTicketsJql(['ABC-12'], 'labels = x'), 'key in ("ABC-12") OR (labels = x) ORDER BY updated DESC');
});

test('the team query excludes my own tickets', () => {
  assert.match(teamTicketsJql(['ABC-1']), /parent in \("ABC-1"\).*assignee != currentUser\(\) OR assignee IS EMPTY/);
});

test('missing keys are read from the Jira error text', () => {
  assert.deepEqual(missingKeysFromError(["An issue with key 'ABC-999' does not exist for field 'key'."]), ['ABC-999']);
});

test('workflow statuses are listed by issue type, and a project key comes from a ticket key', () => {
  const raw = [{ name: 'Story', statuses: [{ name: 'To Do' }, { name: 'Code Review' }, {}] }, { statuses: [{ name: 'Lost' }] }];
  assert.deepEqual(normalizeProjectStatuses(raw), { Story: ['To Do', 'Code Review'] });
  assert.equal(projectKey('PLAN2-2701'), 'PLAN2');
});
