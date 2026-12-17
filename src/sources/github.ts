import type { PrSize } from '../core/effort.ts';
import {
  type MergedPr,
  mergeQueueQuery,
  normalizePullRequest,
  normalizeReviewRequest,
  normalizeSize,
  parseMergeQueue,
  parseOptionalChecks,
  parseRequestTimes,
  type PullRequest,
  type QueuedMerge,
  type RawMergeQueue,
  type RawPullRequest,
  type RawRequestTimes,
  type RawRequiredChecks,
  type RawSize,
  type RawSearchResult,
  type RequestTime,
  type ReviewRequest,
  requestTimesQuery,
  requiredChecksQuery,
} from '../core/github.ts';
import { run } from './run.ts';

const PR_FIELDS = [
  'number', 'title', 'url', 'author', 'isDraft', 'reviewDecision', 'createdAt', 'updatedAt',
  'headRefName', 'labels', 'body', 'statusCheckRollup', 'reviews', 'comments', 'reviewRequests',
  'additions', 'deletions', 'files',
].join(',');

export async function fetchLogin(): Promise<string> {
  return (await run('gh', ['api', 'user', '--jq', '.login'])).trim();
}

export async function fetchMyPullRequests(repo: string): Promise<PullRequest[]> {
  const stdout = await run('gh', [
    'pr', 'list', '--repo', repo, '--author', '@me', '--state', 'open', '--limit', '100', '--json', PR_FIELDS,
  ]);
  const raws = JSON.parse(stdout) as RawPullRequest[];
  const numbers = raws.map((raw) => raw.number);
  const [optional, queued] = await Promise.all([fetchOptionalChecks(repo, numbers), fetchQueuedMerges(repo, numbers)]);
  return raws.map((raw) => {
    const pr = normalizePullRequest(repo, raw, optional.get(raw.number));
    const merge = queued.get(raw.number);
    return merge ? { ...pr, queued: merge } : pr;
  });
}

// Recently merged PRs only show whether a ticket was left behind, so a failed lookup returns none.

export async function fetchMyMergedPullRequests(repo: string, since: Date): Promise<MergedPr[]> {
  try {
    const stdout = await run('gh', [
      'pr', 'list', '--repo', repo, '--author', '@me', '--state', 'merged', '--limit', '50',
      '--search', `merged:>=${since.toISOString().slice(0, 10)}`,
      '--json', 'number,title,url,headRefName,mergedAt',
    ]);
    return (JSON.parse(stdout) as Omit<MergedPr, 'repo'>[]).map((pr) => ({ repo, ...pr }));
  } catch {
    return [];
  }
}

// Without this, every check counts as required, so a failed lookup only loses detail.

async function fetchOptionalChecks(repo: string, numbers: number[]): Promise<Map<number, Set<string>>> {
  if (numbers.length === 0) {
    return new Map();
  }
  try {
    const stdout = await run('gh', ['api', 'graphql', '-f', `query=${requiredChecksQuery(repo, numbers)}`]);
    return parseOptionalChecks(JSON.parse(stdout) as RawRequiredChecks);
  } catch {
    return new Map();
  }
}

// A failed lookup only leaves approved PRs that are already queued under "Needs you".

async function fetchQueuedMerges(repo: string, numbers: number[]): Promise<Map<number, QueuedMerge>> {
  if (numbers.length === 0) {
    return new Map();
  }
  try {
    const stdout = await run('gh', ['api', 'graphql', '-f', `query=${mergeQueueQuery(repo, numbers)}`]);
    return parseMergeQueue(JSON.parse(stdout) as RawMergeQueue);
  } catch {
    return new Map();
  }
}

// Scoped to the configured repos, so stale requests from old projects stay out.

export async function fetchReviewRequests(repos: string[], login: string): Promise<ReviewRequest[]> {
  if (repos.length === 0) {
    return [];
  }
  const stdout = await run('gh', [
    'search', 'prs', '--review-requested', '@me', '--state', 'open', '--limit', '50',
    ...repos.flatMap((repo) => ['--repo', repo]),
    '--json', 'number,title,url,author,isDraft,createdAt,updatedAt,repository',
  ]);
  const raws = JSON.parse(stdout) as RawSearchResult[];
  const byRepo = Map.groupBy(raws, (raw) => raw.repository.nameWithOwner);
  const times = new Map((await Promise.all([...byRepo].map(async ([repo, list]) =>
    [repo, await fetchRequestTimes(repo, list.map((raw) => raw.number), login)] as const))));
  const sizes = await Promise.all(raws.map((raw) => fetchSize(raw.repository.nameWithOwner, raw.number)));
  return raws.map((raw, index) => normalizeReviewRequest(raw, times.get(raw.repository.nameWithOwner)?.get(raw.number), sizes[index]));
}

// The search can't return size, so each request needs its own call. A failed lookup only loses the
// effort chip.

async function fetchSize(repo: string, number: number): Promise<PrSize | undefined> {
  try {
    const stdout = await run('gh', ['pr', 'view', String(number), '--repo', repo, '--json', 'additions,deletions,files']);
    return normalizeSize(JSON.parse(stdout) as RawSize);
  } catch {
    return undefined;
  }
}

// The search can't say when you were asked. Without this, a request shows the PR's age instead.

async function fetchRequestTimes(repo: string, numbers: number[], login: string): Promise<Map<number, RequestTime>> {
  try {
    const stdout = await run('gh', ['api', 'graphql', '-f', `query=${requestTimesQuery(repo, numbers)}`]);
    return parseRequestTimes(JSON.parse(stdout) as RawRequestTimes, login);
  } catch {
    return new Map();
  }
}
