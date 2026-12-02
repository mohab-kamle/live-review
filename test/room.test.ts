import { describe, expect, it } from 'vitest';
import { ALLOWANCES } from '../src/server/rate-limit.ts';
import { isHostToken, Room } from '../src/server/room.ts';
import type { ReviewComment, ServerMessage } from '../src/shared/protocol.ts';

const TOKEN = 'host-secret';

function setUp(stored: ReviewComment[] = [], maxReviewers?: number) {
  let file = stored;
  const broadcasts: ServerMessage[] = [];
  const room = new Room({
    hostToken: TOKEN,
    maxReviewers,
    file: { read: () => file, write: (comments) => (file = [...comments]) },
    broadcast: (message) => broadcasts.push(message),
  });
  const join = (name: string, token?: string) => {
    const key = {};
    const inbox: ServerMessage[] = [];
    room.join(key, { send: (message) => inbox.push(message) });
    room.receive(key, { type: 'hello', name, token });
    return { key, inbox, say: (message: unknown) => room.receive(key, message) };
  };
  return { room, broadcasts, join, comments: () => file };
}

const commentMessage = {
  type: 'comment-add',
  page: '/',
  selector: 'h1',
  snippet: '',
  text: 'Hi',
};

function welcomed(inbox: ServerMessage[]) {
  const welcome = inbox.find((message) => message.type === 'welcome');
  if (welcome?.type !== 'welcome') throw new Error('No welcome');
  return welcome.you;
}

describe('isHostToken', () => {
  it('accepts the session token', () => {
    expect(isHostToken(TOKEN, TOKEN)).toBe(true);
  });

  it('refuses another token', () => {
    expect(isHostToken('guess', TOKEN)).toBe(false);
  });

  it('refuses a missing token', () => {
    expect(isHostToken(undefined, TOKEN)).toBe(false);
  });

  it('refuses everything when the session has no token', () => {
    expect(isHostToken('', '')).toBe(false);
  });
});

