// Turning a spot on one screen into something every screen can find again, and back. A spot is an
// element plus a point inside it as fractions of its box, so a phone and a laptop put a cursor on
// the same word even though their layouts differ.
import type { Anchor } from '../shared/protocol.ts';
import { elementFor } from '../shared/selector.ts';

export interface ScreenPoint {
  x: number;
  y: number;
}

const clampFraction = (value: number) =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

/** The page a URL shows: its path. Two people on the same path see the same marks. */
export function pageKeyFor(url: URL): string {
  return url.pathname;
}

/** Where a screen point sits inside an element's box, as fractions. */
export function fractionsWithin(box: DOMRect, point: ScreenPoint): { x: number; y: number } {
  return {
    x: clampFraction(box.width ? (point.x - box.left) / box.width : 0),
    y: clampFraction(box.height ? (point.y - box.top) / box.height : 0),
  };
}

/** True when any part of the box is inside the window. */
function isOnScreen(box: DOMRect): boolean {
  if (box.width === 0 && box.height === 0) return false;
  return box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth;
}

/** The element a selector names on this page, when it is there and drawn. */
export function shownElement(selector: string): Element | null {
  const element = elementFor(selector);
  if (!element) return null;
  const box = element.getBoundingClientRect();
  return box.width === 0 && box.height === 0 ? null : element;
}

/** The screen point an anchor names on this page, or null when its element is not on screen. */
export function screenPointFor(anchor: Anchor, page: string): ScreenPoint | null {
  if (anchor.page !== page) return null;
  const element = shownElement(anchor.selector);
  if (!element) return null;
  const box = element.getBoundingClientRect();
  if (!isOnScreen(box)) return null;
  return { x: box.left + anchor.x * box.width, y: box.top + anchor.y * box.height };
}

/** How far down the page the window is, from 0 at the top to 1 at the bottom. */
export function scrollFraction(): number {
  const range = document.documentElement.scrollHeight - innerHeight;
  return range > 0 ? clampFraction(scrollY / range) : 0;
}

/** Scrolls so the anchored spot sits at the top of the window, else to the same fraction. */
export function scrollTo(scroll: { anchor?: Anchor; fraction: number }, page: string): void {
  const element = scroll.anchor?.page === page ? shownElement(scroll.anchor.selector) : null;
  if (element && scroll.anchor) {
    const box = element.getBoundingClientRect();
    window.scrollTo({ top: scrollY + box.top + scroll.anchor.y * box.height });
    return;
  }
  const range = document.documentElement.scrollHeight - innerHeight;
  window.scrollTo({ top: clampFraction(scroll.fraction) * Math.max(0, range) });
}
