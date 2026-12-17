import { cornerScene, timeOfDay } from './scene.js';

const board = document.getElementById('board');
const jumpBar = document.getElementById('jump');
const updated = document.getElementById('updated');
const refreshButton = document.getElementById('refresh');

const POLL_MS = 60_000;
const BUSY_POLL_MS = 3_000;

let latest = null;
let pollTimer;

// A board fetched before the click doesn't know about the refresh, so the page tracks its own.

let refreshPending = false;

// Builds DOM nodes. Text always goes through text nodes, so fetched titles can't inject HTML.

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) {
      continue;
    }
    if (key === 'class') {
      node.className = value;
    } else if (key.startsWith('on')) {
      node.addEventListener(key.slice(2), value);
    } else {
      node.setAttribute(key, value === true ? '' : value);
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child !== undefined && child !== null && child !== false) {
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
  }
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

// One symbol from the icon sheet.

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `/icons.svg#${name}`);
  svg.append(use);
  return svg;
}

function link(href, text, attrs = {}) {
  return href ? h('a', { href, target: '_blank', rel: 'noopener', ...attrs }, text) : h('span', attrs, text);
}

function ago(iso) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) {
    return 'just now';
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

// A round picture with the name on hover. Without a picture, or when it fails to load, the
// person's initial stands in.

function initial(name) {
  return h('span', { class: 'avatar initial', title: name }, (name.match(/[A-Za-z0-9]/)?.[0] ?? '?').toUpperCase());
}

// The board rebuilds on every poll, and GitHub serves avatars through an uncached redirect. A new
// <img>, or even a copy of a loaded one, paints blank for a moment, so render hands the loaded
// pictures from the old board to the new one.

let avatarPool = new Map();

function poolAvatars() {
  avatarPool = new Map();
  for (const img of board.querySelectorAll('img.avatar')) {
    if (img.complete && img.naturalWidth > 0) {
      avatarPool.set(img.getAttribute('src'), [...(avatarPool.get(img.getAttribute('src')) ?? []), img]);
    }
  }
}

function avatar(person) {
  if (!person.avatarUrl?.startsWith('https://')) {
    return initial(person.name);
  }
  const reused = avatarPool.get(person.avatarUrl)?.pop();
  if (reused) {
    reused.title = person.name;
    return reused;
  }
  const img = h('img', { class: 'avatar', src: person.avatarUrl, alt: '', title: person.name, referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(initial(person.name)), { once: true });
  return img;
}

function avatars(people) {
  const unique = [...new Map(people.map((person) => [person.name, person])).values()];
  return unique.length > 0 && h('span', { class: 'avatars' }, unique.map(avatar));
}

// A title cut to one line, with the full title on hover and tags like DNM as pills.

function titleLine(short, full) {
  return [
    short.tags.map((tag) => h('span', { class: 'pill tag' }, tag)),
    h('span', { class: 'title', title: full }, short.text),
  ];
}

// A size bucket with the estimated review time. The numbers behind it are on hover.

function effortChip(effort) {
  if (!effort) {
    return false;
  }
  const detail = `About ${effort.minutes} min to review: ${effort.lines} changed lines in ${effort.files} files, not counting ignored paths.`;
  return h('span', { class: `pill effort effort-${effort.bucket}`, title: detail }, `${effort.bucket} · ${effort.minutes} min`);
}

// Several flags on one PR or ticket read better as one row.

function groupFlags(flags) {
  const rows = new Map();
  for (const flag of flags) {
    const row = rows.get(flag.url) ?? { label: flag.label, url: flag.url, title: flag.title, short: flag.short, flags: [], people: [] };
    row.effort ??= flag.effort;
    row.people.push(...(flag.people ?? []));
    row.flags.push(flag);
    rows.set(flag.url, row);
  }
  return [...rows.values()];
}

// Ticket keys and PR numbers in the text link. Stale work shows as a chip that warms from amber to
// red the longer it sits.

function flagText(flag) {
  const text = linkRefs(flag.text);
  return flag.heat ? h('span', { class: `age heat-${flag.heat}` }, text) : text;
}

const FOLDS_KEY = 'work-corner.folds';

// Which sections and epics are open, by id. The board rebuilds on every poll, so the state lives
// in localStorage rather than the DOM.

function readFolds() {
  try {
    return JSON.parse(localStorage.getItem(FOLDS_KEY)) ?? {};
  } catch {
    return {};
  }
}

const FOLD_MS = 250;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

// Slides the body between its full height and zero. The top padding slides too, or the body
// would stall at the padding's height and then snap shut. A closing body stays rendered until the
// slide ends, and the last frame holds until the details closes, so the full body never flashes.

function slide(details, body) {
  const opening = !details.open;
  if (opening) {
    details.open = true;
  }
  if (reduceMotion.matches) {
    details.open = opening;
    return;
  }
  const full = { height: `${body.scrollHeight}px`, paddingTop: getComputedStyle(body).paddingTop, opacity: 1 };
  const shut = { height: '0px', paddingTop: '0px', opacity: 0 };
  body.style.overflow = 'hidden';
  const animation = body.animate(opening ? [shut, full] : [full, shut], { duration: FOLD_MS, easing: 'ease-in-out', fill: 'forwards' });
  animation.onfinish = () => {
    details.open = opening;
    animation.cancel();
    body.style.overflow = '';
  };
}

// A section or epic that collapses to its heading. Clicking the heading slides it open or shut.

function fold(id, className, heading, body, openByDefault = true) {
  const content = h('div', { class: 'fold-body' }, body);
  const summary = h('summary', {}, heading);
  const details = h('details', { id: `fold-${id}`, class: `fold ${className}`, open: readFolds()[id] ?? openByDefault }, summary, content);
  summary.addEventListener('click', (event) => {
    if (event.target.closest('a, button')) {
      return;
    }
    event.preventDefault();
    slide(details, content);
  });
  details.addEventListener('toggle', () => {
    localStorage.setItem(FOLDS_KEY, JSON.stringify({ ...readFolds(), [id]: details.open }));
  });
  return details;
}

const REASONS = {
  todo: 'To-dos',
  'review-request': 'Review requests',
  'changes-requested': 'Changes requested',
  approved: 'Approved',
  'new-feedback': 'New feedback',
  'ci-failing': 'Failing checks',
  'ticket-pr-mismatch': 'Ticket and PR disagree',
  stale: 'Stale',
};
const HIDDEN_KEY = 'work-corner.hidden-reasons';

function hiddenReasons() {
  try {
    return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY)) ?? []);
  } catch {
    return new Set();
  }
}

