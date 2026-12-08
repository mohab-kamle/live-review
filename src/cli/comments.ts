// The agent's side of live review: read the comment queue and move comments along. The running
// review server watches the file, so every open page shows a change within a moment.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  markWorking,
  readStore,
  type WorkStatus,
  workComment,
  writeComments,
} from '../server/store.ts';
import { firstWords, resolveMentions } from '../shared/mentions.ts';
import { COMMENT_STATUSES, type CommentStatus, type ReviewComment } from '../shared/protocol.ts';

export interface CommandResult {
  code: number;
  output?: string;
  error?: string;
}

export const COMMENTS_USAGE = `Usage:
    live-review comments list [--status ${COMMENT_STATUSES.join('|')}] [--json]
    live-review comments wait-go [--timeout 30m]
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

/** What a #n in a comment's text points at: the first words of the comment with that number. */
function mentionLabels(comments: readonly ReviewComment[]): (number: number) => string | undefined {
  const byNumber = new Map<number, string>();
  for (const comment of comments) byNumber.set(comment.number, firstWords(comment.text));
  return (number) => byNumber.get(number);
}

function humanLine(comment: ReviewComment, label: (number: number) => string | undefined): string {
  const head = `${comment.id}  #${comment.number}  ${comment.status.padEnd(8)}  ${comment.page}  ${comment.author}${comment.role === 'host' ? ' (host)' : ''}`;
  const lines = [head, `  on: ${comment.selector}`];
  if (comment.snippet) lines.push(`  text there: "${comment.snippet}"`);
  // Every further element the comment is about, each with its own page and text.
  for (const target of comment.targets?.slice(1) ?? []) {
    const words = target.snippet ? `  "${target.snippet}"` : '';
    lines.push(`  also on: ${target.page}  ${target.selector}${words}`);
  }
  lines.push(`  comment: ${resolveMentions(comment.text, label)}`);
  if (comment.editedAt) lines.push(`  edited: ${comment.editedAt}`);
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
  const all = readStore(file).comments;
  const comments = all.filter((comment) => !status || comment.status === status);
  if (args.includes('--json')) return { code: 0, output: JSON.stringify(comments) };
  if (comments.length === 0) return { code: 0, output: 'No comments.' };
  const label = mentionLabels(all);
  return { code: 0, output: comments.map((comment) => humanLine(comment, label)).join('\n\n') };
}

function work(file: string, status: WorkStatus, [id, ...noteWords]: readonly string[]) {
  if (!id) return { code: 1, error: COMMENTS_USAGE };
  const note = noteWords.join(' ');
  if (status !== 'working' && !note.trim()) {
    return { code: 1, error: 'Add a note: what changed, or why it was skipped.' };
  }
  const outcome = workComment(readStore(file).comments, { id, status, note });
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

/** Where the CLI notes the last go it has worked, next to the comments file. */
export function goStateFile(file: string): string {
  return join(dirname(file), 'go-consumed.json');
}

function consumedGo(file: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(goStateFile(file), 'utf8'));
    const at = (parsed as { at?: unknown } | null)?.at;
    return typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : undefined;
  } catch {
    // No note yet, or one that cannot be read: treat it as nothing consumed.
    return undefined;
  }
}

function noteConsumed(file: string, at: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(goStateFile(file), `${JSON.stringify({ at }, null, 2)}\n`);
}

/** `30m`, `90s`, `2h`, `500ms` or a bare number of seconds. Undefined when it is none of those. */
export function parseTimeout(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(value.trim());
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2] ?? 's';
  const scale = unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60_000 : 3_600_000;
  return amount * scale;
}

export interface WaitGoOptions {
  file: string;
  /** Give up after this long. Default: 30 minutes. */
  timeoutMs?: number;
  intervalMs?: number;
  signal?: AbortSignal;
}

export const DEFAULT_WAIT_GO_MS = 30 * 60_000;

/**
 * Blocks until the host sends a go newer than the last one this CLI consumed, prints the comments
 * it names in the same shape as `list`, notes it as consumed and resolves with code 0. Resolves
 * with code 2 when nothing arrives in time.
 */
export function waitForGo(options: WaitGoOptions): Promise<CommandResult> {
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_WAIT_GO_MS);
  const interval = options.intervalMs ?? 500;
  return new Promise((done) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: CommandResult) => {
      if (timer) clearTimeout(timer);
      done(result);
    };
    const tick = () => {
      try {
        const store = readStore(options.file);
        const go = store.go;
        const consumed = consumedGo(options.file);
        const fresh =
          go !== undefined && (consumed === undefined || Date.parse(go.at) > Date.parse(consumed));
        if (go && fresh) {
          // Handing them over means the agent has them: every page shows them being worked on.
          const comments = markWorking(store.comments, go.ids);
          writeComments(options.file, comments);
          const byId = new Map(comments.map((comment) => [comment.id, comment]));
          const label = mentionLabels(comments);
          const picked = go.ids
            .map((id) => byId.get(id))
            .filter((comment): comment is ReviewComment => comment !== undefined);
          const output =
            picked.length === 0
              ? 'No comments.'
              : picked.map((comment) => humanLine(comment, label)).join('\n\n');
          noteConsumed(options.file, go.at);
          finish({ code: 0, output });
          return;
        }
      } catch {
        // A write in progress, or a file that is briefly unreadable: look again on the next tick.
      }
      if (Date.now() >= deadline) {
        finish({ code: 2, error: 'No go from the host in time.' });
        return;
      }
      timer = setTimeout(tick, interval);
    };
    options.signal?.addEventListener('abort', () => finish({ code: 1, error: 'Stopped.' }), {
      once: true,
    });
    tick();
  });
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
        const stored = readStore(options.file).comments;
        const fresh = newlyApproved(stored, seen);
        lastError = '';
        if (fresh.length > 0) {
          // The agent has them now, so they are being worked on; every page is told at once.
          writeComments(
            options.file,
            markWorking(
              stored,
              fresh.map((comment) => comment.id),
            ),
          );
          for (const comment of fresh) write(JSON.stringify(comment));
        }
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
