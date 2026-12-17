import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Ticket } from '../src/core/jira.ts';
import { evaluate, lastUnansweredFeedback, staleHeat, testingSection } from '../src/core/rules.ts';
import { workdaysBetween } from '../src/core/time.ts';
import { makeConfig, makePr, makeSnapshot, makeTicket } from './helpers.ts';

const now = new Date('2026-12-02T12:00:00Z');
const config = makeConfig();
const goodBody = '## Testing\n\n1. Open the sandbox.';

function rules(snapshot: Parameters<typeof evaluate>[0], cfg = config): string[] {
  return evaluate(snapshot, cfg, now).map((flag) => `${flag.label} ${flag.rule}`);
}

test('Friday to Monday is one working day', () => {
  assert.equal(workdaysBetween(new Date(2026, 10, 27), new Date(2026, 10, 30)), 1);
  assert.equal(workdaysBetween(new Date(2026, 10, 30), new Date(2026, 10, 30)), 0);
});

test('a reply from me answers earlier feedback, and approvals and bots never count', () => {
  const pr = makePr({
    activity: [
      { author: 'rev', at: '2026-12-01T01:00:00Z', kind: 'review', state: 'COMMENTED', body: '' },
      { author: 'me', at: '2026-12-01T02:00:00Z', kind: 'comment', body: 'fixed' },
      { author: 'rev', at: '2026-12-01T03:00:00Z', kind: 'review', state: 'APPROVED', body: '' },
      { author: 'deploy-bot', at: '2026-12-01T04:00:00Z', kind: 'comment', body: 'deployed' },
      { author: 'ci[bot]', at: '2026-12-01T05:00:00Z', kind: 'comment', body: 'ok' },
    ],
  });
  assert.equal(lastUnansweredFeedback(pr, 'me', makeConfig({ github: { repos: [], ignoreAuthors: ['deploy-bot'] } })), null);
  assert.equal(lastUnansweredFeedback(pr, 'me', config)?.author, 'deploy-bot');
});

test('a dismissed review is not feedback', () => {
  const pr = makePr({ activity: [{ author: 'rev', at: '2026-12-01T01:00:00Z', kind: 'review', state: 'DISMISSED', body: '' }] });
  assert.equal(lastUnansweredFeedback(pr, 'me', config), null);
});

test('the testing section ends at the next heading of the same level', () => {
  const body = '## Testing\n\nstep\n### Detail\nmore\n## Other\nlocalhost';
  assert.equal(testingSection(body, 'Testing'), '\nstep\n### Detail\nmore');
  assert.equal(testingSection('no headings', 'Instructions'), null);
});

test('HTML headings from PR templates count, with Windows line endings', () => {
  const body = '<h2>Testing</h2>\r\nstep\r\n<h2>Other</h2>\r\nlocalhost';
  assert.equal(testingSection(body, 'Testing'), 'step');
});

test('a clean PR in review only waits', () => {
  assert.deepEqual(rules(makeSnapshot({ prs: [makePr({ body: goodBody, reviewRequests: ['rev'] })] })), ['#1 in-review']);
});

test('a PR with no review decision, as when stacked on another PR, waits while a review is requested', () => {
  const pr = (reviewRequests: string[]) => makePr({ body: goodBody, reviewDecision: '', reviewRequests });
  assert.deepEqual(rules(makeSnapshot({ prs: [pr(['rev'])] })), ['#1 in-review']);
  assert.deepEqual(rules(makeSnapshot({ prs: [pr([])] })), []);
});

test('a PR with requested changes waits once all its reviewers are asked again', () => {
  const review = (author: string, state: string) => ({ author, at: '2026-12-01T10:00:00Z', kind: 'review' as const, state, body: 'fix this' });
  const pr = (reviewRequests: string[]) => makePr({
    body: goodBody,
    reviewDecision: 'CHANGES_REQUESTED',
    activity: [review('a', 'CHANGES_REQUESTED'), review('b', 'COMMENTED'), review('bot[bot]', 'COMMENTED')],
    reviewRequests,
  });
  assert.deepEqual(rules(makeSnapshot({ prs: [pr([])] })), ['#1 changes-requested']);
  assert.deepEqual(rules(makeSnapshot({ prs: [pr(['a'])] })), ['#1 changes-requested']);
  assert.deepEqual(rules(makeSnapshot({ prs: [pr(['a', 'b'])] })), ['#1 in-review']);
});