function toggleReason(rule) {
  const hidden = hiddenReasons();
  hidden.has(rule) ? hidden.delete(rule) : hidden.add(rule);
  localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
  render(latest);
}

// One chip per reason that has items, or that is hidden. Clicking a chip hides or shows its items.

function reasonFilter(counts) {
  const hidden = hiddenReasons();
  const rules = Object.keys(REASONS).filter((rule) => hidden.has(rule) || counts[rule] > 0);
  if (rules.length < 2 && hidden.size === 0) {
    return false;
  }
  return h('div', { class: 'reasons', role: 'group', 'aria-label': 'Show or hide reasons' },
    rules.map((rule) => h('button', {
      type: 'button',
      class: `reason${hidden.has(rule) ? ' hidden' : ''}`,
      'aria-pressed': String(!hidden.has(rule)),
      title: hidden.has(rule) ? 'Hidden. Click to show.' : 'Click to hide.',
      onclick: () => toggleReason(rule),
    }, REASONS[rule], h('span', { class: 'reason-count' }, counts[rule] ?? 0))));
}

function visibleNeeds(flags) {
  const hidden = hiddenReasons();
  return flags.filter((flag) => !hidden.has(flag.rule));
}

const SECTION_ICONS = { needs: 'note', waiting: 'hourglass', hygiene: 'broom' };

function flagList(rows) {
  return h('ul', { class: 'flags' }, rows.map((row) =>
    h('li', {},
      h('div', { class: 'head' }, link(row.url, row.label, { class: 'ref', title: row.title }), titleLine(row.short, row.title), effortChip(row.effort), avatars(row.people)),
      h('div', { class: 'texts' }, row.flags.map((flag, index) => [index > 0 && ' · ', flagText(flag)])))));
}

function emptyNote(text, art) {
  return art
    ? h('div', { class: 'empty-art' }, h('img', { src: '/corner-clear.svg', alt: '', width: 120, height: 130 }), h('p', { class: 'muted' }, text))
    : h('p', { class: 'muted' }, text);
}

function flagSection(title, flags, emptyText, className) {
  const rows = groupFlags(flags);
  return fold(className, `panel ${className}`,
    h('h2', {}, icon(SECTION_ICONS[className]), title, h('span', { class: 'count' }, rows.length)),
    rows.length === 0 ? emptyNote(emptyText, false) : flagList(rows));
}

// Open to-dos count as things that need you, like any flag.

function openTodos() {
  return hiddenReasons().has('todo') ? [] : todoState.todos.filter((todo) => !todo.done);
}

function needsCount(flags) {
  return groupFlags(visibleNeeds(flags)).length + openTodos().length;
}

// Your to-dos lead, then the flags. Hidden reasons drop out of the section, the hero count and the
// scene's sticky notes.

function needsSection(flags, fetched) {
  const rows = groupFlags(visibleNeeds(flags));
  const showTodos = !hiddenReasons().has('todo');
  const open = todoState.todos.filter((todo) => !todo.done);
  const done = todoState.todos.filter((todo) => todo.done).sort((a, b) => b.doneAt.localeCompare(a.doneAt));
  const counts = { todo: open.length };
  for (const rule of Object.keys(REASONS).filter((key) => key !== 'todo')) {
    counts[rule] = groupFlags(flags.filter((flag) => flag.rule === rule)).length;
  }
  const total = rows.length + (showTodos ? open.length : 0);
  const filtered = hiddenReasons().size > 0 && Object.entries(counts).some(([rule, count]) => count > 0 && hiddenReasons().has(rule));
  const emptyText = filtered ? 'Nothing else needs you. Your filters hide the rest.' : 'Your corner is clear. Nothing needs you right now.';
  const todos = showTodos ? [...open, ...done] : [];
  return fold('needs', 'panel needs',
    h('h2', {}, icon('note'), 'Needs you', h('span', { class: 'count' }, total)),
    [
      reasonFilter(counts),
      showTodos && h('div', { class: 'todos' },
        todos.length > 0 && h('ul', { class: 'todos-list' }, todos.map(todoRow)),
        todoForm(done.length),
        todoState.error && h('p', { class: 'error' }, todoState.error)),
      rows.length > 0 && flagList(rows),
      total === 0 && emptyNote(emptyText, fetched),
    ]);
}

