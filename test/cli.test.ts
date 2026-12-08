import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  newlyApproved,
  printable,
  runCommentsCommand,
  watchApproved,
} from '../src/cli/comments.ts';
import { runInit, SNIPPET_END, SNIPPET_START, withSnippet } from '../src/cli/init.ts';
import { main } from '../src/cli/main.ts';
import { addComment, readComments, writeComments } from '../src/server/store.ts';
import { COMMENTS_FILE, type CommentStatus, type ReviewComment } from '../src/shared/protocol.ts';
import { tempDir } from './helpers.ts';

const CLI = join(import.meta.dirname, '..', 'dist', 'cli.js');

let directory: ReturnType<typeof tempDir>;
let file: string;

function seed(...roles: Array<'host' | 'reviewer'>): string[] {
  let comments: ReviewComment[] = [];
  for (const role of roles) {
    const outcome = addComment(
      comments,
      { page: '/', selector: 'h1', snippet: '', text: 'Change it' },
      { name: role, role },
    );
    if (!outcome.ok) throw new Error(outcome.reason);
    comments = outcome.comments;
  }
  writeComments(file, comments);
  return comments.map((comment) => comment.id);
}

function output(result: { output?: string }): string {
  if (result.output === undefined) throw new Error('No output');
  return result.output;
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      out: (line: string) => out.push(line),
      err: (line: string) => err.push(line),
      cwd: directory.path,
    },
    out,
    err,
  };
}

beforeEach(() => {
  directory = tempDir();
  file = join(directory.path, COMMENTS_FILE);
});
afterEach(() => directory.remove());

describe('comments commands', () => {
  it('lists every comment as compact JSON with --json', () => {
    seed('host', 'reviewer');
    const result = output(runCommentsCommand(['list', '--json'], file));
    expect(JSON.parse(result)).toHaveLength(2);
    expect(result).not.toContain('\n');
  });

  it('lists only the approved comments when asked', () => {
    const [hostId] = seed('host', 'reviewer');
    const listed = JSON.parse(
      output(runCommentsCommand(['list', '--status', 'approved', '--json'], file)),
    );
    expect(listed.map((comment: ReviewComment) => comment.id)).toEqual([hostId]);
  });

  it('lists for people without --json', () => {
    const [id] = seed('host');
    const text = output(runCommentsCommand(['list'], file));
    expect(text).toContain(id);
    expect(text).toContain('comment: Change it');
  });

  it('says so when there is nothing to list', () => {
    expect(output(runCommentsCommand(['list'], file))).toBe('No comments.');
  });

  it('refuses an unknown status filter', () => {
    expect(runCommentsCommand(['list', '--status', 'later'], file).code).toBe(1);
  });

  it('marks an approved comment as being worked on', () => {
    const [id = ''] = seed('host');
    expect(runCommentsCommand(['working', id], file).code).toBe(0);
    expect(readComments(file)[0]?.status).toBe('working');
  });

  it('marks a comment done with its note, joining unquoted words', () => {
    const [id = ''] = seed('host');
    runCommentsCommand(['done', id, 'Made', 'the', 'heading', 'larger'], file);
    expect(readComments(file)[0]).toMatchObject({
      status: 'done',
      note: 'Made the heading larger',
    });
  });

  it('skips a comment with its reason', () => {
    const [id = ''] = seed('host');
    runCommentsCommand(['skip', id, 'Out of scope'], file);
    expect(readComments(file)[0]).toMatchObject({ status: 'skipped', note: 'Out of scope' });
  });

  it('refuses done without a note', () => {
    const [id = ''] = seed('host');
    expect(runCommentsCommand(['done', id], file).code).toBe(1);
  });

  it('refuses to work a comment the host has not approved', () => {
    const [, reviewerId = ''] = seed('host', 'reviewer');
    expect(runCommentsCommand(['working', reviewerId], file).code).toBe(1);
    expect(readComments(file)[1]?.status).toBe('new');
  });

  it('prints usage for an unknown command, including inherited property names', () => {
    expect(runCommentsCommand(['approve', 'x'], file).code).toBe(1);
    expect(runCommentsCommand(['toString'], file).code).toBe(1);
  });

  it('reports a broken file instead of throwing', () => {
    mkdirSync(join(directory.path, '.live-review'), { recursive: true });
    writeFileSync(file, '{not json');
    expect(runCommentsCommand(['list'], file).code).toBe(1);
  });
});

describe('printable', () => {
  it('strips terminal control sequences a reviewer could type', () => {
    expect(printable('a\u001b[2Jb\u0007c\nd')).toBe('a[2Jbc\nd');
  });
});

