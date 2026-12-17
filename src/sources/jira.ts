import type { Config } from '../core/config.ts';
import {
  missingKeysFromError,
  normalizeProjectStatuses,
  normalizeTicket,
  type RawIssue,
  type RawProjectStatuses,
  TICKET_FIELDS,
  type Ticket,
  type WorkflowStatuses,
} from '../core/jira.ts';
import { runShell } from './run.ts';

export class JiraError extends Error {
  readonly status: number;
  readonly messages: string[];

  constructor(status: number, messages: string[]) {
    super(`Jira returned ${status}: ${messages.join(' ') || 'no details'}`);
    this.status = status;
    this.messages = messages;
  }
}

// The token never lives in the config file. It comes from the environment or from a command the
// user chooses, such as a password manager lookup.

async function readToken(config: Config): Promise<string> {
  const fromEnv = process.env.JIRA_API_TOKEN?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  if (!config.jira.tokenCommand) {
    throw new Error('No Jira token. Set JIRA_API_TOKEN, or a token command in Settings.');
  }
  let token: string;
  try {
    token = (await runShell(config.jira.tokenCommand)).trim();
  } catch (error) {
    throw new Error(`The Jira token command failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
  }
  if (!token) {
    throw new Error('The Jira token command printed nothing.');
  }
  return token;
}

// Scoped API tokens only work through the api.atlassian.com gateway. Classic tokens work on either.

function baseUrl(config: Config): string {
  return config.jira.cloudId
    ? `https://api.atlassian.com/ex/jira/${config.jira.cloudId}`
    : `https://${config.jira.site}`;
}

function authHeader(config: Config, token: string): string {
  return `Basic ${Buffer.from(`${config.jira.email}:${token}`).toString('base64')}`;
}

async function searchOnce(config: Config, token: string, jql: string): Promise<RawIssue[]> {
  const issues: RawIssue[] = [];
  let nextPageToken: string | undefined;
  do {
    const response = await fetch(`${baseUrl(config)}/rest/api/3/search/jql`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: authHeader(config, token),
      },
      body: JSON.stringify({ jql, fields: TICKET_FIELDS, maxResults: 100, nextPageToken }),
    });
    const body = await response.json().catch(() => ({})) as {
      issues?: RawIssue[];
      nextPageToken?: string;
      errorMessages?: string[];
      message?: string;
    };
    if (!response.ok) {
      throw new JiraError(response.status, body.errorMessages ?? (body.message ? [body.message] : []));
    }
    issues.push(...(body.issues ?? []));
    nextPageToken = body.nextPageToken;
  } while (nextPageToken);
  return issues;
}

export function isJiraConfigured(config: Config): boolean {
  return Boolean(config.jira.site && config.jira.email);
}

// Drops PR-named keys that Jira says don't exist and retries, so one typo in a PR title can't blank
// the whole ticket list. A builder that returns null has nothing left to ask for.

export async function searchTickets(config: Config, buildJql: (dropped: Set<string>) => string | null): Promise<Ticket[]> {
  const token = await readToken(config);
  const dropped = new Set<string>();
  for (let attempt = 0; attempt < 3; attempt++) {
    const jql = buildJql(dropped);
    if (jql === null) {
      return [];
    }
    try {
      const issues = await searchOnce(config, token, jql);
      return issues.map((issue) => normalizeTicket(config.jira.site, issue));
    } catch (error) {
      const missing = error instanceof JiraError && error.status === 400 ? missingKeysFromError(error.messages) : [];
      if (missing.length === 0) {
        throw error;
      }
      missing.forEach((key) => dropped.add(key));
    }
  }
  return [];
}

// Not every board has every status, so rules that suggest a move check the project's workflow first.

export async function fetchWorkflowStatuses(config: Config, projects: string[]): Promise<Record<string, WorkflowStatuses>> {
  const token = await readToken(config);
  const entries = await Promise.all(projects.map(async (project) => {
    const response = await fetch(`${baseUrl(config)}/rest/api/3/project/${encodeURIComponent(project)}/statuses`, {
      headers: { Accept: 'application/json', Authorization: authHeader(config, token) },
    });
    const body = await response.json().catch(() => ({})) as RawProjectStatuses[] | { errorMessages?: string[]; message?: string };
    if (!response.ok || !Array.isArray(body)) {
      const messages = Array.isArray(body) ? [] : body.errorMessages ?? (body.message ? [body.message] : []);
      throw new JiraError(response.status, messages);
    }
    return [project, normalizeProjectStatuses(body)] as const;
  }));
  return Object.fromEntries(entries);
}

export interface ProbeResult {
  base: string;
  status: number;
  signedInAs: string | null;
}

// Asks each address who Jira thinks is calling. A rejected token can still search anonymously and
// get an empty 200, so identity is the only reliable test. A scoped token only works through the
// gateway, and a classic token works on both, so the pattern tells them apart.

export async function probeJira(config: Config): Promise<ProbeResult[]> {
  const token = await readToken(config);
  const auth = `Basic ${Buffer.from(`${config.jira.email}:${token}`).toString('base64')}`;
  const bases = [`https://${config.jira.site}`];
  if (config.jira.cloudId) {
    bases.unshift(`https://api.atlassian.com/ex/jira/${config.jira.cloudId}`);
  }
  const results: ProbeResult[] = [];
  for (const base of bases) {
    const response = await fetch(`${base}/rest/api/3/myself`, { headers: { Accept: 'application/json', Authorization: auth } });
    const body = await response.json().catch(() => ({})) as { displayName?: string };
    results.push({ base, status: response.status, signedInAs: response.ok ? body.displayName ?? '?' : null });
  }
  return results;
}

export async function tokenShape(config: Config): Promise<string> {
  const token = await readToken(config);
  const parts = [`${token.length} characters`];
  if (/\s/.test(token)) {
    parts.push('contains whitespace');
  }
  parts.push(token.startsWith('ATATT') ? 'Atlassian API token format' : 'not the usual ATATT… format');
  return parts.join(', ');
}