function reviewState(pr) {
  if (pr.isDraft) {
    return h('span', { class: 'pill draft' }, 'Draft');
  }
  switch (pr.reviewDecision) {
    case 'APPROVED':
      return h('span', { class: 'pill good' }, 'Approved');
    case 'CHANGES_REQUESTED':
      return h('span', { class: 'pill bad' }, 'Changes requested');
    default:
      return h('span', { class: 'pill' }, 'In review');
  }
}

function ciState(pr) {
  if (pr.failedChecks.length > 0) {
    const names = [...new Set(pr.failedChecks.map((check) => check.name))];
    return link(pr.failedChecks[0].url, `✗ ${names.length} failing`, { class: 'ci bad', title: names.join(', ') });
  }
  if (pr.pendingChecks > 0) {
    return h('span', { class: 'ci muted' }, `… ${pr.pendingChecks} running`);
  }
  return h('span', { class: 'ci good' }, '✓');
}

function markers(urls, flagsByUrl) {
  const flags = urls.flatMap((url) => flagsByUrl.get(url) ?? []);
  const needs = flags.filter((flag) => flag.tier === 'needs-you');
  const hygiene = flags.filter((flag) => flag.tier === 'hygiene');
  return [
    needs.length > 0 && h('span', { class: 'marker needs', title: needs.map((flag) => flag.text).join('\n') }, '●'),
    hygiene.length > 0 && h('span', { class: 'marker hygiene', title: hygiene.map((flag) => flag.text).join('\n') }, '◆'),
  ];
}

function prChip(pr, flagsByUrl) {
  return h('div', { class: 'pr' },
    link(pr.url, `#${pr.number}`, { class: 'ref', title: pr.title }),
    titleLine(pr.short, pr.title),
    reviewState(pr),
    effortChip(pr.effort),
    avatars(pr.reviewers),
    ciState(pr),
    pr.sandboxUrl && link(pr.sandboxUrl, 'Sandbox ↗', { class: 'sandbox' }),
    markers([pr.url], flagsByUrl));
}

function mergedChip(pr) {
  return h('div', { class: 'pr merged' },
    link(pr.url, `#${pr.number}`, { class: 'ref', title: pr.title }),
    titleLine(pr.short, pr.title),
    h('span', { class: 'pill merged', title: new Date(pr.mergedAt).toLocaleString() }, 'Merged'));
}

const STAGES = ['Dev', 'Review', 'QA', 'Ready to merge', 'Done'];
const STOPS = [0, 1, 2, 4];

// Four stops from development to done, labeled with the ticket's own status. Passed stops are
// filled and the current one is ringed. A ticket ready to merge has passed QA but not reached done,
// so the last rail fills and no stop is ringed. The track sits at the row's right edge, so tracks
// line up.

function stageTrack(stage, status) {
  return h('span', { class: 'track', title: `${status} (${STAGES[stage]} stage)` },
    h('span', { class: 'track-label' }, status),
    STOPS.map((stop, index) => [
      index > 0 && h('span', { class: `rail${STOPS[index - 1] < stage ? ' passed' : ''}` }),
      h('span', { class: `stop${stop < stage ? ' passed' : ''}${stop === stage ? ' current' : ''}${stage === 4 ? ' done' : ''}`, title: STAGES[stop] }),
    ]));
}

function itemRow(item, flagsByUrl) {
  const { ticket, stage, prs } = item;
  const merged = item.merged ?? [];
  const title = ticket
    ? h('div', { class: 'ticket' },
      link(ticket.url, ticket.key, { class: 'ref' }),
      h('span', { class: 'summary' }, ticket.summary),
      !ticket.assignedToMe && ticket.assignee && h('span', { class: 'person muted' }, avatar({ name: ticket.assignee, avatarUrl: ticket.assigneeAvatar }), `with ${ticket.assignee}`),
      markers([ticket.url], flagsByUrl),
      stageTrack(stage, ticket.status))
    : null;

  // A PR with no ticket is the whole item, so it sits flush instead of under an empty title.

  return h('li', { class: 'item' }, title, prs.length + merged.length > 0 && h('div', { class: title ? 'prs' : 'prs solo' },
    prs.map((pr) => prChip(pr, flagsByUrl)),
    merged.map(mergedChip)));
}

function groupCard(group, flagsByUrl) {
  const heading = group.epic
    ? h('h3', {}, link(group.epic.url, group.epic.key, { class: 'ref' }), ' ', group.epic.summary)
    : h('h3', {}, 'No epic');
  return fold(`epic:${group.epic?.key ?? 'none'}`, 'panel group', heading,
    h('ul', { class: 'items' }, group.items.map((item) => itemRow(item, flagsByUrl))));
}

// Renders the little Markdown Claude writes: numbered and bulleted lists, paragraphs, bold, code
// and links. Everything else stays plain text.

// PR numbers and ticket keys in Claude's answer link to the board's own items, with titles on hover.

