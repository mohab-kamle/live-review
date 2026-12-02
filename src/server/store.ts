// The comment queue: who may move a comment to which status, and the file it lives in. The review
// server and the agent's CLI both write the file, so each write replaces it whole through a rename
// and a reader never sees half a file.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  COMMENT_STATUSES,
  type CommentStatus,
  type HostDecision,
  LIMITS,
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

export interface NewComment {
  page: string;
  selector: string;
  snippet: string;
  text: string;
}

export interface Author {
  name: string;
  role: Role;
}

export type Outcome = { ok: true; comments: ReviewComment[] } | { ok: false; reason: string };

const refuse = (reason: string): Outcome => ({ ok: false, reason });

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
  const at = now.toISOString();
  const comment: ReviewComment = {
    id: randomUUID().slice(0, 8),
    ...input,
    author: author.name,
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

function replace(
  comments: readonly ReviewComment[],
  updated: ReviewComment,
  now: Date,
): ReviewComment[] {
  const stamped = { ...updated, updatedAt: now.toISOString() };
  return comments.map((each) => (each.id === stamped.id ? stamped : each));
}

const isString = (value: unknown, max = Number.POSITIVE_INFINITY): value is string =>
  typeof value === 'string' && value.length <= max;

function isStoredComment(value: unknown): value is ReviewComment {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    isString(c.id, LIMITS.id) &&
    c.id.length > 0 &&
    isString(c.page, LIMITS.page) &&
    isString(c.selector, LIMITS.selector) &&
    isString(c.snippet, LIMITS.snippet) &&
    isString(c.text, LIMITS.text) &&
    isString(c.author, LIMITS.name) &&
    ROLES.some((role) => role === c.role) &&
    COMMENT_STATUSES.some((status) => status === c.status) &&
    (c.note === undefined || isString(c.note, LIMITS.note)) &&
    isString(c.createdAt) &&
    isString(c.updatedAt)
  );
}

/** The stored comments; an empty list when the file does not exist yet. Throws on a broken file. */
export function readComments(file: string): ReviewComment[] {
  if (!existsSync(file)) return [];
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed)) throw new Error(`${file} does not hold a list of comments.`);
  const broken = parsed.findIndex((each) => !isStoredComment(each));
  if (broken !== -1) throw new Error(`${file}: comment ${broken + 1} is not a valid comment.`);
  return parsed as ReviewComment[];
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

export function writeComments(file: string, comments: readonly ReviewComment[]): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(comments, null, 2)}\n`);
  renameWithRetry(temporary, file);
}
