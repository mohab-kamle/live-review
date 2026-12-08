// What the overlay draws, all of it inside one shadow root so the app's styles never reach it and
// it never reaches the app's. Every render function rebuilds its own container from the state.
import type {
  Anchor,
  CommentStatus,
  HostDecision,
  Person,
  ReviewComment,
} from '../shared/protocol.ts';
import { LIMITS } from '../shared/protocol.ts';
import { screenPointFor, shownElement } from './geometry.ts';

export type Mode = 'idle' | 'point' | 'comment';

export interface Target {
  page: string;
  selector: string;
  snippet: string;
}

export interface OverlayState {
  me?: Person;
  people: Person[];
  comments: ReviewComment[];
  cursors: Map<string, Anchor>;
  points: Map<string, { page: string; selector: string }>;
  mode: Mode;
  follow: boolean;
  panelOpen: boolean;
  minimised: boolean;
  /** True once this device has been used by touch; changes hints, hides its cursor. */
  touch: boolean;
  connected: boolean;
  composing?: Target;
  notice?: string;
}

export interface OverlayActions {
  join(name: string): void;
  setMode(mode: Mode): void;
  toggleFollow(): void;
  togglePanel(): void;
  toggleMinimised(): void;
  decide(id: string, decision: HostDecision): void;
  sendComment(text: string): void;
  cancelComment(): void;
  showComment(id: string): void;
}

// Custom properties cross into a shadow root, so every one the overlay uses carries its own prefix
// and is set here; an app's --ink or --paper can never restyle it.
export const STYLES = `
:host { all: initial; --lr-ink: #1d2433; --lr-muted: #5b6475; --lr-paper: #fff; --lr-line: #e4e7ec;
  --lr-mist: #f5f6f8; --lr-accent: #c2185b; --lr-accent-tint: #fdeef3; --lr-go: #14652f;
  --lr-go-tint: #e6f4ea; --lr-open: #0d2657; --lr-open-tint: #e8ebf3; --lr-focus: #1d6fb8; }
[hidden] { display: none !important; }
* { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
.layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483646; }
.cursor { position: fixed; left: 0; top: 0; will-change: transform; }
.cursor svg { display: block; }
.tag { display: inline-block; margin: 2px 0 0 10px; padding: 2px 8px; border-radius: 999px;
  color: #fff; font-size: 12px; line-height: 16px; white-space: nowrap; }
.outline { position: fixed; border: 2px solid; border-radius: 4px; }
.outline .tag { position: absolute; top: -22px; left: -2px; margin: 0; }
.pin { position: fixed; pointer-events: auto; width: 26px; height: 26px; margin: -13px 0 0 -13px;
  padding: 0; border-radius: 999px; border: 2px solid #fff; background: var(--lr-ink); color: #fff;
  font-size: 12px; cursor: pointer; box-shadow: 0 1px 4px rgba(0,0,0,.3); }
.pin.new { background: var(--lr-accent); }
.pin.done { background: var(--lr-go); }
.pin.skipped { background: var(--lr-muted); }
.flash { position: fixed; border: 3px solid var(--lr-focus); border-radius: 6px; }
.dock { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: flex;
  flex-direction: column; align-items: flex-end; gap: 8px; color: var(--lr-ink); font-size: 14px;
  max-width: calc(100vw - 32px); }
.card { background: var(--lr-paper); border: 1px solid var(--lr-line); border-radius: 10px;
  box-shadow: 0 6px 24px rgba(20, 24, 31, 0.14); }
.bar { display: flex; align-items: center; gap: 4px; padding: 6px; flex-wrap: wrap; }
button { font: inherit; font-size: 13px; color: inherit; background: transparent; border: 1px solid transparent;
  border-radius: 6px; padding: 6px 10px; cursor: pointer; min-height: 32px; }
button:hover { background: var(--lr-mist); }
button[aria-pressed="true"] { background: var(--lr-accent-tint); color: var(--lr-accent); border-color: currentColor; }
button.primary { background: var(--lr-ink); color: #fff; }
button:focus-visible, textarea:focus-visible, input:focus-visible { outline: 2px solid var(--lr-focus); outline-offset: 2px; }
.people { display: flex; gap: 2px; padding: 0 6px; }
.dot { width: 22px; height: 22px; border-radius: 999px; color: #fff; font-size: 11px;
  display: inline-flex; align-items: center; justify-content: center; }
.status { width: 8px; height: 8px; border-radius: 999px; background: var(--lr-go); margin: 0 4px; }
.status.off { background: var(--lr-accent); }
.panel { width: min(360px, calc(100vw - 32px)); max-height: min(60vh, 520px); overflow: auto; padding: 8px; }
.panel h2 { font-size: 13px; font-weight: 500; margin: 4px 6px 8px; color: var(--lr-muted); }
.list { list-style: none; margin: 0; padding: 0; }
.item { padding: 8px; border-radius: 8px; }
.item + .item { border-top: 1px solid var(--lr-line); }
.item.here { background: var(--lr-mist); }
.meta { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; font-size: 12px; color: var(--lr-muted); }
.text { margin: 4px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.note { font-size: 12px; color: var(--lr-muted); overflow-wrap: anywhere; }
.chip { padding: 1px 8px; border-radius: 999px; font-size: 12px; background: var(--lr-mist); }
.chip.new { background: var(--lr-accent-tint); color: var(--lr-accent); }
.chip.approved, .chip.working { background: var(--lr-open-tint); color: var(--lr-open); }
.chip.done { background: var(--lr-go-tint); color: var(--lr-go); }
.actions { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 4px; }
.form { padding: 12px; display: flex; flex-direction: column; gap: 8px; width: min(320px, calc(100vw - 32px)); }
.form label { font-size: 13px; color: var(--lr-muted); }
textarea, input { font: inherit; font-size: 16px; color: inherit; width: 100%; padding: 8px;
  border: 1px solid #8a93a5; border-radius: 6px; background: #fff; }
textarea { min-height: 80px; resize: vertical; }
.quote { font-size: 12px; color: var(--lr-muted); overflow-wrap: anywhere; }
.notice { padding: 8px 12px; font-size: 13px; }
.mode-hint { font-size: 12px; color: var(--lr-muted); padding: 0 6px; }
@media (max-width: 480px) { .dock { right: 8px; bottom: 8px; max-width: calc(100vw - 16px); } }
`;

