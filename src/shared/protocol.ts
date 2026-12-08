// What the overlay and the review server say to each other over the review socket. The overlay
// imports only this file and selector.ts from the shared code, so the page never loads server code.

/** Every path the review server keeps for itself. Nothing under it reaches the app. */
export const RESERVED_PREFIX = '/__live-review/';
export const OVERLAY_SCRIPT_PATH = `${RESERVED_PREFIX}overlay.js`;
export const SOCKET_PATH = `${RESERVED_PREFIX}ws`;

/** The search parameter on the host's link that carries the session's host token. */
export const HOST_PARAM = 'live-review-host';

/** Where comments live, relative to the directory the server and the CLI run in. */
export const COMMENTS_FILE = '.live-review/comments.json';

export const LIMITS = {
  name: 40,
  page: 300,
  selector: 500,
  snippet: 120,
  text: 1000,
  note: 500,
  token: 200,
  id: 64,
} as const;

export const COMMENT_STATUSES = ['new', 'approved', 'skipped', 'working', 'done'] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

export const ROLES = ['host', 'reviewer'] as const;
export type Role = (typeof ROLES)[number];

/** The decisions only the host may take on a reviewer's comment. */
export const HOST_DECISIONS = ['approved', 'skipped'] as const;
export type HostDecision = (typeof HOST_DECISIONS)[number];

/** Where a pointer or a scroll position sits: an element, and a point inside it as fractions. */
export interface Anchor {
  page: string;
  selector: string;
  x: number;
  y: number;
}

export interface ReviewComment {
  id: string;
  page: string;
  selector: string;
  snippet: string;
  text: string;
  author: string;
  role: Role;
  status: CommentStatus;
  note?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Person {
  id: string;
  name: string;
  role: Role;
  colour: string;
  /** The page this person's most recently focused tab is on, when they have said. */
  page?: string;
}

/** What a page sends. The server checks every field (see server/parse-message.ts). */
export type ClientMessage =
  | { type: 'hello'; name: string; token?: string; device?: string }
  | { type: 'cursor'; anchor: Anchor }
  | { type: 'focus'; page: string }
  | { type: 'cursor-leave' }
  | { type: 'point'; page: string; selector: string; snippet: string }
  | { type: 'point-clear' }
  | { type: 'view'; href: string; scroll: { anchor?: Anchor; fraction: number } }
  | { type: 'comment-add'; page: string; selector: string; snippet: string; text: string }
  | { type: 'comment-decide'; id: string; decision: HostDecision };

export type ClientMessageType = ClientMessage['type'];

/** What the server sends. `from` is the sender's server-assigned id, never one a client chose. */
export type ServerMessage =
  | { type: 'welcome'; you: Person }
  | { type: 'presence'; people: Person[] }
  | { type: 'comments'; comments: ReviewComment[] }
  | { type: 'cursor'; from: string; anchor: Anchor | null }
  | { type: 'point'; from: string; target: { page: string; selector: string } | null }
  | { type: 'view'; from: string; href: string; scroll: { anchor?: Anchor; fraction: number } }
  | { type: 'refused'; reason: string };
