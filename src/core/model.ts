import type { Config } from './config.ts';
import type { Check, MergedPr, PullRequest, ReviewRequest } from './github.ts';
import { type Effort, estimateEffort } from './effort.ts';
import { extractKeys, type Ticket, type WorkflowStatuses } from './jira.ts';

export interface SourceError {
  source: 'github' | 'jira' | 'team' | 'config';
  message: string;
}

// Everything fetched in one refresh. The board is derived from it, so a settings change can
// re-derive without fetching again.

export interface Snapshot {
  fetchedAt: string;
  login: string;
  prs: PullRequest[];

  // Missing in caches from before merged PRs were fetched.

  mergedPrs?: MergedPr[];
  reviewRequests: ReviewRequest[];
  myTickets: Ticket[];
  teamTickets: Ticket[];

  // Statuses by project, then issue type. Missing in caches from before they were fetched.

  workflowStatuses?: Record<string, WorkflowStatuses>;
  errors: SourceError[];
}

export interface Person {
  name: string;
  avatarUrl: string | null;
}

// GitHub serves any user's picture at a stable URL. Teams have none there, so the page falls back
// to an initial.

export function githubPerson(login: string): Person {
  return { name: login, avatarUrl: `https://github.com/${encodeURIComponent(login)}.png?size=48` };
}

export interface PrView {
  repo: string;
  number: number;
  title: string;
  short: ShortTitle;
  url: string;
  isDraft: boolean;
  reviewDecision: PullRequest['reviewDecision'];
  updatedAt: string;
  reviewers: Person[];
  failedChecks: Check[];
  pendingChecks: number;
  sandboxUrl: string | null;
  effort: Effort | null;

  // The latest word from you and from anyone else, so the prompt can see a PR put on hold.

  latestComments: PrComment[];

  // People whose approval GitHub no longer counts toward merging.

  approvedBefore: string[];
}

export interface PrComment {
  author: string;
  at: string;
  body: string;
  mine: boolean;
}

export interface MergedView {
  number: number;
  title: string;
  short: ShortTitle;
  url: string;
  mergedAt: string;
}

export interface WorkItem {
  ticket: Ticket | null;
  stage: Stage | null;
  prs: PrView[];
  merged: MergedView[];
}

// Where a ticket is on its way to done: 0 in development, 1 in review, 2 in QA, 3 done.

// Dev, Review, QA, ready to merge, done.

export type Stage = 0 | 1 | 2 | 3 | 4;

export interface EpicRef {
  key: string;
  summary: string;
  url: string;
}

export interface WorkGroup {
  epic: EpicRef | null;
  items: WorkItem[];
}

export interface TeamGroup {
  epic: EpicRef;
  tickets: Ticket[];
}

export interface ShortTitle {
  tags: string[];
  text: string;
}

// Drops what the row already shows: bracketed tags become pills, and the commit type and ticket
// key are noise next to the PR number. "[DNM] feat: ABC-12 add the widget" becomes "add the widget".

export function shortTitle(title: string): ShortTitle {
  const tags: string[] = [];
  let text = title.trim();
  for (let match = text.match(/^\[([^\]]+)\]\s*/); match; match = text.match(/^\[([^\]]+)\]\s*/)) {
    tags.push(match[1]!);
    text = text.slice(match[0].length);
  }
  text = text
    .replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '')
    .replace(/^[A-Z][A-Z0-9]+-\d+[\s:]+/, '');
  return { tags, text: text || title };
}