describe('Room', () => {
  it('makes the holder of the token the host', () => {
    const { join } = setUp();
    expect(welcomed(join('Hana', TOKEN).inbox).role).toBe('host');
  });

  it('makes everyone else a reviewer', () => {
    const { join } = setUp();
    expect(welcomed(join('Rae', 'wrong').inbox).role).toBe('reviewer');
  });

  it('ignores messages from a page that has not said hello', () => {
    const { room, comments } = setUp();
    const key = {};
    room.join(key, { send: () => {} });
    room.receive(key, commentMessage);
    expect(comments()).toEqual([]);
  });

  it('stores a reviewer comment as new', () => {
    const { join, comments } = setUp();
    join('Rae').say(commentMessage);
    expect(comments()[0]?.status).toBe('new');
  });

  it('lets the host approve a reviewer comment', () => {
    const { join, comments } = setUp();
    join('Rae').say(commentMessage);
    join('Hana', TOKEN).say({
      type: 'comment-decide',
      id: comments()[0]?.id,
      decision: 'approved',
    });
    expect(comments()[0]?.status).toBe('approved');
  });

  it('refuses a reviewer who approves, and says why', () => {
    const { join, comments } = setUp();
    const reviewer = join('Rae');
    reviewer.say(commentMessage);
    reviewer.say({ type: 'comment-decide', id: comments()[0]?.id, decision: 'approved' });
    expect(comments()[0]?.status).toBe('new');
    expect(reviewer.inbox.some((message) => message.type === 'refused')).toBe(true);
  });

  it('relays a view only from the host', () => {
    const { join, broadcasts } = setUp();
    const view = { type: 'view', href: '/', scroll: { fraction: 0.5 } };
    join('Rae').say(view);
    expect(broadcasts.some((message) => message.type === 'view')).toBe(false);
    join('Hana', TOKEN).say(view);
    expect(broadcasts.some((message) => message.type === 'view')).toBe(true);
  });

  it('stamps relayed cursors with the server-assigned id, not a client claim', () => {
    const { join, broadcasts } = setUp();
    const rae = join('Rae');
    const anchor = { page: '/', selector: 'h1', x: 0.5, y: 0.5 };
    rae.say({ type: 'cursor', anchor, from: 'someone-else' });
    const cursor = broadcasts.find((message) => message.type === 'cursor');
    expect(cursor).toMatchObject({ from: welcomed(rae.inbox).id });
  });

  it('drops comments past the rate limit', () => {
    const { join, comments } = setUp();
    const rae = join('Rae');
    for (let sent = 0; sent <= ALLOWANCES['comment-add'].count; sent += 1) rae.say(commentMessage);
    expect(comments()).toHaveLength(ALLOWANCES['comment-add'].count);
  });

  it('applies a decision to the file as it is now, keeping a status the CLI just wrote', () => {
    const { join, comments, room } = setUp();
    join('Rae').say(commentMessage);
    join('Rae').say(commentMessage);
    const [firstId, secondId] = comments().map((comment) => comment.id);
    const host = join('Hana', TOKEN);
    host.say({ type: 'comment-decide', id: firstId, decision: 'approved' });
    room.reloadComments();
    host.say({ type: 'comment-decide', id: secondId, decision: 'skipped' });
    expect(comments().map((comment) => comment.status)).toEqual(['approved', 'skipped']);
  });

  it('announces when someone leaves', () => {
    const { join, room, broadcasts } = setUp();
    const rae = join('Rae');
    room.leave(rae.key);
    const presence = broadcasts.filter((message) => message.type === 'presence').at(-1);
    expect(presence).toEqual({ type: 'presence', people: [] });
  });

  it('seats any number of reviewers, each with their own id', () => {
    const { join, room } = setUp();
    const ids = Array.from({ length: 30 }, (_, index) => welcomed(join(`R${index}`).inbox).id);
    expect(new Set(ids).size).toBe(30);
    expect(room.people).toHaveLength(30);
  });

  it('gives the people present distinct colours while colours last', () => {
    const { join } = setUp();
    const colours = Array.from(
      { length: 12 },
      (_, index) => welcomed(join(`R${index}`).inbox).colour,
    );
    expect(new Set(colours).size).toBe(12);
  });

  it('frees a colour when its wearer leaves', () => {
    const { join, room } = setUp();
    const first = join('A');
    const colour = welcomed(first.inbox).colour;
    join('B');
    room.leave(first.key);
    expect(welcomed(join('C').inbox).colour).toBe(colour);
  });

  it('refuses a reviewer past the cap, and says why', () => {
    const { join } = setUp([], 2);
    join('A');
    join('B');
    const third = join('C');
    expect(third.inbox.some((message) => message.type === 'welcome')).toBe(false);
    expect(third.inbox.some((message) => message.type === 'refused')).toBe(true);
  });

  it('seats a reviewer at the cap', () => {
    const { join } = setUp([], 2);
    join('A');
    expect(welcomed(join('B').inbox).role).toBe('reviewer');
  });

  it('always seats the host, even when reviewers fill the room', () => {
    const { join } = setUp([], 1);
    join('A');
    expect(welcomed(join('Hana', TOKEN).inbox).role).toBe('host');
  });

  it('lets a seated reviewer say hello again (after a reconnect) at the cap', () => {
    const { join } = setUp([], 1);
    const rae = join('Rae');
    rae.say({ type: 'hello', name: 'Rae' });
    expect(rae.inbox.filter((message) => message.type === 'welcome')).toHaveLength(2);
  });

  it('shares one reviewer comment with every page, and only the host can approve it', () => {
    const { join, comments } = setUp();
    const reviewers = Array.from({ length: 5 }, (_, index) => join(`R${index}`));
    reviewers[0]?.say(commentMessage);
    const id = comments()[0]?.id;
    for (const reviewer of reviewers) {
      reviewer.say({ type: 'comment-decide', id, decision: 'approved' });
    }
    expect(comments()[0]?.status).toBe('new');
    join('Hana', TOKEN).say({ type: 'comment-decide', id, decision: 'approved' });
    expect(comments()[0]?.status).toBe('approved');
  });
});
