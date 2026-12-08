import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseClientMessage } from '../src/server/parse-message.ts';
import {
  addComment,
  editComment,
  makeGo,
  markWorking,
  numberComments,
  readComments,
  readStore,
  stampSent,
  writeComments,
  writeStore,
} from '../src/server/store.ts';
import type { ReviewComment } from '../src/shared/protocol.ts';

const input = { page: '/', selector: 'h1', snippet: 'Hello', text: 'Make it bigger' };
const reviewer = { name: 'Rae', role: 'reviewer' as const, id: 'person-rae' };
const host = { name: 'Hana', role: 'host' as const, id: 'person-hana' };

let directory: string | undefined;
const fileIn = () => {
  directory = mkdtempSync(join(tmpdir(), 'live-review-'));
  mkdirSync(join(directory, 'nested'), { recursive: true });
  return join(directory, 'nested', 'comments.json');
};
afterEach(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});

const legacy = (id: string, createdAt: string) =>
  ({
    id,
    page: '/',
    selector: 'h1',
    snippet: '',
    text: 'Hi',
    author: 'Rae',
    role: 'reviewer',
    status: 'new',
    createdAt,
    updatedAt: createdAt,
  }) as ReviewComment;

function added(comments: readonly ReviewComment[] = []) {
  const outcome = addComment(comments, input, reviewer);
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome.comments;
}

describe('the comment file, with a go in it', () => {
  it('reads a file written before go existed, as an array', () => {
    const file = fileIn();
    writeFileSync(file, JSON.stringify([legacy('a', '2024-01-01T00:00:00.000Z')]));
    const store = readStore(file);
    expect(store.comments).toHaveLength(1);
    expect(store.go).toBeUndefined();
  });

  it('writes the comments and the go as one object', () => {
    const file = fileIn();
    const comments = added();
    writeStore(file, { comments, go: { at: '2030-01-01T00:00:00.000Z', ids: ['a'] } });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      comments,
      go: { at: '2030-01-01T00:00:00.000Z', ids: ['a'] },
    });
  });

  it('keeps the go when the CLI writes the comments back', () => {
    const file = fileIn();
    const comments = added();
    writeStore(file, { comments, go: { at: '2030-01-01T00:00:00.000Z', ids: ['a'] } });
    writeComments(
      file,
      comments.map((comment) => ({ ...comment, status: 'done' })),
    );
    expect(readStore(file).go).toEqual({ at: '2030-01-01T00:00:00.000Z', ids: ['a'] });
  });

  it('refuses a file whose go is not a go', () => {
    const file = fileIn();
    writeFileSync(file, JSON.stringify({ comments: [], go: { at: 1 } }));
    expect(() => readStore(file)).toThrow();
  });

  it('still refuses a malformed comment', () => {
    const file = fileIn();
    writeFileSync(file, JSON.stringify({ comments: [{ id: 'x', status: 'shipped' }] }));
    expect(() => readStore(file)).toThrow();
  });
});

describe('numberComments', () => {
  it('leaves numbered comments alone', () => {
    const list = added();
    const numbered = numberComments(list);
    expect(numbered.changed).toBe(false);
    expect(numbered.comments).toEqual(list);
  });

  it('numbers the rest by age, never reusing a taken number', () => {
    const numbered = numberComments([
      { ...legacy('a', '2024-01-01T00:00:00.000Z'), number: 2 },
      legacy('b', '2024-01-02T00:00:00.000Z'),
      legacy('c', '2024-01-03T00:00:00.000Z'),
    ]);
    expect(numbered.changed).toBe(true);
    expect(numbered.comments.map((comment) => comment.number)).toEqual([2, 1, 3]);
  });

  it('numbers a comment that carries none, on read', () => {
    const file = fileIn();
    writeFileSync(file, JSON.stringify([legacy('a', '2024-01-01T00:00:00.000Z')]));
    expect(readComments(file)[0]?.number).toBeUndefined();
  });
});

describe('editComment', () => {
  it('refuses an edit once the comment is done', () => {
    const list = added().map((comment) => ({ ...comment, status: 'done' as const }));
    expect(
      editComment(list, {
        id: list[0]?.id ?? '',
        text: 'x',
        personId: 'person-rae',
        role: 'reviewer',
      }).ok,
    ).toBe(false);
  });

  it('refuses an empty edit', () => {
    const list = added();
    expect(
      editComment(list, {
        id: list[0]?.id ?? '',
        text: '   ',
        personId: 'person-rae',
        role: 'host',
      }).ok,
    ).toBe(false);
  });

  it('refuses a host who is not the author when the comment has no author id', () => {
    const list = added().map(({ authorId, ...rest }) => rest);
    expect(
      editComment(list, {
        id: list[0]?.id ?? '',
        text: 'x',
        personId: 'person-rae',
        role: 'reviewer',
      }).ok,
    ).toBe(false);
  });
});

describe('makeGo', () => {
  it('names the approved comments only', () => {
    const list = added().map((comment, index) =>
      index === 0 ? { ...comment, status: 'approved' as const } : comment,
    );
    const made = makeGo(list, 'host', new Date('2030-01-01T00:00:00.000Z'));
    expect(made.ok && made.go).toEqual({ at: '2030-01-01T00:00:00.000Z', ids: [list[0]?.id] });
  });

  it('refuses a reviewer', () => {
    expect(makeGo(added(), 'reviewer').ok).toBe(false);
  });
});

