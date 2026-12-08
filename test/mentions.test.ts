import { describe, expect, it } from 'vitest';
import {
  findMentions,
  firstWords,
  mentionAt,
  resolveMentions,
  splitMentions,
} from '../src/shared/mentions.ts';

const has = (numbers: number[]) => (number: number) => numbers.includes(number);

describe('findMentions', () => {
  it('finds every #n, with where it sits', () => {
    expect(findMentions('Same as #1, and #22 too')).toEqual([
      { number: 1, start: 8, end: 10 },
      { number: 22, start: 16, end: 19 },
    ]);
  });

  it('finds none in plain text', () => {
    expect(findMentions('No mentions here')).toEqual([]);
  });
});

describe('splitMentions', () => {
  it('cuts the text into runs and mentions', () => {
    expect(splitMentions('Same as #1 please', has([1]))).toEqual([
      { text: 'Same as ' },
      { text: '#1', number: 1 },
      { text: ' please' },
    ]);
  });

  it('keeps a #n that names no comment as plain text', () => {
    expect(splitMentions('See issue #42', has([1]))).toEqual([{ text: 'See issue #42' }]);
  });

  it('handles text that starts and ends with a mention', () => {
    expect(splitMentions('#1 and #2', has([1, 2]))).toEqual([
      { text: '#1', number: 1 },
      { text: ' and ' },
      { text: '#2', number: 2 },
    ]);
  });

  it('returns nothing for empty text', () => {
    expect(splitMentions('', has([1]))).toEqual([]);
  });
});

describe('firstWords', () => {
  it('leaves short text alone, with its spacing tidied', () => {
    expect(firstWords('Make   the hero\nbigger')).toBe('Make the hero bigger');
  });

  it('cuts long text and says so', () => {
    const long = 'a'.repeat(60);
    expect(firstWords(long)).toBe(`${'a'.repeat(40)}…`);
  });
});

describe('resolveMentions', () => {
  it('spells a mention out with the words it points at', () => {
    expect(
      resolveMentions('Same as #1 please', (n) => (n === 1 ? 'Make the hero bigger' : undefined)),
    ).toBe('Same as #1 (→ "Make the hero bigger") please');
  });

  it('leaves a #n that names no comment alone', () => {
    expect(resolveMentions('See issue #42', () => undefined)).toBe('See issue #42');
  });

  it('resolves several mentions in one text', () => {
    const label = (n: number) => (n === 1 ? 'One' : n === 2 ? 'Two' : undefined);
    expect(resolveMentions('#1 then #2', label)).toBe('#1 (→ "One") then #2 (→ "Two")');
  });
});

describe('mentionAt', () => {
  it('sees a # just typed at the end', () => {
    expect(mentionAt('Look at #', 9)).toEqual({ start: 8, query: '' });
  });

  it('sees the digits typed after it', () => {
    expect(mentionAt('Look at #12', 11)).toEqual({ start: 8, query: '12' });
  });

  it('sees a # at the very start', () => {
    expect(mentionAt('#', 1)).toEqual({ start: 0, query: '' });
  });

  it('does not see a # in the middle of a word', () => {
    expect(mentionAt('a#1', 3)).toBeUndefined();
  });

  it('does not see a second # of a doubled one', () => {
    expect(mentionAt('##', 2)).toBeUndefined();
  });

  it('sees nothing once the caret has moved past the mention', () => {
    expect(mentionAt('Look at #12 now', 15)).toBeUndefined();
  });

  it('sees nothing when no # was typed', () => {
    expect(mentionAt('Look at this', 12)).toBeUndefined();
  });
});
