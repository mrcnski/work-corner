export interface Config {
  port: number;
  refreshMinutes: number;
  checkForUpdates: boolean;
  staleWorkdays: number;
  github: {
    repos: string[];
    ignoreAuthors: string[];
  };
  jira: {
    site: string;
    cloudId: string;
    email: string;
    tokenCommand: string;
    extraJql: string;
  };
  team: {
    epics: string[];
  };
  statuses: {
    inDev: string[];
    inReview: string[];
    inQa: string[];
    readyToMerge: string[];
  };
  checks: {
    stale: boolean;
    ticketPrMismatch: boolean;
    ticketBehind: boolean;
    testingSection: boolean;
    devServerMention: boolean;
    aiFooter: boolean;
    pocLink: boolean;
    sandboxLink: boolean;
  };
  hygiene: {
    testingHeading: string;
    aiFooter: string;
    pocLinkEpics: string[];
    sandboxLabel: string;
    sandboxLinkText: string;
  };
  effort: {
    showInNeedsYou: boolean;
    showInYourWork: boolean;
    minutesPer100Lines: number;
    ignorePaths: string[];
  };
  claude: {
    command: string;
    model: string;
    notes: string;
  };
}

export const DEFAULT_CONFIG: Config = {
  port: 4477,
  refreshMinutes: 15,
  checkForUpdates: true,
  staleWorkdays: 5,
  github: {
    repos: [],
    ignoreAuthors: [],
  },
  jira: {
    site: '',
    cloudId: '',
    email: '',
    tokenCommand: '',
    extraJql: '',
  },
  team: {
    epics: [],
  },
  statuses: {
    inDev: ['To Do', 'In Progress'],
    inReview: ['In Review', 'Code Review'],
    inQa: ['QA', 'In QA', 'Testing'],
    readyToMerge: ['Ready for Merge', 'Ready to Merge'],
  },
  checks: {
    stale: true,
    ticketPrMismatch: true,
    ticketBehind: true,
    testingSection: true,
    devServerMention: true,
    aiFooter: false,
    pocLink: false,
    sandboxLink: true,
  },
  hygiene: {
    testingHeading: 'Testing',
    aiFooter: '',
    pocLinkEpics: [],
    sandboxLabel: 'sandbox',
    sandboxLinkText: 'Sandbox',
  },
  effort: {
    showInNeedsYou: true,
    showInYourWork: true,
    minutesPer100Lines: 8,
    ignorePaths: ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', '*.snap', '*.min.js', '*.min.css', '**/generated/**'],
  },
  claude: {
    command: 'claude',
    model: 'sonnet',
    notes: '',
  },
};

// 'text' is a string edited in a multi-line box.

export type FieldType = 'number' | 'string' | 'text' | 'boolean' | 'list';

export interface Field {
  path: string;
  section: string;
  label: string;
  help: string;
  type: FieldType;
  min?: number;
}

// One entry per setting. The "Settings" page renders this list, and validation walks it.

export const FIELDS: Field[] = [
  { path: 'refreshMinutes', section: 'General', label: 'Refresh every (minutes)', help: 'How often the server fetches fresh data.', type: 'number', min: 1 },
  { path: 'staleWorkdays', section: 'General', label: 'Stale after (working days)', help: 'Flag a PR or ticket with no updates for this many weekdays.', type: 'number', min: 1 },
  { path: 'port', section: 'General', label: 'Port', help: 'Takes effect after a restart.', type: 'number', min: 1 },
  { path: 'checkForUpdates', section: 'General', label: 'Check for updates', help: 'Look for a newer Work Corner on GitHub every few hours, and offer to update.', type: 'boolean' },

  { path: 'github.repos', section: 'GitHub', label: 'Repositories', help: 'One owner/name per line. Your open PRs in these repos are shown.', type: 'list' },
  { path: 'github.ignoreAuthors', section: 'GitHub', label: 'Ignore comments from', help: 'One login per line, such as deploy bots. Their comments never count as feedback. Logins ending in [bot] are always ignored.', type: 'list' },

  { path: 'jira.site', section: 'Jira', label: 'Site', help: 'For example acme.atlassian.net. Used for ticket links.', type: 'string' },
  { path: 'jira.cloudId', section: 'Jira', label: 'Cloud id', help: 'Scoped API tokens call api.atlassian.com with this id.', type: 'string' },
  { path: 'jira.email', section: 'Jira', label: 'Account email', help: 'The email the API token belongs to.', type: 'string' },
  { path: 'jira.tokenCommand', section: 'Jira', label: 'Token command', help: 'A shell command that prints your API token, such as a password manager lookup. The JIRA_API_TOKEN environment variable takes precedence.', type: 'string' },
  { path: 'jira.extraJql', section: 'Jira', label: 'Extra JQL', help: 'Optional. Matching tickets are added to your own.', type: 'string' },

  { path: 'team.epics', section: 'Team', label: 'Epics', help: "One epic key per line. Other people's open tickets in these epics fill the \"Team\" section. Leave empty to hide it.", type: 'list' },

  { path: 'statuses.inDev', section: 'Statuses', label: 'In development', help: 'Jira statuses that mean work has not reached review.', type: 'list' },
  { path: 'statuses.inReview', section: 'Statuses', label: 'In review', help: 'Jira statuses that mean the PR is in code review.', type: 'list' },
  { path: 'statuses.inQa', section: 'Statuses', label: 'In QA', help: 'Jira statuses that mean the ticket is waiting on QA.', type: 'list' },
  { path: 'statuses.readyToMerge', section: 'Statuses', label: 'Ready to merge', help: 'Jira statuses that mean QA passed and the PR can merge.', type: 'list' },

  { path: 'checks.stale', section: 'Checks', label: 'Stale work', help: 'Flag PRs and tickets with no recent updates.', type: 'boolean' },
  { path: 'checks.ticketPrMismatch', section: 'Checks', label: 'Ticket and PR disagree', help: 'Flag a ticket still in development whose PR is approved.', type: 'boolean' },
  { path: 'checks.ticketBehind', section: 'Checks', label: 'Ticket behind its PR', help: 'Flag a ticket that is unassigned or still To Do while its PR is open, or still in development while its PR is in review.', type: 'boolean' },
  { path: 'checks.testingSection', section: 'Checks', label: 'Missing testing section', help: 'Flag ready PRs without the testing heading below.', type: 'boolean' },
  { path: 'checks.devServerMention', section: 'Checks', label: 'Testing mentions a dev server', help: 'QA tests on sandboxes, so testing steps should not start a dev server.', type: 'boolean' },
  { path: 'checks.aiFooter', section: 'Checks', label: 'Missing AI footer', help: 'Flag PRs without the footer text below.', type: 'boolean' },
  { path: 'checks.pocLink', section: 'Checks', label: 'Missing pitch or POC link', help: 'Flag PRs on the epics below with no Notion link, such as the pitch or a POC report.', type: 'boolean' },
  { path: 'checks.sandboxLink', section: 'Checks', label: 'Sandbox without a link', help: 'Flag PRs with the sandbox label whose bot comment has no sandbox link yet, or whose sandbox deploy check failed.', type: 'boolean' },

  { path: 'hygiene.testingHeading', section: 'Check details', label: 'Testing heading', help: 'The PR body heading that holds QA steps.', type: 'string' },
  { path: 'hygiene.aiFooter', section: 'Check details', label: 'AI footer text', help: 'Text every PR body should contain.', type: 'string' },
  { path: 'hygiene.pocLinkEpics', section: 'Check details', label: 'Epics that need a pitch or POC link', help: 'One epic key per line.', type: 'list' },
  { path: 'hygiene.sandboxLabel', section: 'Check details', label: 'Sandbox label', help: 'The PR label that deploys a sandbox.', type: 'string' },
  { path: 'hygiene.sandboxLinkText', section: 'Check details', label: 'Sandbox link text', help: 'The text of the sandbox link in the bot comment, for example [Sandbox](https://...).', type: 'string' },

  { path: 'effort.showInNeedsYou', section: 'Review effort', label: 'Show in Needs you', help: 'Show the size on review requests, and give it to What next.', type: 'boolean' },
  { path: 'effort.showInYourWork', section: 'Review effort', label: 'Show in Your work', help: 'Show the size on your own PRs, and give it to What next.', type: 'boolean' },
  { path: 'effort.minutesPer100Lines', section: 'Review effort', label: 'Minutes per 100 changed lines', help: 'Review time is a few minutes, plus half a minute per file, plus this rate per 100 lines.', type: 'number', min: 1 },
  { path: 'effort.ignorePaths', section: 'Review effort', label: 'Ignore paths', help: 'One glob per line, such as yarn.lock or **/generated/**. Matching files do not count toward review effort.', type: 'list' },

  { path: 'claude.command', section: 'What next', label: 'Claude command', help: 'The claude CLI, by name or full path.', type: 'string' },
  { path: 'claude.model', section: 'What next', label: 'Model', help: 'Passed to claude --model.', type: 'string' },
  { path: 'claude.notes', section: 'What next', label: 'Notes for Claude', help: 'Rules and context the board can\'t show, such as "Never merge PRs on epic X."', type: 'text' },
];

export function getPath(obj: unknown, path: string): unknown {
  let current: unknown = obj;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function setPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.');
  const last = keys.pop()!;
  let current = obj;
  for (const key of keys) {
    current = current[key] as Record<string, unknown>;
  }
  current[last] = value;
}

function checkValue(field: Field, value: unknown): string | undefined {
  switch (field.type) {
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return `${field.label} must be a number.`;
      }
      if (field.min !== undefined && value < field.min) {
        return `${field.label} must be at least ${field.min}.`;
      }
      return undefined;
    case 'string':
    case 'text':
      return typeof value === 'string' ? undefined : `${field.label} must be text.`;
    case 'boolean':
      return typeof value === 'boolean' ? undefined : `${field.label} must be on or off.`;
    case 'list':
      return Array.isArray(value) && value.every((item) => typeof item === 'string')
        ? undefined
        : `${field.label} must be a list of text.`;
  }
}

export interface ParsedConfig {
  config: Config;
  errors: string[];
}

// Fills missing settings with defaults. An invalid setting keeps its default and adds an error.

export function parseConfig(raw: unknown): ParsedConfig {
  const config = structuredClone(DEFAULT_CONFIG);
  const errors: string[] = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { config, errors: raw === undefined ? [] : ['The config file must hold a JSON object.'] };
  }
  for (const field of FIELDS) {
    const value = getPath(raw, field.path);
    if (value === undefined) {
      continue;
    }
    const error = checkValue(field, value);
    if (error) {
      errors.push(error);
      continue;
    }
    const cleaned = field.type === 'list'
      ? (value as string[]).map((item) => item.trim()).filter(Boolean)
      : field.type === 'string' || field.type === 'text'
        ? (value as string).trim()
        : value;
    setPath(config as unknown as Record<string, unknown>, field.path, cleaned);
  }
  return { config, errors };
}
