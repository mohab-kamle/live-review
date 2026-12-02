// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { elementFor, selectorFor, snippetOf } from '../src/shared/selector.ts';

function render(html: string): void {
  document.body.innerHTML = html;
}

function only(selector: string): Element {
  const found = document.querySelector(selector);
  if (!found) throw new Error(`Test page has no ${selector}`);
  return found;
}

/** Every selector the builder writes must find the element it was written for, and only it. */
function roundTrips(element: Element): boolean {
  return elementFor(selectorFor(element)) === element;
}

describe('selectorFor', () => {
  beforeEach(() => render(''));

  it('uses an id when the element has a stable one', () => {
    render('<main><h1 id="pricing">Pricing</h1></main>');
    expect(selectorFor(only('h1'))).toBe('[id="pricing"]');
  });

  it('ignores ids React generates, which change between renders', () => {
    render('<div><input id=":r1:" /></div>');
    expect(selectorFor(only('input'))).not.toContain(':r1:');
    expect(roundTrips(only('input'))).toBe(true);
  });

  it('uses a test id before falling back to position', () => {
    render('<section><button data-testid="start">Start</button><button>Other</button></section>');
    expect(selectorFor(only('[data-testid="start"]'))).toBe('button[data-testid="start"]');
  });

  it('uses an accessible name when it is unique', () => {
    render('<nav><a aria-label="Home" href="/">x</a><a href="/b">b</a></nav>');
    expect(selectorFor(only('a'))).toBe('a[aria-label="Home"]');
  });

  it('skips an accessible name two elements share', () => {
    render(
      '<p><a aria-label="More" href="/a">a</a></p><p><a aria-label="More" href="/b">b</a></p>',
    );
    const second = document.querySelectorAll('a')[1];
    if (!second) throw new Error('Test page has no second link');
    expect(selectorFor(second)).not.toBe('a[aria-label="More"]');
    expect(roundTrips(second)).toBe(true);
  });

  it('anchors a position path on the nearest ancestor with an id', () => {
    render('<ul id="plans"><li>One</li><li>Two</li><li>Three</li></ul>');
    const third = document.querySelectorAll('li')[2];
    if (!third) throw new Error('Test page has no third item');
    expect(selectorFor(third)).toBe('[id="plans"] > li:nth-of-type(3)');
  });

  it('builds a path from the root when nothing on the way has an id', () => {
    render('<div><p>a</p><p><span>b</span></p></div>');
    const selector = selectorFor(only('span'));
    expect(selector.startsWith('html > body:nth-of-type(1)')).toBe(true);
    expect(roundTrips(only('span'))).toBe(true);
  });

  it('escapes quotes in attribute values', () => {
    render('<button data-testid=\'say "hi"\'>Hi</button>');
    expect(roundTrips(only('button'))).toBe(true);
  });
});

describe('elementFor', () => {
  it('returns null for a selector that matches nothing', () => {
    render('<p>a</p>');
    expect(elementFor('[id="missing"]')).toBeNull();
  });

  it('returns null for a selector that matches more than one element', () => {
    render('<p>a</p><p>b</p>');
    expect(elementFor('p')).toBeNull();
  });

  it('returns null for a selector that is not valid CSS', () => {
    expect(elementFor('>>>')).toBeNull();
  });
});

describe('snippetOf', () => {
  it('squeezes whitespace', () => {
    render('<p>  Plan   your\n launch </p>');
    expect(snippetOf(only('p'), 120)).toBe('Plan your launch');
  });

  it('keeps text exactly at the limit whole', () => {
    render(`<p>${'a'.repeat(10)}</p>`);
    expect(snippetOf(only('p'), 10)).toBe('a'.repeat(10));
  });

  it('cuts text one past the limit and marks the cut', () => {
    render(`<p>${'a'.repeat(11)}</p>`);
    expect(snippetOf(only('p'), 10)).toBe(`${'a'.repeat(9)}…`);
  });
});
