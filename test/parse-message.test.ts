import { describe, expect, it } from 'vitest';
import { parseClientMessage } from '../src/server/parse-message.ts';
import { LIMITS } from '../src/shared/protocol.ts';

const comment = {
  type: 'comment-add',
  page: '/',
  selector: 'h1',
  snippet: 'Hi',
  text: 'Bigger',
};

describe('parseClientMessage', () => {
  it('accepts a well-formed comment', () => {
    expect(parseClientMessage(comment)).toEqual(comment);
  });

  it('rejects a message of an unknown type', () => {
    expect(parseClientMessage({ type: 'delete-everything' })).toBeUndefined();
  });

  it('rejects something that is not an object', () => {
    expect(parseClientMessage('hello')).toBeUndefined();
  });

  it('accepts comment text at the length limit', () => {
    expect(parseClientMessage({ ...comment, text: 'a'.repeat(LIMITS.text) })).toBeDefined();
  });

  it('rejects comment text one past the length limit', () => {
    expect(parseClientMessage({ ...comment, text: 'a'.repeat(LIMITS.text + 1) })).toBeUndefined();
  });

  it('rejects an empty comment', () => {
    expect(parseClientMessage({ ...comment, text: '   ' })).toBeUndefined();
  });

  it('rejects a snippet one past its limit', () => {
    expect(
      parseClientMessage({ ...comment, snippet: 'a'.repeat(LIMITS.snippet + 1) }),
    ).toBeUndefined();
  });

  it('rejects a name one past its limit', () => {
    expect(
      parseClientMessage({ type: 'hello', name: 'a'.repeat(LIMITS.name + 1) }),
    ).toBeUndefined();
  });

  it('rejects a cursor outside its element', () => {
    const anchor = { page: '/', selector: 'h1', x: 1.5, y: 0 };
    expect(parseClientMessage({ type: 'cursor', anchor })).toBeUndefined();
  });

  it('rejects a decision other than approve or skip', () => {
    expect(
      parseClientMessage({ type: 'comment-decide', id: 'a', decision: 'done' }),
    ).toBeUndefined();
  });

  it('drops fields a message does not define', () => {
    const parsed = parseClientMessage({ ...comment, status: 'approved', role: 'host' });
    expect(parsed).toEqual(comment);
  });
});

describe('parseClientMessage, more shapes', () => {
  it('trims a name', () => {
    expect(parseClientMessage({ type: 'hello', name: '  Rae  ' })).toEqual({
      type: 'hello',
      name: 'Rae',
    });
  });

  it('rejects a token one past its limit', () => {
    expect(
      parseClientMessage({ type: 'hello', name: 'R', token: 'a'.repeat(LIMITS.token + 1) }),
    ).toBeUndefined();
  });

  it('accepts a view without an anchor', () => {
    const view = { type: 'view', href: '/a?b=1', scroll: { fraction: 0.5 } };
    expect(parseClientMessage(view)).toEqual(view);
  });

  it('rejects a view with a broken anchor', () => {
    const view = { type: 'view', href: '/', scroll: { fraction: 0, anchor: { page: '/' } } };
    expect(parseClientMessage(view)).toBeUndefined();
  });

  it('rejects a cursor whose fraction is not a number', () => {
    const anchor = { page: '/', selector: 'h1', x: '0.5', y: 0 };
    expect(parseClientMessage({ type: 'cursor', anchor })).toBeUndefined();
  });

  it('accepts a device id on hello', () => {
    expect(parseClientMessage({ type: 'hello', name: 'Rae', device: 'a1b2c3d4-e5f6' })).toEqual({
      type: 'hello',
      name: 'Rae',
      device: 'a1b2c3d4-e5f6',
    });
  });

  it('keeps the hello and forgets a device id that does not look like one', () => {
    for (const device of [
      'short',
      'a'.repeat(LIMITS.id + 1),
      'has spaces in it',
      'has_underscores',
      42,
      null,
    ]) {
      expect(parseClientMessage({ type: 'hello', name: 'Rae', device })).toEqual({
        type: 'hello',
        name: 'Rae',
      });
    }
  });

  it('accepts a focus message, and rejects one without a page', () => {
    expect(parseClientMessage({ type: 'focus', page: '/pricing' })).toEqual({
      type: 'focus',
      page: '/pricing',
    });
    expect(parseClientMessage({ type: 'focus' })).toBeUndefined();
  });

  it('rejects an array', () => {
    expect(parseClientMessage([{ type: 'point-clear' }])).toBeUndefined();
  });
});
