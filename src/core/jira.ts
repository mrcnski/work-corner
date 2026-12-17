export interface Ticket {
  key: string;
  url: string;
  summary: string;
  status: string;
  statusCategory: 'new' | 'indeterminate' | 'done';
  assignee: string | null;
  assigneeAvatar: string | null;
  priority: string;
  issueType: string;
  updatedAt: string;
  epic: { key: string; summary: string } | null;
  assignedToMe: boolean;
}

interface RawIssue {
  key: string;
  fields: {
    summary?: string;
    status?: { name: string; statusCategory?: { key: string } };
    assignee?: { displayName: string; avatarUrls?: Record<string, string> } | null;
    priority?: { name: string } | null;
    issuetype?: { name: string } | null;
    updated?: string;
    parent?: { key: string; fields?: { summary?: string; issuetype?: { name: string } } } | null;
  };
}

export const TICKET_FIELDS = ['summary', 'status', 'assignee', 'priority', 'issuetype', 'updated', 'parent'];

// Lookarounds rather than \b, because branch names put an underscore right after the key.

const KEY_PATTERN = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]+-\d+(?!\d)/g;

export function extractKeys(...texts: string[]): string[] {
  const keys = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(KEY_PATTERN)) {
      keys.add(match[0]);
    }
  }
  return [...keys];
}

function quoteList(values: string[]): string {
  return values.map((value) => `"${value.replaceAll('"', '\\"')}"`).join(', ');
}

export const ASSIGNED_JQL = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC';

// Tickets my open PRs name stay mine even after QA takes them over. Returns null when there is
// nothing to ask for.

export function linkedTicketsJql(prKeys: string[], extraJql: string): string | null {
  const clauses: string[] = [];
  if (prKeys.length > 0) {
    clauses.push(`key in (${quoteList(prKeys)})`);
  }
  if (extraJql) {
    clauses.push(`(${extraJql})`);
  }
  return clauses.length > 0 ? `${clauses.join(' OR ')} ORDER BY updated DESC` : null;
}

export function teamTicketsJql(epics: string[]): string {
  return `parent in (${quoteList(epics)}) AND statusCategory != Done `
    + 'AND (assignee != currentUser() OR assignee IS EMPTY) ORDER BY status, key';
}

// Jira rejects a whole query when `key in (...)` names a key that doesn't exist, and says which.

export function missingKeysFromError(messages: string[]): string[] {
  return messages.flatMap((message) => extractKeys(message));
}

export function normalizeTicket(site: string, raw: RawIssue): Ticket {
  const category = raw.fields.status?.statusCategory?.key;
  const parent = raw.fields.parent;
  return {
    key: raw.key,
    url: `https://${site}/browse/${raw.key}`,
    summary: raw.fields.summary ?? '',
    status: raw.fields.status?.name ?? 'Unknown',
    statusCategory: category === 'new' || category === 'done' ? category : 'indeterminate',
    assignee: raw.fields.assignee?.displayName ?? null,
    assigneeAvatar: raw.fields.assignee?.avatarUrls?.['48x48'] ?? null,
    priority: raw.fields.priority?.name ?? '',
    issueType: raw.fields.issuetype?.name ?? '',
    updatedAt: raw.fields.updated ?? '',
    epic: parent ? { key: parent.key, summary: parent.fields?.summary ?? parent.key } : null,
    assignedToMe: false,
  };
}

// The statuses each issue type's workflow allows, from Jira's project statuses endpoint.

export type WorkflowStatuses = Record<string, string[]>;

export interface RawProjectStatuses {
  name?: string;
  statuses?: { name?: string }[];
}

export function normalizeProjectStatuses(raw: RawProjectStatuses[]): WorkflowStatuses {
  return Object.fromEntries(raw.filter((type) => type.name)
    .map((type) => [type.name!, (type.statuses ?? []).map((status) => status.name ?? '').filter(Boolean)]));
}

export function projectKey(ticketKey: string): string {
  return ticketKey.replace(/-\d+$/, '');
}

export type { RawIssue };
