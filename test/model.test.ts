import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findSandboxUrl, linkWork, shortTitle, teamGroups, ticketStage } from '../src/core/model.ts';
import { makeConfig, makePr, makeSnapshot, makeTicket } from './helpers.ts';

const config = makeConfig();

test('PRs attach to the tickets their title or branch names', () => {
  const groups = linkWork(makeSnapshot({
    myTickets: [makeTicket({ key: 'ABC-1' }), makeTicket({ key: 'ABC-2' })],
    prs: [
      makePr({ number: 1, title: 'feat: ABC-1 one', headRefName: 'x' }),
      makePr({ number: 2, title: 'no key', headRefName: 'ABC-2_branch' }),
    ],
  }), config);
  const items = groups[0]!.items;
  assert.deepEqual(items.map((item) => [item.ticket?.key, item.prs.map((pr) => pr.number)]), [
    ['ABC-1', [1]],
    ['ABC-2', [2]],
  ]);
});

test('a merged PR joins its ticket, and one with no known ticket is left out', () => {
  const groups = linkWork(makeSnapshot({
    myTickets: [makeTicket({ key: 'ABC-1' })],
    mergedPrs: [
      { repo: 'acme/app', number: 5, title: 'fix: ABC-1 done', url: 'u5', headRefName: 'x', mergedAt: '2026-11-30T12:00:00Z' },
      { repo: 'acme/app', number: 6, title: 'chore: tidy', url: 'u6', headRefName: 'y', mergedAt: '2026-11-30T12:00:00Z' },
    ],
  }), config);
  const items = groups.flatMap((group) => group.items);
  assert.deepEqual(items.map((item) => [item.ticket?.key, item.merged.map((pr) => pr.number)]), [['ABC-1', [5]]]);
});

test('a PR naming no known ticket becomes its own item in the no-epic group, which sorts last', () => {
  const groups = linkWork(makeSnapshot({
    myTickets: [makeTicket()],
    prs: [makePr({ number: 7, title: 'chore: tidy', headRefName: 'tidy' })],
  }), config);
  assert.equal(groups.length, 2);
  assert.equal(groups[1]!.epic, null);
  assert.equal(groups[1]!.items[0]!.ticket, null);
  assert.equal(groups[1]!.items[0]!.prs[0]!.number, 7);
});

test('items sort by status stage: development, review, QA, then the rest', () => {
  const groups = linkWork(makeSnapshot({
    myTickets: [
      makeTicket({ key: 'ABC-1', status: 'QA' }),
      makeTicket({ key: 'ABC-2', status: 'Blocked' }),
      makeTicket({ key: 'ABC-3', status: 'Code Review' }),
      makeTicket({ key: 'ABC-4', status: 'In Progress' }),
    ],
  }), config);
  assert.deepEqual(groups[0]!.items.map((item) => item.ticket?.key), ['ABC-4', 'ABC-3', 'ABC-1', 'ABC-2']);
});

test('the newest sandbox link wins', () => {
  const pr = makePr({
    activity: [
      { author: 'bot', at: '1', kind: 'comment', body: '[Sandbox](https://old.example.com)' },
      { author: 'bot', at: '2', kind: 'comment', body: '- [Sandbox](https://new.example.com/discover)' },
    ],
  });
  assert.equal(findSandboxUrl(pr, 'Sandbox'), 'https://new.example.com/discover');
  assert.equal(findSandboxUrl(pr, 'Other'), null);
});

test('team tickets group by configured epic, in config order, skipping empty epics', () => {
  const cfg = makeConfig({ team: { epics: ['ABC-200', 'ABC-100', 'ABC-300'] } });
  const groups = teamGroups(makeSnapshot({
    teamTickets: [
      makeTicket({ key: 'ABC-5', assignee: null, status: 'In Progress' }),
      makeTicket({ key: 'ABC-6', assignee: 'Quinn', status: 'In Progress' }),
      makeTicket({ key: 'ABC-7', status: 'Code Review', epic: { key: 'ABC-200', summary: 'Other' } }),
    ],
  }), cfg);
  assert.deepEqual(groups.map((group) => [group.epic.key, group.tickets.map((ticket) => ticket.key)]), [
    ['ABC-200', ['ABC-7']],
    ['ABC-100', ['ABC-6', 'ABC-5']],
  ]);
});

test('short titles drop tags, commit type and ticket key, and keep tags as pills', () => {
  assert.deepEqual(shortTitle('[DNM] feat: ABC-12 add the widget'), { tags: ['DNM'], text: 'add the widget' });
  assert.deepEqual(shortTitle('fix(core)!: ABC-3: tidy up'), { tags: [], text: 'tidy up' });
  assert.deepEqual(shortTitle('[DNM] ABC-9 Sandbox for the widget'), { tags: ['DNM'], text: 'Sandbox for the widget' });
  assert.deepEqual(shortTitle('Update dependency axios'), { tags: [], text: 'Update dependency axios' });
});

test("a ticket's stage follows the configured statuses, then the Jira category", () => {
  const stage = (status: string, statusCategory: 'new' | 'indeterminate' | 'done' = 'indeterminate') =>
    ticketStage(makeTicket({ status, statusCategory }), config);
  assert.deepEqual(
    [stage('In Progress'), stage('Code Review'), stage('Testing'), stage('Ready for Merge'), stage('Closed', 'done')],
    [0, 1, 2, 3, 4],
  );
  assert.deepEqual([stage('Backlog', 'new'), stage('Blocked')], [0, 1]);
});
