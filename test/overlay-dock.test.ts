// @vitest-environment jsdom
// Moving the toolbar: dragging by its handle, staying inside the viewport, remembering where it
// was left, putting it back with a double-click, and moving it with the arrow keys.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  clampPoint,
  DOCK_KEY,
  DOCK_MARGIN_PX,
  DOCK_STEP_PX,
  installDockDragging,
  readDockPoint,
} from '../src/overlay/dock.ts';

const VIEW = { width: 800, height: 600 };
const SIZE = { width: 200, height: 100 };

let dock: HTMLElement;
let handle: HTMLElement;
let storage: Storage;

beforeEach(() => {
  localStorage.clear();
  storage = localStorage;
  Object.defineProperty(window, 'innerWidth', { value: VIEW.width, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: VIEW.height, configurable: true });
  dock = document.createElement('div');
  handle = document.createElement('button');
  handle.setAttribute('data-drag-handle', '');
  dock.append(handle);
  document.body.replaceChildren(dock);
  // jsdom lays nothing out, so the dock reports the box its own style asks for.
  dock.getBoundingClientRect = () => {
    const left = Number.parseFloat(dock.style.left || '0');
    const top = Number.parseFloat(dock.style.top || '0');
    return {
      left,
      top,
      width: SIZE.width,
      height: SIZE.height,
      right: 0,
      bottom: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  };
});

const at = (node: EventTarget, type: string, x = 0, y = 0) =>
  node.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }),
  );

const installed = () => installDockDragging(dock, () => storage);

describe('clampPoint', () => {
  it('keeps a box of this size inside the viewport', () => {
    expect(clampPoint({ left: 10, top: 20 }, SIZE, VIEW)).toEqual({ left: 10, top: 20 });
    expect(clampPoint({ left: -500, top: -500 }, SIZE, VIEW)).toEqual({
      left: DOCK_MARGIN_PX,
      top: DOCK_MARGIN_PX,
    });
    expect(clampPoint({ left: 5000, top: 5000 }, SIZE, VIEW)).toEqual({
      left: VIEW.width - SIZE.width - DOCK_MARGIN_PX,
      top: VIEW.height - SIZE.height - DOCK_MARGIN_PX,
    });
  });

  it('still fits a box larger than the viewport', () => {
    expect(clampPoint({ left: 5000, top: 5000 }, { width: 5000, height: 5000 }, VIEW)).toEqual({
      left: DOCK_MARGIN_PX,
      top: DOCK_MARGIN_PX,
    });
  });
});

describe('dragging the dock', () => {
  it('moves with the pointer, and remembers where it was left', () => {
    installed();
    at(handle, 'pointerdown', 100, 100);
    at(window, 'pointermove', 160, 140);
    expect(dock.style.left).toBe('60px');
    expect(dock.style.top).toBe('40px');
    at(window, 'pointerup', 160, 140);
    expect(readDockPoint(() => storage)).toEqual({ left: 60, top: 40 });
  });

  it('stops moving once the pointer is up', () => {
    installed();
    at(handle, 'pointerdown', 100, 100);
    at(window, 'pointermove', 160, 140);
    at(window, 'pointerup', 160, 140);
    at(window, 'pointermove', 300, 300);
    expect(dock.style.left).toBe('60px');
  });

  it('never leaves the viewport', () => {
    installed();
    at(handle, 'pointerdown', 100, 100);
    at(window, 'pointermove', 5000, 5000);
    expect(dock.style.left).toBe(`${VIEW.width - SIZE.width - DOCK_MARGIN_PX}px`);
    expect(dock.style.top).toBe(`${VIEW.height - SIZE.height - DOCK_MARGIN_PX}px`);
  });

  it('ignores a press that is not on the handle', () => {
    installed();
    at(dock, 'pointerdown', 100, 100);
    at(window, 'pointermove', 300, 300);
    expect(dock.style.left).toBe('');
  });

  it('starts where this browser last left it', () => {
    storage.setItem(DOCK_KEY, JSON.stringify({ left: 120, top: 80 }));
    installed();
    expect(dock.style.left).toBe('120px');
    expect(dock.style.top).toBe('80px');
    expect(dock.style.right).toBe('auto');
    expect(dock.style.bottom).toBe('auto');
  });

  it('goes back to the default corner on a double-click, and forgets the place', () => {
    storage.setItem(DOCK_KEY, JSON.stringify({ left: 120, top: 80 }));
    installed();
    at(handle, 'dblclick');
    expect(dock.style.left).toBe('');
    expect(dock.style.top).toBe('');
    expect(dock.style.right).toBe('');
    expect(dock.style.bottom).toBe('');
    expect(readDockPoint(() => storage)).toBeUndefined();
  });

  it('is pulled back inside when the window gets smaller', () => {
    storage.setItem(DOCK_KEY, JSON.stringify({ left: 500, top: 400 }));
    installed();
    Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 300, configurable: true });
    window.dispatchEvent(new Event('resize'));
    expect(dock.style.left).toBe(`${400 - SIZE.width - DOCK_MARGIN_PX}px`);
    expect(dock.style.top).toBe(`${300 - SIZE.height - DOCK_MARGIN_PX}px`);
    expect(readDockPoint(() => storage)).toEqual({
      left: 400 - SIZE.width - DOCK_MARGIN_PX,
      top: 300 - SIZE.height - DOCK_MARGIN_PX,
    });
  });
});

describe('moving the dock with the keyboard', () => {
  it('moves one step per arrow key, and remembers it', () => {
    storage.setItem(DOCK_KEY, JSON.stringify({ left: 100, top: 100 }));
    installed();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(dock.style.left).toBe(`${100 - DOCK_STEP_PX}px`);
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(dock.style.top).toBe(`${100 + DOCK_STEP_PX}px`);
    expect(readDockPoint(() => storage)).toEqual({ left: 90, top: 110 });
  });

  it('leaves every other key alone', () => {
    storage.setItem(DOCK_KEY, JSON.stringify({ left: 100, top: 100 }));
    installed();
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(dock.style.left).toBe('100px');
  });
});
