// What the overlay draws, all of it inside one shadow root so the app's styles never reach it and
// it never reaches the app's. Every render function rebuilds its own container from the state.

import { firstWords, mentionAt, splitMentions } from '../shared/mentions.ts';
import type {
  Anchor,
  CommentStatus,
  GoSignal,
  HostDecision,
  Person,
  ReviewComment,
} from '../shared/protocol.ts';
import { LIMITS } from '../shared/protocol.ts';
import { screenPointFor, shownElement } from './geometry.ts';
import { type Pick, selectionSummary } from './selection.ts';

export type Mode = 'idle' | 'point' | 'comment';

/** The element a comment is about: which page, which selector, and what it says. */
export type Target = Pick;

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
  /** The elements the comment being written is about, shared by every tab of this origin. */
  picks: Pick[];
  /** True while a plain tap adds to the selection instead of starting a new one. */
  addMore: boolean;
  /** What is being typed in the composer, kept so a redraw never loses it. */
  draft: string;
  /** The comment being edited, when one is. */
  editing?: string;
  /** What is being typed in the edit box. */
  editText: string;
  /** Where the caret is in the edit box. */
  editCaret: number;
  /** The comment to point out for a moment, after a mention was clicked. */
  highlight?: string;
  /** The comment whose page the reader may open, after a mention was clicked. */
  openPage?: string;
  /** The last time the host told the agent to work. */
  go?: GoSignal;
  /** True while a go the host asked for is on its way to the server. */
  goSending?: boolean;
  /** What the last go said once it went out, shown for a moment. */
  goFeedback?: string;
  /** True when the host wants every approval to send a go on its own. */
  autoGo: boolean;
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
  /** Takes one element out of the selection. */
  dropPick(pick: Pick): void;
  /** Turns the "add another element" mode on and off. */
  toggleAddMore(): void;
  /** Opens the edit box on a comment. */
  startEdit(id: string): void;
  /** Keeps what is being typed in the edit box. */
  editText(id: string, text: string, caret: number): void;
  /** Saves the edited text. */
  saveEdit(id: string, text: string): void;
  /** Closes the edit box. */
  cancelEdit(): void;
  /** Follows a #n in a comment to the comment it names. */
  openMention(number: number): void;
  /** Goes to another page of this origin. */
  openPage(page: string): void;
  /** Tells the agent to work on the approved comments. */
  sendGo(): void;
  /** Turns the automatic go on and off. */
  toggleAutoGo(): void;
  /** Keeps what is being typed in the composer. */
  draft(text: string): void;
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
.outline.pick { border-style: dashed; border-color: var(--lr-accent); }
.outline.pick .tag { background: var(--lr-accent); }
.pin { position: fixed; pointer-events: auto; width: 26px; height: 26px; margin: -13px 0 0 -13px;
  padding: 0; border-radius: 999px; border: 2px solid #fff; background: var(--lr-ink); color: #fff;
  font-size: 12px; cursor: pointer; box-shadow: 0 1px 4px rgba(0,0,0,.3); }
.pin.new { background: var(--lr-accent); }
.pin.done { background: var(--lr-go); }
.pin.skipped { background: var(--lr-muted); }
.flash { position: fixed; border: 3px solid var(--lr-focus); border-radius: 6px; }
.dock { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: flex;
  flex-direction: column; align-items: flex-end; gap: 8px; color: var(--lr-ink); font-size: 14px;
  max-width: calc(100vw - 32px); pointer-events: none; }
/* The dock box is as wide as its widest card; only the cards themselves take clicks. */
.dock > * { pointer-events: auto; }
.finished summary, .sent summary { cursor: pointer; padding: 8px 2px; color: var(--lr-muted, inherit); }
.grip { cursor: grab; touch-action: none; user-select: none; padding: 6px 8px; min-height: 32px;
  color: var(--lr-muted); font-size: 14px; line-height: 1; }
.grip:active { cursor: grabbing; }
.card { background: var(--lr-paper); border: 1px solid var(--lr-line); border-radius: 10px;
  box-shadow: 0 6px 24px rgba(20, 24, 31, 0.14); }
.bar { display: flex; align-items: center; gap: 4px; padding: 6px; flex-wrap: wrap; }
button { font: inherit; font-size: 13px; color: inherit; background: transparent; border: 1px solid transparent;
  border-radius: 6px; padding: 6px 10px; cursor: pointer; min-height: 32px; }
