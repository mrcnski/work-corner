import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildBoard } from '../src/core/board.ts';
import { describeBoard, nextPrompt } from '../src/core/next.ts';
import { makeConfig, makePr, makeSnapshot, makeTicket } from './helpers.ts';

const now = new Date('2026-12-02T12:00:00Z');
const board = buildBoard(makeSnapshot({
  myTickets: [makeTicket()],
  prs: [makePr({ isDraft: true, reviewDecision: '', checks: [{ name: 'Test', state: 'failure', url: '' }] })],
}), makeConfig(), [], now);

test('the board description names tickets with their PRs and flags', () => {
  const text = describeBoard(board);
  assert.match(text, /- ABC-1 "Do the thing" \[In Progress, Medium\]: #1 "feat: ABC-1 do the thing" \(draft, 1 failing checks\)/);
  assert.match(text, /## Needs me\n- #1 "feat: ABC-1 do the thing": Failing: Test/);
});

test('review requests and PRs carry their size, and a missing size adds nothing', () => {
  const size = { additions: 70, deletions: 10, files: [{ path: 'a.ts', additions: 70, deletions: 10 }] };
  const sized = describeBoard(buildBoard(makeSnapshot({
    myTickets: [makeTicket()],
    prs: [makePr({ size })],
    reviewRequests: [{ repo: 'acme/app', number: 9, title: 'Fix it', url: 'https://example.com/9', author: 'sam', isDraft: false, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', size }],
  }), makeConfig(), [], now));
  assert.match(sized, /Fix it": sam asked for your review .* \(size S: 80 changed lines in 1 file\)/);
  assert.match(sized, /#1 "feat: ABC-1 do the thing" \(.*, size S: 80 changed lines in 1 file\)/);
  assert.doesNotMatch(describeBoard(board), /size /);
});

test('notes are added only when set', () => {
  assert.doesNotMatch(nextPrompt(board, now, ''), /own notes/);
  assert.match(nextPrompt(board, now, 'Never merge X.'), /own notes, which override the guidance above:\nNever merge X\./);
});

test('open to-dos lead the description, and done ones are left out', () => {
  const todo = (text: string, done: boolean) => ({ id: text, text, done, createdAt: '2026-12-01T09:00:00Z', doneAt: null });
  const text = describeBoard(board, [todo('Complete my self-evaluation', false), todo('Old chore', true)]);
  assert.match(text, /^## My own to-dos\n- Complete my self-evaluation \(added 2026-12-01\)\n\n## Needs me/);
  assert.doesNotMatch(text, /Old chore/);
  assert.doesNotMatch(describeBoard(board), /to-dos/);
});

test('a PR that needs me is not also listed as waiting', () => {
  const failing = buildBoard(makeSnapshot({
    prs: [makePr({ reviewRequests: ['rev'], checks: [{ name: 'Test', state: 'failure', url: '' }] })],
  }), makeConfig(), [], now);
  assert.ok(failing.flags.some((flag) => flag.rule === 'in-review'));
  assert.match(describeBoard(failing), /## Waiting on others\n\n/);
});

test('a PR whose only "Needs me" line is left out still shows as waiting', () => {
  const optional = buildBoard(makeSnapshot({
    prs: [makePr({ reviewRequests: ['rev'], checks: [{ name: 'Analysis', state: 'failure', url: '', required: false }] })],
  }), makeConfig(), [], now);
  assert.match(describeBoard(optional), /## Waiting on others\n- #1 .*In review with rev/);
});

test('failing checks that do not block merging are left out', () => {
  const optional = buildBoard(makeSnapshot({
    myTickets: [makeTicket()],
    prs: [makePr({ checks: [{ name: 'WDIO', state: 'failure', url: '', required: false }] })],
  }), makeConfig(), [], now);
  const text = describeBoard(optional);
  assert.doesNotMatch(text, /WDIO|failing/i);
  assert.match(nextPrompt(optional, now, ''), /Don't mention any others/);
});

test('a request comes with the previous answer, and is left out when empty', () => {
  const asked = nextPrompt(board, now, '', [], { ask: 'Shorter, please.', previous: '1. Do #1.' });
  assert.match(asked, /<previous>\n1\. Do #1\.\n<\/previous>/);
  assert.match(asked, /<request>\nShorter, please\.\n<\/request>/);
  assert.doesNotMatch(nextPrompt(board, now, ''), /<request>|<previous>/);
});

test('each PR carries the latest comments and approvals GitHub no longer counts', () => {
  const said = (author: string, at: string, body: string, kind: 'comment' | 'review' = 'comment', state?: string) => ({ author, at, kind, state, body });
  const text = describeBoard(buildBoard(makeSnapshot({
    login: 'me',
    myTickets: [makeTicket()],
    prs: [makePr({
      reviewDecision: 'REVIEW_REQUIRED',
      activity: [
        said('rev', '2026-10-22T00:00:00Z', '', 'review', 'APPROVED'),
        said('rev', '2026-10-23T00:00:00Z', 'Looks fine.'),
        said('me', '2026-10-26T00:00:00Z', 'Putting this\non hold for now.'),
        said('deploy[bot]', '2026-10-27T00:00:00Z', 'Deployed.'),
      ],
    })],
  }), makeConfig(), [], now));
  assert.match(text, /\(review required, approved before by rev\)\n  - Latest from rev on #1 \(2026-10-23\): "Looks fine\."\n  - My latest comment on #1 \(2026-10-26\): "Putting this on hold for now\."/);
  assert.doesNotMatch(text, /Deployed/);
});
