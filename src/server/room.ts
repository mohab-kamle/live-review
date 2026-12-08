// One review session: who is here, and what each of their messages may do. The server hands every
// socket message here; nothing reaches another page or the comment file without passing
// parseClientMessage, the page's rate limit and, for decisions, the host check.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  ClientMessage,
  Person,
  ReviewComment,
  Role,
  ServerMessage,
} from '../shared/protocol.ts';
import { parseClientMessage } from './parse-message.ts';
import { RateLimiter } from './rate-limit.ts';
import { addComment, decideComment, type Outcome } from './store.ts';

/** Cursor and outline colours. Each reads on white and on near-black. */
export const COLOURS = [
  '#c2185b',
  '#1d6fb8',
  '#14652f',
  '#9a5b00',
  '#6b3fa0',
  '#00796b',
  '#b23c17',
  '#3949ab',
  '#ad1457',
  '#2e7d32',
  '#5d4037',
  '#0277bd',
] as const;

export interface CommentFile {
  read(): ReviewComment[];
  write(comments: readonly ReviewComment[]): void;
}

export interface RoomOptions {
  hostToken: string;
  file: CommentFile;
  broadcast(message: ServerMessage): void;
  /** The most reviewers at once; hosts never count. Unlimited when undefined. */
  maxReviewers?: number;
}

export interface Member {
  send(message: ServerMessage): void;
}

interface Seat {
  member: Member;
  limiter: RateLimiter;
  person?: Person;
  /** The page this tab last said it was looking at, and when it said so. */
  page?: string;
  focusedAt: number;
}

/** What the room remembers about a browser, so its tabs are one person and not several. */
interface Device {
  id: string;
  colour: string;
  host: boolean;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

/** True when the token is the session's host token. Compares digests so timing says nothing. */
export function isHostToken(candidate: string | undefined, hostToken: string): boolean {
  if (!candidate || !hostToken) return false;
  return timingSafeEqual(digest(candidate), digest(hostToken));
}

export class Room {
  private readonly seats = new Map<object, Seat>();
  private readonly devices = new Map<string, Device>();
  private readonly options: RoomOptions;
  private comments: ReviewComment[];
  private joined = 0;
  /** Rises with every focus, so the tab that focused last is the one that says where they are. */
  private focusClock = 0;

  constructor(options: RoomOptions) {
    this.options = options;
    this.comments = options.file.read();
  }

  /** Every person here once, whichever of their tabs speaks for them last. */
  get people(): Person[] {
    const byPerson = new Map<string, { person: Person; focusedAt: number }>();
    for (const seat of this.seats.values()) {
      const person = seat.person;
      if (!person) continue;
      const seen = byPerson.get(person.id);
      if (seen && seen.focusedAt >= seat.focusedAt) continue;
      const page = seat.page;
      byPerson.set(person.id, {
        person: page === undefined ? { ...person } : { ...person, page },
        focusedAt: seat.focusedAt,
      });
    }
    return [...byPerson.values()].map((entry) => entry.person);
  }

  join(key: object, member: Member): void {
    this.seats.set(key, { member, limiter: new RateLimiter(), focusedAt: 0 });
  }

  leave(key: object): void {
    const seat = this.seats.get(key);
    this.seats.delete(key);
    const person = seat?.person;
    if (!person) return;
    // Their other tabs are still open: the person stays, and so does whatever they were pointing at.
    if (!this.hasOtherSeat(person.id)) {
      this.options.broadcast({ type: 'cursor', from: person.id, anchor: null });
      this.options.broadcast({ type: 'point', from: person.id, target: null });
    }
    this.broadcastPresence();
  }

  private hasOtherSeat(id: string): boolean {
    for (const seat of this.seats.values()) if (seat.person?.id === id) return true;
    return false;
  }

  receive(key: object, raw: unknown): void {
    const seat = this.seats.get(key);
    const message = parseClientMessage(raw);
    if (!seat || !message || !seat.limiter.allow(message.type)) return;
    if (message.type === 'hello') {
      this.greet(seat, message);
      return;
    }
    if (seat.person) this.act(seat, seat.person, message);
  }

