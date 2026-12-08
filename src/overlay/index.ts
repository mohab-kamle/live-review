// The live-review overlay, put into every page the review server sends. It shares cursors,
// pointed-at elements and comments over the review socket. Everything it draws sits in one shadow
// root, and every entry point is wrapped so a fault here never breaks the app. Its one global is
// the <live-review-overlay> element.
import {
  type ClientMessage,
  HOST_PARAM,
  type HostDecision,
  LIMITS,
  type ServerMessage,
  SOCKET_PATH,
} from '../shared/protocol.ts';
import { elementFor, selectorFor, snippetOf } from '../shared/selector.ts';
import { type Addresses, nameFor, pageKey, pageUrl, parseAddresses, viewUrl } from './addresses.ts';
import { createAutoGo } from './auto-go.ts';
import { installDockDragging } from './dock.ts';
import { fractionsWithin, pageKeyFor, scrollFraction, scrollTo } from './geometry.ts';
import { CursorGlider } from './glide.ts';
import {
  clearSelection,
  type Pick,
  readSelection,
  removePick,
  SELECTION_KEY,
  togglePick,
  writeSelection,
} from './selection.ts';
import { ReviewSocket } from './socket.ts';
import { TabTitle } from './title.ts';
import {
  cursorTargets,
  element,
  flash,
  type Mode,
  type OverlayActions,
  type OverlayState,
  renderBar,
  renderComposer,
  renderMarks,
  renderNameForm,
  renderNotice,
  renderPanel,
  STYLES,
  type Target,
} from './view.ts';

const HOST_TAG = 'live-review-overlay';
const NAME_KEY = 'live-review:name';
const DEVICE_KEY = 'live-review:device';
const DEVICE_SHAPE = new RegExp(`^[A-Za-z0-9-]{8,${LIMITS.id}}$`);
const TOKEN_KEY = 'live-review:host-token';
const FOLLOW_KEY = 'live-review:follow';
const MINIMISED_KEY = 'live-review:minimised';
const AUTO_GO_KEY = 'live-review:auto-go';
const CURSOR_INTERVAL_MS = 33;
const VIEW_INTERVAL_MS = 150;
const ROUTE_POLL_MS = 300;
const NOTICE_MS = 4000;
/** How long a follower keeps trying to scroll to the host's spot while the new page draws. */
const FOLLOW_SETTLE_MS = 2000;
/** How long a finger rests on something before it opens a comment there. */
const LONG_PRESS_MS = 550;
/** How far a finger may drift during a long press before it counts as a scroll. */
const LONG_PRESS_SLOP_PX = 10;
/** How long a comment pointed out by a mention stays marked in the panel. */
const HIGHLIGHT_MS = 1500;
/** How long the panel says how many comments the last go sent. */
const GO_FEEDBACK_MS = 6000;

/** The overlay's own script tag, which is where the server puts the addresses of the session. */
function overlayScript(): Element | null {
  return document.currentScript ?? document.querySelector('script[data-live-review]');
}

function stored(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}

function store(storage: () => Storage, key: string, value: string): void {
  try {
    storage().setItem(key, value);
  } catch {
    // Private browsing can refuse storage; the session still works, it just asks again.
  }
}

function newDeviceId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    // Not every origin has randomUUID; 128 random bits in hex do the same job.
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
}

/**
 * This browser's id, made once and kept, so every tab and every reconnect is the same person to
 * everyone else. It is only ever sent to the review server, which never passes it on.
 */
function deviceId(): string {
  const kept = stored(() => localStorage, DEVICE_KEY);
  if (kept && DEVICE_SHAPE.test(kept)) return kept;
  const made = newDeviceId();
  store(() => localStorage, DEVICE_KEY, made);
  return made;
}

/** The host token from the link, kept for this tab and taken out of the address bar. */
function takeHostToken(): string | undefined {
  const url = new URL(location.href);
  const fromLink = url.searchParams.get(HOST_PARAM);
  if (fromLink) {
    store(() => sessionStorage, TOKEN_KEY, fromLink.slice(0, LIMITS.token));
    url.searchParams.delete(HOST_PARAM);
    history.replaceState(history.state, '', url);
  }
  return stored(() => sessionStorage, TOKEN_KEY) ?? undefined;
}

