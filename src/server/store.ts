// The comment queue: who may move a comment to which status, and the file it lives in. The review
// server and the agent's CLI both write the file, so each write replaces it whole through a rename
// and a reader never sees half a file.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  COMMENT_STATUSES,
  type CommentStatus,
  type CommentStore,
  type CommentTarget,
  type GoSignal,
  type HostDecision,
  LIMITS,
  MAX_TARGETS,
  type ReviewComment,
  ROLES,
  type Role,
} from '../shared/protocol.ts';

/** The most comments one session keeps, so a flood cannot grow the file without end. */
export const MAX_COMMENTS = 500;

/** Statuses the agent sets from the CLI while working the queue. */
export const WORK_STATUSES = ['working', 'done', 'skipped'] as const;
export type WorkStatus = (typeof WORK_STATUSES)[number];

const HOST_DECIDES_FROM: readonly CommentStatus[] = ['new', 'approved', 'skipped'];

/** Statuses a comment may still be edited in, by its author or by the host. */
export const EDITABLE_FROM: readonly CommentStatus[] = ['new', 'approved'];

export interface NewComment {
  page: string;
  selector: string;
  snippet: string;
  text: string;
  targets?: CommentTarget[];
}

export interface Author {
  name: string;
  role: Role;
  /** The server's person id, kept in the file so the author can still edit their own comment. */
  id?: string;
}

export type Outcome = { ok: true; comments: ReviewComment[] } | { ok: false; reason: string };

const refuse = (reason: string): Outcome => ({ ok: false, reason });

const isString = (value: unknown, max = Number.POSITIVE_INFINITY): value is string =>
  typeof value === 'string' && value.length <= max;

/** A target the way a client may send one: page and selector needed, snippet short. */
export function isValidTarget(value: unknown): value is CommentTarget {
  if (typeof value !== 'object' || value === null) return false;
  const target = value as Record<string, unknown>;
  return (
    isString(target.page, LIMITS.page) &&
    target.page.length > 0 &&
    isString(target.selector, LIMITS.selector) &&
    target.selector.length > 0 &&
    isString(target.snippet, LIMITS.snippet)
  );
}

/** 1..MAX_TARGETS well-formed targets, otherwise undefined. */
export function validTargets(value: unknown): CommentTarget[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_TARGETS) return undefined;
  const targets: CommentTarget[] = [];
  for (const each of value) {
    if (!isValidTarget(each)) return undefined;
    targets.push({ page: each.page, selector: each.selector, snippet: each.snippet });
  }
  return targets;
}

/** The next number to hand out: one past the highest any comment already carries. */
export function nextNumber(comments: readonly ReviewComment[]): number {
  let highest = 0;
  for (const comment of comments) {
    if (typeof comment.number === 'number' && comment.number > highest) highest = comment.number;
  }
  return highest + 1;
}

/**
 * Gives every comment a number, in creation order, without ever reusing one that is already
 * taken. Returns whether anything changed, so a file that needs numbering gets saved once.
 */
export function numberComments(comments: readonly ReviewComment[]): {
  comments: ReviewComment[];
  changed: boolean;
} {
  const used = new Set<number>();
  for (const comment of comments) {
    if (typeof comment.number === 'number') used.add(comment.number);
  }
  const order = comments
    .map((comment, index) => ({ comment, index }))
    .sort((a, b) =>
      a.comment.createdAt === b.comment.createdAt
        ? a.index - b.index
        : a.comment.createdAt < b.comment.createdAt
          ? -1
          : 1,
    );
  const numbers = new Map<string, number>();
  let next = 1;
  for (const { comment } of order) {
    if (typeof comment.number === 'number') continue;
    while (used.has(next)) next += 1;
    numbers.set(comment.id, next);
    used.add(next);
  }
  if (numbers.size === 0) return { comments: [...comments], changed: false };
  return {
    comments: comments.map((comment) => {
      const number = numbers.get(comment.id);
      return number === undefined ? comment : { ...comment, number };
    }),
    changed: true,
  };
}

