import type { PrSize } from './effort.ts';

export type CheckState = 'success' | 'failure' | 'pending' | 'skipped';

export interface Check {
  name: string;
  state: CheckState;
  url: string;

  // False when merging into the PR's base branch doesn't wait on this check. Unknown counts as required.

  required?: boolean;
}

export interface Activity {
  author: string;
  at: string;
  kind: 'comment' | 'review';
  state?: string;
  body: string;
}

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  isDraft: boolean;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | '';
  createdAt: string;
  updatedAt: string;
  headRefName: string;
  labels: string[];
  body: string;
  checks: Check[];
  activity: Activity[];
  reviewRequests: string[];
  size?: PrSize;

  // Set when the PR waits in the merge queue or has auto-merge on. Missing when the lookup failed
  // or in older caches.

  queued?: QueuedMerge;
}

export interface QueuedMerge {
  via: 'merge-queue' | 'auto-merge';
  at: string;
}

// A PR of yours that merged recently. Only its ticket keys and merge time matter.

export interface MergedPr {
  repo: string;
  number: number;
  title: string;
  url: string;
  headRefName: string;
  mergedAt: string;
}

export interface ReviewRequest {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  size?: PrSize;

  // When and by whom you were last asked. Missing when the lookup failed or in older caches.

  requestedAt?: string;
  requestedBy?: string;

  // Your latest comment, when it came after the latest request.

  answeredAt?: string;
}

// The raw shapes below cover only the fields `gh` returns that this app reads.

interface RawCheck {
  __typename?: string;
  name?: string | null;
  context?: string | null;
  status?: string | null;
  conclusion?: string | null;
  state?: string | null;
  detailsUrl?: string | null;
  targetUrl?: string | null;
}

interface RawPullRequest {
  number: number;
  title: string;
  url: string;
  author?: { login: string } | null;
  isDraft: boolean;
  reviewDecision?: string | null;
  createdAt: string;
  updatedAt: string;
  headRefName: string;
  labels?: { name: string }[];
  body?: string | null;
  statusCheckRollup?: RawCheck[] | null;
  reviews?: { author?: { login: string } | null; state: string; submittedAt: string; body?: string }[];
  comments?: { author?: { login: string } | null; createdAt: string; body?: string }[];
  reviewRequests?: { login?: string; name?: string; slug?: string }[];
  additions?: number;
  deletions?: number;
  files?: { path: string; additions: number; deletions: number }[];
}

interface RawSize {
  additions?: number;
  deletions?: number;
  files?: { path: string; additions: number; deletions: number }[];
}

interface RawSearchResult {
  number: number;
  title: string;
  url: string;
  author?: { login: string } | null;
  isDraft?: boolean;
  createdAt: string;
  updatedAt: string;
  repository: { nameWithOwner: string };
}

const FAILED_CONCLUSIONS = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);

function checkState(raw: RawCheck): CheckState {
  // Check runs report a status and, once completed, a conclusion. Status contexts report one state.

  const outcome = raw.conclusion || raw.state || '';
  if (raw.status && raw.status !== 'COMPLETED') {
    return 'pending';
  }
  if (outcome === 'SUCCESS' || outcome === 'NEUTRAL') {
    return 'success';
  }
  if (outcome === 'SKIPPED') {
    return 'skipped';
  }
  if (FAILED_CONCLUSIONS.has(outcome)) {
    return 'failure';
  }
  return 'pending';
}

// `gh pr list` can't say which checks are required, so a GraphQL query asks per PR. Each PR is
// aliased `pr<number>`.

interface RawRequiredChecks {
  data?: { repository?: Record<string, {
    commits?: { nodes?: { commit?: { statusCheckRollup?: { contexts?: { nodes?: { name?: string; context?: string; isRequired?: boolean }[] } } | null } }[] };
  } | null> | null };
}

export function requiredChecksQuery(repo: string, numbers: number[]): string {
  const [owner, name] = repo.split('/');
  const prs = numbers.map((number) => `pr${number}: pullRequest(number: ${number}) { commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
    ... on CheckRun { name isRequired(pullRequestNumber: ${number}) }
    ... on StatusContext { context isRequired(pullRequestNumber: ${number}) } } } } } } } }`);
  return `{ repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${prs.join('\n')} } }`;
}

// Maps each PR number to the names of its checks that don't block merging.

export function parseOptionalChecks(raw: RawRequiredChecks): Map<number, Set<string>> {
  const optional = new Map<number, Set<string>>();
  for (const [alias, pr] of Object.entries(raw.data?.repository ?? {})) {
    const contexts = pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];
    optional.set(Number(alias.slice(2)), new Set(contexts
      .filter((context) => context.isRequired === false)
      .map((context) => context.name || context.context || 'check')));
  }
  return optional;
}

export function normalizeSize(raw: RawSize): PrSize | undefined {
  if (raw.additions === undefined || raw.deletions === undefined) {
    return undefined;
  }
  return {
    additions: raw.additions,
    deletions: raw.deletions,
    files: (raw.files ?? []).map((file) => ({ path: file.path, additions: file.additions, deletions: file.deletions })),
  };
}

// `gh pr list` can't say whether a PR is in the merge queue, so a GraphQL query asks per PR.

interface RawMergeQueue {
  data?: { repository?: Record<string, {
    mergeQueueEntry?: { enqueuedAt?: string } | null;
    autoMergeRequest?: { enabledAt?: string } | null;
  } | null> | null };
}

