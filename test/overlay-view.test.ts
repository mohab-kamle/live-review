// @vitest-environment jsdom
// What the overlay's panel and bar draw for a queue that is waiting, sent, being worked on and
// finished, and what the host's Go controls say in each of those states.
import { describe, expect, it, vi } from 'vitest';
import {
  goStatusLine,
  NOTHING_TO_SEND,
  type OverlayActions,
  type OverlayState,
  renderBar,
  renderPanel,
  STYLES,
  statusChip,
} from '../src/overlay/view.ts';
import type { ReviewComment } from '../src/shared/protocol.ts';

const HOST = { id: 'hana', name: 'Hana', role: 'host' as const, colour: '#14652f' };
const REVIEWER = { id: 'rae', name: 'Rae', role: 'reviewer' as const, colour: '#c2185b' };

function comment(over: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: 'a1',
    number: 1,
    page: '/',
    selector: 'h1',
    snippet: 'Hello',
    text: 'Make it bigger',
    author: 'Rae',
    role: 'reviewer',
    status: 'new',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...over,
  };
}

function state(over: Partial<OverlayState> = {}): OverlayState {
  return {
    people: [],
    comments: [],
    cursors: new Map(),
    points: new Map(),
    mode: 'idle',
    follow: true,
    panelOpen: true,
    minimised: false,
    touch: false,
    connected: true,
    picks: [],
    addMore: false,
    draft: '',
    editText: '',
    editCaret: 0,
    autoGo: false,
    ...over,
  };
}

function actions(over: Partial<OverlayActions> = {}): OverlayActions {
  const nothing = () => {};
  return {
    join: nothing,
    setMode: nothing,
    toggleFollow: nothing,
    togglePanel: nothing,
    toggleMinimised: nothing,
    decide: nothing,
    sendComment: nothing,
    cancelComment: nothing,
    showComment: nothing,
    dropPick: nothing,
    toggleAddMore: nothing,
    startEdit: nothing,
    editText: nothing,
    saveEdit: nothing,
    cancelEdit: nothing,
    openMention: nothing,
    openPage: nothing,
    sendGo: nothing,
    toggleAutoGo: nothing,
    draft: nothing,
    ...over,
  };
}

function panelFor(overlayState: OverlayState, over: Partial<OverlayActions> = {}): HTMLElement {
  const panel = document.createElement('div');
  renderPanel(panel, overlayState, { page: '/', actions: actions(over) });
  return panel;
}

const text = (node: Element | null | undefined) => node?.textContent ?? '';

describe('what a comment says about its status', () => {
  it('says an approved comment has not been sent yet', () => {
    expect(text(statusChip(comment({ status: 'approved' })))).toBe('Approved · not sent yet');
  });

  it('says a sent comment went to the agent', () => {
    const chip = statusChip(comment({ status: 'approved', sentAt: '2024-01-02T00:00:00.000Z' }));
    expect(text(chip)).toBe('Sent to agent');
    // Not colour alone: the sent chip carries its own class, and the stylesheet gives it an edge.
    expect(chip.className).toContain('sent');
    expect(STYLES).toContain('.chip.sent');
  });

  it('says the agent is working on a comment it has picked up', () => {
    expect(
      text(statusChip(comment({ status: 'working', sentAt: '2024-01-02T00:00:00.000Z' }))),
    ).toBe('Agent working');
  });

  it('keeps the plain words for a comment that is new, done or skipped', () => {
    expect(text(statusChip(comment({ status: 'new' })))).toBe('Waiting for the host');
    expect(text(statusChip(comment({ status: 'done' })))).toBe('Done ✓');
    expect(text(statusChip(comment({ status: 'skipped' })))).toBe('Skipped');
  });
});

describe('the comment list', () => {
  it('folds sent comments away, closed, and leaves unsent ones open', () => {
    const panel = panelFor(
      state({
        me: HOST,
        comments: [
          comment({ id: 'a1', number: 1, status: 'approved' }),
          comment({
            id: 'b2',
            number: 2,
            status: 'approved',
            sentAt: '2024-01-02T00:00:00.000Z',
          }),
        ],
      }),
    );
    const open = panel.querySelector('ol.list');
    expect(open?.querySelectorAll('li.item')).toHaveLength(1);
    expect(text(open?.querySelector('li.item'))).toContain('Approved · not sent yet');
    const sent = panel.querySelector<HTMLDetailsElement>('details.sent');
    expect(text(sent?.querySelector('summary'))).toBe('Sent to agent (1)');
    expect(sent?.open).toBe(false);
  });

  it('keeps a finished comment in the finished group, whatever it was sent as', () => {
    const panel = panelFor(
      state({
        me: HOST,
        comments: [
          comment({ id: 'b2', number: 2, status: 'done', sentAt: '2024-01-02T00:00:00.000Z' }),
        ],
      }),
    );
    expect(panel.querySelector('details.sent')).toBeNull();
    expect(text(panel.querySelector('details.finished summary'))).toBe('Done and skipped (1)');
  });
});

