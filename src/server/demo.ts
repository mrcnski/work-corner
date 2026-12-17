// Demo mode serves made-up data for a fictional shop, so anyone can try the board, and screenshots
// show no real work. Set WORK_CORNER_DEMO=1, or run `make demo`.

import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { Board } from '../core/board.ts';
import { type Config, DEFAULT_CONFIG } from '../core/config.ts';
import type { PrSize } from '../core/effort.ts';
import type { Activity, Check, PullRequest } from '../core/github.ts';
import type { Ticket } from '../core/jira.ts';
import type { Snapshot } from '../core/model.ts';
import type { Todo } from '../core/todos.ts';

export const DEMO = process.env.WORK_CORNER_DEMO === '1';
export const DEMO_DIR = join(tmpdir(), 'work-corner-demo');

const REPO = 'acme/shop';
const SITE = 'acme.atlassian.net';
const ME = 'you';

export const DEMO_CONFIG: Config = {
  ...structuredClone(DEFAULT_CONFIG),
  port: 4478,
  github: { repos: [REPO], ignoreAuthors: [] },
  jira: { ...DEFAULT_CONFIG.jira, site: SITE, email: 'you@example.com' },
  team: { epics: ['SHOP-100'] },
};

const NEXT_TEXT = `1. **#430** – Sam asked for your review yesterday. It's small, and Sam is blocked on it, so start here.
2. **#421** – Dana requested changes on the ranking PR. Answer the comments and push the fix before it goes stale.
3. **#412** – Fix the failing unit tests on saved carts, then deploy its sandbox so QA can try it.`;

function ago(now: Date, days: number, hours = 0): string {
  return new Date(now.getTime() - (days * 24 + hours) * 3_600_000).toISOString();
}

function check(name: string, state: Check['state']): Check {
  return { name, state, url: `https://github.com/${REPO}/actions` };
}

function size(additions: number, deletions: number, files = 4): PrSize {
  return { additions, deletions, files: Array.from({ length: files }, (_, index) => ({ path: `src/file${index}.ts`, additions: Math.round(additions / files), deletions: Math.round(deletions / files) })) };
}

function pr(now: Date, number: number, title: string, fields: Partial<PullRequest>): PullRequest {
  return {
    repo: REPO,
    number,
    title,
    url: `https://github.com/${REPO}/pull/${number}`,
    author: ME,
    isDraft: false,
    reviewDecision: 'REVIEW_REQUIRED',
    createdAt: ago(now, 6),
    updatedAt: ago(now, 1),
    headRefName: `branch-${number}`,
    labels: [],
    body: '## Testing\n\n1. Open the sandbox and try it.',
    checks: [check('Unit tests', 'success'), check('Lint', 'success')],
    activity: [],
    reviewRequests: [],
    size: size(60, 12),
    ...fields,
  };
}

function ticket(now: Date, key: string, summary: string, status: string, fields: Partial<Ticket> = {}): Ticket {
  return {
    key,
    url: `https://${SITE}/browse/${key}`,
    summary,
    status,
    statusCategory: status === 'To Do' ? 'new' : 'indeterminate',
    assignee: 'You',
    assigneeAvatar: null,
    priority: 'Medium',
    issueType: 'Story',
    updatedAt: ago(now, 1),
    epic: { key: 'SHOP-100', summary: 'Checkout redesign' },
    assignedToMe: true,
    ...fields,
  };
}

function comment(now: Date, author: string, days: number, body: string): Activity {
  return { author, at: ago(now, days), kind: 'comment', body };
}

const SEARCH = { key: 'SHOP-200', summary: 'Search that understands shoppers' };