test('a review from someone asked again is not unanswered feedback', () => {
  const activity = [{ author: 'a', at: '2026-12-01T10:00:00Z', kind: 'review' as const, state: 'COMMENTED', body: 'nit' }];
  const pr = (reviewRequests: string[]) => makePr({ body: goodBody, activity, reviewRequests });
  assert.deepEqual(rules(makeSnapshot({ prs: [pr([])] })), ['#1 new-feedback', '#1 in-review']);
  assert.deepEqual(rules(makeSnapshot({ prs: [pr(['a'])] })), ['#1 in-review']);
});

test('a comment-only review I answered waits on that reviewer, with or without a new request', () => {
  const activity = [
    { author: 'a', at: '2026-12-01T10:00:00Z', kind: 'review' as const, state: 'COMMENTED', body: 'nit' },
    { author: 'me', at: '2026-12-01T11:00:00Z', kind: 'comment' as const, body: 'fixed' },
  ];
  const pr = (reviewRequests: string[]) => makePr({ body: goodBody, activity, reviewRequests });
  assert.deepEqual(rules(makeSnapshot({ prs: [pr([])] })), ['#1 in-review']);
  assert.deepEqual(rules(makeSnapshot({ prs: [pr(['a'])] })), ['#1 in-review']);
});

test('a new comment after my answer needs me again, even when the reviewer is asked again', () => {
  const activity = [
    { author: 'a', at: '2026-12-01T10:00:00Z', kind: 'review' as const, state: 'COMMENTED', body: 'nit' },
    { author: 'me', at: '2026-12-01T11:00:00Z', kind: 'comment' as const, body: 'fixed' },
    { author: 'a', at: '2026-12-01T12:00:00Z', kind: 'comment' as const, body: 'one more thing' },
  ];
  const flags = rules(makeSnapshot({ prs: [makePr({ body: goodBody, activity, reviewRequests: ['a'] })] }));
  assert.deepEqual(flags, ['#1 new-feedback', '#1 in-review']);
});

test('an approved PR is with me even while other reviews are requested', () => {
  const pr = makePr({ body: goodBody, reviewDecision: 'APPROVED', reviewRequests: ['rev'] });
  assert.deepEqual(rules(makeSnapshot({ prs: [pr] })), ['#1 approved']);
});

test('failing checks and requested changes need me, and the PR is not listed as waiting', () => {
  const pr = makePr({
    body: goodBody,
    reviewDecision: 'CHANGES_REQUESTED',
    checks: [
      { name: 'Test', state: 'failure', url: '' },
      { name: 'Test', state: 'failure', url: '' },
    ],
  });
  const flags = evaluate(makeSnapshot({ prs: [pr] }), config, now);
  assert.deepEqual(flags.map((flag) => flag.rule), ['changes-requested', 'ci-failing']);
  assert.equal(flags[1]!.text, 'Failing: Test');
});

test('a failing PR in review also gets its waiting row', () => {
  const pr = makePr({ body: goodBody, reviewRequests: ['rev'], checks: [{ name: 'Test', state: 'failure', url: '' }] });
  assert.deepEqual(rules(makeSnapshot({ prs: [pr] })), ['#1 ci-failing', '#1 in-review']);
});

test('an approved PR on a ticket still in development is a mismatch', () => {
  const snapshot = makeSnapshot({
    myTickets: [makeTicket({ status: 'In Progress' })],
    prs: [makePr({ body: goodBody, reviewDecision: 'APPROVED' })],
  });
  assert.deepEqual(rules(snapshot), ['#1 ticket-pr-mismatch']);
});

test('an approved PR comes back to me, naming who approved and a ticket still in review', () => {
  const approval = { kind: 'review' as const, author: 'rev', state: 'APPROVED', at: '2026-12-01T12:00:00Z', body: '' };
  const pr = makePr({ body: goodBody, reviewDecision: 'APPROVED', activity: [approval] });
  const flags = evaluate(makeSnapshot({ myTickets: [makeTicket({ status: 'Code Review' })], prs: [pr] }), config, now);
  assert.deepEqual(flags.map((flag) => [flag.rule, flag.tier, flag.text]), [['approved', 'needs-you', 'Approved by rev, and ABC-1 is still Code Review']]);
  assert.deepEqual(rules(makeSnapshot({ myTickets: [makeTicket({ status: 'QA' })], prs: [pr] })), ['ABC-1 in-qa']);
});

