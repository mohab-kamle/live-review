import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseTimeout, runCommentsCommand, waitForGo, watchApproved } from '../src/cli/comments.ts';
import { addComment, readStore, writeStore } from '../src/server/store.ts';
import { COMMENTS_FILE, type ReviewComment } from '../src/shared/protocol.ts';
import { tempDir } from './helpers.ts';

let directory: ReturnType<typeof tempDir>;
let file: string;

beforeEach(() => {
  directory = tempDir();
  file = join(directory.path, COMMENTS_FILE);
});
afterEach(() => directory.remove());

function seed(): ReviewComment[] {
  let comments: ReviewComment[] = [];
  for (const text of ['Make the hero bigger', 'Tighten the copy']) {
    const outcome = addComment(
      comments,
      {
        page: '/',
        selector: 'h1',
        snippet: 'Hello',
        text,
        targets: [
          { page: '/', selector: 'h1', snippet: 'Hello' },
          { page: '/about', selector: 'p.lead', snippet: 'About us' },
        ],
      },
      { name: 'Hana', role: 'host' },
    );
    if (!outcome.ok) throw new Error(outcome.reason);
    comments = outcome.comments;
  }
  writeStore(file, { comments });
  return comments;
}

function go(at: string, ids: string[]): void {
  const store = readStore(file);
  writeStore(file, { comments: store.comments, go: { at, ids } });
}

describe('list, with targets and mentions', () => {
  it('prints every target a comment points at', () => {
    seed();
    const text = runCommentsCommand(['list'], file).output ?? '';
    expect(text).toContain('on: h1');
    expect(text).toContain('also on: /about  p.lead  "About us"');
  });

  it('numbers the comments it prints', () => {
    seed();
    const text = runCommentsCommand(['list'], file).output ?? '';
    expect(text).toContain('#1');
    expect(text).toContain('#2');
  });

  it('spells a mention out with the words it points at', () => {
    const comments = seed();
    const withMention = comments.map((comment, index) =>
      index === 1 ? { ...comment, text: 'Same as #1 please' } : comment,
    );
    writeStore(file, { comments: withMention });
    const text = runCommentsCommand(['list'], file).output ?? '';
    expect(text).toContain('#1 (→ "Make the hero bigger")');
  });

  it('leaves a #n that points at nothing alone', () => {
    const comments = seed().map((comment, index) =>
      index === 0 ? { ...comment, text: 'See issue #42' } : comment,
    );
    writeStore(file, { comments });
    const text = runCommentsCommand(['list'], file).output ?? '';
    expect(text).toContain('See issue #42');
  });
});

describe('parseTimeout', () => {
  it('reads minutes, seconds and hours', () => {
    expect(parseTimeout('30m')).toBe(1_800_000);
    expect(parseTimeout('90s')).toBe(90_000);
    expect(parseTimeout('2h')).toBe(7_200_000);
    expect(parseTimeout('45')).toBe(45_000);
  });

  it('refuses anything else', () => {
    expect(parseTimeout('soon')).toBeUndefined();
    expect(parseTimeout('30 minutes')).toBeUndefined();
  });
});

describe('wait-go', () => {
  it('returns as soon as a go newer than the last one consumed appears', async () => {
    const comments = seed();
    go('2030-01-01T10:42:00.000Z', [comments[0]?.id ?? '']);
    const result = await waitForGo({ file, intervalMs: 10, timeoutMs: 1000 });
    expect(result.code).toBe(0);
    expect(result.output).toContain('#1');
    expect(result.output).toContain('Make the hero bigger');
  });

  it('ignores a go it has already consumed', async () => {
    const comments = seed();
    go('2030-01-01T10:42:00.000Z', [comments[0]?.id ?? '']);
    expect((await waitForGo({ file, intervalMs: 10, timeoutMs: 1000 })).code).toBe(0);
    const again = await waitForGo({ file, intervalMs: 10, timeoutMs: 60 });
    expect(again.code).toBe(2);
  });

  it('returns a second go once the host sends one', async () => {
    const comments = seed();
    go('2030-01-01T10:42:00.000Z', [comments[0]?.id ?? '']);
    await waitForGo({ file, intervalMs: 10, timeoutMs: 1000 });
    go('2030-01-01T11:00:00.000Z', [comments[1]?.id ?? '']);
    const second = await waitForGo({ file, intervalMs: 10, timeoutMs: 1000 });
    expect(second.code).toBe(0);
    expect(second.output).toContain('Tighten the copy');
    expect(second.output).not.toContain('Make the hero bigger');
  });

  it('gives up with code 2 when no go arrives', async () => {
    seed();
    const result = await waitForGo({ file, intervalMs: 10, timeoutMs: 40 });
    expect(result.code).toBe(2);
    expect(result.error).toContain('No go');
  });

  it('waits for a go that has not been written yet', async () => {
    const comments = seed();
    const waiting = waitForGo({ file, intervalMs: 10, timeoutMs: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    go('2030-01-01T10:42:00.000Z', [comments[0]?.id ?? '']);
    const result = await waiting;
    expect(result.code).toBe(0);
    expect(result.output).toContain('Make the hero bigger');
  });

  it('notes the go it consumed next to the comments file', async () => {
    const comments = seed();
    go('2030-01-01T10:42:00.000Z', [comments[0]?.id ?? '']);
    await waitForGo({ file, intervalMs: 10, timeoutMs: 1000 });
    const noted = readFileSync(join(directory.path, '.live-review', 'go-consumed.json'), 'utf8');
    expect(JSON.parse(noted)).toEqual({ at: '2030-01-01T10:42:00.000Z' });
  });

  it('marks the comments it hands over as being worked on', async () => {
    const comments = seed();
    go('2030-01-01T10:42:00.000Z', [comments[0]?.id ?? '']);
    await waitForGo({ file, intervalMs: 10, timeoutMs: 1000 });
    const stored = readStore(file).comments;
    expect(stored[0]?.status).toBe('working');
    expect(stored[1]?.status).toBe('approved');
  });

  it('leaves a comment the host has since skipped alone', async () => {
    const comments = seed();
    const store = readStore(file);
    writeStore(file, {
      comments: store.comments.map((comment) =>
        comment.id === comments[0]?.id ? { ...comment, status: 'skipped' } : comment,
      ),
      go: { at: '2030-01-01T10:42:00.000Z', ids: [comments[0]?.id ?? ''] },
    });
    await waitForGo({ file, intervalMs: 10, timeoutMs: 1000 });
    expect(readStore(file).comments[0]?.status).toBe('skipped');
  });
});

describe('watch', () => {
  it('marks the comments it hands to the agent as being worked on', async () => {
    const comments = seed();
    const lines: string[] = [];
    const controller = new AbortController();
    const watching = watchApproved({
      file,
      intervalMs: 10,
      write: (line) => lines.push(line),
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    controller.abort();
    await watching;
    expect(lines.map((line) => JSON.parse(line).id)).toEqual(comments.map((comment) => comment.id));
    expect(readStore(file).comments.map((comment) => comment.status)).toEqual([
      'working',
      'working',
    ]);
  });
});