export function demoSnapshot(now: Date): Snapshot {
  return {
    fetchedAt: now.toISOString(),
    login: ME,
    prs: [
      pr(now, 412, '[WIP] feat: SHOP-101 save carts for later', {
        isDraft: true,
        reviewDecision: '',
        labels: ['sandbox'],
        checks: [check('Unit tests', 'failure'), check('Lint', 'success')],
      }),
      pr(now, 415, 'feat: SHOP-102 show delivery estimates on the cart page', {
        reviewDecision: 'APPROVED',
        labels: ['sandbox'],
        activity: [
          comment(now, 'deploy-bot[bot]', 3, 'Deployed: [Sandbox](https://sandbox.example.com/415)'),
          comment(now, ME, 2, 'Moved the estimate under the total.'),
          comment(now, 'alex-r', 0.2, 'Could the estimate show a range instead of one day?'),
        ],
      }),
      pr(now, 409, 'feat: SHOP-104 validate promo codes on the server', {
        createdAt: ago(now, 9),
        reviewRequests: ['priya-s', 'jordan-k'],
        size: size(210, 40, 6),
      }),
      pr(now, 421, 'feat: SHOP-205 rank results by recent purchases', {
        reviewDecision: 'CHANGES_REQUESTED',
        activity: [{ author: 'dana-k', at: ago(now, 1), kind: 'review', state: 'CHANGES_REQUESTED', body: 'A couple of edge cases.' }],
      }),
      pr(now, 398, 'chore: upgrade the test runner', {
        createdAt: ago(now, 40),
        updatedAt: ago(now, 32),
        body: 'Bumps the runner and fixes the two tests it broke.',
      }),
    ],
    mergedPrs: [{
      repo: REPO,
      number: 417,
      title: 'feat: SHOP-103 remember the shipping address',
      url: `https://github.com/${REPO}/pull/417`,
      headRefName: 'feature/SHOP-103-remember-address',
      mergedAt: ago(now, 2),
    }],
    reviewRequests: [{
      repo: REPO,
      number: 430,
      title: 'feat: SHOP-210 export order history as CSV',
      url: `https://github.com/${REPO}/pull/430`,
      author: 'sam-lee',
      isDraft: false,
      createdAt: ago(now, 1),
      updatedAt: ago(now, 1),
      size: size(70, 10, 3),
    }],
    myTickets: [
      ticket(now, 'SHOP-101', 'Save carts for later', 'In Progress'),
      ticket(now, 'SHOP-102', 'Show delivery estimates on the cart page', 'In Review'),
      ticket(now, 'SHOP-103', 'Remember the shipping address', 'In Progress'),
      ticket(now, 'SHOP-104', 'Validate promo codes on the server', 'QA', { assignee: 'Priya Shah', assignedToMe: false }),
      ticket(now, 'SHOP-205', 'Rank results by recent purchases', 'In Review', { epic: SEARCH }),
      ticket(now, 'SHOP-207', 'Tolerate typos in short queries', 'To Do', { epic: SEARCH, updatedAt: ago(now, 17) }),
    ],
    teamTickets: [
      ticket(now, 'SHOP-106', 'Offer gift wrapping at checkout', 'In Progress', { assignee: 'Jordan Kim', assignedToMe: false }),
      ticket(now, 'SHOP-108', 'Autocomplete shipping addresses', 'To Do', { assignee: null, assignedToMe: false }),
      ticket(now, 'SHOP-110', 'Retry failed card payments', 'QA', { assignee: 'Priya Shah', assignedToMe: false, updatedAt: ago(now, 3) }),
    ],
    errors: [],
  };
}

// Demo people are made up, so their GitHub pictures would belong to whoever owns those logins.
// Initials stand in instead.

export function withoutAvatars(board: Board): Board {
  return JSON.parse(JSON.stringify(board, (key, value: unknown) => (key === 'avatarUrl' ? null : value))) as Board;
}

function demoTodos(now: Date): Todo[] {
  const todo = (id: string, text: string, days: number, done = false): Todo =>
    ({ id, text, done, createdAt: ago(now, days), doneAt: done ? ago(now, 0, 2) : null });
  return [
    todo('demo-1', 'Complete my self-evaluation', 3),
    todo('demo-2', 'Book the team retro room', 1),
    todo('demo-3', 'Reply to the on-call handover email', 2, true),
  ];
}

export async function seedDemo(configPath: string, cacheDir: string): Promise<void> {
  await mkdir(cacheDir, { recursive: true });
  await writeFile(configPath, `${JSON.stringify(DEMO_CONFIG, null, 2)}\n`);
  await writeFile(join(cacheDir, 'next.json'), JSON.stringify([{ at: new Date().toISOString(), text: NEXT_TEXT }]));
  await writeFile(join(dirname(configPath), 'todos.json'), JSON.stringify(demoTodos(new Date())));
}
