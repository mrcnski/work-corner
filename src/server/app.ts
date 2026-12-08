import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';

import { buildBoard } from '../core/board.ts';
import { FIELDS, parseConfig } from '../core/config.ts';
import { nextPrompt } from '../core/next.ts';
import { applyTodoAction, parseTodoAction, type Todo } from '../core/todos.ts';
import type { Snapshot } from '../core/model.ts';
import type { UpdateStatus } from '../core/update.ts';
import { askClaude } from '../sources/claude.ts';
import { applyUpdate, checkForUpdate, currentVersion } from '../sources/git-update.ts';
import { addNext, CACHE_DIR, loadNextHistory, loadSnapshot, saveSnapshot } from './cache.ts';
import { collect } from './collect.ts';
import { CONFIG_PATH, loadConfig, saveConfig } from './config-store.ts';
import { DEMO, demoSnapshot, seedDemo, withoutAvatars } from './demo.ts';
import { RESTART_CODE } from './restart.ts';
import { loadTodos, saveTodos } from './todo-store.ts';

const WEB_DIR = new URL('../web/', import.meta.url);

const STATIC_FILES: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/scene.js': { file: 'scene.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  '/settings': { file: 'settings.html', type: 'text/html; charset=utf-8' },
  '/settings.js': { file: 'settings.js', type: 'text/javascript; charset=utf-8' },
  '/logo.svg': { file: 'logo.svg', type: 'image/svg+xml' },
  '/corner-clear.svg': { file: 'corner-clear.svg', type: 'image/svg+xml' },
  '/icons.svg': { file: 'icons.svg', type: 'image/svg+xml' },
};

if (DEMO) {
  await seedDemo(CONFIG_PATH, CACHE_DIR);
}

// Under the supervisor in main.ts, an update restarts the app with the new code. Run directly, as
// `make dev` does, the app can't restart itself. If the supervisor dies, the app follows, so it
// never holds the port alone.

const REPO_DIR = fileURLToPath(new URL('../../', import.meta.url));
const SUPERVISED = process.env.WORK_CORNER_SUPERVISED === '1';
const VERSION = await currentVersion(REPO_DIR);
const UPDATE_CHECK_MS = 6 * 60 * 60_000;

if (SUPERVISED) {
  process.on('disconnect', () => process.exit(0));
}

let update: { status: UpdateStatus; checkedAt: string | null } = { status: { state: 'off', reason: 'Not checked yet.' }, checkedAt: null };
let updating = false;

async function checkUpdates(): Promise<void> {
  const { config } = await loadConfig();
  if (DEMO || !config.checkForUpdates) {
    update = { status: { state: 'off', reason: DEMO ? 'The demo does not update.' : 'Update checks are off in Settings.' }, checkedAt: null };
    return;
  }
  try {
    update = { status: await checkForUpdate(REPO_DIR), checkedAt: new Date().toISOString() };
  } catch (error) {
    update = { status: { state: 'off', reason: `Could not check for updates: ${error instanceof Error ? error.message : String(error)}` }, checkedAt: new Date().toISOString() };
  }
}

let snapshot: Snapshot | null = await loadSnapshot();
let refreshing: Promise<void> | null = null;
let timer: NodeJS.Timeout | undefined;
let thinking: Promise<void> | null = null;
const MAX_ASK_LENGTH = 1000;

// Concurrent refreshes share one fetch.

function refresh(): Promise<void> {
  refreshing ??= (async () => {
    try {
      const { config } = await loadConfig();
      snapshot = DEMO ? demoSnapshot(new Date()) : await collect(config, snapshot);
      await saveSnapshot(snapshot);
    } finally {
      refreshing = null;
      await scheduleRefresh();
    }
  })();
  return refreshing;
}

async function scheduleRefresh(): Promise<void> {
  clearTimeout(timer);
  const { config } = await loadConfig();
  timer = setTimeout(() => void refresh().catch(logError), config.refreshMinutes * 60_000);
}

function logError(error: unknown): void {
  console.error(new Date().toISOString(), error);
}