function refIndex() {
  const index = new Map();
  for (const group of latest?.groups ?? []) {
    for (const item of group.items) {
      if (item.ticket) {
        index.set(item.ticket.key, { url: item.ticket.url, title: item.ticket.summary });
      }
      for (const pr of [...item.prs, ...(item.merged ?? [])]) {
        index.set(`#${pr.number}`, { url: pr.url, title: pr.title });
      }
    }
  }
  for (const flag of latest?.flags ?? []) {
    index.set(flag.label.replace(/^.*(?=#)/, ''), { url: flag.url, title: flag.title });
  }
  for (const group of latest?.team ?? []) {
    for (const ticket of group.tickets) {
      index.set(ticket.key, { url: ticket.url, title: ticket.summary });
    }
  }
  for (const group of latest?.groups ?? []) {
    if (group.epic) {
      index.set(group.epic.key, { url: group.epic.url, title: group.epic.summary });
    }
  }
  return index;
}

// A ticket the board doesn't hold still links to Jira, at the site the board's own tickets use. Only
// projects the board knows count, so names like UTF-8 stay plain.

function jiraFallback(index) {
  let base = null;
  const projects = new Set();
  for (const [key, ref] of index) {
    const match = ref.url.match(/^(https:\/\/[^/]+\/browse\/)([A-Z][A-Z0-9]+)-\d+$/);
    if (match && key.startsWith(`${match[2]}-`)) {
      base ??= match[1];
      projects.add(match[2]);
    }
  }
  return (key) => (base && projects.has(key.replace(/-\d+$/, '')) ? { url: `${base}${key}` } : null);
}

function linkRefs(text) {
  const index = refIndex();
  const fallback = jiraFallback(index);
  const nodes = [];
  let last = 0;
  for (const match of text.matchAll(/#\d+|(?<![A-Za-z0-9])[A-Z][A-Z0-9]+-\d+/g)) {
    const ref = index.get(match[0]) ?? (match[0].startsWith('#') ? null : fallback(match[0]));
    if (!ref) {
      continue;
    }
    nodes.push(text.slice(last, match.index), link(ref.url, match[0], { title: ref.title }));
    last = match.index + match[0].length;
  }
  nodes.push(text.slice(last));
  return nodes;
}

// Plain stretches go through `plain`, which links references. Links get `linkAttrs`.

function inline(text, plain = linkRefs, linkAttrs = {}) {
  const nodes = [];
  const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:[^)\s]+)\)|~~([^~]+)~~|(?<![*\w])\*([^*\s][^*]*)\*(?![*\w])/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    nodes.push(plain(text.slice(last, match.index)));
    if (match[1]) {
      nodes.push(h('strong', {}, plain(match[1])));
    } else if (match[2]) {
      nodes.push(h('code', {}, match[2]));
    } else if (match[3]) {
      nodes.push(link(match[4], match[3], linkAttrs));
    } else if (match[5]) {
      nodes.push(h('s', {}, plain(match[5])));
    } else {
      nodes.push(h('em', {}, plain(match[6])));
    }
    last = match.index + match[0].length;
  }
  nodes.push(plain(text.slice(last)));
  return nodes;
}

