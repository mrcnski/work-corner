# Work Corner

_What's in your corner today?_

A local dashboard of your open GitHub PRs and Jira tickets, and what each one needs from you. It
runs on your machine, refreshes on a timer, and sends your data nowhere but GitHub, Jira and, when
you ask, Claude.

![The Work Corner board, showing sample data](docs/screenshots/board.png)

## What it shows

- **Your corner:** an illustrated room with one sticky note per thing that needs you. The window
  follows the time of day, and the monitor spins while data refreshes.
- **What next:** on request, Claude reads the board and suggests your next three things. You can add a request or feedback when asking, and page through past answers with the arrows or ← and →.
- **Needs you:** your own to-dos, review requests, requested changes, unanswered feedback, failing
  checks, tickets that disagree with their PRs or were left behind by a merged one, and stale work that warms from amber to red as it
  ages. Hide any reason with a click. To-dos are saved in `~/.config/work-corner/todos.json`.
- **Waiting on others:** PRs in review, tickets in QA, and review requests you answered with a comment, with who has them.
- **Your work:** tickets grouped by epic, each with a progress track and its PRs, review state,
  checks and sandbox link.
- **PR hygiene:** PR bodies missing what reviewers and QA need, such as a testing section, a sandbox
  link or a pitch link.
- **Team:** teammates' open tickets on epics you choose. Optional, and collapsed by default.

![The corner in the morning, evening and at night](docs/screenshots/corner-times.png)

Every check, status name and threshold is a setting, editable on the "Settings" page or in
`~/.config/work-corner/config.json`.

## Set it up

You need Node 24 or later, the [GitHub CLI](https://cli.github.com), and a Jira Cloud account.
"What next" also needs [Claude Code](https://claude.com/claude-code). Open Claude Code in this repo
and paste:

```text
Set up Work Corner for me. Read README.md and CLAUDE.md first.
1. Check that Node 24+ and the gh CLI are installed and that gh is logged in.
2. Ask me which GitHub repos to watch and for my Jira site and email, then write
   ~/.config/work-corner/config.json.
3. Walk me through creating a Jira API token with the read:jira-work scope. Store it in my OS's
   secret store or my password manager, never in a plain-text file, and set jira.tokenCommand to
   the command that prints it. If it's a scoped token, also set jira.cloudId.
4. Run make doctor and fix whatever it reports.
5. Start the server, then ask whether it should start at login. If so, set that up the usual way
   for my OS.
```

## Commands

| Command | Does |
| --- | --- |
| `make run` | Start the server on the configured port (4477 by default) |
| `make demo` | Start it with sample data |
| `make doctor` | Check the config, logins, Jira token and a full fetch |
| `make dev` | Start it, restarting on every source change |
| `make check` | Typecheck and run the tests (run `npm install` once first) |

## Updates

Every six hours Work Corner fetches its upstream branch. When there's something new, a banner
offers to update. "Update" fast-forwards the checkout and restarts the server, and the page reloads.
A checkout with its own commits or uncommitted changes isn't touched; the banner says so instead.
Turn the check off under "Check for updates" in Settings.

If a new version fails to start, the server log names the command that goes back to the previous
one.

## How it works

A small Node server fetches your PRs with `gh` and your tickets from the Jira REST API, caches the
result, and serves a plain-JavaScript page. It listens on 127.0.0.1 only and refuses requests from
other sites. The Jira token comes from the `JIRA_API_TOKEN` environment variable or the token
command, and Work Corner never writes it to disk. There are no runtime dependencies.

## License

[MIT](LICENSE)