async function currentBoard() {
  const { config, errors } = await loadConfig();
  const board = { ...buildBoard(snapshot, config, errors, new Date()), refreshing: refreshing !== null };
  return DEMO ? withoutAvatars(board) : board;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const { config: startConfig } = await loadConfig();
const HOSTS = new Set([`localhost:${startConfig.port}`, `127.0.0.1:${startConfig.port}`]);

// A DNS rebinding attack points another site's name at 127.0.0.1, so its pages could read the board
// and change settings, including the commands the server runs. Such requests carry that site's
// name in the Host header.

function isLocalHost(req: IncomingMessage): boolean {
  return HOSTS.has(req.headers.host ?? '');
}

// Any web page can send requests to localhost, so writes must come from this app's own pages.

function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  return origin !== undefined && origin === `http://${req.headers.host}`;
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

// Changes run one at a time, so two quick clicks can't both read the file and lose one change.

let todoChanges: Promise<unknown> = Promise.resolve();

function changeTodos(action: unknown): Promise<{ todos: Todo[] } | { error: string }> {
  const change = todoChanges.then(async () => {
    const parsed = parseTodoAction(action);
    if (!parsed) {
      return { error: 'Unknown to-do change.' };
    }
    const result = applyTodoAction(await loadTodos(), parsed, new Date(), () => crypto.randomUUID());
    if ('todos' in result) {
      await saveTodos(result.todos);
    }
    return result;
  });
  todoChanges = change.catch(() => undefined);
  return change;
}

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

const routes: Record<string, Handler> = {
  'GET /api/board': async (_req, res) => {
    sendJson(res, 200, await currentBoard());
  },
  'POST /api/refresh': async (_req, res) => {
    await refresh();
    sendJson(res, 200, await currentBoard());
  },
  'GET /api/next': async (_req, res) => {
    sendJson(res, 200, { history: await loadNextHistory(), thinking: thinking !== null });
  },

  // Asking Claude takes a while, so a second click waits for the first answer instead of paying
  // for another. The optional `ask` steers the answer, and `about` names the answer it may give
  // feedback on.

  'POST /api/next': async (req, res) => {
    const body = await readBody(req) as { ask?: unknown; about?: unknown };
    const ask = typeof body.ask === 'string' ? body.ask.trim().slice(0, MAX_ASK_LENGTH) : '';
    thinking ??= (async () => {
      try {
        const { config } = await loadConfig();
        const history = await loadNextHistory();
        const previous = history.find((answer) => answer.at === body.about) ?? history.at(-1);
        const prompt = nextPrompt(await currentBoard(), new Date(), config.claude.notes, await loadTodos(),
          ask ? { ask, previous: previous?.text } : undefined);
        const text = await askClaude(config, prompt);
        await addNext({ at: new Date().toISOString(), text, ...(ask ? { ask } : {}) });
      } finally {
        thinking = null;
      }
    })();
    await thinking;
    sendJson(res, 200, { history: await loadNextHistory(), thinking: false });
  },
  'GET /api/update': async (_req, res) => {
    sendJson(res, 200, { version: VERSION, supervised: SUPERVISED, updating, checkedAt: update.checkedAt, ...update.status });
  },

  // Fast-forwards the checkout, then restarts on the new code once the reply is out.

  'POST /api/update': async (_req, res) => {
    if (updating) {
      sendJson(res, 409, { error: 'An update is already running.' });
      return;
    }
    updating = true;
    try {
      await applyUpdate(REPO_DIR);
    } catch (error) {
      updating = false;
      await checkUpdates();
      sendJson(res, 409, { error: error instanceof Error ? error.message : String(error) });
      return;
    }
    if (!SUPERVISED) {
      updating = false;
      await checkUpdates();
      sendJson(res, 200, { restarting: false });
      return;
    }
    res.on('finish', () => {
      server.close();
      server.closeAllConnections();
      setTimeout(() => process.exit(RESTART_CODE), 100);
    });
    sendJson(res, 200, { restarting: true });
  },
  'GET /api/todos': async (_req, res) => {
    sendJson(res, 200, { todos: await loadTodos() });
  },
  'POST /api/todos': async (req, res) => {
    const result = await changeTodos(await readBody(req));
    sendJson(res, 'error' in result ? 400 : 200, result);
  },
  'GET /api/config': async (_req, res) => {
    const { config, errors } = await loadConfig();
    sendJson(res, 200, { config, errors, fields: FIELDS, path: CONFIG_PATH });
  },

  // Unlike loading, saving refuses invalid values rather than falling back to defaults, so a typo
  // never silently overwrites a setting.

  'PUT /api/config': async (req, res) => {
    const { config, errors } = parseConfig(await readBody(req));
    if (errors.length > 0) {
      sendJson(res, 400, { errors });
      return;
    }
    await saveConfig(config);
    await scheduleRefresh();
    void checkUpdates().catch(logError);
    sendJson(res, 200, { config, errors: [] });
  },
};

const server = createServer((req, res) => {
  if (!isLocalHost(req)) {
    res.writeHead(421).end('Open Work Corner at localhost.');
    return;
  }
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  const handler = routes[`${req.method} ${path}`];
  if (handler) {
    if (req.method !== 'GET' && !isSameOrigin(req)) {
      sendJson(res, 403, { error: 'Cross-origin requests are not allowed.' });
      return;
    }
    handler(req, res).catch((error: unknown) => {
      logError(error);
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
    });
    return;
  }
  const asset = req.method === 'GET' ? STATIC_FILES[path] : undefined;
  if (!asset) {
    res.writeHead(404).end('Not found');
    return;
  }
  readFile(new URL(asset.file, WEB_DIR))
    .then((content) => {
      res.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-store' });
      res.end(content);
    })
    .catch((error: unknown) => {
      logError(error);
      res.writeHead(500).end('Could not read the page.');
    });
});

server.listen(startConfig.port, '127.0.0.1', () => {
  console.log(`Work Corner${DEMO ? ' demo' : ''} is running at http://localhost:${startConfig.port}`);
});
void refresh().catch(logError);

// The first check waits a little, so it doesn't compete with the first fetch.

setTimeout(() => void checkUpdates().catch(logError), 10_000);
setInterval(() => void checkUpdates().catch(logError), UPDATE_CHECK_MS);
