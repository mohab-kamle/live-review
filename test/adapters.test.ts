import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INIT_EXAMPLE } from '../scripts/init-example.mjs';
import {
  CLAUDE_SKILL,
  COPILOT_FILE,
  CURSOR_RULE,
  detectAgents,
  INIT_DONE,
  PORTABLE_SKILL,
  runInit,
  SNIPPET_START,
} from '../src/cli/init.ts';
import { tempDir } from './helpers.ts';

const ROOT = join(import.meta.dirname, '..');
const PLUGIN = join(ROOT, 'plugins', 'claude-code');

const sources = {
  skill: '---\nname: live-review\n---\nskill body',
  snippet: '## Live review comments\n\nwork the approved queue',
};

/** A scratch project that already has the given files or folders in it. */
function project(...markers: string[]): ReturnType<typeof tempDir> {
  const directory = tempDir();
  for (const marker of markers) mkdirSync(join(directory.path, marker), { recursive: true });
  return directory;
}

function walk(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(directory, entry.name)) : [join(directory, entry.name)],
  );
}

describe('init', () => {
  it('writes the portable skill and AGENTS.md where no agent files are', () => {
    const directory = project();
    try {
      const lines = runInit(directory.path, sources);
      expect(readFileSync(join(directory.path, PORTABLE_SKILL), 'utf8')).toBe(sources.skill);
      expect(readFileSync(join(directory.path, 'AGENTS.md'), 'utf8')).toContain(SNIPPET_START);
      expect(existsSync(join(directory.path, CLAUDE_SKILL))).toBe(false);
      expect(lines.join('\n')).toContain('cover every agent');
    } finally {
      directory.remove();
    }
  });

  it('detects every agent whose files the project has', () => {
    const directory = project('.claude', '.gemini', '.cursor', '.github', '.codex', '.windsurf');
    try {
      expect(detectAgents(directory.path).map((adapter) => adapter.id)).toEqual([
        'claude',
        'gemini',
        'cursor',
        'copilot',
        'codex',
        'windsurf',
      ]);
    } finally {
      directory.remove();
    }
  });

  it('writes the Claude Code skill when the project has a .claude folder', () => {
    const directory = project('.claude');
    try {
      const lines = runInit(directory.path, sources);
      expect(readFileSync(join(directory.path, CLAUDE_SKILL), 'utf8')).toBe(sources.skill);
      expect(lines.join('\n')).toContain('Set up for: Claude Code');
    } finally {
      directory.remove();
    }
  });

  it('writes a Cursor rule that loads when it is relevant', () => {
    const directory = project('.cursor');
    try {
      runInit(directory.path, sources);
      const rule = readFileSync(join(directory.path, CURSOR_RULE), 'utf8');
      expect(rule).toMatch(
        /^---\ndescription: .+\nalwaysApply: false\n---\n\n## Live review comments\n/,
      );
    } finally {
      directory.remove();
    }
  });

  it('adds the block to copilot-instructions.md and keeps what the file said', () => {
    const directory = project('.github');
    try {
      const file = join(directory.path, COPILOT_FILE);
      writeFileSync(file, '# House rules\n\nBe kind.\n');
      runInit(directory.path, sources);
      const written = readFileSync(file, 'utf8');
      expect(written.startsWith('# House rules\n\nBe kind.\n')).toBe(true);
      expect(written.split(SNIPPET_START)).toHaveLength(2);
      runInit(directory.path, sources);
      expect(readFileSync(file, 'utf8')).toBe(written);
    } finally {
      directory.remove();
    }
  });

  it('prints exactly the example the README shows', () => {
    const directory = project('.claude', '.gemini');
    try {
      const printed = [...runInit(directory.path, sources).map((line) => `- ${line}`), INIT_DONE];
      expect(printed.join('\n')).toBe(INIT_EXAMPLE.join('\n'));
    } finally {
      directory.remove();
    }
  });

  it('sets up an agent --agent names even when nothing in the project shows it', () => {
    const directory = project();
    try {
      const lines = runInit(directory.path, sources, { agents: ['claude', 'gemini'] });
      expect(existsSync(join(directory.path, CLAUDE_SKILL))).toBe(true);
      expect(lines.join('\n')).toContain('Set up for: Claude Code, Gemini CLI');
    } finally {
      directory.remove();
    }
  });

  it('sets up every agent for --agent all', () => {
    const directory = project();
    try {
      runInit(directory.path, sources, { agents: ['all'] });
      for (const relative of [CLAUDE_SKILL, CURSOR_RULE, COPILOT_FILE]) {
        expect(existsSync(join(directory.path, relative)), relative).toBe(true);
      }
    } finally {
      directory.remove();
    }
  });

  it('refuses an agent it does not know', () => {
    const directory = project();
    try {
      expect(() => runInit(directory.path, sources, { agents: ['emacs'] })).toThrow(
        /Unknown agent "emacs"/,
      );
    } finally {
      directory.remove();
    }
  });

  it('leaves every file alone on the second run', () => {
    const directory = project('.claude', '.github', '.cursor');
    try {
      runInit(directory.path, sources);
      const files = ['.gitignore', 'AGENTS.md', CLAUDE_SKILL, CURSOR_RULE, COPILOT_FILE];
      const before = files.map((file) => readFileSync(join(directory.path, file), 'utf8'));
      const lines = runInit(directory.path, sources);
      expect(files.map((file) => readFileSync(join(directory.path, file), 'utf8'))).toEqual(before);
      expect(lines.filter((line) => /Wrote|Created|Added|Updated/.test(line))).toEqual([]);
    } finally {
      directory.remove();
    }
  });
});

