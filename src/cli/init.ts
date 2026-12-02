// `live-review init`: sets a project up for any AI coding agent, without asking anything.
// It is safe to run again: each step leaves a file alone when it already says the right thing.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SNIPPET_START = '<!-- live-review:start -->';
export const SNIPPET_END = '<!-- live-review:end -->';
const IGNORE_LINE = '.live-review/';

export interface InitSources {
  /** The Claude Code skill to copy into .claude/skills/live-review/SKILL.md. */
  skill: string;
  /** The instructions block for AGENTS.md. */
  snippet: string;
}

function ensureIgnored(cwd: string): string {
  const file = join(cwd, '.gitignore');
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = current.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes(IGNORE_LINE) || lines.includes('.live-review')) {
    return '.gitignore already ignores .live-review/';
  }
  const separator = current === '' || current.endsWith('\n') ? '' : '\n';
  writeFileSync(file, `${current}${separator}${IGNORE_LINE}\n`);
  return `${current ? 'Added' : 'Created .gitignore with'} .live-review/ to .gitignore`;
}

function ensureSkill(cwd: string, skill: string): string {
  const file = join(cwd, '.claude', 'skills', 'live-review', 'SKILL.md');
  if (existsSync(file) && readFileSync(file, 'utf8') === skill) {
    return '.claude/skills/live-review/SKILL.md is up to date';
  }
  const existed = existsSync(file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, skill);
  return `${existed ? 'Updated' : 'Wrote'} .claude/skills/live-review/SKILL.md (Claude Code skill)`;
}

/** The AGENTS.md text with the live-review block put in, or replaced when it is there already. */
export function withSnippet(current: string, snippet: string): string {
  const block = `${SNIPPET_START}\n${snippet.trim()}\n${SNIPPET_END}`;
  const start = current.indexOf(SNIPPET_START);
  const end = current.indexOf(SNIPPET_END);
  if (start !== -1 && end > start) {
    return `${current.slice(0, start)}${block}${current.slice(end + SNIPPET_END.length)}`;
  }
  if (current.trim() === '') return `${block}\n`;
  const separator = current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n';
  return `${current}${separator}${block}\n`;
}

function ensureAgents(cwd: string, snippet: string): string {
  const file = join(cwd, 'AGENTS.md');
  const existed = existsSync(file);
  const current = existed ? readFileSync(file, 'utf8') : '';
  const next = withSnippet(current, snippet);
  if (next === current) return 'AGENTS.md already has the live-review instructions';
  writeFileSync(file, next);
  if (!existed) return 'Created AGENTS.md with the live-review instructions';
  return current.includes(SNIPPET_START)
    ? 'Updated the live-review instructions in AGENTS.md'
    : 'Added the live-review instructions to AGENTS.md';
}

/** Runs every step and returns one line per step saying what it did. */
export function runInit(cwd: string, sources: InitSources): string[] {
  return [ensureIgnored(cwd), ensureSkill(cwd, sources.skill), ensureAgents(cwd, sources.snippet)];
}
