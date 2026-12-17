import type { Board } from './board.ts';
import type { Effort } from './effort.ts';
import type { Check } from './github.ts';
import type { Flag } from './rules.ts';
import type { Todo } from './todos.ts';

// Failing checks that don't block merging are common noise, so the prompt leaves them out.

function blockingFailures(checks: Check[]): string[] {
  return [...new Set(checks.filter((check) => check.required !== false).map((check) => check.name))];
}

// The real numbers let Claude call a review small or large without guessing. Minutes are left out
// on purpose, since they are only an estimate from these same numbers.

function sizeText(effort: Effort): string {
  return `size ${effort.bucket}: ${effort.lines} changed lines in ${effort.files} ${effort.files === 1 ? 'file' : 'files'}`;
}

// Packs the board into short lines, which costs fewer tokens than JSON and reads the same.

export function describeBoard(board: Board, todos: Todo[] = []): string {
  const lines: string[] = [];
  const prsByUrl = new Map(board.groups.flatMap((group) => group.items.flatMap((item) => item.prs)).map((pr) => [pr.url, pr]));
  const flagLine = (flag: Flag): string | null => {
    let text = flag.text;
    const pr = prsByUrl.get(flag.url);
    if (flag.rule === 'ci-failing' && pr) {
      const failing = blockingFailures(pr.failedChecks);
      if (failing.length === 0) {
        return null;
      }
      text = `Failing: ${failing.join(', ')}`;
    }
    return `- ${flag.label} "${flag.title}": ${text}${flag.effort ? ` (${sizeText(flag.effort)})` : ''}`;
  };
  const pushFlags = (tier: string): void => {
    for (const flag of flags(tier)) {
      const line = flagLine(flag);
      if (line) {
        lines.push(line);
      }
    }
  };

  // Only a "Needs me" line that gets printed keeps the PR out of "Waiting on others".

  const needUrls = new Set(board.flags.filter((flag) => flag.tier === 'needs-you' && flagLine(flag)).map((flag) => flag.url));
  const flags = (tier: string) => board.flags.filter((flag) => flag.tier === tier && !(tier === 'waiting' && needUrls.has(flag.url)));
  const open = todos.filter((todo) => !todo.done);
  if (open.length > 0) {
    lines.push('## My own to-dos');
    for (const todo of open) {
      lines.push(`- ${todo.text} (added ${todo.createdAt.slice(0, 10)})`);
    }
    lines.push('');
  }

  lines.push('## Needs me');
  pushFlags('needs-you');
  lines.push('', '## Waiting on others');
  pushFlags('waiting');
  lines.push('', '## My work');
  for (const group of board.groups) {
    lines.push(`### ${group.epic ? `${group.epic.key} ${group.epic.summary}` : 'No epic'}`);
    for (const item of group.items) {
      const ticket = item.ticket
        ? `${item.ticket.key} "${item.ticket.summary}" [${item.ticket.status}${item.ticket.priority ? `, ${item.ticket.priority}` : ''}]`
        : 'No ticket';
      const prs = item.prs.map((pr) => {
        const state = pr.isDraft ? 'draft' : pr.reviewDecision.toLowerCase().replace('_', ' ') || 'open';
        const failing = blockingFailures(pr.failedChecks).length;
        const ci = failing > 0 ? `, ${failing} failing checks` : '';
        const approved = pr.approvedBefore.length > 0 ? `, approved before by ${pr.approvedBefore.join(', ')}` : '';
        const size = pr.effort ? `, ${sizeText(pr.effort)}` : '';
        return `#${pr.number} "${pr.title}" (${state}${ci}${approved}${size})`;
      });
      const said = item.prs.flatMap((pr) => pr.latestComments.map((comment) =>
        `  - ${comment.mine ? 'My latest comment' : `Latest from ${comment.author}`} on #${pr.number} (${comment.at.slice(0, 10)}): "${comment.body}"`));
      prs.push(...(item.merged ?? []).map((pr) => `#${pr.number} "${pr.title}" (merged ${pr.mergedAt.slice(0, 10)})`));
      lines.push(`- ${ticket}${prs.length > 0 ? `: ${prs.join('; ')}` : ''}`);
      lines.push(...said);
    }
  }
  lines.push('', '## PR hygiene');
  pushFlags('hygiene');
  if (board.team.length > 0) {
    lines.push('', "## Teammates' tickets on my epics");
    for (const group of board.team) {
      for (const ticket of group.tickets) {
        lines.push(`- ${ticket.key} "${ticket.summary}" [${ticket.status}, ${ticket.assignee ?? 'unassigned'}]`);
      }
    }
  }
  if (board.errors.length > 0) {
    lines.push('', '## Missing data');
    for (const error of board.errors) {
      lines.push(`- ${error.source}: ${error.message}`);
    }
  }
  return lines.join('\n');
}

// A request steers one answer. It may give feedback on the previous answer, so that answer comes along.

export interface NextRequest {
  ask: string;
  previous?: string;
}

export function nextPrompt(board: Board, today: Date, notes: string, todos: Todo[] = [], request?: NextRequest): string {
  const notesSection = notes ? `\nThe engineer's own notes, which override the guidance above:\n${notes}\n` : '';
  const previousSection = request?.previous ? `\nYour previous answer:\n<previous>\n${request.previous}\n</previous>\n` : '';
  const requestSection = request ? `${previousSection}\nThe engineer's request for this answer, which overrides everything above. It may be feedback on the previous answer:\n<request>\n${request.ask}\n</request>\n` : '';
  return `You help a software engineer decide what to work on next. Today is ${today.toDateString()}.

Below is their dashboard: their own to-dos, what needs them, what waits on others, their tickets with
linked PRs, PR hygiene problems, and teammates' tickets on the same epics.

Recommend the three things to do next, most important first. Weigh unblocking other people
(review requests, QA, feedback) above starting new work, and failing checks on PRs in review above
drafts. Items marked [DNM] or "do not merge" are proofs of concept, so their failing checks matter
less. Group small chores, such as hygiene fixes, into one item.

Write a Markdown numbered list. Start each item with the PR number, ticket key or to-do, then say
what to do and why in one short sentence of about 25 words. The first time you mention a PR or
ticket, give its title after the number, like #123 "Fix the login bug" or ABC-45 "Add CSV export".
After that the number alone is enough. Don't repeat what the board already shows, such as ages and
reviewer lists, unless it is the reason. No preamble and no closing summary.

Only failing checks that block merging are listed. Don't mention any others.

Review requests and PRs carry a size, such as "size S: 80 changed lines in 3 files". Use it to
pick: a small review that unblocks someone is a quick win to start with, and a large one needs a
longer slot. Quote the size only when it is the reason.

Read the latest comments on each PR. If my latest comment says a PR is on hold, parked or waiting on
something, don't suggest working on it.
${notesSection}${requestSection}
${describeBoard(board, todos)}`;
}
