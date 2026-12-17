import type { Config } from './config.ts';
import type { MergedPr, PullRequest, ReviewRequest } from './github.ts';
import { projectKey, type Ticket } from './jira.ts';
import { findSandboxUrl, githubPerson, isIgnoredAuthor, type Person, prKeys, type ShortTitle, shortTitle, type Snapshot } from './model.ts';
import { formatAge, workdaysBetween } from './time.ts';

export type Tier = 'needs-you' | 'waiting' | 'hygiene';

export type RuleId =
  | 'review-request'
  | 'review-answered'
  | 'changes-requested'
  | 'approved'
  | 'new-feedback'
  | 'ci-failing'
  | 'ticket-pr-mismatch'
  | 'ticket-behind'
  | 'stale'
  | 'in-review'
  | 'merge-queued'
  | 'in-qa'
  | 'testing-section'
  | 'dev-server'
  | 'ai-footer'
  | 'poc-link'
  | 'sandbox-link';

export interface Flag {
  rule: RuleId;
  tier: Tier;
  label: string;
  url: string;
  title: string;
  short: ShortTitle;
  text: string;
  heat?: Heat;
  people?: Person[];
}

// How overdue stale work is: 1 past the threshold, 2 past twice it, 3 past four times it.

export type Heat = 1 | 2 | 3;

export function staleHeat(days: number, threshold: number): Heat {
  return days >= threshold * 4 ? 3 : days >= threshold * 2 ? 2 : 1;
}

function prLabel(pr: { repo: string; number: number }): string {
  return `#${pr.number}`;
}

// Feedback is unanswered when someone else spoke after my last comment or review. Approvals ask
// for nothing, and dismissed reviews were withdrawn, so neither counts.

const SILENT_REVIEW_STATES = new Set(['APPROVED', 'DISMISSED']);

export function lastUnansweredFeedback(pr: PullRequest, login: string, config: Config): PullRequest['activity'][number] | null {
  let lastMine = '';
  let lastOther: PullRequest['activity'][number] | null = null;
  for (const item of pr.activity) {
    if (item.author === login) {
      lastMine = item.at;
    } else if (!isIgnoredAuthor(item.author, config) && !SILENT_REVIEW_STATES.has(item.state ?? '')) {
      lastOther = item;
    }
  }
  return lastOther && lastOther.at > lastMine ? lastOther : null;
}

// PR templates write headings in Markdown or HTML, so both count.