function markdown(text) {
  const blocks = [];
  let list = null;
  for (const line of text.split('\n')) {
    const item = line.match(/^\s*(\d+\.|[-*])\s+(.*)$/);
    if (item) {
      const tag = item[1].endsWith('.') ? 'ol' : 'ul';
      if (!list || list.tagName.toLowerCase() !== tag) {
        list = h(tag, { class: 'md-list' });
        blocks.push(list);
      }
      list.append(h('li', {}, inline(item[2])));
    } else if (line.trim()) {
      list = null;
      blocks.push(h('p', {}, inline(line.replace(/^#+\s*/, ''))));
    }
  }
  return blocks;
}

// Your own to-dos live on the server, next to the config. The draft lives here, so a poll's
// re-render doesn't wipe what you're typing.

let todoState = { todos: [], draft: '', error: '', editing: null };

async function changeTodo(action) {
  try {
    const response = await fetch('/api/todos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(action),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error ?? response.statusText);
    }
    todoState = { ...todoState, todos: data.todos, error: '', draft: action.type === 'add' ? '' : todoState.draft };
  } catch (error) {
    todoState = { ...todoState, error: error.message };
  }
  render(latest);
}

async function loadTodos() {
  const response = await fetch('/api/todos');
  todoState = { ...todoState, todos: (await response.json()).todos };
  if (latest) {
    render(latest);
  }
}

// Clicking an open to-do's text edits it in place. Enter or leaving the box saves, and Escape
// cancels. A board rebuild removes the box, and that must not count as leaving it.

let rendering = false;

function startEdit(todo) {
  todoState = { ...todoState, editing: { id: todo.id, text: todo.text } };
  render(latest);
  const input = document.getElementById('todo-edit');
  input?.focus();
  input?.select();
}

function finishEdit(save) {
  const { editing } = todoState;
  if (!editing || rendering) {
    return;
  }
  todoState = { ...todoState, editing: null };
  const original = todoState.todos.find((todo) => todo.id === editing.id);
  if (save && editing.text.trim() && editing.text.trim() !== original?.text) {
    changeTodo({ type: 'edit', id: editing.id, text: editing.text });
  } else {
    render(latest);
  }
}

// To-dos render inline Markdown. Bare links show short, like the rest of the board: a ticket as its
// key, a PR as "repo #n", anything else without its scheme. Board items get their titles on hover.
// Editing shows the full text.

// Links open without starting an edit or a row drag.

const TODO_LINK = { draggable: 'false', onclick: (event) => event.stopPropagation() };

function shortUrl(url) {
  const ticket = url.match(/\/browse\/([A-Z][A-Z0-9]+-\d+)\/?$/);
  if (ticket) {
    return ticket[1];
  }
  const pr = url.match(/^https?:\/\/github\.com\/[^/]+\/([^/]+)\/(?:pull|issues)\/(\d+)\/?(?:[?#].*)?$/);
  return pr ? `${pr[1]} #${pr[2]}` : url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
}

function todoLinks(text) {
  const titles = new Map([...refIndex().values()].map((ref) => [ref.url, ref.title]));
  const nodes = [];
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+?(?=[.,;:!?)\]]*(?:\s|$))/g)) {
    const url = match[0];
    nodes.push(text.slice(last, match.index), link(url, shortUrl(url), {
      ...TODO_LINK, class: 'ref', title: titles.get(url.replace(/[?#].*$/, '').replace(/\/$/, '')) ?? url,
    }));
    last = match.index + url.length;
  }
  nodes.push(text.slice(last));
  return nodes;
}

function todoText(todo) {
  if (todoState.editing?.id === todo.id) {
    return h('input', {
      id: 'todo-edit', type: 'text', class: 'todo-edit', maxlength: 300, value: todoState.editing.text, 'aria-label': 'Edit to-do',
      oninput: (event) => { todoState.editing.text = event.target.value; },
      onkeydown: (event) => {
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.preventDefault();
          finishEdit(event.key === 'Enter');
        }
      },
      onblur: () => finishEdit(true),
    });
  }
  return todo.done
    ? h('span', { class: 'todo-text' }, inline(todo.text, todoLinks, TODO_LINK))
    : h('span', { class: 'todo-text editable', title: 'Click to edit', onclick: () => startEdit(todo) }, inline(todo.text, todoLinks, TODO_LINK));
}

// Open to-dos reorder by dragging, or by Alt+Up and Alt+Down on the handle. The new order shows at
// once and saves in the background. A poll that lands mid-drag waits, so the row under the pointer
// stays put.

let dragging = null;

function openIds() {
  return todoState.todos.filter((todo) => !todo.done).map((todo) => todo.id);
}

function moveTodo(id, targetIndex) {
  const ids = openIds().filter((other) => other !== id);
  ids.splice(Math.max(0, Math.min(targetIndex, ids.length)), 0, id);
  const rank = new Map(ids.map((other, index) => [other, index]));
  todoState = {
    ...todoState,
    todos: [...todoState.todos.filter((todo) => rank.has(todo.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id)),
      ...todoState.todos.filter((todo) => !rank.has(todo.id))],
  };
  render(latest);
  changeTodo({ type: 'reorder', ids });
}

function dropSide(event, row) {
  const box = row.getBoundingClientRect();
  return event.clientY < box.top + box.height / 2 ? 'before' : 'after';
}

function clearDropMarks() {
  document.querySelectorAll('.todo.drop-before, .todo.drop-after').forEach((row) => row.classList.remove('drop-before', 'drop-after'));
}

function dragHandlers(todo) {
  return {
    ondragstart: (event) => {
      dragging = todo.id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', todo.text);
      event.currentTarget.classList.add('dragging');
    },
    ondragover: (event) => {
      if (!dragging || dragging === todo.id) {
        return;
      }
      event.preventDefault();
      clearDropMarks();
      event.currentTarget.classList.add(`drop-${dropSide(event, event.currentTarget)}`);
    },
    ondrop: (event) => {
      event.preventDefault();
      if (!dragging || dragging === todo.id) {
        return;
      }
      const ids = openIds().filter((id) => id !== dragging);
      const index = ids.indexOf(todo.id) + (dropSide(event, event.currentTarget) === 'after' ? 1 : 0);
      const id = dragging;
      dragging = null;
      moveTodo(id, index);
    },
    ondragend: () => {
      dragging = null;
      clearDropMarks();
      render(latest);
    },
  };
}

function moveHandle(todo) {
  const index = openIds().indexOf(todo.id);
  return h('button', {
    type: 'button', id: `todo-move-${todo.id}`, class: 'todo-handle', title: 'Drag to reorder, or Alt+Up and Alt+Down',
    'aria-label': `Move "${todo.text}". Alt+Up and Alt+Down reorder it.`,
    onkeydown: (event) => {
      if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        moveTodo(todo.id, index + (event.key === 'ArrowUp' ? -1 : 1));
      }
    },
  }, '⠿');
}

function todoRow(todo) {
  const movable = !todo.done && todoState.editing?.id !== todo.id;
  return h('li', { class: `todo${todo.done ? ' done' : ''}`, draggable: movable ? 'true' : false, ...(movable ? dragHandlers(todo) : {}) },
    todo.done ? h('span', { class: 'todo-handle placeholder', 'aria-hidden': 'true' }) : moveHandle(todo),
    h('input', { type: 'checkbox', checked: todo.done, 'aria-label': `Done: ${todo.text}`, onchange: () => changeTodo({ type: 'toggle', id: todo.id }) }),
    todoText(todo),
    h('span', { class: 'muted small' }, todo.done ? `done ${ago(todo.doneAt)}` : `added ${ago(todo.createdAt)}`),
    h('button', { type: 'button', class: 'todo-remove', title: 'Remove', 'aria-label': `Remove "${todo.text}"`, onclick: () => changeTodo({ type: 'remove', id: todo.id }) }, '×'));
}

// Open to-dos run oldest first. Done ones sink below them, newest first, until you clear them.

function todoForm(doneCount) {
  return h('form', { class: 'todo-add', onsubmit: (event) => {
    event.preventDefault();
    changeTodo({ type: 'add', text: todoState.draft });
  } },
  h('input', {
    id: 'todo-input', type: 'text', maxlength: 300, value: todoState.draft, 'aria-label': 'New to-do',
    placeholder: 'Add a to-do',
    oninput: (event) => { todoState.draft = event.target.value; },
  }),
  h('button', { type: 'submit' }, 'Add'),
  doneCount > 0 && h('button', { type: 'button', class: 'todo-clear', onclick: () => changeTodo({ type: 'clear-done' }) }, `Clear ${doneCount} done`));
}

// Past answers page with the arrows, or with Left and Right when focus isn't in a text box. `shown`
// is an index into the history, and null follows the latest answer. The request box is optional and
// can give feedback on the answer being shown.

let nextState = { history: [], thinking: false, shown: null, draft: '', error: null };

function shownAnswer() {
  const { history, shown } = nextState;
  return history[shown ?? history.length - 1] ?? null;
}

function showAnswer(index) {
  const last = nextState.history.length - 1;
  if (index < 0 || index > last) {
    return;
  }
  nextState = { ...nextState, shown: index === last ? null : index };
  render(latest);
}

function answerPager() {
  const { history, shown } = nextState;
  if (history.length < 2) {
    return false;
  }
  const index = shown ?? history.length - 1;
  return h('span', { class: 'pager' },
    h('button', { type: 'button', class: 'pager-step', 'aria-label': 'Older answer', disabled: index === 0, onclick: () => showAnswer(index - 1) }, '‹'),
    h('span', { class: 'muted small' }, `${index + 1} of ${history.length}`),
    h('button', { type: 'button', class: 'pager-step', 'aria-label': 'Newer answer', disabled: index === history.length - 1, onclick: () => showAnswer(index + 1) }, '›'));
}

function nextSection() {
  const { thinking, draft, error } = nextState;
  const next = shownAnswer();
  const label = thinking ? 'Thinking…' : next ? 'Ask again' : 'Suggest what to do next';
  const form = h('form', { class: 'next-ask', onsubmit: (event) => { event.preventDefault(); askNext(); } },
    h('input', {
      id: 'next-ask', type: 'text', maxlength: 1000, value: draft, disabled: thinking,
      placeholder: next ? 'Optional: steer the answer' : 'Optional: anything to focus on',
      'aria-label': 'Optional request for Claude',
      oninput: (event) => { nextState.draft = event.target.value; },
    }),
    h('button', { type: 'submit', disabled: thinking }, label));
  return fold('next', 'panel next',
    h('h2', {}, icon('bulb'), 'What next', next && h('span', { class: 'muted small' }, `written ${ago(next.at)}`), h('span', { class: 'spacer' }), answerPager()),
    [
      next?.ask && h('p', { class: 'next-asked muted small' }, 'You asked: ', next.ask),
      next ? h('div', { class: 'md' }, markdown(next.text)) : h('p', { class: 'muted' }, 'Ask Claude to read this board and suggest where to start.'),
      error && h('p', { class: 'next-error' }, `Claude could not answer: ${error}`),
      form,
    ]);
}

async function askNext() {
  const about = shownAnswer()?.at;
  nextState = { ...nextState, thinking: true, error: null };
  render(latest);
  try {
    const response = await fetch('/api/next', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ask: nextState.draft, about }),
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error ?? response.statusText);
    }
    nextState = { ...nextState, history: data.history, thinking: false, shown: null, draft: '' };
  } catch (error) {
    nextState = { ...nextState, thinking: false, error: error.message };
  }
  render(latest);
}

async function loadNext() {
  const response = await fetch('/api/next');
  const data = await response.json();
  nextState = { ...nextState, history: data.history, thinking: data.thinking };
  if (latest) {
    render(latest);
  }
}

document.addEventListener('keydown', (event) => {
  const typing = event.target.closest?.('input, textarea, select, [contenteditable]');
  if (typing || event.altKey || event.ctrlKey || event.metaKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) {
    return;
  }
  const index = nextState.shown ?? nextState.history.length - 1;
  const target = index + (event.key === 'ArrowLeft' ? -1 : 1);
  if (nextState.history.length > 1 && target >= 0 && target < nextState.history.length) {
    event.preventDefault();
    showAnswer(target);
  }
});

// The server checks GitHub for a newer Work Corner every few hours. The banner offers the update,
// and "Later" hides it until a newer one lands. After an update the server restarts, and the page
// reloads once the new version answers.

const DISMISSED_KEY = 'work-corner.update-dismissed';
const UPDATE_POLL_MS = 30 * 60_000;
const RESTART_WAIT_MS = 90_000;

let updateState = { info: null, phase: null, message: null };

function setUpdate(changes) {
  updateState = { ...updateState, ...changes };
  if (latest) {
    render(latest);
  }
}

async function loadUpdate() {
  try {
    const response = await fetch('/api/update');
    if (response.ok) {
      setUpdate({ info: await response.json() });
    }
  } catch {
    // The board's own poll reports an unreachable server.
  }
}

async function waitForVersion(oldVersion) {
  const deadline = Date.now() + RESTART_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    try {
      const info = await (await fetch('/api/update')).json();
      if (info.version !== oldVersion) {
        location.reload();
        return;
      }
    } catch {
      // Still restarting.
    }
  }
  setUpdate({ phase: null, message: "Work Corner was updated but didn't come back. Check the terminal or log it runs in, then start it again." });
}

