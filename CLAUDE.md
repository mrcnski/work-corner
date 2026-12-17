# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Work Corner: a local web dashboard of the user's open GitHub PRs and Jira tickets, with rules
that flag what needs them. A Node server fetches data on a timer and serves a plain-JavaScript
page on localhost.

Requires Node 24+, which runs the `.ts` sources directly through type stripping. There is no
build step and no runtime dependency. `npm install` only brings tsc and the Node types.

## Building and verifying

```sh
make check     # tsc --noEmit, then node --test
make run       # the server, on the configured port (4477)
make dev       # the server without the supervisor, restarting on every source change
make demo      # made-up sample data on port 4478, with its own config and cache in a temp dir
make doctor    # config, gh login, claude CLI and one full fetch, against real services
```

The page has no tests. Check UI changes in a browser, against `make demo` so no real data shows.
Any headless Chrome or Chromium can take a screenshot:

```sh
chrome --headless=new --window-size=1300,2000 --screenshot=shot.png http://localhost:4478/
```

The README screenshots in `docs/screenshots/` come from the demo. Retake them after visible
changes.

## Architecture

Three layers, and the split matters:

- **`src/core/`** is pure: no I/O, no `process`, no clock. It normalizes raw `gh` and Jira
  output, links PRs to tickets, evaluates rules and builds the board. It is the only layer the
  tests cover, so new logic worth testing goes here. Functions take `now` as an argument.
- **`src/sources/`** talks to the outside: the `gh` CLI, the Jira REST API, the token command and
  the `claude` CLI.
- **`src/server/`** holds state: the config file, the snapshot cache, refresh scheduling and the
  HTTP routes.

`src/web/` is the browser page, plain ES modules with no build.

Data flow: `collect()` fetches a **Snapshot** (raw data, cached in
`~/.cache/work-corner/snapshot.json`). Every `/api/board` request rebuilds the **Board** from the
snapshot and the current config, so a settings change applies without refetching.

| file | holds |
| --- | --- |
| `core/config.ts` | the Config type, defaults, and `FIELDS`, the one list that drives validation and the "Settings" page |
| `core/rules.ts` | every flag rule and its tier (needs-you, waiting, hygiene) |
| `core/model.ts` | Snapshot, PR-to-ticket linking, epic and team grouping |
| `core/next.ts` | the board-to-text description and the "What next" prompt |
| `server/collect.ts` | one refresh; each source fails on its own |
| `server/main.ts` | a tiny supervisor that runs `app.ts` and restarts it after an update |
| `server/app.ts` | routes, single-flight refresh and Claude calls, the timers, the update check |
| `core/update.ts`, `sources/git-update.ts` | whether the checkout is behind its upstream, and the fast-forward |
| `server/demo.ts` | the demo snapshot and config |

### Gotchas

- Ticket keys come from PR titles and branch names. Branches put `_` after the key, so the key
  pattern uses lookarounds, not `\b`.
- PR templates write headings as `<h2>` as often as `##`. `testingSection` reads both.
- My tickets are two Jira queries: assigned to me, and keys my open PRs name. The second keeps a
  ticket visible after QA takes it over, and `assignedToMe` tells the two apart.
- Jira rejects a whole `key in (...)` query over one nonexistent key. `searchTickets` drops the
  keys the error names and retries.
- Scoped API tokens only work through `api.atlassian.com/ex/jira/<cloudId>`.
- The server binds 127.0.0.1 and answers only a `localhost` or `127.0.0.1` Host header, which
  blocks DNS rebinding. Non-GET routes also require a same-origin `Origin` header, because any web
  page can send requests to localhost. Both matter, because settings name commands the server runs.
- The Jira token comes from `JIRA_API_TOKEN` or `jira.tokenCommand`, never from the config file.
- The page builds DOM through text nodes only (`h()` in `app.js`). Don't introduce `innerHTML`,
  since titles and Claude output are untrusted.
- `replaceChildren` doesn't flatten arrays or skip `false`. Clean the list first.

### Adding a setting

Add it to the `Config` type, `DEFAULT_CONFIG` and `FIELDS` in `core/config.ts`. A test checks
that every field's default matches its type. The "Settings" page picks it up with no other change.

## Conventions

- Commit subjects are conventional-commit style, lowercase, imperative (`feat:`, `fix:`,
  `chore:`, `docs:`, `refactor:`). The body explains the reasoning, not the diff. Trailer:
  `Co-Authored-By: Claude <model> <noreply@anthropic.com>`.
- Logically distinct changes go in separate commits, even when they were developed together.
- Tests use `node:test`, one file per core module, built from the helpers in `test/helpers.ts`.
  Name tests after the behavior they guard.
- Comments explain why, in short sentences, with a blank line around block comments.
- `notes.md` at the repo root is an untracked scratch file.
