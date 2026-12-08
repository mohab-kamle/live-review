import { describe, expect, it } from 'vitest';
import { Room } from '../src/server/room.ts';
import type {
  CommentStore,
  CommentTarget,
  ReviewComment,
  ServerMessage,
} from '../src/shared/protocol.ts';

const TOKEN = 'host-secret';
/** A moment long past, so a go sent now cannot share it. */
const OLD = '2024-01-02T00:00:00.000Z';

const commentMessage = {
  type: 'comment-add',
  page: '/',
  selector: 'h1',
  snippet: '',
  text: 'Hi',
};

function setUp(stored: ReviewComment[] = []) {
  let file: CommentStore = { comments: stored };
  const broadcasts: ServerMessage[] = [];
  const room = new Room({
    hostToken: TOKEN,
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
  const join = (name: string, token?: string) => {
    const key = {};
    const inbox: ServerMessage[] = [];
    room.join(key, { send: (message) => inbox.push(message) });
    room.receive(key, { type: 'hello', name, token });
    return { key, inbox, say: (message: unknown) => room.receive(key, message) };
  };
  return { room, broadcasts, join, comments: () => file.comments, store: () => file };
}

const target = (page: string, selector: string): CommentTarget => ({
  page,
  selector,
  snippet: '',
});

const legacy = (id: string, createdAt: string, status: ReviewComment['status'] = 'new') =>
  ({
    id,
    page: '/',
    selector: 'h1',
    snippet: '',
    text: 'Hi',
    author: 'Rae',
    role: 'reviewer',
    status,
    createdAt,
    updatedAt: createdAt,
  }) as ReviewComment;

describe('Room, one comment on many elements', () => {
  it('keeps every target, and repeats the first as the page and selector', () => {
    const { join, comments } = setUp();
    const targets = [target('/', 'h1'), target('/about', 'p.lead')];
    join('Rae').say({ ...commentMessage, targets });
    expect(comments()[0]?.targets).toEqual(targets);
    expect(comments()[0]).toMatchObject({ page: '/', selector: 'h1' });
  });

  it('accepts ten targets', () => {
    const { join, comments } = setUp();
    const targets = Array.from({ length: 10 }, (_, index) =>
      target('/', `div:nth-of-type(${index + 1})`),
    );
    join('Rae').say({ ...commentMessage, targets });
    expect(comments()[0]?.targets).toHaveLength(10);
  });

  it('drops a comment with eleven targets', () => {
    const { join, comments } = setUp();
    const targets = Array.from({ length: 11 }, (_, index) =>
      target('/', `div:nth-of-type(${index + 1})`),
    );
    join('Rae').say({ ...commentMessage, targets });
    expect(comments()).toEqual([]);
  });

  it('drops a comment with no targets at all', () => {
    const { join, comments } = setUp();
    join('Rae').say({ ...commentMessage, targets: [] });
    expect(comments()).toEqual([]);
  });

  it('drops a target whose selector is too long', () => {
    const { join, comments } = setUp();
    join('Rae').say({
      ...commentMessage,
      targets: [{ page: '/', selector: 'a'.repeat(501), snippet: '' }],
    });
    expect(comments()).toEqual([]);
  });
});

describe('Room, numbering', () => {
  it('numbers comments that have none, oldest first, and saves them', () => {
    const { store } = setUp([
      legacy('b', '2024-01-02T00:00:00.000Z'),
      legacy('a', '2024-01-01T00:00:00.000Z'),
    ]);
    expect(store().comments.map((comment) => [comment.id, comment.number])).toEqual([
      ['b', 2],
      ['a', 1],
    ]);
  });

  it('keeps the numbers the file already has', () => {
    const { store } = setUp([
      { ...legacy('a', '2024-01-01T00:00:00.000Z'), number: 7 },
      legacy('b', '2024-01-02T00:00:00.000Z'),
    ]);
    expect(store().comments.map((comment) => comment.number)).toEqual([7, 1]);
  });

  it('gives a new comment the next number', () => {
    const { join, comments } = setUp([legacy('a', '2024-01-01T00:00:00.000Z')]);
    join('Rae').say(commentMessage);
    expect(comments().map((comment) => comment.number)).toEqual([1, 2]);
  });
});

describe('Room, editing', () => {
  it('lets the author reword their own comment, and stamps it edited', () => {
    const { join, comments } = setUp();
    const rae = join('Rae');
    rae.say(commentMessage);
    rae.say({ type: 'comment-edit', id: comments()[0]?.id, text: 'Bigger, please' });
    expect(comments()[0]).toMatchObject({ text: 'Bigger, please', status: 'new' });
    expect(comments()[0]?.editedAt).toBeDefined();
  });

  it('refuses an edit from someone who did not write the comment', () => {
    const { join, comments } = setUp();
    join('Rae').say(commentMessage);
    const other = join('Other');
    other.say({ type: 'comment-edit', id: comments()[0]?.id, text: 'Mine now' });
    expect(comments()[0]?.text).toBe('Hi');
    expect(other.inbox.some((message) => message.type === 'refused')).toBe(true);
  });

  it('lets the host reword any comment', () => {
    const { join, comments } = setUp();
    join('Rae').say(commentMessage);
    join('Hana', TOKEN).say({ type: 'comment-edit', id: comments()[0]?.id, text: 'Host words' });
    expect(comments()[0]?.text).toBe('Host words');
  });

  it('sends an approved comment back to the host when its reviewer edits it', () => {
    const { join, comments } = setUp();
    const rae = join('Rae');
    rae.say(commentMessage);
    const id = comments()[0]?.id;
    join('Hana', TOKEN).say({ type: 'comment-decide', id, decision: 'approved' });
    rae.say({ type: 'comment-edit', id, text: 'Actually, smaller' });
    expect(comments()[0]).toMatchObject({ status: 'new', text: 'Actually, smaller' });
  });

  it('keeps an approved comment approved when the host edits it', () => {
    const { join, comments } = setUp();
    join('Rae').say(commentMessage);
    const id = comments()[0]?.id;
    const host = join('Hana', TOKEN);
    host.say({ type: 'comment-decide', id, decision: 'approved' });
    host.say({ type: 'comment-edit', id, text: 'Tighter' });
    expect(comments()[0]).toMatchObject({ status: 'approved', text: 'Tighter' });
  });

  it('refuses an edit once the agent has started on the comment', () => {
    const { join, comments } = setUp([legacy('a', '2024-01-01T00:00:00.000Z', 'working')]);
    const host = join('Hana', TOKEN);
    host.say({ type: 'comment-edit', id: 'a', text: 'Too late' });
    expect(comments()[0]?.text).toBe('Hi');
    expect(host.inbox.some((message) => message.type === 'refused')).toBe(true);
  });

  it('refuses an edit of a comment that does not exist', () => {
    const { join } = setUp();
    const host = join('Hana', TOKEN);
    host.say({ type: 'comment-edit', id: 'nope', text: 'Hello' });
    expect(host.inbox.some((message) => message.type === 'refused')).toBe(true);
  });

  it("marks the author's own comments and never sends an author id", () => {
    const { join } = setUp();
    const rae = join('Rae');
    rae.say(commentMessage);
    const other = join('Other');
    const theirs = other.inbox.filter((message) => message.type === 'comments').at(-1);
    expect(JSON.stringify(theirs)).not.toContain('authorId');
    const mine = rae.inbox.filter((message) => message.type === 'comments').at(-1);
    expect(mine?.type === 'comments' && mine.comments[0]?.mine).toBe(true);
  });
});

describe('Room, go', () => {
  it('refuses a go from a reviewer', () => {
    const { join, store } = setUp();
    const rae = join('Rae');
    rae.say(commentMessage);
    rae.say({ type: 'go' });
    expect(store().go).toBeUndefined();
    expect(rae.inbox.some((message) => message.type === 'refused')).toBe(true);
  });

  it('writes the go beside the comments and announces it', () => {
    const { join, store, broadcasts } = setUp();
    const host = join('Hana', TOKEN);
    host.say(commentMessage);
    host.say({ type: 'go' });
    expect(store().go?.ids).toEqual([store().comments[0]?.id]);
    expect(store().go?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(broadcasts.some((message) => message.type === 'go-sent')).toBe(true);
  });

  it('refuses a go when nothing is approved', () => {
    const { join, store } = setUp();
    const host = join('Hana', TOKEN);
    host.say({ type: 'go' });
    expect(store().go).toBeUndefined();
    expect(host.inbox.some((message) => message.type === 'refused')).toBe(true);
  });

  it('sends only the approved comments', () => {
    const { join, store } = setUp();
    const rae = join('Rae');
    rae.say(commentMessage);
    rae.say(commentMessage);
    const [first, second] = store().comments.map((comment) => comment.id);
    const host = join('Hana', TOKEN);
    host.say({ type: 'comment-decide', id: second, decision: 'approved' });
    host.say({ type: 'go' });
    expect(store().go?.ids).toEqual([second]);
    expect(first).not.toBe(second);
  });
});

describe('Room, which comments were sent', () => {
  it('stamps the comments the go named with the moment it went out', () => {
    const { join, store } = setUp();
    const host = join('Hana', TOKEN);
    host.say(commentMessage);
    host.say({ type: 'go' });
    expect(store().comments[0]?.sentAt).toBe(store().go?.at);
  });

  it('leaves a comment the go did not name unstamped', () => {
    const { join, store } = setUp();
    const rae = join('Rae');
    rae.say(commentMessage);
    rae.say(commentMessage);
    const [, second] = store().comments.map((comment) => comment.id);
    const host = join('Hana', TOKEN);
    host.say({ type: 'comment-decide', id: second, decision: 'approved' });
    host.say({ type: 'go' });
    expect(store().comments[0]?.sentAt).toBeUndefined();
    expect(store().comments[1]?.sentAt).toBe(store().go?.at);
  });

  it('tells every page which comments went out', () => {
    const { join } = setUp();
    const host = join('Hana', TOKEN);
    const rae = join('Rae');
    host.say(commentMessage);
    host.say({ type: 'go' });
    for (const seat of [host, rae]) {
      const last = seat.inbox.filter((message) => message.type === 'comments').at(-1);
      expect(last?.type === 'comments' && last.comments[0]?.sentAt).toBeDefined();
    }
  });

  it('stamps a comment again when a later go sends it', () => {
    const sent = { ...legacy('a', '2024-01-01T00:00:00.000Z', 'approved'), sentAt: OLD };
    const { join, store } = setUp([sent]);
    const host = join('Hana', TOKEN);
    host.say({ type: 'go' });
    expect(store().comments[0]?.sentAt).toBe(store().go?.at);
    expect(store().comments[0]?.sentAt).not.toBe(OLD);
  });
});