async function runUpdate() {
  const oldVersion = updateState.info?.version;
  setUpdate({ phase: 'updating', message: null });
  try {
    const response = await fetch('/api/update', { method: 'POST' });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error ?? response.statusText);
    }
    if (!data.restarting) {
      setUpdate({ phase: null, message: 'Updated. Restart Work Corner to load the new version.' });
      return;
    }
    setUpdate({ phase: 'restarting' });
    await waitForVersion(oldVersion);
  } catch (error) {
    setUpdate({ phase: null, message: `Could not update: ${error.message}` });
    loadUpdate();
  }
}

function updateBanner() {
  const { info, phase, message } = updateState;
  if (message) {
    return h('section', { class: 'update' }, h('p', {}, message));
  }
  const offered = info && (info.state === 'available' || info.state === 'blocked');
  if (!offered || (!phase && localStorage.getItem(DISMISSED_KEY) === info.latest)) {
    return false;
  }
  const changes = `${info.behind} new ${info.behind === 1 ? 'change' : 'changes'}`;
  const later = h('button', { type: 'button', class: 'link-button', onclick: () => { localStorage.setItem(DISMISSED_KEY, info.latest); render(latest); } }, 'Later');
  const whatsNew = info.commits.length > 0 && h('details', { class: 'update-log' },
    h('summary', {}, "What's new"),
    h('ul', {}, info.commits.map((commit) => h('li', {}, commit.subject || commit.sha))));
  if (info.state === 'blocked') {
    return h('section', { class: 'update' },
      h('div', { class: 'update-head' }, h('p', {}, `A Work Corner update is ready (${changes}), but it can't install itself. ${info.reason}`), h('span', { class: 'spacer' }), later),
      whatsNew);
  }
  const label = phase === 'updating' ? 'Updating…' : phase === 'restarting' ? 'Restarting…' : 'Update';
  return h('section', { class: 'update' },
    h('div', { class: 'update-head' },
      h('p', {}, `A Work Corner update is ready: ${changes}.`),
      h('span', { class: 'spacer' }),
      !phase && later,
      h('button', { type: 'button', disabled: Boolean(phase), onclick: runUpdate }, label)),
    whatsNew);
}