export const STATUS_WORDS: Record<CommentStatus, string> = {
  new: 'Waiting for the host',
  approved: 'Approved',
  skipped: 'Skipped',
  working: 'Working…',
  done: 'Done ✓',
};

type Child = Node | string | false | undefined;

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value !== undefined) node.setAttribute(name, value);
  }
  for (const child of children) {
    if (child) node.append(child);
  }
  return node;
}

function button(label: string, onClick: () => void, props: Partial<Record<string, string>> = {}) {
  const node = element('button', { type: 'button', ...props }, label);
  node.addEventListener('click', onClick);
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function arrow(colour: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('viewBox', '0 0 18 18');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M2 2 L16 8 L9 10 L7 16 Z');
  path.setAttribute('fill', colour);
  path.setAttribute('stroke', '#fff');
  path.setAttribute('stroke-width', '1.5');
  svg.append(path);
  return svg;
}

function tag(person: Person): HTMLSpanElement {
  const node = element('span', { class: 'tag' }, person.name);
  node.style.background = person.colour;
  return node;
}

/** Outlines and comment pins for the people and comments on this page. */
export function renderMarks(
  layer: HTMLElement,
  state: OverlayState,
  page: string,
  onPin: (id: string) => void,
): void {
  layer.replaceChildren();
  const byId = new Map(state.people.map((person) => [person.id, person]));
  state.comments.forEach((comment, index) => {
    if (comment.page !== page) return;
    // Resolved afresh on every draw, so a pin finds its element again after the app re-renders.
    const point = screenPointFor({ page, selector: comment.selector, x: 1, y: 0 }, page);
    if (!point) return;
    const pin = button(String(index + 1), () => onPin(comment.id), {
      class: `pin ${comment.status}`,
      'aria-label': `Comment ${index + 1} by ${comment.author}: ${STATUS_WORDS[comment.status]}`,
    });
    pin.style.left = `${Math.min(point.x, innerWidth - 14)}px`;
    pin.style.top = `${Math.max(point.y, 14)}px`;
    layer.append(pin);
  });
  for (const [id, target] of state.points) {
    const person = byId.get(id);
    const shown = target.page === page ? shownElement(target.selector) : null;
    if (!person || !shown) continue;
    const box = shown.getBoundingClientRect();
    const outline = element('div', { class: 'outline' }, tag(person));
    Object.assign(outline.style, {
      left: `${box.left - 3}px`,
      top: `${box.top - 3}px`,
      width: `${box.width + 6}px`,
      height: `${box.height + 6}px`,
      borderColor: person.colour,
    });
    layer.append(outline);
  }
}

/** Where each remote cursor on this page should be, for the glider to move it there. */
export function cursorTargets(
  state: OverlayState,
  page: string,
): Map<string, { point: { x: number; y: number }; key: string; make: () => HTMLElement }> {
  const byId = new Map(state.people.map((person) => [person.id, person]));
  const targets = new Map<
    string,
    { point: { x: number; y: number }; key: string; make: () => HTMLElement }
  >();
  for (const [id, anchor] of state.cursors) {
    const person = byId.get(id);
    const point = person ? screenPointFor(anchor, page) : null;
    if (!person || !point) continue;
    targets.set(id, {
      point,
      key: `${person.name}|${person.colour}`,
      make: () => element('div', { class: 'cursor' }, arrow(person.colour), tag(person)),
    });
  }
  return targets;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((word) => word[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

/** The last stretch of a path, short enough to sit in a badge's tooltip. */
function shortPath(page: string | undefined): string {
  if (!page) return '';
  const parts = page.split('/').filter(Boolean);
  return `/${parts.slice(-2).join('/')}`.slice(0, 30);
}

function peopleList(state: OverlayState): HTMLElement {
  const list = element('div', { class: 'people', role: 'list', 'aria-label': 'Who is here' });
  const seen = new Set<string>();
  for (const person of state.people) {
    // One badge per person, however many tabs of theirs are open.
    if (seen.has(person.id)) continue;
    seen.add(person.id);
    const you = person.id === state.me?.id ? ', you' : '';
    const role = person.role === 'host' ? ' (host)' : '';
    const where = person.page ? ` · ${shortPath(person.page)}` : '';
    const label = `${person.name}${role}${you}${where}`;
    const dot = element('span', {
      class: 'dot',
      role: 'listitem',
      title: label,
      'aria-label': label,
    });
    dot.textContent = initials(person.name);
    dot.style.background = person.colour;
    list.append(dot);
  }
  return list;
}

function modeHint(state: OverlayState): string {
  if (state.mode === 'idle') return '';
  const pick = state.touch ? 'Tap' : 'Click';
  return state.mode === 'point'
    ? `${pick} something to point at it for everyone. Esc to stop.`
    : `${pick} the thing your comment is about (or focus it and press Enter). Esc to stop.`;
}

/** The toolbar: modes, following, the comment list toggle and who is here. */
export function renderBar(bar: HTMLElement, state: OverlayState, actions: OverlayActions): void {
  const pressed = (on: boolean) => String(on);
  const openCount = state.comments.filter((comment) => comment.status !== 'done').length;
  const connection = element('span', {
    class: `status${state.connected ? '' : ' off'}`,
    role: 'img',
    'aria-label': state.connected ? 'Connected' : 'Reconnecting',
    title: state.connected ? 'Connected' : 'Reconnecting…',
  });
  if (state.minimised) {
    bar.replaceChildren(
      connection,
      button(`Review · ${openCount}`, actions.toggleMinimised, {
        'aria-expanded': 'false',
        'data-focus': 'minimise',
        title: 'Show the live-review toolbar',
      }),
    );
    return;
  }
  bar.replaceChildren(
    connection,
    button('Point', () => actions.setMode(state.mode === 'point' ? 'idle' : 'point'), {
      'aria-pressed': pressed(state.mode === 'point'),
      'data-focus': 'point',
      title: state.touch ? 'Point at something' : 'Point at something (or Alt+click)',
    }),
    button('Comment', () => actions.setMode(state.mode === 'comment' ? 'idle' : 'comment'), {
      'aria-pressed': pressed(state.mode === 'comment'),
      'data-focus': 'comment',
      title: state.touch ? 'Comment (or tap and hold anything)' : 'Comment on something',
    }),
    state.me?.role === 'reviewer'
      ? button('Follow host', actions.toggleFollow, {
          'aria-pressed': pressed(state.follow),
          'data-focus': 'follow',
        })
      : '',
    button(`Comments ${openCount}`, actions.togglePanel, {
      'aria-expanded': pressed(state.panelOpen),
      'data-focus': 'panel',
    }),
    peopleList(state),
    button('–', actions.toggleMinimised, {
      'aria-label': 'Minimise the live-review toolbar',
      'aria-expanded': 'true',
      'data-focus': 'minimise',
      title: 'Minimise',
    }),
    state.mode === 'idle' ? '' : element('span', { class: 'mode-hint' }, modeHint(state)),
  );
}

function commentItem(
  comment: ReviewComment,
  index: number,
  context: { isHost: boolean; page: string; actions: OverlayActions },
): HTMLElement {
  const chip = element('span', { class: `chip ${comment.status}` }, STATUS_WORDS[comment.status]);
  const here = comment.page === context.page;
  const where = here ? '' : ` · ${comment.page}`;
  const role = comment.role === 'host' ? ' (host)' : '';
  const item = element(
    'li',
    { class: `item${here ? ' here' : ''}`, 'data-comment': comment.id },
    element('div', { class: 'meta' }, `${index + 1}. ${comment.author}${role}${where}`, chip),
    comment.snippet && element('div', { class: 'quote' }, `On “${comment.snippet}”`),
    element('p', { class: 'text' }, comment.text),
    comment.note && element('div', { class: 'note' }, comment.note),
  );
  const buttons: HTMLElement[] = [];
  if (here) {
    buttons.push(
      button('Show', () => context.actions.showComment(comment.id), {
        'data-focus': `show-${comment.id}`,
        'aria-label': `Show comment ${index + 1} on the page`,
      }),
    );
  }
  if (context.isHost && comment.status === 'new') {
    buttons.push(
      button('Approve', () => context.actions.decide(comment.id, 'approved'), {
        class: 'primary',
        'data-focus': `approve-${comment.id}`,
      }),
      button('Skip', () => context.actions.decide(comment.id, 'skipped'), {
        'data-focus': `skip-${comment.id}`,
      }),
    );
  }
  if (buttons.length > 0) item.append(element('div', { class: 'actions' }, ...buttons));
  return item;
}

/** The comment list, this page's comments highlighted; the host's Approve and Skip on new ones. */
export function renderPanel(
  panel: HTMLElement,
  state: OverlayState,
  context: { page: string; actions: OverlayActions },
): void {
  panel.hidden = !state.panelOpen || state.minimised;
  if (panel.hidden) return;
  const isHost = state.me?.role === 'host';
  const list = element('ol', { class: 'list' });
  state.comments.forEach((comment, index) => {
    list.append(commentItem(comment, index, { isHost, ...context }));
  });
  const heading = state.comments.length
    ? `Comments${isHost ? ' · you approve what the agent works on' : ''}`
    : 'No comments yet';
  panel.replaceChildren(element('h2', {}, heading), list);
}

/** The box for writing a comment on the element that was picked. */
export function renderComposer(
  composer: HTMLElement,
  state: OverlayState,
  actions: OverlayActions,
) {
  composer.hidden = !state.composing;
  if (!state.composing) {
    composer.replaceChildren();
    return;
  }
  const field = element('textarea', {
    id: 'comment-text',
    maxlength: String(LIMITS.text),
    'aria-describedby': 'comment-on',
  });
  const send = () => {
    if (field.value.trim()) actions.sendComment(field.value);
  };
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) send();
    if (event.key === 'Escape') actions.cancelComment();
  });
  composer.replaceChildren(
    element(
      'div',
      { class: 'form', role: 'dialog', 'aria-label': 'New comment' },
      element('label', { for: 'comment-text' }, 'Your comment'),
      element(
        'div',
        { class: 'quote', id: 'comment-on' },
        state.composing.snippet ? `On “${state.composing.snippet}”` : 'On the selected element',
      ),
      field,
      element(
        'div',
        { class: 'actions' },
        button('Send', send, { class: 'primary', title: 'Ctrl+Enter' }),
        button('Cancel', actions.cancelComment),
      ),
    ),
  );
  field.focus();
}

/** Asks for a display name once; it is kept in this browser. */
export function renderNameForm(container: HTMLElement, actions: OverlayActions): void {
  const field = element('input', {
    id: 'review-name',
    maxlength: String(LIMITS.name),
    autocomplete: 'nickname',
    enterkeyhint: 'go',
  });
  const form = element(
    'form',
    { class: 'form', 'aria-label': 'Join the live review' },
    element('label', { for: 'review-name' }, 'Live review: your name, shown to the others here'),
    field,
    element(
      'div',
      { class: 'actions' },
      element('button', { class: 'primary', type: 'submit' }, 'Join'),
    ),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (field.value.trim()) actions.join(field.value.trim());
  });
  container.replaceChildren(form);
  container.hidden = false;
}

export function renderNotice(container: HTMLElement, notice: string | undefined): void {
  container.hidden = !notice;
  container.replaceChildren(
    notice ? element('div', { class: 'notice', role: 'status' }, notice) : '',
  );
}

/** Draws a brief outline round an element, for "Show". */
export function flash(layer: HTMLElement, target: Element): void {
  const box = target.getBoundingClientRect();
  const ring = element('div', { class: 'flash' });
  Object.assign(ring.style, {
    left: `${box.left - 4}px`,
    top: `${box.top - 4}px`,
    width: `${box.width + 8}px`,
    height: `${box.height + 8}px`,
  });
  layer.append(ring);
  setTimeout(() => ring.remove(), 1200);
}
