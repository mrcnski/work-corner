import type { PrSize } from '../core/effort.ts';
import {
  normalizePullRequest,
  normalizeReviewRequest,
  normalizeSize,
  parseOptionalChecks,
  type PullRequest,
  type RawPullRequest,
  type RawRequiredChecks,
  type RawSize,
  type RawSearchResult,
  type ReviewRequest,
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
  const optional = await fetchOptionalChecks(repo, raws.map((raw) => raw.number));
  return raws.map((raw) => normalizePullRequest(repo, raw, optional.get(raw.number)));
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

// Scoped to the configured repos, so stale requests from old projects stay out.

export async function fetchReviewRequests(repos: string[]): Promise<ReviewRequest[]> {
  if (repos.length === 0) {
    return [];
  }
  const stdout = await run('gh', [
    'search', 'prs', '--review-requested', '@me', '--state', 'open', '--limit', '50',
    ...repos.flatMap((repo) => ['--repo', repo]),
    '--json', 'number,title,url,author,isDraft,createdAt,updatedAt,repository',
  ]);
  const raws = JSON.parse(stdout) as RawSearchResult[];
  const sizes = await Promise.all(raws.map((raw) => fetchSize(raw.repository.nameWithOwner, raw.number)));
  return raws.map((raw, index) => normalizeReviewRequest(raw, sizes[index]));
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