button:hover { background: var(--lr-mist); }
button[aria-pressed="true"] { background: var(--lr-accent-tint); color: var(--lr-accent); border-color: currentColor; }
button.primary { background: var(--lr-ink); color: #fff; }
button:disabled { opacity: .5; cursor: default; }
button:focus-visible, textarea:focus-visible, input:focus-visible { outline: 2px solid var(--lr-focus); outline-offset: 2px; }
.people { display: flex; gap: 2px; padding: 0 6px; }
.dot { width: 22px; height: 22px; border-radius: 999px; color: #fff; font-size: 11px;
  display: inline-flex; align-items: center; justify-content: center; }
.status { width: 8px; height: 8px; border-radius: 999px; background: var(--lr-go); margin: 0 4px; }
.status.off { background: var(--lr-accent); }
.panel { width: min(360px, calc(100vw - 32px)); max-height: min(60vh, 520px); overflow: auto; padding: 8px; }
.panel h2 { font-size: 13px; font-weight: 500; margin: 4px 6px 8px; color: var(--lr-muted); }
.panel-head { display: flex; gap: 6px; padding: 0 6px 8px; }
.list { list-style: none; margin: 0; padding: 0; }
.item { padding: 8px; border-radius: 8px; }
.item + .item { border-top: 1px solid var(--lr-line); }
.item.here { background: var(--lr-mist); }
.item.flash { background: var(--lr-accent-tint); }
.meta { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; font-size: 12px; color: var(--lr-muted); }
.text { margin: 4px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.note { font-size: 12px; color: var(--lr-muted); overflow-wrap: anywhere; }
.chip { padding: 1px 8px; border-radius: 999px; font-size: 12px; background: var(--lr-mist); }
.chip.new { background: var(--lr-accent-tint); color: var(--lr-accent); }
.chip.approved, .chip.working { background: var(--lr-open-tint); color: var(--lr-open); }
.chip.done { background: var(--lr-go-tint); color: var(--lr-go); }
.chip.edited { background: var(--lr-mist); color: var(--lr-muted); }
/* A sent comment says so in words; the dashed edge is the quiet second cue. */
.chip.sent { border: 1px dashed currentColor; padding: 0 7px; }
.go { display: inline-flex; align-items: center; gap: 6px; }
.spinner { width: 12px; height: 12px; border-radius: 999px; border: 2px solid currentColor;
  border-top-color: transparent; animation: lr-spin 800ms linear infinite; }
@keyframes lr-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
.go-status, .go-feedback { font-size: 12px; color: var(--lr-muted); padding: 0 6px 6px; }
.mention { display: inline-block; padding: 0 4px; min-height: 0; font-size: 13px; border-radius: 4px;
  color: var(--lr-open); background: var(--lr-open-tint); border-color: transparent; }
.actions { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 4px; }
.form { padding: 12px; display: flex; flex-direction: column; gap: 8px; width: min(320px, calc(100vw - 32px)); }
.form label { font-size: 13px; color: var(--lr-muted); }
textarea, input { font: inherit; font-size: 16px; color: inherit; width: 100%; padding: 8px;
  border: 1px solid #8a93a5; border-radius: 6px; background: #fff; }
textarea { min-height: 80px; resize: vertical; }
.quote { font-size: 12px; color: var(--lr-muted); overflow-wrap: anywhere; }
.summary { font-size: 12px; color: var(--lr-muted); }
.picks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.pick { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.pick .page { color: var(--lr-muted); overflow-wrap: anywhere; }
.pick .drop { margin-left: auto; padding: 0 8px; min-height: 24px; }
.suggestions { display: flex; flex-direction: column; gap: 2px; }
.suggestion { text-align: left; font-size: 12px; padding: 4px 8px; min-height: 24px; }
.edit { display: flex; flex-direction: column; gap: 6px; margin: 4px 0; }
.edit textarea { min-height: 60px; }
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

/** The handle the toolbar is dragged by. The dock listens for it, so it needs no listener here. */
function grip(): HTMLElement {
  return element(
    'button',
    {
      type: 'button',
      class: 'grip',
      'data-drag-handle': '',
      'data-focus': 'drag',
      'aria-label': 'Move the toolbar',
      title: 'Drag to move it. The arrow keys move it too, and a double-click puts it back.',
    },
    '⠿',
  );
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
  state.comments.forEach((comment) => {
    if (comment.page !== page) return;
    // Resolved afresh on every draw, so a pin finds its element again after the app re-renders.
    const point = screenPointFor({ page, selector: comment.selector, x: 1, y: 0 }, page);
    if (!point) return;
    const pin = button(String(comment.number), () => onPin(comment.id), {
      class: `pin ${comment.status}`,
      'aria-label': `Comment ${comment.number} by ${comment.author}: ${STATUS_WORDS[comment.status]}`,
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
  // Every element the comment being written is about, on this page, keeps its outline.
  state.picks.forEach((pick, index) => {
    if (pick.page !== page) return;
    const shown = shownElement(pick.selector);
    if (!shown) return;
    const box = shown.getBoundingClientRect();
    const outline = element(
      'div',
      { class: 'outline pick' },
      element('span', { class: 'tag' }, String(index + 1)),
    );
    Object.assign(outline.style, {
      left: `${box.left - 3}px`,
      top: `${box.top - 3}px`,
      width: `${box.width + 6}px`,
      height: `${box.height + 6}px`,
    });
    layer.append(outline);
  });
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

/** The local time of a moment, as HH:MM. */
function clockTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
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
  if (state.mode === 'point') {
    const pick = state.touch ? 'Tap' : 'Click';
    return `${pick} something to point at it for everyone. Esc to stop.`;
  }
  if (state.touch) return 'Tap the thing your comment is about (or hold it). Esc to stop.';
  return 'Click the thing your comment is about (or focus it and press Enter). Shift+click adds another. Esc to stop.';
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
      grip(),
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
    grip(),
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

/** What the panel needs to know about one comment: who may edit it, and what it mentions. */
interface PanelContext {
  isHost: boolean;
  page: string;
  actions: OverlayActions;
  /** Every comment by its number, so a #n can be told apart from a plain "#n". */
  byNumber: Map<number, ReviewComment>;
  editing?: string;
  editText: string;
  editCaret: number;
  highlight?: string;
  openPage?: string;
}

/** The text of a comment, with every #n that names a comment turned into a link. */
function commentText(comment: ReviewComment, context: PanelContext): HTMLElement {
  const node = element('p', { class: 'text' });
  for (const part of splitMentions(comment.text, (number) => context.byNumber.has(number))) {
    if (part.number === undefined) {
      node.append(part.text);
      continue;
    }
    const number = part.number;
    node.append(
      button(part.text, () => context.actions.openMention(number), {
        class: 'mention',
        'data-focus': `mention-${number}`,
        'aria-label': `Go to comment ${number}`,
      }),
    );
  }
  return node;
}

/** The inline box for editing a comment, with its own Save and Cancel. */
function editBox(comment: ReviewComment, context: PanelContext): HTMLElement {
  const field = element('textarea', {
    class: 'edit-text',
    maxlength: String(LIMITS.text),
    'aria-label': `Edit comment ${comment.number}`,
    'data-focus': `edit-text-${comment.id}`,
  });
  field.value = context.editText;
  const caret = Math.max(0, Math.min(context.editCaret, field.value.length));
  field.setSelectionRange(caret, caret);
  field.addEventListener('input', () => {
    context.actions.editText(comment.id, field.value, field.selectionStart ?? field.value.length);
  });
  return element(
    'div',
    { class: 'edit' },
    field,
    element(
      'div',
      { class: 'actions' },
      button('Save', () => context.actions.saveEdit(comment.id, field.value), {
        class: 'primary',
        'data-focus': `save-${comment.id}`,
      }),
      button('Cancel', () => context.actions.cancelEdit(), {
        'data-focus': `cancel-edit-${comment.id}`,
      }),
    ),
  );
}

function commentItem(comment: ReviewComment, context: PanelContext): HTMLElement {
  const chip = statusChip(comment);
  const here = comment.page === context.page;
  const where = here ? '' : ` · ${comment.page}`;
  const role = comment.role === 'host' ? ' (host)' : '';
  const item = element(
    'li',
    {
      class: `item${here ? ' here' : ''}${comment.id === context.highlight ? ' flash' : ''}`,
      'data-comment': comment.id,
    },
    element(
      'div',
      { class: 'meta' },
      `#${comment.number} ${comment.author}${role}${where}`,
      chip,
      comment.editedAt ? element('span', { class: 'chip edited' }, 'edited') : '',
    ),
    comment.snippet && element('div', { class: 'quote' }, `On “${comment.snippet}”`),
    context.editing === comment.id ? editBox(comment, context) : commentText(comment, context),
    comment.note && element('div', { class: 'note' }, comment.note),
  );
  const buttons: HTMLElement[] = [];
  if (here) {
    buttons.push(
      button('Show', () => context.actions.showComment(comment.id), {
        'data-focus': `show-${comment.id}`,
        'aria-label': `Show comment ${comment.number} on the page`,
      }),
    );
  }
  if (context.openPage === comment.id) {
    buttons.push(
      button('Open page', () => context.actions.openPage(comment.page), {
        'data-focus': `open-page-${comment.id}`,
        title: `Open ${comment.page}`,
      }),
    );
  }
  const mayEdit = comment.mine === true || context.isHost;
  const editable = comment.status === 'new' || comment.status === 'approved';
  if (mayEdit && editable && context.editing !== comment.id) {
    buttons.push(
      button('Edit', () => context.actions.startEdit(comment.id), {
        'data-focus': `edit-${comment.id}`,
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

/** What Go says when there is nothing it could send. */
export const NOTHING_TO_SEND = 'There is nothing approved to send yet.';

/** Statuses the agent has finished with; they fold away. */
const FINISHED = new Set<ReviewComment['status']>(['done', 'skipped']);

/** True once a comment has gone out to the agent in a go. */
const isSent = (comment: ReviewComment) => comment.sentAt !== undefined;

/**
 * What a comment's status says in the list. A sent comment says so in words as well as in its
 * dashed chip, so nobody has to tell the states apart by colour.
 */
export function statusChip(comment: ReviewComment): HTMLElement {
  if (comment.status === 'working') {
    return element('span', { class: 'chip working sent' }, 'Agent working');
  }
  if (comment.status === 'approved') {
    return isSent(comment)
      ? element('span', { class: 'chip approved sent' }, 'Sent to agent')
      : element('span', { class: 'chip approved' }, 'Approved · not sent yet');
  }
  return element('span', { class: `chip ${comment.status}` }, STATUS_WORDS[comment.status]);
}

/** The approved comments that have not gone out to the agent yet. */
function readyToSend(state: OverlayState): ReviewComment[] {
  return state.comments.filter((comment) => comment.status === 'approved' && !isSent(comment));
}

/** What the dock says while the agent holds comments it has not finished; nothing once it has. */
export function goStatusLine(state: OverlayState): HTMLElement | undefined {
  const held = state.comments.filter((comment) => isSent(comment) && !FINISHED.has(comment.status));
  if (held.length === 0) return undefined;
  const working = held.filter((comment) => comment.status === 'working').length;
  const text = working > 0 ? `Agent working on ${working}` : 'Waiting for the agent…';
  return element('div', { class: 'go-status', role: 'status' }, text);
}

/** The Go button: what it says, and whether it can be pressed, follow the state of the queue. */
function goButton(state: OverlayState, actions: OverlayActions): HTMLElement {
  const ready = readyToSend(state).length;
  const sending = state.goSending === true;
  const node = element('button', {
    type: 'button',
    class: 'primary go',
    'data-focus': 'go',
    disabled: sending || ready === 0 ? '' : undefined,
    title: sending
      ? 'Sending the approved comments to the agent…'
      : ready === 0
        ? NOTHING_TO_SEND
        : 'Tell the agent to work on the approved comments',
  });
  if (sending) {
    node.append(element('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Sending…');
  } else {
    node.append(`Go (${ready} approved)`);
  }
  node.addEventListener('click', () => actions.sendGo());
  return node;
}

/** The host's switch for sending a go on its own after each approval; reviewers never see it. */
function autoGoToggle(state: OverlayState, actions: OverlayActions): HTMLElement {
  return button('Auto go', actions.toggleAutoGo, {
    'aria-pressed': String(state.autoGo),
    'data-focus': 'auto-go',
    title: 'Send a go on its own a moment after you approve a comment',
  });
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
  const byNumber = new Map(state.comments.map((comment) => [comment.number, comment]));
  const list = element('ol', { class: 'list' });
  const sentList = element('ol', { class: 'list' });
  const finishedList = element('ol', { class: 'list' });
  for (const comment of state.comments) {
    const into = FINISHED.has(comment.status) ? finishedList : isSent(comment) ? sentList : list;
    into.append(
      commentItem(comment, {
        isHost,
        byNumber,
        editing: state.editing,
        editText: state.editText,
        editCaret: state.editCaret,
        highlight: state.highlight,
        openPage: state.openPage,
        ...context,
      }),
    );
  }
  const heading = state.comments.length
    ? `Comments${isHost ? ' · you approve what the agent works on' : ''}`
    : 'No comments yet';
  const head: HTMLElement[] = [element('h2', {}, heading)];
  if (isHost) {
    head.push(
      element(
        'div',
        { class: 'panel-head' },
        goButton(state, context.actions),
        autoGoToggle(state, context.actions),
      ),
    );
  }
  if (state.goFeedback) {
    head.push(element('div', { class: 'go-feedback', role: 'status' }, state.goFeedback));
  }
  const status = goStatusLine(state);
  if (status) head.push(status);
  if (state.go) {
    head.push(element('div', { class: 'note' }, `Sent to the agent at ${clockTime(state.go.at)}`));
  }
  panel.replaceChildren(
    ...head,
    list,
    ...sentGroup(sentList, state),
    ...finishedGroup(finishedList, state),
  );
}

/** Whether each folded group is open; kept here because every render rebuilds the panel. */
let sentOpen = false;
let finishedOpen = false;

/** Sent comments the agent has not finished: folded away, so what is still to send stands out. */
function sentGroup(sentList: HTMLElement, state: OverlayState): HTMLElement[] {
  const count = sentList.childElementCount;
  if (count === 0) return [];
  const highlighted = state.comments.find((comment) => comment.id === state.highlight);
  const open = sentOpen || (highlighted !== undefined && isSent(highlighted));
  const group = element(
    'details',
    { class: 'sent' },
    element('summary', {}, `Sent to agent (${count})`),
    sentList,
  ) as HTMLDetailsElement;
  group.open = open;
  group.addEventListener('toggle', () => {
    sentOpen = group.open;
  });
  return [group];
}

function finishedGroup(finishedList: HTMLElement, state: OverlayState): HTMLElement[] {
  const count = finishedList.childElementCount;
  if (count === 0) return [];
  const highlighted = state.comments.find((comment) => comment.id === state.highlight);
  const open = finishedOpen || (highlighted !== undefined && FINISHED.has(highlighted.status));
  const group = element(
    'details',
    { class: 'finished' },
    element('summary', {}, `Done and skipped (${count})`),
    finishedList,
  ) as HTMLDetailsElement;
  group.open = open;
  group.addEventListener('toggle', () => {
    finishedOpen = group.open;
  });
  return [group];
}

/** The composer's parts, kept so a redraw can show the picks without touching what is typed. */
interface ComposerParts {
  target: Target;
  field: HTMLTextAreaElement;
  picks: HTMLElement;
  suggestions: HTMLElement;
  root: HTMLElement;
}

const composerParts = new WeakMap<HTMLElement, ComposerParts>();

function sameTarget(a: Target, b: Target): boolean {
  return a.page === b.page && a.selector === b.selector && a.snippet === b.snippet;
}

/** The comments the composer offers when a # is typed, the newest first. */
function recentComments(state: OverlayState): ReviewComment[] {
  return [...state.comments].sort((a, b) => b.number - a.number).slice(0, 5);
}

/** The suggestions under the composer, for the # being typed. */
function showSuggestions(parts: ComposerParts, state: OverlayState, actions: OverlayActions): void {
  const field = parts.field;
  const at = mentionAt(field.value, field.selectionStart ?? field.value.length);
  parts.suggestions.replaceChildren();
  if (!at) return;
  const query = at.query;
  const matches = recentComments(state).filter(
    (comment) => !query || String(comment.number).startsWith(query),
  );
  for (const comment of matches) {
    parts.suggestions.append(
      button(
        `#${comment.number} ${firstWords(comment.text)}`,
        () => insertMention(parts, state, actions, comment.number),
        {
          class: 'suggestion',
          'data-focus': `suggest-${comment.number}`,
          'aria-label': `Mention comment ${comment.number}`,
        },
      ),
    );
  }
}

/** Puts a #n where the caret is, as plain text. */
function insertMention(
  parts: ComposerParts,
  state: OverlayState,
  actions: OverlayActions,
  number: number,
): void {
  const field = parts.field;
  const caret = field.selectionStart ?? field.value.length;
  const at = mentionAt(field.value, caret);
  if (!at) return;
  const mention = `#${number}`;
  field.value = `${field.value.slice(0, at.start)}${mention}${field.value.slice(caret)}`;
  const end = at.start + mention.length;
  field.setSelectionRange(end, end);
  actions.draft(field.value);
  showSuggestions(parts, state, actions);
}

/** The picks of the comment being written, with a × on each and the way to add more. */
function pickLines(state: OverlayState, actions: OverlayActions): HTMLElement[] {
  if (state.picks.length === 0) return [];
  const nodes: HTMLElement[] = [
    element('div', { class: 'summary' }, selectionSummary(state.picks)),
  ];
  const list = element('ul', { class: 'picks' });
  state.picks.forEach((pick, index) => {
    const name = pick.snippet || pick.selector;
    list.append(
      element(
        'li',
        { class: 'pick' },
        element('span', { class: 'snippet' }, name),
        element('span', { class: 'page' }, pick.page),
        button('×', () => actions.dropPick(pick), {
          class: 'drop',
          'aria-label': `Take ${name} out of this comment`,
          'data-focus': `drop-${index}`,
        }),
      ),
    );
  });
  nodes.push(list);
  nodes.push(
    button('+ add', actions.toggleAddMore, {
      class: 'chip add',
      'aria-pressed': String(state.addMore),
      'data-focus': 'add-more',
      title: 'Add another element to this comment',
    }),
  );
  return nodes;
}

function updateComposerParts(
  parts: ComposerParts,
  state: OverlayState,
  actions: OverlayActions,
): void {
  parts.picks.replaceChildren(...pickLines(state, actions));
  showSuggestions(parts, state, actions);
}

function buildComposer(
  state: OverlayState,
  actions: OverlayActions,
  target: Target,
): ComposerParts {
  const field = element('textarea', {
    id: 'comment-text',
    maxlength: String(LIMITS.text),
    'aria-describedby': 'comment-on',
  });
  const picks = element('div', { class: 'picks-box' });
  const suggestions = element('div', { class: 'suggestions' });
  const parts: ComposerParts = {
    target,
    field,
    picks,
    suggestions,
    root: element('div', { class: 'form', role: 'dialog', 'aria-label': 'New comment' }),
  };
  field.value = state.draft;
  const send = () => {
    if (field.value.trim()) actions.sendComment(field.value);
  };
  field.addEventListener('input', () => {
    actions.draft(field.value);
    showSuggestions(parts, state, actions);
  });
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) send();
    if (event.key === 'Escape') actions.cancelComment();
  });
  parts.root.append(
    element('label', { for: 'comment-text' }, 'Your comment'),
    element(
      'div',
      { class: 'quote', id: 'comment-on' },
      target.snippet ? `On “${target.snippet}”` : 'On the selected element',
    ),
    picks,
    suggestions,
    field,
    element(
      'div',
      { class: 'actions' },
      button('Send', send, { class: 'primary', title: 'Ctrl+Enter' }),
      button('Cancel', actions.cancelComment),
    ),
  );
  updateComposerParts(parts, state, actions);
  return parts;
}

/** The box for writing a comment on the elements that were picked. */
export function renderComposer(
  composer: HTMLElement,
  state: OverlayState,
  actions: OverlayActions,
): void {
  composer.hidden = !state.composing;
  if (!state.composing) {
    composer.replaceChildren();
    composerParts.delete(composer);
    return;
  }
  const parts = composerParts.get(composer);
  if (parts && sameTarget(parts.target, state.composing)) {
    // The same comment: only the picks and the suggestions move, the text stays as it is.
    updateComposerParts(parts, state, actions);
    return;
  }
  const built = buildComposer(state, actions, state.composing);
  composerParts.set(composer, built);
  composer.replaceChildren(built.root);
  built.field.focus();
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