  /** The file changed outside the server, such as the agent's CLI moving a comment along. */
  reloadComments(): void {
    const latest = this.options.file.read();
    if (JSON.stringify(latest) === JSON.stringify(this.comments)) return;
    this.comments = latest;
    this.options.broadcast({ type: 'comments', comments: this.comments });
  }

  private isFull(seat: Seat): boolean {
    const { maxReviewers } = this.options;
    if (maxReviewers === undefined) return false;
    const reviewers = new Set<string>();
    for (const other of this.seats.values()) {
      if (other === seat || other.person?.role !== 'reviewer') continue;
      reviewers.add(other.person.id);
    }
    return reviewers.size >= maxReviewers;
  }

  /** The first colour nobody here wears, or the next in turn when all are worn. */
  private pickColour(): string {
    const worn = new Set(this.people.map((person) => person.colour));
    const free = COLOURS.find((colour) => !worn.has(colour));
    return free ?? COLOURS[this.joined % COLOURS.length] ?? COLOURS[0];
  }

  private greet(seat: Seat, hello: Extract<ClientMessage, { type: 'hello' }>): void {
    const known = hello.device ? this.devices.get(hello.device) : undefined;
    const role: Role =
      isHostToken(hello.token, this.options.hostToken) || known?.host ? 'host' : 'reviewer';
    // A tab of someone already here is not a new reviewer, so the cap never turns it away.
    if (role === 'reviewer' && !seat.person && !known && this.isFull(seat)) {
      seat.member.send({
        type: 'refused',
        reason: 'This review is full. Ask the host for a seat.',
      });
      return;
    }
    this.joined += 1;
    const id = known?.id ?? seat.person?.id ?? randomUUID();
    const colour = known?.colour ?? seat.person?.colour ?? this.pickColour();
    seat.person = { id, name: hello.name, role, colour };
    if (hello.device) this.devices.set(hello.device, { id, colour, host: role === 'host' });
    seat.member.send({ type: 'welcome', you: seat.person });
    seat.member.send({ type: 'comments', comments: this.comments });
    this.broadcastPresence();
  }

  private act(seat: Seat, person: Person, message: ClientMessage): void {
    switch (message.type) {
      case 'cursor':
        this.options.broadcast({ type: 'cursor', from: person.id, anchor: message.anchor });
        return;
      case 'cursor-leave':
        this.options.broadcast({ type: 'cursor', from: person.id, anchor: null });
        return;
      case 'focus':
        this.focusClock += 1;
        seat.page = message.page;
        seat.focusedAt = this.focusClock;
        this.broadcastPresence();
        return;
      case 'point':
        this.options.broadcast({
          type: 'point',
          from: person.id,
          target: { page: message.page, selector: message.selector },
        });
        return;
      case 'point-clear':
        this.options.broadcast({ type: 'point', from: person.id, target: null });
        return;
      case 'view':
        if (person.role !== 'host') return;
        this.options.broadcast({ ...message, from: person.id });
        return;
      case 'comment-add': {
        const { page, selector, snippet, text } = message;
        this.save(seat, (comments) =>
          addComment(comments, { page, selector, snippet, text }, person),
        );
        return;
      }
      case 'comment-decide':
        this.save(seat, (comments) =>
          decideComment(comments, {
            id: message.id,
            decision: message.decision,
            role: person.role,
          }),
        );
        return;
      case 'hello':
        return;
    }
  }

  /** Applies the change to the file as it is now, so a status the CLI just wrote is never lost. */
  private save(seat: Seat, change: (comments: ReviewComment[]) => Outcome): void {
    const outcome = change(this.options.file.read());
    if (!outcome.ok) {
      seat.member.send({ type: 'refused', reason: outcome.reason });
      return;
    }
    this.comments = outcome.comments;
    this.options.file.write(this.comments);
    this.options.broadcast({ type: 'comments', comments: this.comments });
  }

  private broadcastPresence(): void {
    this.options.broadcast({ type: 'presence', people: this.people });
  }
}