test('a ticket unassigned or still To Do while its PR is open is behind its PR', () => {
  const ticket = (overrides: Partial<Ticket>) => makeSnapshot({ myTickets: [makeTicket(overrides)], prs: [makePr({ body: goodBody, reviewDecision: '' })] });
  const flags = evaluate(ticket({ status: 'To Do', statusCategory: 'new', assignee: null }), config, now);
  assert.deepEqual(flags.map((flag) => [flag.rule, flag.tier, flag.text]), [['ticket-behind', 'hygiene', '#1 is open, but ABC-1 is still To Do and unassigned']]);
  assert.deepEqual(rules(ticket({ assignee: 'QA Person' })), []);
  assert.deepEqual(rules(ticket({ assignee: null }), makeConfig({ checks: { ...config.checks, ticketBehind: false } })), []);
});

test('a ticket still in development while its PR is in review is behind, when its workflow has a review status', () => {
  const snapshot = (statuses: string[]) => makeSnapshot({
    myTickets: [makeTicket({ status: 'In Progress', issueType: 'Story' })],
    prs: [makePr({ body: goodBody, reviewRequests: ['rev'] })],
    workflowStatuses: { ABC: { Story: statuses } },
  });
  const flags = evaluate(snapshot(['To Do', 'In Progress', 'In Review', 'Done']), config, now).filter((flag) => flag.rule === 'ticket-behind');
  assert.deepEqual(flags.map((flag) => flag.text), ['#1 is in review, but ABC-1 is still In Progress']);
  assert.deepEqual(rules(snapshot(['To Do', 'In Progress', 'Done'])), ['#1 in-review']);
});

test('a queued merge moves an approved PR to waiting', () => {
  const pr = (via: 'merge-queue' | 'auto-merge') => makePr({ body: goodBody, reviewDecision: 'APPROVED', queued: { via, at: '2026-12-01T11:00:00Z' } });
  const flags = evaluate(makeSnapshot({ prs: [pr('merge-queue')] }), config, now);
  assert.deepEqual(flags.map((flag) => [flag.rule, flag.tier]), [['merge-queued', 'waiting']]);
  assert.match(flags[0]!.text, /^In the merge queue, queued .+ ago$/);
  assert.match(evaluate(makeSnapshot({ prs: [pr('auto-merge')] }), config, now)[0]!.text, /^Auto-merge on/);
});

test('stale PRs and stale PR-less tickets need me, but tickets with PRs are judged by the PR', () => {
  const old = '2026-11-20T12:00:00Z';
  const snapshot = makeSnapshot({
    myTickets: [makeTicket({ key: 'ABC-1', updatedAt: old }), makeTicket({ key: 'ABC-2', updatedAt: old })],
    prs: [makePr({ body: goodBody, updatedAt: old, reviewDecision: '' })],
  });
  assert.deepEqual(rules(snapshot), ['#1 stale', 'ABC-2 stale']);
  assert.deepEqual(rules(snapshot, makeConfig({ checks: { ...config.checks, stale: false } })), []);
});

test('a ticket in QA waits on its assignee', () => {
  const flags = evaluate(makeSnapshot({
    myTickets: [makeTicket({ status: 'QA', assignee: 'Quinn', assignedToMe: false })],
  }), config, now);
  assert.equal(flags[0]!.rule, 'in-qa');
  assert.match(flags[0]!.text, /^QA with Quinn/);
  assert.deepEqual(flags[0]!.people?.map((person) => person.name), ['Quinn']);
});

test('hygiene skips plain drafts but checks drafts that deploy a sandbox', () => {
  const draft = makePr({ isDraft: true, reviewDecision: '' });
  assert.deepEqual(rules(makeSnapshot({ prs: [draft] })), []);
  assert.deepEqual(rules(makeSnapshot({ prs: [{ ...draft, labels: ['sandbox'] }] })), ['#1 testing-section', '#1 sandbox-link']);
});

test('a failed sandbox deploy is named as such', () => {
  const pr = makePr({ labels: ['sandbox'], reviewDecision: '', body: goodBody, checks: [{ name: 'pr_sandbox_create', state: 'failure', url: '' }] });
  const flag = evaluate(makeSnapshot({ prs: [pr] }), config, now).find((f) => f.rule === 'sandbox-link');
  assert.equal(flag?.text, 'Sandbox deploy failed');
});

test('testing steps that start a dev server are flagged', () => {
  const pr = makePr({ body: '## Testing\n\nRun `yarn dev-server`.', reviewDecision: '' });
  assert.deepEqual(rules(makeSnapshot({ prs: [pr] })), ['#1 dev-server']);
});