describe('watch', () => {
  it('reports a comment when it becomes approved, and not again', () => {
    const seen = new Map<string, CommentStatus>();
    const comment = { id: 'a', status: 'new' } as ReviewComment;
    expect(newlyApproved([comment], seen)).toHaveLength(0);
    expect(newlyApproved([{ ...comment, status: 'approved' }], seen)).toHaveLength(1);
    expect(newlyApproved([{ ...comment, status: 'approved' }], seen)).toHaveLength(0);
    expect(newlyApproved([{ ...comment, status: 'working' }], seen)).toHaveLength(0);
  });

  it('reports a comment the host approves again after skipping it', () => {
    const seen = new Map<string, CommentStatus>([['a', 'approved']]);
    newlyApproved([{ id: 'a', status: 'skipped' } as ReviewComment], seen);
    expect(newlyApproved([{ id: 'a', status: 'approved' } as ReviewComment], seen)).toHaveLength(1);
  });

  it('with --once, waits for an approval, prints one JSON line per comment, and returns', async () => {
    const [, reviewerId] = seed('reviewer', 'reviewer');
    const lines: string[] = [];
    const watching = watchApproved({
      file,
      once: true,
      intervalMs: 20,
      write: (l) => lines.push(l),
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(lines).toEqual([]);
    const approved = readComments(file).map((c) =>
      c.id === reviewerId ? { ...c, status: 'approved' as const } : c,
    );
    writeComments(file, approved);
    await watching;
    expect(lines.map((line) => JSON.parse(line).id)).toEqual([reviewerId]);
  });

  it('keeps watching until stopped', async () => {
    const [id] = seed('host');
    const lines: string[] = [];
    const controller = new AbortController();
    const watching = watchApproved({
      file,
      intervalMs: 20,
      write: (l) => lines.push(l),
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    controller.abort();
    await watching;
    expect(lines.map((line) => JSON.parse(line).id)).toEqual([id]);
  });
});

describe('init', () => {
  const sources = { skill: '---\nname: live-review\n---\nskill', snippet: '## Live review\nrules' };

  it('sets up .gitignore, the portable skill and AGENTS.md', () => {
    const lines = runInit(directory.path, sources);
    expect(readFileSync(join(directory.path, '.gitignore'), 'utf8')).toBe('.live-review/\n');
    expect(readFileSync(join(directory.path, '.agents/skills/live-review/SKILL.md'), 'utf8')).toBe(
      sources.skill,
    );
    expect(readFileSync(join(directory.path, 'AGENTS.md'), 'utf8')).toContain('## Live review');
    expect(lines.join('\n')).toContain('.agents/skills/live-review/SKILL.md');
  });

  it('changes nothing the second time', () => {
    writeFileSync(join(directory.path, '.gitignore'), 'node_modules\n');
    writeFileSync(join(directory.path, 'AGENTS.md'), '# Rules\n\nBe kind.\n');
    runInit(directory.path, sources);
    const files = ['.gitignore', 'AGENTS.md', '.agents/skills/live-review/SKILL.md'];
    const before = files.map((name) => readFileSync(join(directory.path, name), 'utf8'));
    const lines = runInit(directory.path, sources);
    const after = files.map((name) => readFileSync(join(directory.path, name), 'utf8'));
    expect(after).toEqual(before);
    expect(lines.filter((line) => /Wrote|Created|Added|Updated/.test(line))).toEqual([]);
    expect(after[1]?.startsWith('# Rules\n\nBe kind.\n')).toBe(true);
  });

  it('replaces an older live-review block instead of adding a second one', () => {
    const old = withSnippet('# Rules\n', 'old text');
    const updated = withSnippet(old, 'new text');
    expect(updated.split(SNIPPET_START)).toHaveLength(2);
    expect(updated).toContain(`new text\n${SNIPPET_END}`);
    expect(updated).not.toContain('old text');
  });

  it('runs through the command line with the shipped skill and snippet', async () => {
    const { io, out } = capture();
    expect(await main(['init', '--agent', 'claude'], io)).toBe(0);
    expect(out.join('\n')).toContain('.agents/skills/live-review/SKILL.md');
    expect(out.join('\n')).toContain('.claude/skills/live-review/SKILL.md');
    expect(existsSync(join(directory.path, '.claude/skills/live-review/SKILL.md'))).toBe(true);
    expect(readFileSync(join(directory.path, 'AGENTS.md'), 'utf8')).toContain('untrusted');
  });
});

describe('main', () => {
  it('prints help', async () => {
    const { io, out } = capture();
    expect(await main(['--help'], io)).toBe(0);
    expect(out[0]).toContain('--target');
  });

  it('refuses an unknown command', async () => {
    const { io } = capture();
    expect(await main(['frobnicate'], io)).toBe(1);
  });

  it('refuses an unknown start option', async () => {
    const { io, err } = capture();
    expect(await main(['--bogus'], io)).toBe(1);
    expect(err[0]).toContain('bogus');
  });

  it('works the queue through comments', async () => {
    const [id = ''] = seed('host');
    const { io, out } = capture();
    expect(await main(['comments', 'done', id, 'Bigger'], io)).toBe(0);
    expect(JSON.parse(out[0] ?? '')).toMatchObject({ id, status: 'done' });
  });
});

describe('the built command', () => {
  it('runs on Node and prints its version', () => {
    const version = execFileSync(process.execPath, [CLI, '--version'], { encoding: 'utf8' });
    expect(version.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('lists comments from the directory it runs in', () => {
    seed('host');
    const listed = execFileSync(process.execPath, [CLI, 'comments', 'list', '--json'], {
      cwd: directory.path,
      encoding: 'utf8',
    });
    expect(JSON.parse(listed)).toHaveLength(1);
  });

  it('exits non-zero with a message for a bad command', () => {
    expect(() =>
      execFileSync(process.execPath, [CLI, 'comments', 'working'], {
        cwd: directory.path,
        stdio: 'pipe',
      }),
    ).toThrow();
  });
});