function headingLevel(line: string): number | null {
  const match = line.match(/^\s*(?:(#{1,6})\s|<h([1-6])[\s>])/i);
  return match ? (match[1]?.length ?? Number(match[2])) : null;
}

// Returns the testing section's text, from its heading to the next heading of the same or higher
// level. Returns null when the heading is missing.

export function testingSection(body: string, heading: string): string | null {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((line) => headingLevel(line) !== null && line.toLowerCase().includes(heading.toLowerCase()));
  if (start === -1) {
    return null;
  }
  const level = headingLevel(lines[start]!)!;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => {
    const lineLevel = headingLevel(line);
    return lineLevel !== null && lineLevel <= level;
  });
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}

const DEV_SERVER_PATTERN = /dev[- ]server|localhost|\byarn (run )?dev\b|\bnpm run dev\b/i;
const NOTION_PATTERN = /notion\.(so|com|site)\//i;

// A comment after the latest request answers it until someone asks again.

function reviewRequestFlags(requests: ReviewRequest[], now: Date): Flag[] {
  return requests.map((request) => {
    const by = request.requestedBy ?? request.author;
    const base = {
      label: `${request.repo.split('/')[1]} #${request.number}`,
      url: request.url,
      title: request.title,
      short: shortTitle(request.title),
    };
    if (request.answeredAt) {
      return {
        ...base,
        rule: 'review-answered',
        tier: 'waiting',
        text: `You commented ${formatAge(request.answeredAt, now)} ago, waiting on ${request.author}`,
        people: [githubPerson(request.author)],
      };
    }
    return {
      ...base,
      rule: 'review-request',
      tier: 'needs-you',
      text: `${by} asked for your review ${formatAge(request.requestedAt ?? request.createdAt, now)} ago`,
      people: [githubPerson(by)],
    };
  });
}

// Tells whether a PR with changes requested is back with its reviewers. GitHub keeps "changes
// requested" after a re-request, so the decision alone can't say whose move it is. Handed back
// means:
//
// - every reviewer who has reviewed is asked again. One left out, say an approver, keeps the PR
//   with me.
// - dismissed reviews, my own reviews and bots don't count.
// - reviewers who were asked but haven't reviewed yet don't matter.

function handedBack(pr: PullRequest): boolean {
  const reviewers = new Set(pr.activity
    .filter((item) => item.kind === 'review' && item.state !== 'DISMISSED' && item.author !== pr.author && !item.author.endsWith('[bot]'))
    .map((item) => item.author));
  return reviewers.size > 0 && [...reviewers].every((author) => pr.reviewRequests.includes(author));
}

// Tells whether a PR waits on reviewers, so it goes under "Waiting on others". It does when:
//
// - GitHub requires a review, or a review is requested on a PR with no decision, such as one
//   stacked on another PR.
// - changes were requested and the PR is handed back.
//
// It doesn't for a draft, or for an approved PR, which is with me whoever else is still requested.

function awaitingReview(pr: PullRequest): boolean {
  if (pr.isDraft || pr.reviewDecision === 'APPROVED') {
    return false;
  }
  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    return handedBack(pr);
  }
  return pr.reviewDecision === 'REVIEW_REQUIRED' || pr.reviewRequests.length > 0;
}

function prFlags(pr: PullRequest, tickets: Map<string, Ticket>, snapshot: Snapshot, config: Config, now: Date): Flag[] {
  const flags: Flag[] = [];
  const flag = (rule: RuleId, tier: Tier, text: string, extra: Pick<Flag, 'heat' | 'people'> = {}): void => {
    flags.push({ rule, tier, label: prLabel(pr), url: pr.url, title: pr.title, short: shortTitle(pr.title), text, ...extra });
  };

  if (pr.reviewDecision === 'CHANGES_REQUESTED' && !handedBack(pr)) {
    flag('changes-requested', 'needs-you', 'Changes requested');
  }
  const feedback = lastUnansweredFeedback(pr, snapshot.login, config);
  const reRequested = feedback?.kind === 'review' && pr.reviewRequests.includes(feedback.author);
  if (feedback && pr.reviewDecision !== 'CHANGES_REQUESTED' && !reRequested) {
    flag('new-feedback', 'needs-you', `${feedback.author} left ${feedback.kind === 'review' ? 'a review' : 'a comment'} ${formatAge(feedback.at, now)} ago`, { people: [githubPerson(feedback.author)] });
  }
  const failed = pr.checks.filter((check) => check.state === 'failure');
  if (failed.length > 0) {
    flag('ci-failing', 'needs-you', `Failing: ${[...new Set(failed.map((check) => check.name))].join(', ')}`);
  }

  const linked = prKeys(pr).map((key) => tickets.get(key)).filter((ticket) => ticket !== undefined);
  let approvalFlagged = false;
  if (config.checks.ticketPrMismatch) {
    for (const ticket of linked) {
      if (pr.reviewDecision === 'APPROVED' && config.statuses.inDev.includes(ticket.status)) {
        flag('ticket-pr-mismatch', 'needs-you', `PR is approved but ${ticket.key} is still ${ticket.status}`);
        approvalFlagged = true;
      }
      if (ticket.statusCategory === 'done') {
        flag('ticket-pr-mismatch', 'needs-you', `${ticket.key} is ${ticket.status} but this PR is still open`);
      }
    }
  }

  // An approval hands the PR back to me, to move the ticket on or to merge. While QA has the
  // ticket or the merge is queued, another flag says so and this one stays quiet.

  const withQa = linked.some((ticket) => config.statuses.inQa.includes(ticket.status));
  if (pr.reviewDecision === 'APPROVED' && !approvalFlagged && !withQa && !pr.queued) {
    const approvers = [...new Set(pr.activity
      .filter((item) => item.kind === 'review' && item.state === 'APPROVED' && item.author !== snapshot.login)
      .map((item) => item.author))];
    const by = approvers.length > 0 ? ` by ${approvers.join(', ')}` : '';
    const inReview = linked.find((ticket) => config.statuses.inReview.includes(ticket.status));
    const ticket = inReview ? `, and ${inReview.key} is still ${inReview.status}` : '';
    flag('approved', 'needs-you', `Approved${by}${ticket}`, { people: approvers.map(githubPerson) });
  }

  const staleDays = workdaysBetween(new Date(pr.updatedAt), now);
  if (config.checks.stale && staleDays >= config.staleWorkdays) {
    flag('stale', 'needs-you', `No updates for ${staleDays} working days`, { heat: staleHeat(staleDays, config.staleWorkdays) });
  }

  // Every PR awaiting review gets this row, even with other flags. The page and the prompt drop it
  // when the PR already shows under "Needs you", so a hidden reason doesn't hide the PR.

  if (awaitingReview(pr)) {
    const who = pr.reviewRequests.length > 0 ? ` with ${pr.reviewRequests.join(', ')}` : '';
    flag('in-review', 'waiting', `In review${who}, open ${formatAge(pr.createdAt, now)}`, { people: pr.reviewRequests.map(githubPerson) });
  }

  // A queued merge means I acted on the approval, and GitHub merges once checks pass.

  if (pr.queued) {
    const how = pr.queued.via === 'merge-queue' ? 'In the merge queue' : 'Auto-merge on';
    const age = formatAge(pr.queued.at, now);
    flag('merge-queued', 'waiting', `${how}, queued ${age === 'just now' ? age : `${age} ago`}`);
  }

  // Drafts are skipped unless they deploy a sandbox, because then QA reads them too.

  const forQa = !pr.isDraft || pr.labels.includes(config.hygiene.sandboxLabel);
  if (forQa) {
    const section = testingSection(pr.body, config.hygiene.testingHeading);
    if (config.checks.testingSection && section === null) {
      flag('testing-section', 'hygiene', `No "${config.hygiene.testingHeading}" section`);
    }
    if (config.checks.devServerMention && section !== null && DEV_SERVER_PATTERN.test(section)) {
      flag('dev-server', 'hygiene', 'Testing steps mention a dev server instead of a sandbox');
    }
    if (config.checks.aiFooter && config.hygiene.aiFooter && !pr.body.includes(config.hygiene.aiFooter)) {
      flag('ai-footer', 'hygiene', 'Missing the AI footer');
    }
    const needsPoc = linked.some((ticket) => ticket.epic && config.hygiene.pocLinkEpics.includes(ticket.epic.key));
    if (config.checks.pocLink && needsPoc && !NOTION_PATTERN.test(pr.body)) {
      flag('poc-link', 'hygiene', 'No pitch or POC link');
    }
  }

  // The deploy check is the failed check whose name contains the sandbox label.

  if (config.checks.sandboxLink && pr.labels.includes(config.hygiene.sandboxLabel) && !findSandboxUrl(pr, config.hygiene.sandboxLinkText)) {
    const deployFailed = failed.some((check) => check.name.includes(config.hygiene.sandboxLabel));
    flag('sandbox-link', 'hygiene', deployFailed ? 'Sandbox deploy failed' : 'Sandbox label set, but no sandbox link yet');
  }
  return flags;
}

// Whether the ticket's own workflow has a status from the list. Boards differ, so a move the
// workflow can't make is never suggested. Unknown workflows count as not having it.

function workflowHas(ticket: Ticket, statuses: string[], snapshot: Snapshot): boolean {
  const allowed = snapshot.workflowStatuses?.[projectKey(ticket.key)]?.[ticket.issueType] ?? [];
  return statuses.some((status) => allowed.includes(status));
}

function ticketFlags(ticket: Ticket, openPrs: PullRequest[], merged: MergedPr | undefined, snapshot: Snapshot, config: Config, now: Date): Flag[] {
  const flags: Flag[] = [];
  const flag = (rule: RuleId, tier: Tier, text: string, extra: Pick<Flag, 'heat' | 'people'> = {}): void => {
    flags.push({ rule, tier, label: ticket.key, url: ticket.url, title: ticket.summary, short: { tags: [], text: ticket.summary }, text, ...extra });
  };
  const hasPr = openPrs.length > 0;

  // An open PR means the work started, and a PR in review means it left development, so the ticket
  // should say so. A ticket assigned to someone else is fine, because QA takes tickets over.

  const reviewing = openPrs.filter(awaitingReview);
  const todo = ticket.statusCategory === 'new';
  const behindReview = reviewing.length > 0 && config.statuses.inDev.includes(ticket.status)
    && workflowHas(ticket, config.statuses.inReview, snapshot);
  if (config.checks.ticketBehind && hasPr && ticket.statusCategory !== 'done' && (todo || behindReview || !ticket.assignee)) {
    const state = [(todo || behindReview) && `still ${ticket.status}`, !ticket.assignee && 'unassigned'].filter(Boolean).join(' and ');
    const named = behindReview ? reviewing : openPrs;
    const prs = `${named.map((pr) => `#${pr.number}`).join(', ')} ${named.length > 1 ? 'are' : 'is'}`;
    flag('ticket-behind', 'hygiene', `${prs} ${behindReview ? 'in review' : 'open'}, but ${ticket.key} is ${state}`);
  }

  if (config.statuses.inQa.includes(ticket.status)) {
    const other = ticket.assignee && !ticket.assignedToMe ? ticket.assignee : null;
    flag('in-qa', 'waiting', `${ticket.status}${other ? ` with ${other}` : ''}, updated ${formatAge(ticket.updatedAt, now)} ago`, {
      people: other ? [{ name: other, avatarUrl: ticket.assigneeAvatar }] : [],
    });
    return flags;
  }

  // A merged PR with no open one left means the work is done, so a ticket still before QA was
  // left behind. That matters more than the ticket going quiet.

  const { inDev, inReview } = config.statuses;
  if (config.checks.ticketPrMismatch && !hasPr && merged && ticket.statusCategory !== 'done'
    && (inDev.includes(ticket.status) || inReview.includes(ticket.status))) {
    flag('ticket-pr-mismatch', 'needs-you', `#${merged.number} merged ${formatAge(merged.mergedAt, now)} ago, but ${ticket.key} is still ${ticket.status}`);
    return flags;
  }

  // A ticket with a PR is judged by the PR's activity, which is where the work happens.

  const staleDays = workdaysBetween(new Date(ticket.updatedAt), now);
  if (config.checks.stale && ticket.assignedToMe && !hasPr && staleDays >= config.staleWorkdays) {
    flag('stale', 'needs-you', `${ticket.status}, no updates for ${staleDays} working days`, { heat: staleHeat(staleDays, config.staleWorkdays) });
  }
  return flags;
}

export function evaluate(snapshot: Snapshot, config: Config, now: Date): Flag[] {
  const tickets = new Map(snapshot.myTickets.map((ticket) => [ticket.key, ticket]));
  const openPrs = new Map<string, PullRequest[]>();
  for (const pr of snapshot.prs) {
    prKeys(pr).forEach((key) => openPrs.set(key, [...(openPrs.get(key) ?? []), pr]));
  }
  const latestMerged = new Map<string, MergedPr>();
  for (const pr of [...(snapshot.mergedPrs ?? [])].sort((a, b) => a.mergedAt.localeCompare(b.mergedAt))) {
    prKeys(pr).forEach((key) => latestMerged.set(key, pr));
  }
  return [
    ...reviewRequestFlags(snapshot.reviewRequests, now),
    ...snapshot.prs.flatMap((pr) => prFlags(pr, tickets, snapshot, config, now)),
    ...snapshot.myTickets.flatMap((ticket) => ticketFlags(ticket, openPrs.get(ticket.key) ?? [], latestMerged.get(ticket.key), snapshot, config, now)),
  ];
}
