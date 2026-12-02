// Remote cursors that glide. Positions arrive about 30 times a second; drawing each one as it
// lands makes the cursor jump. Each person keeps one element, and every animation frame moves it
// part of the way towards the latest position, so it moves smoothly and catches up within a few
// frames. A cursor that first appears, or jumps far (a new page, a big scroll), is placed at once.

/** The share of the remaining distance a cursor covers each frame. */
export const GLIDE_FACTOR = 0.35;
/** Closer than this, in pixels, a cursor is placed on its target and stops moving. */
export const SETTLE_DISTANCE = 0.5;
/** Further than this, in pixels, a cursor jumps instead of gliding. */
export const JUMP_DISTANCE = 600;

export interface Point {
  x: number;
  y: number;
}

/** One frame of movement from `from` towards `to`. */
export function glideStep(from: Point, to: Point, factor = GLIDE_FACTOR): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.hypot(dx, dy) <= SETTLE_DISTANCE) return { ...to };
  return { x: from.x + dx * factor, y: from.y + dy * factor };
}

/** Whether a move is too far to glide. */
export function isJump(from: Point, to: Point): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) > JUMP_DISTANCE;
}

interface Glider {
  node: HTMLElement;
  at: Point;
  to: Point;
}

/** Keeps one element per remote cursor in `layer` and glides it to each new position. */
export class CursorGlider {
  private readonly gliders = new Map<string, Glider>();
  private frame: number | undefined;

  constructor(
    private readonly layer: HTMLElement,
    private readonly reducedMotion: () => boolean,
  ) {}

  /**
   * Sets where every cursor should be. `make` builds the element for a cursor seen for the first
   * time, or when `key` (its look: name and colour) changed; cursors left out are removed.
   */
  update(targets: Map<string, { point: Point; key: string; make: () => HTMLElement }>): void {
    for (const [id, glider] of this.gliders) {
      if (!targets.has(id)) {
        glider.node.remove();
        this.gliders.delete(id);
      }
    }
    for (const [id, target] of targets) {
      let glider = this.gliders.get(id);
      if (glider && glider.node.dataset.key !== target.key) {
        glider.node.remove();
        glider = undefined;
      }
      if (!glider) {
        const node = target.make();
        node.dataset.key = target.key;
        this.layer.append(node);
        glider = { node, at: { ...target.point }, to: { ...target.point } };
        this.gliders.set(id, glider);
        place(glider);
        continue;
      }
      glider.to = { ...target.point };
      if (this.reducedMotion() || isJump(glider.at, glider.to)) {
        glider.at = { ...glider.to };
        place(glider);
      }
    }
    this.animate();
  }

  /** Removes every cursor and stops animating. */
  clear(): void {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    for (const glider of this.gliders.values()) glider.node.remove();
    this.gliders.clear();
  }

  private animate(): void {
    if (this.frame !== undefined) return;
    const tick = () => {
      this.frame = undefined;
      let moving = false;
      for (const glider of this.gliders.values()) {
        if (glider.at.x === glider.to.x && glider.at.y === glider.to.y) continue;
        glider.at = glideStep(glider.at, glider.to);
        place(glider);
        moving = true;
      }
      if (moving) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
}

function place(glider: Glider): void {
  glider.node.style.transform = `translate3d(${glider.at.x - 2}px, ${glider.at.y - 2}px, 0)`;
}