function teamSection(team) {
  if (team.length === 0) {
    return false;
  }
  const count = team.reduce((sum, group) => sum + group.tickets.length, 0);
  return fold('team', 'panel team', h('h2', {}, icon('chairs'), 'Team', h('span', { class: 'count' }, count)),
    team.map((group) => fold(`team-epic:${group.epic.key}`, 'team-epic',
      h('h3', {}, link(group.epic.url, group.epic.key, { class: 'ref' }), ' ', group.epic.summary),
      h('ul', { class: 'items' }, group.tickets.map((ticket) =>
        h('li', { class: 'item' }, h('div', { class: 'ticket' },
          link(ticket.url, ticket.key, { class: 'ref' }),
          h('span', { class: 'summary' }, ticket.summary),
          h('span', { class: `pill status ${ticket.statusCategory}` }, ticket.status),
          ticket.assignee
            ? h('span', { class: 'person muted' }, avatar({ name: ticket.assignee, avatarUrl: ticket.assigneeAvatar }), ticket.assignee)
            : h('span', { class: 'pill unassigned' }, 'Unassigned'),
          h('span', { class: 'muted' }, `updated ${ago(ticket.updatedAt)}`))))))), false);
}

// ?hour=21 previews the scene at another time of day.

function currentHour() {
  const preview = Number(new URLSearchParams(location.search).get('hour'));
  return Number.isInteger(preview) && preview >= 0 && preview < 24 && location.search.includes('hour=') ? preview : new Date().getHours();
}

const GREETINGS = { morning: 'Good morning.', day: 'Good afternoon.', evening: 'Good evening.', night: 'Working late?' };

function stat(count, label, className) {
  return h('button', { type: 'button', class: `stat ${className}`, title: 'Go to this section', onclick: () => jumpTo(className) },
    h('span', { class: 'stat-count' }, count), h('span', { class: 'stat-label' }, label));
}

// Scrolls to a section, opening it first if it's collapsed, and flashes it so the eye lands there.