describe('the Go button', () => {
  it('is disabled, and says why, when nothing approved is waiting', () => {
    const panel = panelFor(
      state({
        me: HOST,
        comments: [
          comment({ status: 'new' }),
          comment({ id: 'b2', number: 2, status: 'approved', sentAt: '2024-01-02T00:00:00.000Z' }),
        ],
      }),
    );
    const go = panel.querySelector<HTMLButtonElement>('[data-focus="go"]');
    expect(go?.disabled).toBe(true);
    expect(go?.title).toBe(NOTHING_TO_SEND);
  });

  it('sends a go for the approved comments that have not gone out', () => {
    const sendGo = vi.fn();
    const panel = panelFor(state({ me: HOST, comments: [comment({ status: 'approved' })] }), {
      sendGo,
    });
    const go = panel.querySelector<HTMLButtonElement>('[data-focus="go"]');
    expect(go?.disabled).toBe(false);
    expect(text(go)).toBe('Go (1 approved)');
    go?.click();
    expect(sendGo).toHaveBeenCalledTimes(1);
  });

  it('shows a spinner and says Sending while the go is on its way', () => {
    const panel = panelFor(
      state({
        me: HOST,
        comments: [comment({ status: 'approved' })],
        goSending: true,
      }),
    );
    const go = panel.querySelector<HTMLButtonElement>('[data-focus="go"]');
    expect(go?.disabled).toBe(true);
    expect(text(go)).toContain('Sending…');
    expect(go?.querySelector('.spinner')).not.toBeNull();
    // The spinner does not spin for someone who asked for less motion.
    expect(STYLES).toContain(
      '@media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }',
    );
  });

  it('says how many comments the go sent', () => {
    const panel = panelFor(state({ me: HOST, goFeedback: 'Sent 3 to the agent' }));
    expect(text(panel.querySelector('.go-feedback'))).toBe('Sent 3 to the agent');
  });
});

describe('the line about the agent', () => {
  const sent = comment({ status: 'approved', sentAt: '2024-01-02T00:00:00.000Z' });

  it('waits while a sent comment is neither done nor skipped', () => {
    expect(text(goStatusLine(state({ comments: [sent] })))).toBe('Waiting for the agent…');
  });

  it('counts the comments being worked on', () => {
    const line = goStatusLine(
      state({
        comments: [
          { ...sent, status: 'working' },
          { ...sent, id: 'b2', number: 2, status: 'working' },
        ],
      }),
    );
    expect(text(line)).toBe('Agent working on 2');
  });

  it('says nothing once every sent comment is finished', () => {
    expect(goStatusLine(state({ comments: [{ ...sent, status: 'done' }] }))).toBeUndefined();
    expect(goStatusLine(state({ comments: [comment({ status: 'approved' })] }))).toBeUndefined();
  });

  it('is drawn in the panel while the agent holds something', () => {
    const panel = panelFor(state({ me: HOST, comments: [sent] }));
    expect(text(panel.querySelector('.go-status'))).toBe('Waiting for the agent…');
  });
});

describe('the auto go toggle', () => {
  it('is shown to the host, off to begin with', () => {
    const panel = panelFor(state({ me: HOST }));
    const toggle = panel.querySelector<HTMLButtonElement>('[data-focus="auto-go"]');
    expect(text(toggle)).toBe('Auto go');
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');
  });

  it('is pressed when the host has turned it on, and turns it off again', () => {
    const toggleAutoGo = vi.fn();
    const panel = panelFor(state({ me: HOST, autoGo: true }), { toggleAutoGo });
    const toggle = panel.querySelector<HTMLButtonElement>('[data-focus="auto-go"]');
    expect(toggle?.getAttribute('aria-pressed')).toBe('true');
    toggle?.click();
    expect(toggleAutoGo).toHaveBeenCalledTimes(1);
  });

  it('is never shown to a reviewer', () => {
    const panel = panelFor(state({ me: REVIEWER, comments: [comment({ status: 'new' })] }));
    expect(panel.querySelector('[data-focus="auto-go"]')).toBeNull();
    expect(panel.querySelector('[data-focus="go"]')).toBeNull();
  });
});

describe('the toolbar', () => {
  it('carries a visible handle to drag it by', () => {
    const bar = document.createElement('div');
    renderBar(bar, state({ me: HOST }), actions());
    const handle = bar.querySelector<HTMLElement>('[data-drag-handle]');
    expect(handle).not.toBeNull();
    expect(handle?.tagName).toBe('BUTTON');
    expect(handle?.getAttribute('aria-label')).toBe('Move the toolbar');
    expect(handle?.textContent).not.toBe('');
  });

  it('keeps the handle when the toolbar is minimised', () => {
    const bar = document.createElement('div');
    renderBar(bar, state({ me: HOST, minimised: true }), actions());
    expect(bar.querySelector('[data-drag-handle]')).not.toBeNull();
  });
});
