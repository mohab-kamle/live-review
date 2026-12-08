import { describe, expect, it } from 'vitest';
import { ALLOWANCES } from '../src/server/rate-limit.ts';
import { isHostToken, Room } from '../src/server/room.ts';
import type { CommentStore, ReviewComment, ServerMessage } from '../src/shared/protocol.ts';

const TOKEN = 'host-secret';

function setUp(stored: ReviewComment[] = [], maxReviewers?: number) {
  let file: CommentStore = { comments: stored };
  const broadcasts: ServerMessage[] = [];
  const room = new Room({
    hostToken: TOKEN,
    maxReviewers,
    file: {
      read: () => file,
      write: (next) => {
        file = next.go
          ? { comments: [...next.comments], go: next.go }
          : { comments: [...next.comments] };
      },
    },
    broadcast: (message) => broadcasts.push(message),
  });
  const join = (name: string, token?: string, device?: string) => {
    const key = {};
    const inbox: ServerMessage[] = [];
    room.join(key, { send: (message) => inbox.push(message) });
    room.receive(key, { type: 'hello', name, token, device });
    return { key, inbox, say: (message: unknown) => room.receive(key, message) };
  };
  return { room, broadcasts, join, comments: () => file.comments, store: () => file };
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

  it('counts two tabs of one browser as one person, in one colour', () => {
    const { join, room } = setUp();
    const first = join('Rae', undefined, 'device-aaaa');
    const second = join('Rae', undefined, 'device-aaaa');
    expect(room.people).toHaveLength(1);
    expect(welcomed(second.inbox).id).toBe(welcomed(first.inbox).id);
    expect(welcomed(second.inbox).colour).toBe(welcomed(first.inbox).colour);
  });

  it('keeps the same person when a browser comes back after every tab closed', () => {
    const { join, room } = setUp();
    const first = join('Rae', undefined, 'device-aaaa');
    const { id, colour } = welcomed(first.inbox);
    room.leave(first.key);
    const again = join('Rae', undefined, 'device-aaaa');
    expect(welcomed(again.inbox)).toMatchObject({ id, colour });
  });

  it('keeps a host host in their other tab, which never held the token', () => {
    const { join, room } = setUp();
    join('Hana', TOKEN, 'device-host');
    const other = join('Hana', undefined, 'device-host');
    expect(welcomed(other.inbox).role).toBe('host');
    expect(room.people).toHaveLength(1);
  });

  it('makes a tab opened before the host link a host tab once the host link arrives', () => {
    const { join, room } = setUp();
    const earlier = join('Hana', undefined, 'device-host');
    join('Hana', TOKEN, 'device-host');
    const welcomes = earlier.inbox.filter((message) => message.type === 'welcome');
    expect(welcomes.at(-1)?.type === 'welcome' && welcomes.at(-1)?.you.role).toBe('host');
    expect(room.people.map((person) => person.role)).toEqual(['host']);
  });

  it('keeps the person and their cursor when one of their tabs closes', () => {
    const { join, room, broadcasts } = setUp();
    const first = join('Rae', undefined, 'device-aaaa');
    join('Rae', undefined, 'device-aaaa');
    first.say({ type: 'cursor', anchor: { page: '/', selector: 'h1', x: 0, y: 0 } });
    broadcasts.length = 0;
    room.leave(first.key);
    expect(broadcasts.some((message) => message.type === 'cursor')).toBe(false);
    expect(broadcasts.some((message) => message.type === 'point')).toBe(false);
    expect(room.people).toHaveLength(1);
    const presence = broadcasts.filter((message) => message.type === 'presence').at(-1);
    expect(presence).toEqual({
      type: 'presence',
      people: [expect.objectContaining({ id: welcomed(first.inbox).id })],
    });
  });

  it('clears the person and their cursor when their last tab closes', () => {
    const { join, room, broadcasts } = setUp();
    const first = join('Rae', undefined, 'device-aaaa');
    const second = join('Rae', undefined, 'device-aaaa');
    room.leave(first.key);
    broadcasts.length = 0;
    room.leave(second.key);
    expect(broadcasts.some((message) => message.type === 'cursor' && message.anchor === null)).toBe(
      true,
    );
    expect(broadcasts.filter((message) => message.type === 'presence').at(-1)).toEqual({
      type: 'presence',
      people: [],
    });
  });

  it('never refuses a second tab of a reviewer who is already seated', () => {
    const { join } = setUp([], 1);
    join('Rae', undefined, 'device-aaaa');
    const second = join('Rae', undefined, 'device-aaaa');
    expect(second.inbox.some((message) => message.type === 'welcome')).toBe(true);
    const stranger = join('Other', undefined, 'device-bbbb');
    expect(stranger.inbox.some((message) => message.type === 'welcome')).toBe(false);
    expect(stranger.inbox.some((message) => message.type === 'refused')).toBe(true);
  });

  it('never sends a device id to any page', () => {
    const { join, room, broadcasts } = setUp();
    const tab = join('Rae', undefined, 'device-secret-value');
    tab.say({ type: 'focus', page: '/' });
    tab.say({ type: 'point', page: '/', selector: 'h1', snippet: '' });
    room.leave(tab.key);
    const seen = JSON.stringify([...broadcasts, ...tab.inbox, room.people]);
    expect(seen).not.toContain('device-secret-value');
  });

  it('shows the page of the tab that focused last', () => {
    const { join, room } = setUp();
    const first = join('Rae', undefined, 'device-aaaa');
    const second = join('Rae', undefined, 'device-aaaa');
    first.say({ type: 'focus', page: '/one' });
    second.say({ type: 'focus', page: '/two' });
    expect(room.people).toHaveLength(1);
    expect(room.people[0]?.page).toBe('/two');
    first.say({ type: 'focus', page: '/three' });
    expect(room.people[0]?.page).toBe('/three');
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