/** A host's own comment needs no approval; a reviewer's waits for the host. */
export function addComment(
  comments: readonly ReviewComment[],
  input: NewComment,
  author: Author,
  now = new Date(),
): Outcome {
  if (comments.length >= MAX_COMMENTS) {
    return refuse('This session holds as many comments as it can.');
  }
  const targets = input.targets === undefined ? undefined : validTargets(input.targets);
  if (input.targets !== undefined && targets === undefined) {
    return refuse(`A comment may point at 1 to ${MAX_TARGETS} elements.`);
  }
  const text = input.text.trim().slice(0, LIMITS.text);
  if (!text) return refuse('A comment needs some text.');
  const first = targets?.[0];
  const at = now.toISOString();
  const comment: ReviewComment = {
    id: randomUUID().slice(0, 8),
    number: nextNumber(comments),
    page: first?.page ?? input.page,
    selector: first?.selector ?? input.selector,
    snippet: first?.snippet ?? input.snippet,
    ...(targets && { targets }),
    text,
    author: author.name,
    ...(author.id !== undefined && { authorId: author.id }),
    role: author.role,
    status: author.role === 'host' ? 'approved' : 'new',
    createdAt: at,
    updatedAt: at,
  };
  return { ok: true, comments: [...comments, comment] };
}

/** Only the host approves or skips, and only before the agent has started on the comment. */
export function decideComment(
  comments: readonly ReviewComment[],
  change: { id: string; decision: HostDecision; role: Role },
  now = new Date(),
): Outcome {
  if (change.role !== 'host') return refuse('Only the host can approve or skip a comment.');
  const comment = comments.find((each) => each.id === change.id);
  if (!comment) return refuse('No comment has that id.');
  if (!HOST_DECIDES_FROM.includes(comment.status)) {
    return refuse(`The comment is already ${comment.status}.`);
  }
  return { ok: true, comments: replace(comments, { ...comment, status: change.decision }, now) };
}

/**
 * The author or the host may reword a comment while it is still new or approved. A reviewer
 * editing an approved comment sends it back to the host, so nothing reaches the agent unseen.
 */
export function editComment(
  comments: readonly ReviewComment[],
  change: { id: string; text: string; personId: string; role: Role },
  now = new Date(),
): Outcome {
  const comment = comments.find((each) => each.id === change.id);
  if (!comment) return refuse('No comment has that id.');
  if (!EDITABLE_FROM.includes(comment.status)) {
    return refuse(`The comment is already ${comment.status}.`);
  }
  const mine = comment.authorId !== undefined && comment.authorId === change.personId;
  if (!mine && change.role !== 'host') {
    return refuse('Only the author or the host can edit this comment.');
  }
  const text = change.text.trim().slice(0, LIMITS.text);
  if (!text) return refuse('A comment needs some text.');
  const status: CommentStatus =
    comment.status === 'approved' && change.role !== 'host' ? 'new' : comment.status;
  const edited: ReviewComment = { ...comment, text, status, editedAt: now.toISOString() };
  return { ok: true, comments: replace(comments, edited, now) };
}

/** The agent works only approved comments; a note says what was done or why it was skipped. */
export function workComment(
  comments: readonly ReviewComment[],
  change: { id: string; status: WorkStatus; note?: string },
  now = new Date(),
): Outcome {
  const comment = comments.find((each) => each.id === change.id);
  if (!comment) return refuse('No comment has that id.');
  if (comment.status === 'new') return refuse('The host has not approved this comment yet.');
  if (comment.status === 'done') return refuse('The comment is already done.');
  const note = change.note?.trim().slice(0, LIMITS.note);
  const updated: ReviewComment = { ...comment, status: change.status, ...(note ? { note } : {}) };
  return { ok: true, comments: replace(comments, updated, now) };
}

/**
 * Records when the comments a go names went out to the agent, so every page can say which
 * comments have been sent and which are still waiting.
 */
export function stampSent(
  comments: readonly ReviewComment[],
  ids: readonly string[],
  at: string,
): ReviewComment[] {
  const sent = new Set(ids);
  return comments.map((comment) => (sent.has(comment.id) ? { ...comment, sentAt: at } : comment));
}

/**
 * The agent has picked these comments up: the approved ones among them are being worked on from
 * here. Anything else keeps the status it has, so a comment the host has since skipped is left alone.
 */
export function markWorking(
  comments: readonly ReviewComment[],
  ids: readonly string[],
  now = new Date(),
): ReviewComment[] {
  const picked = new Set(ids);
  const at = now.toISOString();
  return comments.map((comment) =>
    picked.has(comment.id) && comment.status === 'approved'
      ? { ...comment, status: 'working' as const, updatedAt: at }
      : comment,
  );
}