function jumpTo(id) {
  const target = document.getElementById(`fold-${id}`);
  if (!target) {
    return;
  }
  target.open = true;

  // The sticky header's height changes with the window, so the offset is measured on each jump.

  const top = target.getBoundingClientRect().top + scrollY - document.querySelector('header').offsetHeight - 12;
  scrollTo({ top, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  target.classList.remove('flash');
  void target.offsetWidth;
  target.classList.add('flash');
}

// The header's section links. They carry the same counts as the hero, so the status stays in view
// while you scroll.

function renderJumpBar(data, tier) {
  const workCount = data.groups.reduce((sum, group) => sum + group.items.length, 0);
  const teamCount = data.team.reduce((sum, group) => sum + group.tickets.length, 0);
  const links = [
    ['next', 'What next', null],
    ['needs', 'Needs you', needsCount(tier('needs-you'))],
    ['waiting', 'Waiting', groupFlags(tier('waiting')).length],
    ['work', 'Your work', workCount],
    ['hygiene', 'PR hygiene', groupFlags(tier('hygiene')).length],
    data.team.length > 0 && ['team', 'Team', teamCount],
  ].filter(Boolean);
  jumpBar.replaceChildren(...links.map(([id, label, count]) =>
    h('button', { type: 'button', class: `jump-link ${id}`, onclick: () => jumpTo(id) },
      label, count !== null && h('span', { class: `jump-count${count > 0 ? ' some' : ''}` }, count))));
}

function hero(data, tier) {
  const needs = needsCount(tier('needs-you'));
  const waiting = groupFlags(tier('waiting')).length;
  const hygiene = groupFlags(tier('hygiene')).length;
  const hour = currentHour();
  return h('section', { class: 'hero' },
    cornerScene({ needs, refreshing: data.refreshing, hour }),
    h('div', { class: 'hero-text' },
      h('p', { class: 'greeting' }, GREETINGS[timeOfDay(hour)]),
      h('p', { class: 'muted' }, needs === 0 ? 'Your corner is clear. Nothing needs you.' : `${needs} ${needs === 1 ? 'thing needs' : 'things need'} you today.`),
      h('div', { class: 'stats' },
        stat(needs, 'need you', 'needs'),
        stat(waiting, 'waiting on others', 'waiting'),
        stat(hygiene, 'to tidy', 'hygiene'))));
}

function render(data) {
  latest = data;
  const flagsByUrl = new Map();
  for (const flag of data.flags) {
    flagsByUrl.set(flag.url, [...(flagsByUrl.get(flag.url) ?? []), flag]);
  }

  // A PR waiting on reviewers shows under "Waiting" unless a visible "Needs you" row already lists it.

  const shownNeeds = new Set(visibleNeeds(data.flags.filter((flag) => flag.tier === 'needs-you')).map((flag) => flag.url));
  const tier = (name) => data.flags.filter((flag) => flag.tier === name && !(name === 'waiting' && shownNeeds.has(flag.url)));

  // The board is rebuilt from scratch, so typing in the to-do box would lose focus without this.

  if (dragging) {
    latest = data;
    return;
  }
  const active = document.activeElement;
  const focused = active?.id && /^(todo-(input|edit|move-)|next-ask$)/.test(active.id)
    ? { id: active.id, at: active.selectionStart ?? null }
    : null;
  rendering = true;
  poolAvatars();

  // replaceChildren neither flattens arrays nor skips false, so the list is cleaned first.

  board.replaceChildren(...[
    updateBanner(),
    data.errors.length > 0 && h('section', { class: 'errors' },
      data.errors.map((error) => h('p', {}, h('strong', {}, `${error.source}: `), error.message))),
    hero(data, tier),
    nextSection(),
    h('div', { class: 'columns' },
      needsSection(tier('needs-you'), Boolean(data.fetchedAt)),
      flagSection('Waiting on others', tier('waiting'), 'Nothing is waiting on anyone.', 'waiting')),
    fold('work', 'work', h('h2', { class: 'section-title' }, icon('tray'), 'Your work'),
      data.groups.length === 0
        ? h('div', { class: 'empty-art' },
          h('img', { src: data.fetchedAt ? '/corner-clear.svg' : '/logo.svg', alt: '', width: 120, height: 130 }),
          h('p', { class: 'muted' }, data.fetchedAt ? 'No open work found.' : 'Setting up your corner. The first fetch takes a few seconds…'))
        : data.groups.map((group) => groupCard(group, flagsByUrl))),
    flagSection('PR hygiene', tier('hygiene'), 'Every PR body has what it needs.', 'hygiene'),
    teamSection(data.team),
  ].flat().filter(Boolean));
  rendering = false;
  const input = focused && document.getElementById(focused.id);
  if (input) {
    input.focus();
    if (focused.at !== null) {
      input.setSelectionRange(focused.at, focused.at);
    }
  }
  renderJumpBar(data, tier);

  // Like an inbox, the tab title shows how many things need you.

  const needs = needsCount(tier('needs-you'));
  document.title = needs > 0 ? `Work Corner (${needs})` : 'Work Corner';
  renderStatus();
}

function renderStatus() {
  if (!latest) {
    return;
  }
  const busy = refreshPending || latest.refreshing;
  updated.textContent = busy
    ? 'Refreshing…'
    : latest.fetchedAt ? `Updated ${ago(latest.fetchedAt)}` : 'Not fetched yet';
  refreshButton.disabled = busy;
}

async function load() {
  clearTimeout(pollTimer);
  try {
    const response = await fetch('/api/board');
    if (!response.ok) {
      throw new Error((await response.json()).error ?? response.statusText);
    }
    render(await response.json());
  } catch (error) {
    updated.textContent = `Can't reach the server: ${error.message}`;
  }
  pollTimer = setTimeout(load, latest?.refreshing ? BUSY_POLL_MS : POLL_MS);
}

refreshButton.addEventListener('click', async () => {
  refreshPending = true;
  refreshButton.disabled = true;
  updated.textContent = 'Refreshing…';
  try {
    const response = await fetch('/api/refresh', { method: 'POST' });
    if (!response.ok) {
      throw new Error((await response.json()).error ?? response.statusText);
    }
    const data = await response.json();
    refreshPending = false;
    render(data);
  } catch (error) {
    refreshPending = false;
    updated.textContent = `Refresh failed: ${error.message}`;
    refreshButton.disabled = false;
  }
});

setInterval(renderStatus, 30_000);
setInterval(loadUpdate, UPDATE_POLL_MS);
load();
loadNext();
loadUpdate();
loadTodos();
