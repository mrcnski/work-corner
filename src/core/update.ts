// Whether this checkout can update itself from its upstream branch, and what the update brings.

export interface UpdateCommit {
  sha: string;
  subject: string;
}

export type UpdateStatus =
  | { state: 'off'; reason: string }
  | { state: 'current' }
  | { state: 'available'; behind: number; latest: string; commits: UpdateCommit[] }
  | { state: 'blocked'; behind: number; latest: string; commits: UpdateCommit[]; reason: string };

export interface CheckoutFacts {
  behind: number;
  ahead: number;
  dirty: boolean;
  latest: string;
  log: string;
}

// One commit per line, as `git log --format=%h%x09%s` prints them.

export function parseLog(log: string): UpdateCommit[] {
  return log.split('\n').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    return tab === -1 ? { sha: line, subject: '' } : { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
  });
}

// A fast-forward is the only update made without asking a person, so local commits or edits block it.

export function updateStatus(facts: CheckoutFacts): UpdateStatus {
  if (facts.behind === 0) {
    return { state: 'current' };
  }
  const found = { behind: facts.behind, latest: facts.latest, commits: parseLog(facts.log) };
  if (facts.ahead > 0) {
    return { state: 'blocked', ...found, reason: 'This checkout has commits of its own, so it needs a manual merge.' };
  }
  if (facts.dirty) {
    return { state: 'blocked', ...found, reason: 'This checkout has uncommitted changes. Commit or stash them, then update.' };
  }
  return { state: 'available', ...found };
}