describe('addComment with targets', () => {
  it("takes the first target as the comment's own page and selector", () => {
    const outcome = addComment(
      [],
      {
        ...input,
        targets: [
          { page: '/about', selector: 'p', snippet: 'About' },
          { page: '/', selector: 'h1', snippet: 'Hello' },
        ],
      },
      reviewer,
    );
    expect(outcome.ok && outcome.comments[0]).toMatchObject({
      page: '/about',
      selector: 'p',
      snippet: 'About',
    });
  });

  it('refuses eleven targets', () => {
    const targets = Array.from({ length: 11 }, (_, index) => ({
      page: '/',
      selector: `div:nth-of-type(${index + 1})`,
      snippet: '',
    }));
    expect(addComment([], { ...input, targets }, reviewer).ok).toBe(false);
  });

  it('refuses an empty list of targets', () => {
    expect(addComment([], { ...input, targets: [] }, reviewer).ok).toBe(false);
  });

  it('records the author id so they can edit it later', () => {
    const outcome = addComment([], input, host);
    expect(outcome.ok && outcome.comments[0]?.authorId).toBe('person-hana');
  });
});

describe('parseClientMessage, targets and the new messages', () => {
  const comment = {
    type: 'comment-add',
    page: '/',
    selector: 'h1',
    snippet: 'Hi',
    text: 'Bigger',
  };
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      page: '/',
      selector: `div:nth-of-type(${index + 1})`,
      snippet: '',
    }));

  it("accepts one target and keeps the first as the message's own fields", () => {
    const parsed = parseClientMessage({ ...comment, targets: many(1) });
    expect(parsed).toMatchObject({ page: '/', selector: 'div:nth-of-type(1)' });
  });

  it('accepts ten targets', () => {
    expect(parseClientMessage({ ...comment, targets: many(10) })).toBeDefined();
  });

  it('rejects eleven targets', () => {
    expect(parseClientMessage({ ...comment, targets: many(11) })).toBeUndefined();
  });

  it('rejects an empty list of targets', () => {
    expect(parseClientMessage({ ...comment, targets: [] })).toBeUndefined();
  });

  it('rejects a target that is missing its selector', () => {
    expect(
      parseClientMessage({ ...comment, targets: [{ page: '/', snippet: '' }] }),
    ).toBeUndefined();
  });

  it('accepts an edit and rejects one without text', () => {
    expect(parseClientMessage({ type: 'comment-edit', id: 'a1', text: 'Hi' })).toEqual({
      type: 'comment-edit',
      id: 'a1',
      text: 'Hi',
    });
    expect(parseClientMessage({ type: 'comment-edit', id: 'a1', text: '  ' })).toBeUndefined();
  });

  it('accepts a go', () => {
    expect(parseClientMessage({ type: 'go' })).toEqual({ type: 'go' });
  });
});

describe('stampSent', () => {
  it('stamps only the ids the go named', () => {
    const list = added();
    const second = addComment(list, input, reviewer);
    if (!second.ok) throw new Error(second.reason);
    const stamped = stampSent(
      second.comments,
      [second.comments[1]?.id ?? ''],
      '2030-01-01T00:00:00.000Z',
    );
    expect(stamped[0]?.sentAt).toBeUndefined();
    expect(stamped[1]?.sentAt).toBe('2030-01-01T00:00:00.000Z');
  });

  it('reads a file that holds a sent moment', () => {
    const file = fileIn();
    const list = added();
    writeStore(file, {
      comments: stampSent(list, [list[0]?.id ?? ''], '2030-01-01T00:00:00.000Z'),
    });
    expect(readStore(file).comments[0]?.sentAt).toBe('2030-01-01T00:00:00.000Z');
  });

  it('refuses a sent moment that is not a string', () => {
    const file = fileIn();
    writeFileSync(
      file,
      JSON.stringify({ comments: [{ ...legacy('a', '2024-01-01T00:00:00.000Z'), sentAt: 7 }] }),
    );
    expect(() => readStore(file)).toThrow();
  });
});

describe('markWorking', () => {
  it('moves the approved comments it names to working', () => {
    const list = added().map((comment) => ({ ...comment, status: 'approved' as const }));
    const worked = markWorking(list, [list[0]?.id ?? ''], new Date('2030-01-01T00:00:00.000Z'));
    expect(worked[0]).toMatchObject({ status: 'working', updatedAt: '2030-01-01T00:00:00.000Z' });
  });

  it('leaves a comment the go did not name alone', () => {
    const list = added();
    const second = addComment(list, input, reviewer);
    if (!second.ok) throw new Error(second.reason);
    const approved = second.comments.map((comment) => ({
      ...comment,
      status: 'approved' as const,
    }));
    const worked = markWorking(approved, [approved[0]?.id ?? '']);
    expect(worked[1]?.status).toBe('approved');
  });

  it('leaves a comment the host has since skipped alone', () => {
    const list = added().map((comment) => ({ ...comment, status: 'skipped' as const }));
    expect(markWorking(list, [list[0]?.id ?? ''])[0]?.status).toBe('skipped');
  });

  it('keeps the moment the comment was sent', () => {
    const approved = added().map((comment) => ({ ...comment, status: 'approved' as const }));
    const list = stampSent(approved, [approved[0]?.id ?? ''], '2030-01-01T00:00:00.000Z');
    expect(markWorking(list, [list[0]?.id ?? ''])[0]?.sentAt).toBe('2030-01-01T00:00:00.000Z');
  });
});