export function mergeQueueQuery(repo: string, numbers: number[]): string {
  const [owner, name] = repo.split('/');
  const prs = numbers.map((number) => `pr${number}: pullRequest(number: ${number}) { mergeQueueEntry { enqueuedAt } autoMergeRequest { enabledAt } }`);
  return `{ repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${prs.join('\n')} } }`;
}

export function parseMergeQueue(raw: RawMergeQueue): Map<number, QueuedMerge> {
  const queued = new Map<number, QueuedMerge>();
  for (const [alias, pr] of Object.entries(raw.data?.repository ?? {})) {
    const entry = pr?.mergeQueueEntry?.enqueuedAt;
    const auto = pr?.autoMergeRequest?.enabledAt;
    if (entry) {
      queued.set(Number(alias.slice(2)), { via: 'merge-queue', at: entry });
    } else if (auto) {
      queued.set(Number(alias.slice(2)), { via: 'auto-merge', at: auto });
    }
  }
  return queued;
}

interface RawRequestTimes {
  data?: { repository?: Record<string, {
    timelineItems?: { nodes?: { createdAt?: string; actor?: { login?: string } | null; requestedReviewer?: { login?: string; slug?: string } | null }[] };
    comments?: { nodes?: { createdAt?: string; author?: { login?: string } | null }[] };
  } | null> | null };
}

export interface RequestTime {
  at: string;
  by: string;
  answeredAt?: string;
}

export function requestTimesQuery(repo: string, numbers: number[]): string {
  const [owner, name] = repo.split('/');
  const prs = numbers.map((number) => `pr${number}: pullRequest(number: ${number}) { timelineItems(last: 30, itemTypes: [REVIEW_REQUESTED_EVENT]) { nodes {
    ... on ReviewRequestedEvent { createdAt actor { login } requestedReviewer { ... on User { login } ... on Team { slug } } } } }
    comments(last: 50) { nodes { createdAt author { login } } } }`);
  return `{ repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${prs.join('\n')} } }`;
}

// Maps each PR number to the latest request for you. A request to one of your teams counts when
// there is none for you by name. A submitted review already clears a request, but a plain comment
// doesn't, so a comment after the request counts as your answer.

export function parseRequestTimes(raw: RawRequestTimes, login: string): Map<number, RequestTime> {
  const times = new Map<number, RequestTime>();
  for (const [alias, pr] of Object.entries(raw.data?.repository ?? {})) {
    const events = (pr?.timelineItems?.nodes ?? []).filter((event) => event.createdAt);
    const latest = events.findLast((event) => event.requestedReviewer?.login === login)
      ?? events.findLast((event) => event.requestedReviewer?.slug);
    if (!latest) {
      continue;
    }
    const answer = (pr?.comments?.nodes ?? []).findLast((comment) => comment.author?.login === login && comment.createdAt! > latest.createdAt!);
    times.set(Number(alias.slice(2)), {
      at: latest.createdAt!,
      by: latest.actor?.login ?? 'ghost',
      ...(answer ? { answeredAt: answer.createdAt! } : {}),
    });
  }
  return times;
}

export function normalizePullRequest(repo: string, raw: RawPullRequest, optionalChecks = new Set<string>()): PullRequest {
  const reviews: Activity[] = (raw.reviews ?? []).map((review) => ({
    author: review.author?.login ?? 'ghost',
    at: review.submittedAt,
    kind: 'review',
    state: review.state,
    body: review.body ?? '',
  }));
  const comments: Activity[] = (raw.comments ?? []).map((comment) => ({
    author: comment.author?.login ?? 'ghost',
    at: comment.createdAt,
    kind: 'comment',
    body: comment.body ?? '',
  }));
  const decision = raw.reviewDecision ?? '';
  return {
    repo,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    author: raw.author?.login ?? 'ghost',
    isDraft: raw.isDraft,
    reviewDecision: decision === 'APPROVED' || decision === 'CHANGES_REQUESTED' || decision === 'REVIEW_REQUIRED' ? decision : '',
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    headRefName: raw.headRefName,
    labels: (raw.labels ?? []).map((label) => label.name),
    body: raw.body ?? '',
    checks: (raw.statusCheckRollup ?? []).map((check) => {
      const name = check.name || check.context || 'check';
      return { name, state: checkState(check), url: check.detailsUrl || check.targetUrl || '', required: !optionalChecks.has(name) };
    }),
    activity: [...reviews, ...comments].sort((a, b) => a.at.localeCompare(b.at)),
    reviewRequests: (raw.reviewRequests ?? []).map((request) => request.login ?? request.name ?? request.slug ?? '').filter(Boolean),
    size: normalizeSize(raw),
  };
}

export function normalizeReviewRequest(raw: RawSearchResult, requested?: RequestTime, size?: PrSize): ReviewRequest {
  return {
    repo: raw.repository.nameWithOwner,
    number: raw.number,
    title: raw.title,
    url: raw.url,
    author: raw.author?.login ?? 'ghost',
    isDraft: raw.isDraft ?? false,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    size,
    ...(requested ? { requestedAt: requested.at, requestedBy: requested.by } : {}),
    ...(requested?.answeredAt ? { answeredAt: requested.answeredAt } : {}),
  };
}

export type { RawMergeQueue, RawPullRequest, RawRequestTimes, RawRequiredChecks, RawSearchResult, RawSize };
