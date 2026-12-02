import { describe, expect, it } from 'vitest';
import {
  GLIDE_FACTOR,
  glideStep,
  isJump,
  JUMP_DISTANCE,
  SETTLE_DISTANCE,
} from '../src/overlay/glide.ts';

describe('a gliding cursor', () => {
  it('covers its share of the distance each frame', () => {
    expect(glideStep({ x: 0, y: 0 }, { x: 100, y: 0 })).toEqual({ x: 100 * GLIDE_FACTOR, y: 0 });
  });

  it('settles exactly on its target once close enough', () => {
    expect(glideStep({ x: 10, y: 10 }, { x: 10 + SETTLE_DISTANCE, y: 10 })).toEqual({
      x: 10 + SETTLE_DISTANCE,
      y: 10,
    });
  });

  it('reaches its target within a few frames', () => {
    let at = { x: 0, y: 0 };
    const to = { x: 300, y: 200 };
    let frames = 0;
    while ((at.x !== to.x || at.y !== to.y) && frames < 100) {
      at = glideStep(at, to);
      frames += 1;
    }
    expect(at).toEqual(to);
    expect(frames).toBeLessThan(25);
  });

  it('jumps rather than glides across a long distance, and glides across a short one', () => {
    expect(isJump({ x: 0, y: 0 }, { x: JUMP_DISTANCE + 1, y: 0 })).toBe(true);
    expect(isJump({ x: 0, y: 0 }, { x: JUMP_DISTANCE, y: 0 })).toBe(false);
  });
});
