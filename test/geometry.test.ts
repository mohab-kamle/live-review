import { describe, expect, it } from 'vitest';
import { fractionsWithin, pageKeyFor } from '../src/overlay/geometry.ts';

describe('pageKeyFor', () => {
  it('names a page by its path, without search or hash', () => {
    expect(pageKeyFor(new URL('https://x.example/pricing?x=1#top'))).toBe('/pricing');
  });

  it('gives the same key on any host, so a tunnel and localhost agree', () => {
    const local = pageKeyFor(new URL('http://127.0.0.1:4747/a'));
    expect(pageKeyFor(new URL('https://abc.trycloudflare.com/a'))).toBe(local);
  });
});

describe('fractionsWithin', () => {
  const box = { left: 100, top: 50, width: 200, height: 100 } as DOMRect;

  it('places a point inside the box', () => {
    expect(fractionsWithin(box, { x: 150, y: 75 })).toEqual({ x: 0.25, y: 0.25 });
  });

  it('clamps a point outside the box to its edge', () => {
    expect(fractionsWithin(box, { x: 400, y: 0 })).toEqual({ x: 1, y: 0 });
  });

  it('puts a point in an empty box at its corner', () => {
    expect(fractionsWithin({ ...box, width: 0, height: 0 }, { x: 1, y: 1 })).toEqual({
      x: 0,
      y: 0,
    });
  });
});