/** The go the host sends: every approved comment, stamped with the moment it was sent. */
export function makeGo(
  comments: readonly ReviewComment[],
  role: Role,
  now = new Date(),
): { ok: true; go: GoSignal } | { ok: false; reason: string } {
  if (role !== 'host')
    return { ok: false, reason: 'Only the host can send comments to the agent.' };
  const ids = comments.filter((comment) => comment.status === 'approved').map((each) => each.id);
  if (ids.length === 0) return { ok: false, reason: 'There is nothing approved to send yet.' };
  return { ok: true, go: { at: now.toISOString(), ids } };
}

function replace(
  comments: readonly ReviewComment[],
  updated: ReviewComment,
  now: Date,
): ReviewComment[] {
  const stamped = { ...updated, updatedAt: now.toISOString() };
  return comments.map((each) => (each.id === stamped.id ? stamped : each));
}

function isStoredComment(value: unknown): value is ReviewComment {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    isString(c.id, LIMITS.id) &&
    c.id.length > 0 &&
    (c.number === undefined ||
      (typeof c.number === 'number' && Number.isInteger(c.number) && c.number > 0)) &&
    isString(c.page, LIMITS.page) &&
    isString(c.selector, LIMITS.selector) &&
    isString(c.snippet, LIMITS.snippet) &&
    (c.targets === undefined || validTargets(c.targets) !== undefined) &&
    isString(c.text, LIMITS.text) &&
    isString(c.author, LIMITS.name) &&
    (c.authorId === undefined || isString(c.authorId, LIMITS.id)) &&
    ROLES.some((role) => role === c.role) &&
    COMMENT_STATUSES.some((status) => status === c.status) &&
    (c.note === undefined || isString(c.note, LIMITS.note)) &&
    (c.editedAt === undefined || isString(c.editedAt)) &&
    (c.sentAt === undefined || isString(c.sentAt)) &&
    isString(c.createdAt) &&
    isString(c.updatedAt)
  );
}

function isStoredGo(value: unknown): value is GoSignal {
  if (typeof value !== 'object' || value === null) return false;
  const go = value as Record<string, unknown>;
  return isString(go.at) && Array.isArray(go.ids) && go.ids.every((id) => isString(id, LIMITS.id));
}

function storedComments(parsed: unknown, file: string): ReviewComment[] {
  if (!Array.isArray(parsed)) throw new Error(`${file} does not hold a list of comments.`);
  const broken = parsed.findIndex((each) => !isStoredComment(each));
  if (broken !== -1) throw new Error(`${file}: comment ${broken + 1} is not a valid comment.`);
  return parsed as ReviewComment[];
}

/**
 * The whole file: the comments, and the last go the host sent. A file written before go existed
 * holds only the array, and reads as a store without one.
 */
export function readStore(file: string): CommentStore {
  if (!existsSync(file)) return { comments: [] };
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (Array.isArray(parsed)) return { comments: storedComments(parsed, file) };
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`${file} does not hold a list of comments.`);
  }
  const store = parsed as Record<string, unknown>;
  const comments = storedComments(store.comments, file);
  if (store.go !== undefined && !isStoredGo(store.go)) {
    throw new Error(`${file}: the go is not a valid go.`);
  }
  return store.go === undefined ? { comments } : { comments, go: store.go as GoSignal };
}

/** The stored comments; an empty list when the file does not exist yet. Throws on a broken file. */
export function readComments(file: string): ReviewComment[] {
  return readStore(file).comments;
}

const RENAME_ATTEMPTS = 20;
const RENAME_PAUSE_MS = 25;

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Windows refuses a rename onto a file another process has open for a moment; try again. */
function renameWithRetry(from: string, to: string): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const busy = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
      if (!busy || attempt >= RENAME_ATTEMPTS) {
        rmSync(from, { force: true });
        throw error;
      }
      pause(RENAME_PAUSE_MS);
    }
  }
}

export function writeStore(file: string, store: CommentStore): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  const body: CommentStore = store.go
    ? { comments: store.comments, go: store.go }
    : { comments: store.comments };
  writeFileSync(temporary, `${JSON.stringify(body, null, 2)}\n`);
  renameWithRetry(temporary, file);
}

/** Writes the comments, keeping whatever go the file already holds. */
export function writeComments(file: string, comments: readonly ReviewComment[]): void {
  let go: GoSignal | undefined;
  try {
    go = readStore(file).go;
  } catch {
    // A broken file is replaced by this write; there is no go to keep.
  }
  writeStore(file, go ? { comments: [...comments], go } : { comments: [...comments] });
}
