import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addComment,
  decideComment,
  MAX_COMMENTS,
  type Outcome,
  readComments,
  workComment,
  writeComments,
} from '../src/server/store.ts';
import type { ReviewComment } from '../src/shared/protocol.ts';

const input = { page: '/', selector: 'h1', snippet: 'Hello', text: 'Make it bigger' };
const reviewer = { name: 'Rae', role: 'reviewer' as const };
const host = { name: 'Hana', role: 'host' as const };

function comments(outcome: Outcome): ReviewComment[] {
  if (!outcome.ok) throw new Error(`Expected success, got: ${outcome.reason}`);
  return outcome.comments;
}

function first(list: ReviewComment[]): ReviewComment {
  const found = list[0];
  if (!found) throw new Error('Expected a comment');
  return found;
}

const withStatus = (status: ReviewComment['status']) =>
  comments(addComment([], input, reviewer)).map((each) => ({ ...each, status }));

describe('addComment', () => {
  it('starts a reviewer comment as new', () => {
    expect(first(comments(addComment([], input, reviewer))).status).toBe('new');
  });

  it('starts a host comment as approved', () => {
    expect(first(comments(addComment([], input, host))).status).toBe('approved');
  });

  it('accepts the last comment that fits', () => {
    const full = Array.from({ length: MAX_COMMENTS - 1 }, () => first(withStatus('new')));
    expect(addComment(full, input, reviewer).ok).toBe(true);
  });

  it('refuses a comment once the session is full', () => {
    const full = Array.from({ length: MAX_COMMENTS }, () => first(withStatus('new')));
    expect(addComment(full, input, reviewer).ok).toBe(false);
  });
});

describe('decideComment', () => {
  it('lets the host approve a new comment', () => {
    const list = withStatus('new');
    const decided = comments(
      decideComment(list, { id: first(list).id, decision: 'approved', role: 'host' }),
    );
    expect(first(decided).status).toBe('approved');
  });

  it('refuses a reviewer who tries to approve', () => {
    const list = withStatus('new');
    expect(
      decideComment(list, { id: first(list).id, decision: 'approved', role: 'reviewer' }).ok,
    ).toBe(false);
  });

  it('refuses a reviewer who tries to skip', () => {
    const list = withStatus('new');
    expect(
      decideComment(list, { id: first(list).id, decision: 'skipped', role: 'reviewer' }).ok,
    ).toBe(false);
  });

  it('refuses a decision once the agent is working on the comment', () => {
    const list = withStatus('working');
    expect(decideComment(list, { id: first(list).id, decision: 'skipped', role: 'host' }).ok).toBe(
      false,
    );
  });

  it('refuses an id that does not exist', () => {
    expect(
      decideComment(withStatus('new'), { id: 'nope', decision: 'approved', role: 'host' }).ok,
    ).toBe(false);
  });
});

describe('workComment', () => {
  it('refuses to start a comment the host has not approved', () => {
    const list = withStatus('new');
    expect(workComment(list, { id: first(list).id, status: 'working' }).ok).toBe(false);
  });

  it('marks an approved comment done with its note', () => {
    const list = withStatus('approved');
    const done = first(
      comments(workComment(list, { id: first(list).id, status: 'done', note: 'Larger' })),
    );
    expect(done).toMatchObject({ status: 'done', note: 'Larger' });
  });

  it('refuses to move a comment that is already done', () => {
    const list = withStatus('done');
    expect(workComment(list, { id: first(list).id, status: 'working' }).ok).toBe(false);
  });

  it('stamps the update time', () => {
    const list = withStatus('approved');
    const later = new Date('2030-01-01T00:00:00Z');
    const worked = first(
      comments(workComment(list, { id: first(list).id, status: 'working' }, later)),
    );
    expect(worked.updatedAt).toBe(later.toISOString());
  });
});

describe('the comment file', () => {
  let directory: string | undefined;
  const fileIn = () => {
    directory = mkdtempSync(join(tmpdir(), 'live-review-'));
    return join(directory, 'nested', 'comments.json');
  };
  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it('reads as empty before anything is written', () => {
    expect(readComments(fileIn())).toEqual([]);
  });

  it('reads back what was written', () => {
    const file = fileIn();
    const list = withStatus('approved');
    writeComments(file, list);
    expect(readComments(file)).toEqual(list);
  });

  it('leaves no temporary file behind', () => {
    const file = fileIn();
    writeComments(file, withStatus('new'));
    expect(readdirSync(join(file, '..'))).toEqual(['comments.json']);
  });

  it('refuses a file whose comments are malformed', () => {
    const file = fileIn();
    writeComments(file, []);
    writeFileSync(file, JSON.stringify([{ id: 'x', status: 'shipped' }]));
    expect(() => readComments(file)).toThrow();
  });
});