test('the POC link is required only on configured epics', () => {
  const cfg = makeConfig({
    checks: { ...config.checks, pocLink: true },
    hygiene: { ...config.hygiene, pocLinkEpics: ['ABC-100'] },
  });
  const pr = makePr({ body: goodBody, reviewDecision: '' });
  assert.deepEqual(rules(makeSnapshot({ myTickets: [makeTicket()], prs: [pr] }), cfg), ['#1 poc-link']);
  const withLink = { ...pr, body: `${goodBody}\n[POC](https://www.notion.so/abc)` };
  assert.deepEqual(rules(makeSnapshot({ myTickets: [makeTicket()], prs: [withLink] }), cfg), []);
  const otherEpic = makeTicket({ epic: { key: 'ZZZ-1', summary: 'Other' } });
  assert.deepEqual(rules(makeSnapshot({ myTickets: [otherEpic], prs: [pr] }), cfg), []);
});

test('review requests need me', () => {
  const flags = evaluate(makeSnapshot({
    reviewRequests: [{ repo: 'acme/app', number: 9, title: 'Fix', url: 'u', author: 'pat', isDraft: false, createdAt: '2026-11-30T12:00:00Z', updatedAt: '' }],
  }), config, now);
  assert.equal(flags[0]!.label, 'app #9');
  assert.equal(flags[0]!.text, 'pat asked for your review 2 days ago');
  assert.equal(flags[0]!.title, 'Fix');
});

test('a review request shows the latest ask, not the PR age', () => {
  const flags = evaluate(makeSnapshot({
    reviewRequests: [{
      repo: 'acme/app', number: 9, title: 'Fix', url: 'u', author: 'pat', isDraft: false, createdAt: '2026-11-01T12:00:00Z', updatedAt: '',
      requestedAt: '2026-12-01T12:00:00Z', requestedBy: 'sam',
    }],
  }), config, now);
  assert.equal(flags[0]!.text, 'sam asked for your review 1 day ago');
  assert.deepEqual(flags[0]!.people?.map((person) => person.name), ['sam']);
});

test('a comment after the latest request moves it to waiting on the author', () => {
  const flags = evaluate(makeSnapshot({
    reviewRequests: [{
      repo: 'acme/app', number: 9, title: 'Fix', url: 'u', author: 'pat', isDraft: false, createdAt: '2026-11-01T12:00:00Z', updatedAt: '',
      requestedAt: '2026-11-29T12:00:00Z', requestedBy: 'sam', answeredAt: '2026-12-01T12:00:00Z',
    }],
  }), config, now);
  assert.deepEqual([flags[0]!.rule, flags[0]!.tier, flags[0]!.text], ['review-answered', 'waiting', 'You commented 1 day ago, waiting on pat']);
});

test('stale work heats up at two and four times the threshold', () => {
  assert.deepEqual([5, 9, 10, 19, 20].map((days) => staleHeat(days, 5)), [1, 1, 2, 2, 3]);
});

const merged = (number: number, title: string, mergedAt: string) => ({ repo: 'acme/app', number, title, url: `https://github.com/acme/app/pull/${number}`, headRefName: 'x', mergedAt });

test('a merged PR flags its ticket when the ticket is still in development or review', () => {
  const flags = evaluate(makeSnapshot({
    myTickets: [makeTicket({ key: 'ABC-1' }), makeTicket({ key: 'ABC-2', status: 'Code Review' }), makeTicket({ key: 'ABC-3', status: 'QA' })],
    mergedPrs: [merged(7, 'fix: ABC-1 old', '2026-11-20T12:00:00Z'), merged(8, 'fix: ABC-1 new', '2026-11-30T12:00:00Z'), merged(9, 'fix: ABC-2 b', '2026-11-30T12:00:00Z'), merged(10, 'fix: ABC-3 c', '2026-11-30T12:00:00Z')],
  }), makeConfig({ statuses: { inDev: ['In Progress'], inReview: ['Code Review'], inQa: [], readyToMerge: [] } }), now);
  assert.deepEqual(flags.map((flag) => [flag.label, flag.rule, flag.text]), [
    ['ABC-1', 'ticket-pr-mismatch', '#8 merged 2 days ago, but ABC-1 is still In Progress'],
    ['ABC-2', 'ticket-pr-mismatch', '#9 merged 2 days ago, but ABC-2 is still Code Review'],
  ]);
});

test('a merged PR does not flag a ticket that still has an open PR', () => {
  const flags = evaluate(makeSnapshot({
    myTickets: [makeTicket({ key: 'ABC-1' })],
    prs: [makePr({ number: 2, title: 'feat: ABC-1 more', body: goodBody })],
    mergedPrs: [merged(1, 'feat: ABC-1 first', '2026-11-30T12:00:00Z')],
  }), config, now);
  assert.equal(flags.some((flag) => flag.label === 'ABC-1'), false);
});