describe('the Claude Code plugin folder', () => {
  const manifest = JSON.parse(
    readFileSync(join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8'),
  ) as {
    name: string;
    displayName: string;
    version: string;
    description: string;
    author: { name: string };
    license: string;
    keywords: string[];
  };

  it('has the manifest fields the directory asks for', () => {
    expect(manifest.name).toMatch(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
    expect(manifest.name.length).toBeLessThanOrEqual(64);
    expect(manifest.name).not.toMatch(/claude|anthropic|official|plugin$|^test$/);
    expect(manifest.displayName.length).toBeGreaterThan(0);
    expect(manifest.description.length).toBeGreaterThan(20);
    expect(manifest.author.name.length).toBeGreaterThan(0);
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(manifest.license).toBe('MIT');
  });

  it('ships a README of at least 40 words and a licence', () => {
    const readme = readFileSync(join(PLUGIN, 'README.md'), 'utf8');
    const words = readme
      .replace(/```[\s\S]*?```/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    expect(words.length).toBeGreaterThanOrEqual(40);
    expect(existsSync(join(PLUGIN, 'LICENSE'))).toBe(true);
  });

  it('keeps every file inside the folder and under 256 KiB', () => {
    const files = walk(PLUGIN);
    expect(files.length).toBeLessThanOrEqual(512);
    for (const file of files) {
      expect(readFileSync(file).byteLength, file).toBeLessThan(256 * 1024);
      expect(file.startsWith(PLUGIN)).toBe(true);
    }
    expect(files.some((file) => file.includes('..'))).toBe(false);
    expect(existsSync(join(PLUGIN, 'skills', 'live-review', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(PLUGIN, 'commands', 'review.md'))).toBe(true);
  });

  it('pins every package a launcher runs', () => {
    for (const file of walk(PLUGIN)) {
      if (!/\.(md|json)$/.test(file)) continue;
      for (const match of readFileSync(file, 'utf8').matchAll(/npx\s+([^\s`'"]+)/g)) {
        const token = match[1] ?? '';
        if (token.startsWith('-')) continue;
        const name = token.startsWith('@')
          ? token.split('/').slice(0, 2).join('/')
          : (token.split('@')[0] ?? '');
        expect(token.length, `${file}: npx ${token} is not pinned`).toBeGreaterThan(name.length);
      }
    }
  });

  it('keeps the skill copy and the manifests in sync with the package', () => {
    expect(() =>
      execFileSync(process.execPath, ['scripts/sync-adapters.mjs', '--check'], {
        cwd: ROOT,
        stdio: 'pipe',
      }),
    ).not.toThrow();
  });
});
