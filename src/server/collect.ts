import type { Config } from '../core/config.ts';
import { ASSIGNED_JQL, linkedTicketsJql, projectKey, teamTicketsJql, type Ticket } from '../core/jira.ts';
import { prKeys, type Snapshot, type SourceError } from '../core/model.ts';
import { fetchLogin, fetchMyMergedPullRequests, fetchMyPullRequests, fetchReviewRequests } from '../sources/github.ts';
import { fetchWorkflowStatuses, isJiraConfigured, searchTickets } from '../sources/jira.ts';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function collectTickets(config: Config, keys: string[]): Promise<Ticket[]> {
  const assigned = await searchTickets(config, () => ASSIGNED_JQL);
  const assignedKeys = new Set(assigned.map((ticket) => ticket.key));
  const linked = await searchTickets(config, (dropped) =>
    linkedTicketsJql(keys.filter((key) => !assignedKeys.has(key) && !dropped.has(key)), config.jira.extraJql));
  return [
    ...assigned.map((ticket) => ({ ...ticket, assignedToMe: true })),
    ...linked.filter((ticket) => !assignedKeys.has(ticket.key)),
  ];
}

// Each source fails on its own, so a Jira outage still leaves the GitHub half of the board. A failed
// source keeps its data from the previous snapshot. An empty list would read as "no PRs", which
// makes tickets in review look stale.

// How far back a merged PR can still flag a ticket that didn't move.

const MERGED_DAYS = 14;

function kept(previous: Snapshot | null): string {
  return previous ? ` Showing data from ${new Date(previous.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : '';
}

export async function collect(config: Config, previous: Snapshot | null = null): Promise<Snapshot> {
  const errors: SourceError[] = [];
  const snapshot: Snapshot = {
    fetchedAt: new Date().toISOString(),
    login: '',
    prs: [],
    reviewRequests: [],
    myTickets: [],
    teamTickets: [],
    errors,
  };

  try {
    snapshot.login = await fetchLogin();
    const since = new Date(Date.now() - MERGED_DAYS * 24 * 60 * 60 * 1000);
    const [prLists, mergedLists, reviewRequests] = await Promise.all([
      Promise.all(config.github.repos.map((repo) => fetchMyPullRequests(repo))),
      Promise.all(config.github.repos.map((repo) => fetchMyMergedPullRequests(repo, since))),
      fetchReviewRequests(config.github.repos, snapshot.login),
    ]);
    snapshot.prs = prLists.flat();
    snapshot.mergedPrs = mergedLists.flat();
    snapshot.reviewRequests = reviewRequests;
  } catch (error) {
    errors.push({ source: 'github', message: message(error) + kept(previous) });
    snapshot.login = previous?.login ?? snapshot.login;
    snapshot.prs = previous?.prs ?? [];
    snapshot.mergedPrs = previous?.mergedPrs ?? [];
    snapshot.reviewRequests = previous?.reviewRequests ?? [];
  }
  if (config.github.repos.length === 0) {
    errors.push({ source: 'config', message: 'No GitHub repositories are configured. Add some in Settings.' });
  }

  if (!isJiraConfigured(config)) {
    errors.push({ source: 'config', message: 'Jira is not configured. Add the site and email in Settings.' });
    return snapshot;
  }
  try {
    const keys = [...new Set(snapshot.prs.flatMap((pr) => prKeys(pr)))];
    snapshot.myTickets = await collectTickets(config, keys);
  } catch (error) {
    errors.push({ source: 'jira', message: message(error) + kept(previous) });
    snapshot.myTickets = previous?.myTickets ?? [];
  }
  try {
    snapshot.workflowStatuses = await fetchWorkflowStatuses(config, [...new Set(snapshot.myTickets.map((ticket) => projectKey(ticket.key)))]);
  } catch (error) {
    errors.push({ source: 'jira', message: `Couldn't read workflow statuses: ${message(error)}` + kept(previous) });
    snapshot.workflowStatuses = previous?.workflowStatuses;
  }
  if (config.team.epics.length > 0) {
    try {
      snapshot.teamTickets = await searchTickets(config, () => teamTicketsJql(config.team.epics));
    } catch (error) {
      errors.push({ source: 'team', message: message(error) + kept(previous) });
      snapshot.teamTickets = previous?.teamTickets ?? [];
    }
  }
  return snapshot;
}
