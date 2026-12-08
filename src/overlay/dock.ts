// Moving the toolbar: the dock is dragged by its handle, never leaves the viewport, and is put
// back where this browser last left it. The handle is redrawn with the bar, so everything here
// listens on the dock and looks for the handle in the event.

/** Where the dock's position is remembered between visits. */
export const DOCK_KEY = 'live-review:dock';
/** The gap kept between the dock and the edge of the viewport. */
export const DOCK_MARGIN_PX = 8;
/** How far one arrow key moves the dock. */
export const DOCK_STEP_PX = 10;

export interface DockPoint {
  left: number;
  top: number;
}

export interface Box {
  width: number;
  height: number;
}

const STEPS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-DOCK_STEP_PX, 0],
  ArrowRight: [DOCK_STEP_PX, 0],
  ArrowUp: [0, -DOCK_STEP_PX],
  ArrowDown: [0, DOCK_STEP_PX],
};

/** The furthest a box of this size may start along one axis, never closer than the margin. */
function furthest(space: number, extent: number): number {
  return Math.max(DOCK_MARGIN_PX, space - extent - DOCK_MARGIN_PX);
}

/** A point that keeps a box of this size wholly inside the viewport. */
export function clampPoint(point: DockPoint, size: Box, view: Box): DockPoint {
  return {
    left: Math.min(Math.max(point.left, DOCK_MARGIN_PX), furthest(view.width, size.width)),
    top: Math.min(Math.max(point.top, DOCK_MARGIN_PX), furthest(view.height, size.height)),
  };
}

/** The point remembered in this browser, or undefined when the dock sits in its default corner. */
export function readDockPoint(storage: () => Storage): DockPoint | undefined {
  try {
    const raw = storage().getItem(DOCK_KEY);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { left, top } = parsed as { left?: unknown; top?: unknown };
    const numbered = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
    return numbered(left) && numbered(top)
      ? { left: left as number, top: top as number }
      : undefined;
  } catch {
    // No note, or one that cannot be read: the dock starts in its default corner.
    return undefined;
  }
}

export function writeDockPoint(storage: () => Storage, point: DockPoint): void {
  try {
    storage().setItem(DOCK_KEY, JSON.stringify(point));
  } catch {
    // Private browsing can refuse storage; the dock still moves, it just forgets.
  }
}

export function forgetDockPoint(storage: () => Storage): void {
  try {
    storage().removeItem(DOCK_KEY);
  } catch {
    // Nothing to forget when storage is refused.
  }
}

/** Puts the dock at a point, or back in its default corner when there is none. */
export function placeDock(dock: HTMLElement, point: DockPoint | undefined): void {
  if (!point) {
    for (const side of ['left', 'top', 'right', 'bottom']) dock.style.removeProperty(side);
    return;
  }
  dock.style.left = `${point.left}px`;
  dock.style.top = `${point.top}px`;
  dock.style.right = 'auto';
  dock.style.bottom = 'auto';
}

/** The handle an event happened on, when it happened on one. */
function handleOf(event: Event): HTMLElement | undefined {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return undefined;
  return target.closest<HTMLElement>('[data-drag-handle]') ?? undefined;
}

/**
 * Makes the dock draggable by its handle, with the keyboard and by double-click, and keeps it
 * inside the viewport when the window changes size.
 */
export function installDockDragging(dock: HTMLElement, storage: () => Storage): void {
  const view = (): Box => ({ width: window.innerWidth, height: window.innerHeight });
  const box = (): DOMRect => dock.getBoundingClientRect();
  const place = (point: DockPoint): DockPoint => {
    const { width, height } = box();
    const clamped = clampPoint(point, { width, height }, view());
    placeDock(dock, clamped);
    return clamped;
  };

  let drag: { x: number; y: number; left: number; top: number } | undefined;

  const onMove = (event: PointerEvent) => {
    if (!drag) return;
    // Without this a touch drag would scroll the page and a mouse drag would select its text.
    event.preventDefault();
    place({ left: drag.left + event.clientX - drag.x, top: drag.top + event.clientY - drag.y });
  };
  const onUp = () => {
    if (!drag) return;
    drag = undefined;
    listen(false);
    const { left, top } = box();
    writeDockPoint(storage, { left, top });
  };
  /** The drag listens on the window, so it survives the bar being redrawn under the pointer. */
  function listen(add: boolean): void {
    if (add) {
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      return;
    }
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
  }

  dock.addEventListener('pointerdown', (event) => {
    const handle = handleOf(event);
    if (!handle) return;
    const { left, top } = box();
    drag = { x: event.clientX, y: event.clientY, left, top };
    if (Number.isInteger(event.pointerId)) handle.setPointerCapture(event.pointerId);
    listen(true);
  });

  dock.addEventListener('dblclick', (event) => {
    if (!handleOf(event)) return;
    forgetDockPoint(storage);
    placeDock(dock, undefined);
  });

  dock.addEventListener('keydown', (event) => {
    if (!handleOf(event)) return;
    const step = STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    const { left, top } = box();
    writeDockPoint(storage, place({ left: left + step[0], top: top + step[1] }));
  });

  window.addEventListener('resize', () => {
    const remembered = readDockPoint(storage);
    // Nothing remembered means the dock sits in its default corner, which is always inside.
    if (remembered) writeDockPoint(storage, place(remembered));
  });

  const start = readDockPoint(storage);
  if (start) place(start);
}
