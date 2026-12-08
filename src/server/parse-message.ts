// The check the review server runs on every message a page sends. Anyone holding the reviewer link
// can open a socket, so nothing a client sends is trusted: a message that fails here is dropped, and
// one that passes is rebuilt from its known fields only.
import {
  type Anchor,
  type ClientMessage,
  type CommentTarget,
  HOST_DECISIONS,
  type HostDecision,
  LIMITS,
  MAX_TARGETS,
} from '../shared/protocol.ts';

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The string when it fits the bounds, otherwise undefined. */
function text(value: unknown, min: number, max: number, trim = false): string | undefined {
  if (typeof value !== 'string') return undefined;
  const result = trim ? value.trim() : value;
  return result.length >= min && result.length <= max ? result : undefined;
}

function fraction(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

const page = (value: unknown) => text(value, 1, LIMITS.page);
const selector = (value: unknown) => text(value, 1, LIMITS.selector);
const snippet = (value: unknown) => text(value, 0, LIMITS.snippet);

function anchor(value: unknown): Anchor | undefined {
  if (!isFields(value)) return undefined;
  const parsed = {
    page: page(value.page),
    selector: selector(value.selector),
    x: fraction(value.x),
    y: fraction(value.y),
  };
  const { page: p, selector: s, x, y } = parsed;
  return p !== undefined && s !== undefined && x !== undefined && y !== undefined
    ? { page: p, selector: s, x, y }
    : undefined;
}

function target(value: unknown): CommentTarget | undefined {
  if (!isFields(value)) return undefined;
  const parsed = {
    page: page(value.page),
    selector: selector(value.selector),
    snippet: snippet(value.snippet),
  };
  return complete(parsed) ? (parsed as CommentTarget) : undefined;
}

/** 1..MAX_TARGETS well-formed targets, otherwise undefined. */
function targets(value: unknown): CommentTarget[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_TARGETS) return undefined;
  const parsed: CommentTarget[] = [];
  for (const each of value) {
    const one = target(each);
    if (!one) return undefined;
    parsed.push(one);
  }
  return parsed;
}

function decision(value: unknown): HostDecision | undefined {
  return HOST_DECISIONS.find((each) => each === value);
}

/** True when no field the message needs came out undefined. */
function complete<T extends Fields>(message: T): boolean {
  return Object.values(message).every((value) => value !== undefined);
}

const DEVICE_CHARS = /^[A-Za-z0-9-]+$/;

/**
 * The browser id a page claims, or undefined. A device that does not look like one is treated as
 * no device at all: the hello still goes through, it just makes a new person.
 */
function device(value: unknown): string | undefined {
  const id = text(value, 8, LIMITS.id);
  return id !== undefined && DEVICE_CHARS.test(id) ? id : undefined;
}

function parseHello(input: Fields): ClientMessage | undefined {
  const name = text(input.name, 1, LIMITS.name, true);
  if (name === undefined) return undefined;
  const token = input.token === undefined ? undefined : text(input.token, 0, LIMITS.token);
  if (input.token !== undefined && token === undefined) return undefined;
  const claimed = device(input.device);
  return {
    type: 'hello',
    name,
    ...(token !== undefined && { token }),
    ...(claimed !== undefined && { device: claimed }),
  };
}

function parseView(input: Fields): ClientMessage | undefined {
  const href = text(input.href, 1, LIMITS.page);
  if (href === undefined || !isFields(input.scroll)) return undefined;
  const at = fraction(input.scroll.fraction);
  if (at === undefined) return undefined;
  const name = input.name === undefined ? undefined : text(input.name, 1, LIMITS.name);
  if (input.name !== undefined && name === undefined) return undefined;
  const named = name === undefined ? {} : { name };
  if (input.scroll.anchor === undefined) {
    return { type: 'view', href, scroll: { fraction: at }, ...named };
  }
  const scrollAnchor = anchor(input.scroll.anchor);
  return scrollAnchor
    ? { type: 'view', href, scroll: { anchor: scrollAnchor, fraction: at }, ...named }
    : undefined;
}

function parseFields(input: Fields): ClientMessage | undefined {
  switch (input.type) {
    case 'hello':
      return parseHello(input);
    case 'cursor': {
      const at = anchor(input.anchor);
      return at ? { type: 'cursor', anchor: at } : undefined;
    }
    case 'cursor-leave':
      return { type: 'cursor-leave' };
    case 'focus': {
      const at = page(input.page);
      return at ? { type: 'focus', page: at } : undefined;
    }
    case 'point': {
      const message = {
        type: 'point' as const,
        page: page(input.page),
        selector: selector(input.selector),
        snippet: snippet(input.snippet),
      };
      return complete(message) ? (message as ClientMessage) : undefined;
    }
    case 'point-clear':
      return { type: 'point-clear' };
    case 'view':
      return parseView(input);
    case 'comment-add': {
      const body = text(input.text, 1, LIMITS.text, true);
      if (body === undefined) return undefined;
      // With targets, the first one is the comment's page, selector and snippet, so a server or
      // CLI that reads only those still sees the same comment.
      if (input.targets !== undefined) {
        const picked = targets(input.targets);
        const first = picked?.[0];
        if (!picked || !first) return undefined;
        return {
          type: 'comment-add',
          page: first.page,
          selector: first.selector,
          snippet: first.snippet,
          text: body,
          targets: picked,
        };
      }
      const message = {
        type: 'comment-add' as const,
        page: page(input.page),
        selector: selector(input.selector),
        snippet: snippet(input.snippet),
        text: body,
      };
      return complete(message) ? (message as ClientMessage) : undefined;
    }
    case 'comment-edit': {
      const message = {
        type: 'comment-edit' as const,
        id: text(input.id, 1, LIMITS.id),
        text: text(input.text, 1, LIMITS.text, true),
      };
      return complete(message) ? (message as ClientMessage) : undefined;
    }
    case 'go':
      return { type: 'go' };
    case 'comment-decide': {
      const message = {
        type: 'comment-decide' as const,
        id: text(input.id, 1, LIMITS.id),
        decision: decision(input.decision),
      };
      return complete(message) ? (message as ClientMessage) : undefined;
    }
    default:
      return undefined;
  }
}

/** The message if it is well formed, otherwise undefined. */
export function parseClientMessage(input: unknown): ClientMessage | undefined {
  return isFields(input) ? parseFields(input) : undefined;
}