export function prKeys(pr: Pick<PullRequest, 'title' | 'headRefName'>): string[] {
  return extractKeys(pr.title, pr.headRefName);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The newest comment wins, because a redeployed sandbox gets a new URL.

export function findSandboxUrl(pr: PullRequest, linkText: string): string | null {
  const pattern = new RegExp(`\\[${escapeRegExp(linkText)}\\]\\((https?://[^)\\s]+)\\)`, 'g');
  let found: string | null = null;
  for (const item of pr.activity) {
    for (const match of item.body.matchAll(pattern)) {
      found = match[1] ?? found;
    }
  }
  return found;
}

export function isIgnoredAuthor(login: string, config: Config): boolean {
  return login.endsWith('[bot]') || config.github.ignoreAuthors.includes(login);
}

const COMMENT_LIMIT = 300;

function clip(body: string): string {
  const text = body.replace(/\s+/g, ' ').trim();
  return text.length > COMMENT_LIMIT ? `${text.slice(0, COMMENT_LIMIT - 1)}…` : text;
}

function latestComments(pr: PullRequest, login: string, config: Config): PrComment[] {
  const spoken = pr.activity.filter((item) => item.body.trim() && !isIgnoredAuthor(item.author, config));
  const mine = spoken.findLast((item) => item.author === login);
  const other = spoken.findLast((item) => item.author !== login);
  return [mine, other]
    .filter((item) => item !== undefined)
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((item) => ({ author: item.author, at: item.at, body: clip(item.body), mine: item.author === login }));
}

function approvedBefore(pr: PullRequest, login: string): string[] {
  if (pr.reviewDecision === 'APPROVED') {
    return [];
  }
  const approvers = pr.activity.filter((item) => item.kind === 'review' && item.state === 'APPROVED' && item.author !== login);
  return [...new Set(approvers.map((item) => item.author))];
}

export function toPrView(pr: PullRequest, config: Config, login = ''): PrView {
  return {
    repo: pr.repo,
    number: pr.number,
    title: pr.title,
    short: shortTitle(pr.title),
    url: pr.url,
    isDraft: pr.isDraft,
    reviewDecision: pr.reviewDecision,
    updatedAt: pr.updatedAt,
    reviewers: pr.reviewRequests.map(githubPerson),
    failedChecks: pr.checks.filter((check) => check.state === 'failure'),
    pendingChecks: pr.checks.filter((check) => check.state === 'pending').length,
    sandboxUrl: findSandboxUrl(pr, config.hygiene.sandboxLinkText),
    effort: pr.size && config.effort.showInYourWork ? estimateEffort(pr.size, config) : null,
    latestComments: latestComments(pr, login, config),
    approvedBefore: approvedBefore(pr, login),
  };
}

export function statusRank(ticket: Ticket | null, config: Config): number {
  if (!ticket) {
    return 5;
  }
  const { inDev, inReview, inQa, readyToMerge } = config.statuses;
  const index = [inDev, inReview, inQa, readyToMerge].findIndex((list) => list.includes(ticket.status));
  return index === -1 ? 4 : index;
}

// Configured statuses decide the stage. A status the config doesn't list falls back on Jira's
// category, which can only tell not started from started.

export function ticketStage(ticket: Ticket, config: Config): Stage {
  if (ticket.statusCategory === 'done') {
    return 4;
  }
  if (config.statuses.readyToMerge.includes(ticket.status)) {
    return 3;
  }
  if (config.statuses.inQa.includes(ticket.status)) {
    return 2;
  }
  if (config.statuses.inReview.includes(ticket.status)) {
    return 1;
  }
  if (config.statuses.inDev.includes(ticket.status)) {
    return 0;
  }
  return ticket.statusCategory === 'new' ? 0 : 1;
}

function epicUrl(site: string, key: string): string {
  return site ? `https://${site}/browse/${key}` : '';
}

// Pairs each ticket with the PRs that name it. A PR that names no known ticket becomes its own item.

export function linkWork(snapshot: Snapshot, config: Config): WorkGroup[] {
  const items = new Map<string, WorkItem>();
  for (const ticket of snapshot.myTickets) {
    items.set(ticket.key, { ticket, stage: ticketStage(ticket, config), prs: [], merged: [] });
  }
  for (const pr of snapshot.prs) {
    const view = toPrView(pr, config, snapshot.login);
    const linked = prKeys(pr).map((key) => items.get(key)).filter((item) => item !== undefined);
    if (linked.length === 0) {
      items.set(`${pr.repo}#${pr.number}`, { ticket: null, stage: null, prs: [view], merged: [] });
    }
    linked.forEach((item) => item.prs.push(view));
  }

  // A merged PR only joins a ticket you already have. On its own it's finished work.

  for (const pr of snapshot.mergedPrs ?? []) {
    const view = { number: pr.number, title: pr.title, short: shortTitle(pr.title), url: pr.url, mergedAt: pr.mergedAt };
    prKeys(pr).forEach((key) => items.get(key)?.merged.push(view));
  }

  const groups = new Map<string, WorkGroup>();
  for (const item of items.values()) {
    const epic = item.ticket?.epic ?? null;
    const id = epic?.key ?? '';
    if (!groups.has(id)) {
      groups.set(id, {
        epic: epic ? { ...epic, url: epicUrl(config.jira.site, epic.key) } : null,
        items: [],
      });
    }
    groups.get(id)!.items.push(item);
  }

  for (const group of groups.values()) {
    group.items.sort((a, b) =>
      statusRank(a.ticket, config) - statusRank(b.ticket, config)
      || (a.ticket?.key ?? '').localeCompare(b.ticket?.key ?? '', undefined, { numeric: true })
      || (a.prs[0]?.number ?? 0) - (b.prs[0]?.number ?? 0));
  }
  return [...groups.values()].sort((a, b) => {
    if (!a.epic || !b.epic) {
      return a.epic ? -1 : b.epic ? 1 : 0;
    }
    return b.items.length - a.items.length || a.epic.summary.localeCompare(b.epic.summary);
  });
}

// Other people's open tickets on the configured epics, in the configured epic order.

export function teamGroups(snapshot: Snapshot, config: Config): TeamGroup[] {
  return config.team.epics.flatMap((key) => {
    const tickets = snapshot.teamTickets
      .filter((ticket) => ticket.epic?.key === key)
      .sort((a, b) => statusRank(a, config) - statusRank(b, config)
        || (a.assignee ?? '\uffff').localeCompare(b.assignee ?? '\uffff')
        || a.key.localeCompare(b.key, undefined, { numeric: true }));
    if (tickets.length === 0) {
      return [];
    }
    const summary = tickets[0]!.epic?.summary ?? key;
    return [{ epic: { key, summary, url: epicUrl(config.jira.site, key) }, tickets }];
  });
}
