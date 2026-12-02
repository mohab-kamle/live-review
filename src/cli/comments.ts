// The agent's side of live review: read the comment queue and move comments along. The running
// review server watches the file, so every open page shows a change within a moment.

import { readComments, type WorkStatus, workComment, writeComments } from '../server/store.ts';
import { COMMENT_STATUSES, type CommentStatus, type ReviewComment } from '../shared/protocol.ts';

export interface CommandResult {
  code: number;
  output?: string;
  error?: string;
}

export const COMMENTS_USAGE = `Usage:
  live-review comments list [--status ${COMMENT_STATUSES.join('|')}] [--json]
  live-review comments working <id>
  live-review comments done <id> "what changed"
  live-review comments skip <id> "why not"`;

const WORK_COMMANDS: Record<string, WorkStatus> = {
  working: 'working',
  done: 'done',
  skip: 'skipped',
};

/** Reviewer text is untrusted: strip control characters so it cannot drive the terminal. */
export function printable(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point.
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}

function humanLine(comment: ReviewComment): string {
  const head = `${comment.id}  ${comment.status.padEnd(8)}  ${comment.page}  ${comment.author}${comment.role === 'host' ? ' (host)' : ''}`;
  const lines = [head, `  on: ${comment.selector}`];
  if (comment.snippet) lines.push(`  text there: "${comment.snippet}"`);
  lines.push(`  comment: ${comment.text}`);
  if (comment.note) lines.push(`  note: ${comment.note}`);
  return printable(lines.join('\n'));
}

function isStatus(value: string | undefined): value is CommentStatus {
  return COMMENT_STATUSES.some((status) => status === value);
}

function list(file: string, args: readonly string[]): CommandResult {
  const flag = args.indexOf('--status');
  const status = flag === -1 ? undefined : args[flag + 1];
  if (flag !== -1 && !isStatus(status)) {
    return { code: 1, error: `--status must be one of ${COMMENT_STATUSES.join(', ')}.` };
  }
  const comments = readComments(file).filter((comment) => !status || comment.status === status);
  if (args.includes('--json')) return { code: 0, output: JSON.stringify(comments) };
  if (comments.length === 0) return { code: 0, output: 'No comments.' };
  return { code: 0, output: comments.map(humanLine).join('\n\n') };
}

function work(file: string, status: WorkStatus, [id, ...noteWords]: readonly string[]) {
  if (!id) return { code: 1, error: COMMENTS_USAGE };
  const note = noteWords.join(' ');
  if (status !== 'working' && !note.trim()) {
    return { code: 1, error: 'Add a note: what changed, or why it was skipped.' };
  }
  const outcome = workComment(readComments(file), { id, status, note });
  if (!outcome.ok) return { code: 1, error: outcome.reason };
  writeComments(file, outcome.comments);
  const updated = outcome.comments.find((comment) => comment.id === id);
  return { code: 0, output: JSON.stringify(updated) };
}

/** Runs one `comments` command against the file and says what to print and the exit code. */
export function runCommentsCommand(args: readonly string[], file: string): CommandResult {
  const [command, ...rest] = args;
  try {
    if (command === 'list') return list(file, rest);
    const status = command ? WORK_COMMANDS[command] : undefined;
    if (status) return work(file, status, rest);
    return { code: 1, error: COMMENTS_USAGE };
  } catch (error) {
    return { code: 1, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The approved comments that were not approved the last time this looked. `seen` maps an id to the
 * status it had then; it is updated in place.
 */
export function newlyApproved(
  comments: readonly ReviewComment[],
  seen: Map<string, CommentStatus>,
): ReviewComment[] {
  const fresh: ReviewComment[] = [];
  for (const comment of comments) {
    if (comment.status === 'approved' && seen.get(comment.id) !== 'approved') fresh.push(comment);
    seen.set(comment.id, comment.status);
  }
  return fresh;
}

export interface WatchOptions {
  file: string;
  intervalMs?: number;
  /** Stop after the first batch of approved comments has been printed. */
  once?: boolean;
  write?: (line: string) => void;
  warn?: (line: string) => void;
  signal?: AbortSignal;
}

/**
 * Prints one JSON line per comment that becomes approved, starting with those already approved.
 * Resolves when `once` has printed a batch, or when the signal aborts.
 */
export function watchApproved(options: WatchOptions): Promise<void> {
  const write = options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const warn = options.warn ?? ((line: string) => process.stderr.write(`${line}\n`));
  const seen = new Map<string, CommentStatus>();
  let lastError = '';
  return new Promise((done) => {
    const tick = () => {
      try {
        const fresh = newlyApproved(readComments(options.file), seen);
        lastError = '';
        for (const comment of fresh) write(JSON.stringify(comment));
        if (options.once && fresh.length > 0) {
          stop();
          return;
        }
      } catch (error) {
        // A write in progress on some file systems, or a hand edit gone wrong: say so once.
        const message = error instanceof Error ? error.message : String(error);
        if (message !== lastError) warn(`live-review watch: ${message}`);
        lastError = message;
      }
    };
    const timer = setInterval(tick, options.intervalMs ?? 500);
    const stop = () => {
      clearInterval(timer);
      done();
    };
    options.signal?.addEventListener('abort', stop, { once: true });
    tick();
  });
}
