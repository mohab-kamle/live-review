import { describe, expect, it } from 'vitest';
import {
  addPick,
  clearSelection,
  type Pick,
  readSelection,
  removePick,
  SELECTION_KEY,
  samePick,
  selectionSummary,
  togglePick,
  writeSelection,
} from '../src/overlay/selection.ts';

function fakeStorage(initial?: string) {
  const items = new Map<string, string>();
  if (initial !== undefined) items.set(SELECTION_KEY, initial);
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    raw: () => items.get(SELECTION_KEY),
  } as unknown as Storage & { raw: () => string | undefined };
}

const hero: Pick = { page: '/', selector: 'h1', snippet: 'Hello' };
const lead: Pick = { page: '/about', selector: 'p.lead', snippet: 'About us' };
const cta: Pick = { page: '/', selector: 'a.cta', snippet: 'Start' };

const throwing = () => {
  throw new Error('storage refused');
};

describe('samePick', () => {
  it('is the same element on the same page', () => {
    expect(samePick(hero, { ...hero, snippet: 'Hi again' })).toBe(true);
  });

  it('is not the same element on another page', () => {
    expect(samePick(hero, { ...hero, page: '/about' })).toBe(false);
  });

  it('is not another element on the same page', () => {
    expect(samePick(hero, cta)).toBe(false);
  });
});

describe('addPick', () => {
  it('appends a pick that is not there yet', () => {
    expect(addPick([hero], lead)).toEqual([hero, lead]);
  });

  it('leaves the list alone when the pick is already there', () => {
    expect(addPick([hero, lead], { ...hero, snippet: 'other words' })).toEqual([hero, lead]);
  });

  it('leaves the list alone when it is full', () => {
    const full = Array.from({ length: 3 }, (_, index) => ({
      page: '/',
      selector: `div:nth-of-type(${index + 1})`,
      snippet: '',
    }));
    expect(addPick(full, lead, 3)).toBe(full);
  });

  it('does not change the list it was given', () => {
    const picks = [hero];
    addPick(picks, lead);
    expect(picks).toEqual([hero]);
  });
});

describe('removePick', () => {
  it('takes a pick out', () => {
    expect(removePick([hero, lead], hero)).toEqual([lead]);
  });

  it('leaves the list alone when the pick is not in it', () => {
    expect(removePick([hero], lead)).toEqual([hero]);
  });
});

describe('togglePick', () => {
  it('adds a pick that is not there', () => {
    expect(togglePick([hero], lead)).toEqual([hero, lead]);
  });

  it('takes out a pick that is there', () => {
    expect(togglePick([hero, lead], lead)).toEqual([hero]);
  });

  it('takes out the last pick, leaving nothing', () => {
    expect(togglePick([hero], hero)).toEqual([]);
  });

  it('refuses to add past the cap', () => {
    const full = [hero, lead, cta];
    const extra: Pick = { page: '/', selector: 'footer', snippet: '' };
    expect(togglePick(full, extra, 3)).toEqual(full);
  });
});

describe('selectionSummary', () => {
  it('counts one item', () => {
    expect(selectionSummary([hero])).toBe('1 item');
  });

  it('counts several items on one page', () => {
    expect(selectionSummary([hero, cta])).toBe('2 items');
  });

  it('counts the pages too when they differ', () => {
    expect(selectionSummary([hero, lead, cta])).toBe('3 items · 2 pages');
  });

  it('says nothing is picked', () => {
    expect(selectionSummary([])).toBe('0 items');
  });
});

describe('the selection in storage', () => {
  it('reads back what was written', () => {
    const storage = fakeStorage();
    writeSelection(() => storage, [hero, lead]);
    expect(readSelection(() => storage)).toEqual([hero, lead]);
  });

  it('keeps at most ten picks', () => {
    const storage = fakeStorage();
    const many = Array.from({ length: 12 }, (_, index) => ({
      page: '/',
      selector: `div:nth-of-type(${index + 1})`,
      snippet: '',
    }));
    writeSelection(() => storage, many);
    expect(readSelection(() => storage)).toHaveLength(10);
  });

  it('reads nothing when nothing was written', () => {
    expect(readSelection(() => fakeStorage())).toEqual([]);
  });

  it('reads nothing from a value that is not JSON', () => {
    expect(readSelection(() => fakeStorage('{not json'))).toEqual([]);
  });

  it('reads nothing from a value that is not a list', () => {
    expect(readSelection(() => fakeStorage('{"page":"/"}'))).toEqual([]);
  });

  it('drops entries that are not picks', () => {
    const stored = JSON.stringify([hero, { page: '/' }, null, 'h1', lead]);
    expect(readSelection(() => fakeStorage(stored))).toEqual([hero, lead]);
  });

  it('reads nothing when storage refuses', () => {
    expect(readSelection(throwing)).toEqual([]);
  });

  it('writes and clears without throwing when storage refuses', () => {
    expect(() => writeSelection(throwing, [hero])).not.toThrow();
    expect(() => clearSelection(throwing)).not.toThrow();
  });

  it('clears what was written', () => {
    const storage = fakeStorage();
    writeSelection(() => storage, [hero]);
    clearSelection(() => storage);
    expect(readSelection(() => storage)).toEqual([]);
  });
});