function throttle(intervalMs: number, action: () => void): () => void {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    const wait = last + intervalMs - Date.now();
    if (wait <= 0) {
      last = Date.now();
      action();
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      last = Date.now();
      action();
    }, wait);
  };
}

/** Runs the action at most once per animation frame. */
function perFrame(action: () => void): () => void {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      action();
    });
  };
}

/**
 * Goes to a page on this origin the way a visitor would: through one of the page's own links when
 * there is one, so the router moves without a reload, otherwise by loading the address. Writing
 * history directly does not work with most routers: they put back the address they last set.
 */
function navigateWithin(target: URL): void {
  const link = [...document.querySelectorAll('a[href]')].find(
    (anchor) => anchor instanceof HTMLAnchorElement && anchor.href === target.href,
  );
  if (link instanceof HTMLAnchorElement) link.click();
  else location.assign(target);
}

/** The app element an event happened on, or null when it happened on the overlay itself. */
function appElementOf(event: Event, overlayHost: Element): Element | null {
  if (event.composedPath().includes(overlayHost)) return null;
  return event.target instanceof Element ? event.target : null;
}

class LiveReview {
  private readonly host = document.createElement(HOST_TAG);
  private readonly shadow = this.host.attachShadow({ mode: 'open' });
  private readonly layer = element('div', { class: 'layer' });
  private readonly flashLayer = element('div', { class: 'layer' });
  private readonly cursorLayer = element('div', { class: 'layer' });
  private readonly glider = new CursorGlider(
    this.cursorLayer,
    () => matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  private readonly dock = element('div', { class: 'dock' });
  private readonly notice = element('div', { class: 'card' });
  private readonly panel = element('div', {
    class: 'card panel',
    role: 'region',
    'aria-label': 'Review comments',
  });
  private readonly composer = element('div', { class: 'card' });
  private readonly nameForm = element('div', { class: 'card' });
  private readonly bar = element('div', {
    class: 'card bar',
    role: 'toolbar',
    'aria-label': 'Live review',
  });
  private readonly token = takeHostToken();
  private readonly device = deviceId();
  /** Every address of this session, and the one this page is on. */
  private readonly addresses: Addresses = parseAddresses(
    overlayScript()?.getAttribute('data-addresses'),
  );
  private readonly addressName = nameFor(this.addresses, location.origin);
  private readonly tabTitle = new TabTitle(document);
  private readonly socket: ReviewSocket;
  private readonly state: OverlayState = {
    people: [],
    comments: [],
    cursors: new Map(),
    points: new Map(),
    mode: 'idle',
    follow: stored(() => localStorage, FOLLOW_KEY) !== 'off',
    panelOpen: false,
    minimised: stored(() => localStorage, MINIMISED_KEY) === 'on',
    touch: false,
    connected: false,
    picks: readSelection(() => localStorage),
    addMore: false,
    draft: '',
    editText: '',
    editCaret: 0,
    autoGo: stored(() => localStorage, AUTO_GO_KEY) === 'on',
  };
  /** Sends the go the host asked for, or the one auto go waited for. */
  private readonly autoGo = createAutoGo(() => this.guard(() => this.sendGo()));
  private goFeedbackTimer?: ReturnType<typeof setTimeout>;
  private name = stored(() => localStorage, NAME_KEY) ?? undefined;
  private lastHref = location.href;
  private followUntil = 0;
  private lastView?: Extract<ServerMessage, { type: 'view' }>;
  private noticeTimer?: ReturnType<typeof setTimeout>;
  private pointer?: { x: number; y: number; target: Element };
  private press?: { timer: ReturnType<typeof setTimeout>; x: number; y: number };
  /** Set after a long press opened a comment, so the click that follows does not act. */
  private swallowClick = false;
  /** The timer that takes the mark off a comment that was pointed out by a mention. */
  private highlightTimer?: ReturnType<typeof setTimeout>;
  private readonly redraw = perFrame(() => this.guard(() => this.renderMarks()));
  /** Says which page this tab is looking at, as often as a cursor moves at most. */
  private readonly sayFocus = throttle(CURSOR_INTERVAL_MS, () =>
    this.guard(() => this.send({ type: 'focus', page: this.page })),
  );

  private readonly actions: OverlayActions = {
    join: (name) => {
      this.name = name.slice(0, LIMITS.name);
      store(() => localStorage, NAME_KEY, this.name);
      this.sayHello();
      this.renderControls();
    },
    setMode: (mode) => this.setMode(mode),
    toggleFollow: () => {
      this.state.follow = !this.state.follow;
      store(() => localStorage, FOLLOW_KEY, this.state.follow ? 'on' : 'off');
      if (this.state.follow && this.lastView) this.followView(this.lastView);
      this.renderControls();
    },
    togglePanel: () => {
      this.state.panelOpen = !this.state.panelOpen;
      this.renderControls();
    },
    toggleMinimised: () => {
      this.state.minimised = !this.state.minimised;
      store(() => localStorage, MINIMISED_KEY, this.state.minimised ? 'on' : 'off');
      if (this.state.minimised) this.setMode('idle');
      this.renderControls();
    },
    decide: (id, decision: HostDecision) => {
      this.send({ type: 'comment-decide', id, decision });
      // Several quick approvals go out together: every one restarts the quiet period.
      if (decision === 'approved' && this.state.autoGo && this.isHost) this.autoGo.arm();
    },
    toggleAutoGo: () => {
      this.state.autoGo = !this.state.autoGo;
      store(() => localStorage, AUTO_GO_KEY, this.state.autoGo ? 'on' : 'off');
      if (!this.state.autoGo) this.autoGo.cancel();
      this.renderControls();
    },
    sendComment: (text) => {
      const body = text.trim().slice(0, LIMITS.text);
      const picks =
        this.state.picks.length > 0
          ? [...this.state.picks]
          : this.state.composing
            ? [this.state.composing]
            : [];
      const first = picks[0];
      if (!body || !first) return;
      this.send({
        type: 'comment-add',
        page: first.page,
        selector: first.selector,
        snippet: first.snippet,
        text: body,
        ...(picks.length > 0 && { targets: picks }),
      });
      this.state.composing = undefined;
      this.state.draft = '';
      this.state.addMore = false;
      this.setPicks([]);
      this.state.panelOpen = true;
      this.setMode('idle');
    },
    cancelComment: () => {
      this.state.composing = undefined;
      this.state.draft = '';
      this.state.addMore = false;
      this.setPicks([]);
      this.setMode('idle');
    },
    dropPick: (pick) => {
      const picks = removePick(this.state.picks, pick);
      this.setPicks(picks);
      this.state.composing = picks[0];
      if (picks.length === 0) {
        this.state.draft = '';
        this.state.addMore = false;
        this.setMode('idle');
        return;
      }
      this.renderControls();
    },
    toggleAddMore: () => {
      this.state.addMore = !this.state.addMore;
      this.renderControls();
    },
    startEdit: (id) => {
      const comment = this.state.comments.find((each) => each.id === id);
      if (!comment) return;
      this.state.editing = id;
      this.state.editText = comment.text;
      this.state.editCaret = comment.text.length;
      this.renderControls();
    },
    // Kept in the state and not redrawn, so typing never loses the caret.
    editText: (_id, text, caret) => {
      this.state.editText = text;
      this.state.editCaret = caret;
    },
    saveEdit: (id, text) => {
      const body = text.trim().slice(0, LIMITS.text);
      if (!body) return;
      this.send({ type: 'comment-edit', id, text: body });
      this.closeEdit();
    },
    cancelEdit: () => this.closeEdit(),
    openMention: (number) => {
      const comment = this.state.comments.find((each) => each.number === number);
      if (!comment) return;
      this.state.panelOpen = true;
      this.state.minimised = false;
      this.state.highlight = comment.id;
      this.state.openPage = comment.page === this.page ? undefined : comment.id;
      this.renderControls();
      const item = this.shadow.querySelector(`[data-comment="${CSS.escape(comment.id)}"]`);
      item?.scrollIntoView({ block: 'nearest' });
      clearTimeout(this.highlightTimer);
      this.highlightTimer = setTimeout(
        () =>
          this.guard(() => {
            this.state.highlight = undefined;
            this.renderControls();
          }),
        HIGHLIGHT_MS,
      );
    },
    openPage: (page) => {
      this.state.openPage = undefined;
      const target = pageUrl(page, this.addresses, location.origin);
      if (!target) return;
      if (target.origin === location.origin) navigateWithin(target);
      else location.assign(target.href);
    },
    sendGo: () => this.sendGo(),
    draft: (text) => {
      this.state.draft = text;
    },
    showComment: (id) => {
      const comment = this.state.comments.find((each) => each.id === id);
      const target = comment ? elementFor(comment.selector) : null;
      if (!target) {
        this.showNotice('That element is not on the page right now.');
        return;
      }
      target.scrollIntoView({ block: 'center' });
      requestAnimationFrame(() => this.guard(() => flash(this.flashLayer, target)));
    },
  };

  constructor() {
    this.socket = new ReviewSocket(
      `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${SOCKET_PATH}`,
      {
        open: () =>
          this.guard(() => {
            this.state.connected = true;
            this.sayHello();
            this.renderControls();
          }),
        close: () =>
          this.guard(() => {
            this.state.connected = false;
            this.state.me = undefined;
            this.renderControls();
          }),
        message: (message) => this.guard(() => this.receive(message)),
      },
    );
  }

  start(): void {
    const style = element('style');
    style.textContent = STYLES;
    for (const card of [this.notice, this.panel, this.composer, this.nameForm]) card.hidden = true;
    this.dock.append(this.notice, this.panel, this.composer, this.nameForm, this.bar);
    installDockDragging(this.dock, () => localStorage);
    this.shadow.append(style, this.layer, this.cursorLayer, this.flashLayer, this.dock);
    document.documentElement.append(this.host);
    this.listen();
    this.socket.connect();
    this.renderControls();
    setInterval(() => this.guard(() => this.watchRoute()), ROUTE_POLL_MS);
  }

  private get page(): string {
    return pageKey(pageKeyFor(new URL(location.href)), this.addressName, this.addresses.names);
  }

  private get isHost(): boolean {
    return this.state.me?.role === 'host';
  }

  private guard(action: () => void): void {
    try {
      action();
    } catch (error) {
      // The overlay is a guest on the page: a fault here is logged and never reaches the app.
      console.warn('[live-review] overlay fault', error);
    }
  }

  private send(message: ClientMessage): void {
    if (this.state.me) this.socket.send(message);
  }

  private sayHello(): void {
    if (!this.name) return;
    this.socket.send({
      type: 'hello',
      name: this.name,
      token: this.token,
      device: this.device,
    });
  }

  private listen(): void {
    const sendCursor = throttle(CURSOR_INTERVAL_MS, () => this.guard(() => this.sendCursor()));
    document.addEventListener(
      'pointermove',
      (event) => {
        if (event.pointerType === 'touch') {
          this.cancelPress(event);
          return;
        }
        const target = appElementOf(event, this.host);
        if (!target) {
          // Over the overlay's own controls the spot means nothing to anyone else: hide the
          // cursor rather than leave it frozen on whatever app element it last crossed.
          this.leaveCursor();
          return;
        }
        this.pointer = { x: event.clientX, y: event.clientY, target };
        sendCursor();
      },
      { passive: true },
    );
    document.addEventListener(
      'pointerdown',
      (event) => this.guard(() => this.onPointerDown(event)),
      {
        passive: true,
        capture: true,
      },
    );
    for (const type of ['pointerup', 'pointercancel'] as const) {
      document.addEventListener(type, () => this.cancelPress(), { passive: true, capture: true });
    }
    document.addEventListener(
      'contextmenu',
      (event) => {
        if (this.swallowClick) event.preventDefault();
      },
      true,
    );
    document.documentElement.addEventListener('pointerleave', () =>
      this.send({ type: 'cursor-leave' }),
    );
    // A tab that comes forward says where it is; one that goes back takes its cursor with it.
    document.addEventListener('visibilitychange', () =>
      this.guard(() => {
        if (document.visibilityState === 'visible') this.sayFocus();
        else this.leaveCursor();
      }),
    );
    window.addEventListener('focus', () => this.guard(() => this.sayFocus()));
    window.addEventListener('click', (event) => this.guard(() => this.onClick(event)), true);
    // Another tab of this origin changed the selection: draw the picks that are on this page.
    window.addEventListener('storage', (event) => {
      if (event.key !== null && event.key !== SELECTION_KEY) return;
      this.guard(() => this.onSelectionChanged());
    });
    window.addEventListener('keydown', (event) => this.guard(() => this.onKey(event)), true);
    const sendView = throttle(VIEW_INTERVAL_MS, () => this.guard(() => this.sendView()));
    window.addEventListener(
      'scroll',
      () => {
        this.redraw();
        if (this.isHost) sendView();
        // The page moved under a still pointer: anchor the cursor to what is under it now.
        if (this.pointer && this.refreshPointerTarget()) sendCursor();
      },
      { passive: true },
    );
    window.addEventListener('resize', this.redraw, { passive: true });
    // The app re-renders under the pins: draw them again whenever its DOM changes.
    new MutationObserver(this.redraw).observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden'],
    });
  }

  private onPointerDown(event: PointerEvent): void {
    if (event.pointerType !== 'touch') return;
    if (!this.state.touch) {
      this.state.touch = true;
      this.send({ type: 'cursor-leave' });
      this.renderControls();
    }
    const target = appElementOf(event, this.host);
    if (!target || !this.state.me) return;
    this.cancelPress();
    this.press = {
      x: event.clientX,
      y: event.clientY,
      timer: setTimeout(() => this.guard(() => this.longPress(target)), LONG_PRESS_MS),
    };
  }

  private cancelPress(event?: PointerEvent): void {
    if (!this.press) return;
    if (event) {
      const moved = Math.hypot(event.clientX - this.press.x, event.clientY - this.press.y);
      if (moved < LONG_PRESS_SLOP_PX) return;
    }
    clearTimeout(this.press.timer);
    this.press = undefined;
  }

  private longPress(target: Element): void {
    this.press = undefined;
    this.swallowClick = true;
    setTimeout(() => {
      this.swallowClick = false;
    }, 800);
    this.compose(target);
  }

  private targetFor(target: Element): Target {
    return {
      page: this.page,
      selector: selectorFor(target),
      snippet: snippetOf(target, LIMITS.snippet),
    };
  }

  /**
   * Puts an element into the comment being written. A plain pick starts a new selection; adding
   * (Shift+click, or a tap while "+ add" is on) toggles that element in the shared selection.
   */
  private compose(target: Element, add = false): void {
    const pick = this.targetFor(target);
    const picks = add ? togglePick(this.state.picks, pick) : [pick];
    this.setPicks(picks);
    this.state.mode = 'comment';
    this.state.composing = picks[0];
    this.state.minimised = false;
    this.renderControls();
  }

  /** Keeps the selection in this browser, so every tab of this origin draws the same picks. */
  private setPicks(picks: Pick[]): void {
    this.state.picks = picks;
    if (picks.length === 0) clearSelection(() => localStorage);
    else writeSelection(() => localStorage, picks);
  }

  /** Another tab changed the selection: draw what is on this page, and follow it in the composer. */
  private onSelectionChanged(): void {
    this.state.picks = readSelection(() => localStorage);
    // A tab that is not writing a comment only redraws the outlines; one that is follows along.
    const writing = this.state.mode === 'comment' || this.state.composing !== undefined;
    if (!writing) {
      this.renderControls();
      return;
    }
    if (this.state.picks.length === 0) {
      this.state.composing = undefined;
      this.state.draft = '';
      this.state.addMore = false;
      this.setMode('idle');
      return;
    }
    this.state.composing = this.state.picks[0];
    this.renderControls();
  }

  private closeEdit(): void {
    this.state.editing = undefined;
    this.state.editText = '';
    this.state.editCaret = 0;
    this.renderControls();
  }

  /** Hides this person's cursor for everyone until the pointer is back over the app. */
  private leaveCursor(): void {
    if (!this.pointer) return;
    this.pointer = undefined;
    this.send({ type: 'cursor-leave' });
  }

  /** Re-reads the app element under a still pointer. False when the overlay is there instead. */
  private refreshPointerTarget(): boolean {
    if (!this.pointer) return false;
    const under = document.elementFromPoint(this.pointer.x, this.pointer.y);
    if (!under || under === this.host) {
      this.leaveCursor();
      return false;
    }
    this.pointer.target = under;
    return true;
  }

  private sendCursor(): void {
    if (!this.pointer || this.state.touch) return;
    const { target } = this.pointer;
    const at = fractionsWithin(target.getBoundingClientRect(), this.pointer);
    this.send({
      type: 'cursor',
      anchor: { page: this.page, selector: selectorFor(target), ...at },
    });
  }

  /** Acts on a picked element in the current mode. True when the event was used. */
  private pick(target: Element, altKey: boolean, shiftKey = false): boolean {
    const pointing = this.state.mode === 'point' || (this.state.mode === 'idle' && altKey);
    if (this.state.mode === 'comment') {
      this.compose(target, shiftKey || this.state.addMore);
      return true;
    }
    if (!pointing) return false;
    const picked = this.targetFor(target);
    const mine = this.state.me && this.state.points.get(this.state.me.id);
    if (mine?.selector === picked.selector && mine.page === picked.page) {
      this.send({ type: 'point-clear' });
    } else {
      this.send({ type: 'point', ...picked });
    }
    return true;
  }

  private onClick(event: MouseEvent): void {
    const target = appElementOf(event, this.host);
    if (!target) return;
    if (this.swallowClick) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!this.state.me) return;
    if (this.pick(target, event.altKey, event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  private onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.state.mode !== 'idle') {
      this.setMode('idle');
      return;
    }
    // Keyboard users pick the element that has focus.
    if (event.key !== 'Enter' || this.state.mode === 'idle') return;
    if (event.composedPath().includes(this.host)) return;
    const focused = document.activeElement;
    if (!focused || focused === document.body) return;
    if (this.pick(focused, false)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  private setMode(mode: Mode): void {
    this.state.mode = mode;
    if (mode !== 'comment') this.state.composing = undefined;
    document.documentElement.style.cursor = mode === 'idle' ? '' : 'crosshair';
    this.renderControls();
  }

  /** Sends a go for the approved comments that have not gone out yet, if there are any. */
  private sendGo(): void {
    const ready = this.state.comments.some(
      (comment) => comment.status === 'approved' && comment.sentAt === undefined,
    );
    if (!ready || this.state.goSending) return;
    this.state.goSending = true;
    this.renderControls();
    this.send({ type: 'go' });
  }

  /** Says what the last go did, and takes it off again after a moment. */
  private showGoFeedback(text: string): void {
    this.state.goFeedback = text;
    clearTimeout(this.goFeedbackTimer);
    this.goFeedbackTimer = setTimeout(
      () =>
        this.guard(() => {
          this.state.goFeedback = undefined;
          this.renderControls();
        }),
      GO_FEEDBACK_MS,
    );
  }

  private sendView(): void {
    const middle = document.elementFromPoint(innerWidth / 2, 1);
    const anchorElement = middle && middle !== this.host ? middle : null;
    const url = new URL(location.href);
    const anchor = anchorElement
      ? {
          page: this.page,
          selector: selectorFor(anchorElement),
          ...fractionsWithin(anchorElement.getBoundingClientRect(), { x: innerWidth / 2, y: 0 }),
        }
      : undefined;
    this.send({
      type: 'view',
      href: `${url.pathname}${url.search}`.slice(0, LIMITS.page),
      scroll: { anchor, fraction: scrollFraction() },
      ...(this.addressName !== undefined && { name: this.addressName }),
    });
  }

  private watchRoute(): void {
    if (location.href !== this.lastHref) {
      this.lastHref = location.href;
      if (this.isHost) this.sendView();
      this.sayFocus();
      this.countHere();
      this.renderControls();
    }
    if (this.lastView && Date.now() < this.followUntil) scrollTo(this.lastView.scroll, this.page);
  }

  private followView(view: Extract<ServerMessage, { type: 'view' }>): void {
    const target = viewUrl(view.href, view.name, this.addresses, location.origin);
    if (!target) return;
    if (target.origin !== location.origin) {
      // The host is on another address of this session: go there, on the page they are on.
      location.assign(target.href);
      this.followUntil = Date.now() + FOLLOW_SETTLE_MS;
      return;
    }
    const here = new URL(location.href);
    if (target.pathname + target.search !== here.pathname + here.search) {
      navigateWithin(target);
      this.followUntil = Date.now() + FOLLOW_SETTLE_MS;
    }
    scrollTo(view.scroll, this.page);
  }

  private receive(message: ServerMessage): void {
    switch (message.type) {
      case 'welcome':
        this.state.me = message.you;
        this.sayFocus();
        break;
      case 'presence':
        this.state.people = message.people;
        this.dropLeavers();
        this.countHere();
        break;
      case 'comments':
        this.state.comments = message.comments;
        break;
      case 'cursor':
        if (message.from === this.state.me?.id) return;
        if (message.anchor) this.state.cursors.set(message.from, message.anchor);
        else this.state.cursors.delete(message.from);
        this.redraw();
        return;
      case 'point':
        if (message.target) this.state.points.set(message.from, message.target);
        else this.state.points.delete(message.from);
        this.redraw();
        return;
      case 'view':
        if (message.from === this.state.me?.id) return;
        this.lastView = message;
        if (!this.isHost && this.state.follow) this.followView(message);
        return;
      case 'go-sent':
        this.state.go = message.go;
        this.state.goSending = false;
        this.showGoFeedback(`Sent ${message.go.ids.length} to the agent`);
        break;
      case 'refused':
        // A go the server turned down is over: the button works again, and says why.
        this.state.goSending = false;
        this.showNotice(message.reason);
        break;
    }
    this.renderControls();
  }

  /** Puts in the tab title how many people are on this page, this tab included. */
  private countHere(): void {
    const page = this.page;
    this.tabTitle.set(this.state.people.filter((person) => person.page === page).length);
  }

  private dropLeavers(): void {
    const here = new Set(this.state.people.map((person) => person.id));
    for (const id of this.state.cursors.keys()) if (!here.has(id)) this.state.cursors.delete(id);
    for (const id of this.state.points.keys()) if (!here.has(id)) this.state.points.delete(id);
  }

  private showNotice(notice: string): void {
    this.state.notice = notice;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.state.notice = undefined;
      renderNotice(this.notice, undefined);
    }, NOTICE_MS);
    renderNotice(this.notice, notice);
  }

  private renderMarks(): void {
    renderMarks(this.layer, this.state, this.page, (id) => {
      this.state.panelOpen = true;
      this.state.minimised = false;
      this.renderControls();
      const item = this.shadow.querySelector(`[data-comment="${CSS.escape(id)}"]`);
      item?.scrollIntoView({ block: 'nearest' });
    });
    this.glider.update(cursorTargets(this.state, this.page));
  }

  /** Redraws the controls, keeping keyboard focus on the same control across the redraw. */
  private renderControls(): void {
    const active = this.shadow.activeElement;
    const focused = active instanceof HTMLElement ? active.dataset.focus : undefined;
    renderNotice(this.notice, this.state.notice);
    if (!this.name) {
      this.bar.hidden = true;
      this.panel.hidden = true;
      this.composer.hidden = true;
      if (!this.nameForm.hasChildNodes()) renderNameForm(this.nameForm, this.actions);
      return;
    }
    this.nameForm.replaceChildren();
    this.nameForm.hidden = true;
    this.bar.hidden = false;
    renderBar(this.bar, this.state, this.actions);
    renderPanel(this.panel, this.state, { page: this.page, actions: this.actions });
    // The composer keeps its own parts, so a redraw refreshes the picks and the suggestions
    // without touching what is being typed.
    renderComposer(this.composer, this.state, this.actions);
    this.renderMarks();
    if (focused) {
      this.shadow.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus();
    }
  }
}

// Only the top window gets an overlay, and only once, however many times the script loads.
if (window.top === window && !document.querySelector(HOST_TAG)) {
  try {
    new LiveReview().start();
  } catch (error) {
    // Never let the review overlay stop the page it reviews.
    console.warn('[live-review] overlay did not start', error);
  }
}
