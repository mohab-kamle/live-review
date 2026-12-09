// `live-review init`: sets a project up for the AI agents it uses, without asking anything.
// It is safe to run again: each step leaves a file alone when it already says the right thing.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SNIPPET_START = '<!-- live-review:start -->';
export const SNIPPET_END = '<!-- live-review:end -->';
const IGNORE_LINE = '.live-review/';

/** The last line `init` prints, once every step is done. */
export const INIT_DONE = 'Done. Start a session with: npx live-review';

/** The portable skill: the Agent Skills folder that Gemini CLI and other tools read. */
export const PORTABLE_SKILL = '.agents/skills/live-review/SKILL.md';
/** Where Claude Code reads a project skill. */
export const CLAUDE_SKILL = '.claude/skills/live-review/SKILL.md';
/** Cursor's project rule. */
export const CURSOR_RULE = '.cursor/rules/live-review.mdc';
/** GitHub Copilot's repository-wide instructions. */
export const COPILOT_FILE = '.github/copilot-instructions.md';

export interface InitSources {
  /** The one skill document, copied wherever an agent reads skills. */
  skill: string;
  /** The instructions block, put into AGENTS.md and the other instruction files. */
  snippet: string;
}

export interface AgentAdapter {
  /** The name `--agent` takes. */
  id: string;
  /** How the agent is named in the output. */
  label: string;
  /** Paths whose presence in a project shows the agent is used there. */
  markers: readonly string[];
  /** Writes the agent's own file, and says what it did. Empty when a shared file covers it. */
  install(cwd: string, sources: InitSources): string[];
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

/** Writes a whole file, and leaves it alone when it already says exactly this. */
function ensureFile(cwd: string, relative: string, content: string, label: string): string {
  const file = join(cwd, relative);
  const existed = existsSync(file);
  if (existed && readFileSync(file, 'utf8') === content) return `${relative} is up to date`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return `${existed ? 'Updated' : 'Wrote'} ${relative} (${label})`;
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

/** Puts the block into a file that may hold instructions of its own, and keeps the rest as it is. */
function ensureBlock(cwd: string, relative: string, snippet: string): string {
  const file = join(cwd, relative);
  const existed = existsSync(file);
  const current = existed ? readFileSync(file, 'utf8') : '';
  const next = withSnippet(current, snippet);
  if (next === current) return `${relative} already has the live-review instructions`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, next);
  if (!existed) return `Created ${relative} with the live-review instructions`;
  return current.includes(SNIPPET_START)
    ? `Updated the live-review instructions in ${relative}`
    : `Added the live-review instructions to ${relative}`;
}

/** Cursor reads a project rule from front matter: no `alwaysApply`, so it loads when relevant. */
export function cursorRule(snippet: string): string {
  const description = 'Work the comments reviewers pin during a live-review session';
  return `---\ndescription: ${description}\nalwaysApply: false\n---\n\n${snippet.trim()}\n`;
}

/**
 * The agents `init` knows about, with the files whose presence in a project shows it is used there.
 * Claude Code and Cursor each get a file of their own; the rest read the portable skill or
 * AGENTS.md, which are written in every project.
 */
export const ADAPTERS: readonly AgentAdapter[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    markers: ['.claude', 'CLAUDE.md'],
    install: (cwd, sources) => [ensureFile(cwd, CLAUDE_SKILL, sources.skill, 'Claude Code skill')],
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    markers: ['.gemini', 'GEMINI.md'],
    install: () => [`Gemini CLI: reads ${PORTABLE_SKILL}`],
  },
  {
    id: 'cursor',
    label: 'Cursor',
    markers: ['.cursor', '.cursorrules'],
    install: (cwd, sources) => [
      ensureFile(cwd, CURSOR_RULE, cursorRule(sources.snippet), 'Cursor rule'),
    ],
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot',
    markers: [COPILOT_FILE, '.github/instructions', '.github'],
    install: (cwd, sources) => [ensureBlock(cwd, COPILOT_FILE, sources.snippet)],
  },
  {
    id: 'codex',
    label: 'Codex',
    markers: ['.codex'],
    install: () => ['Codex: reads AGENTS.md'],
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    markers: ['.windsurf', '.windsurfrules'],
    install: () => ['Windsurf: reads AGENTS.md'],
  },
];

/** The agents whose files this project already has. */
export function detectAgents(cwd: string): AgentAdapter[] {
  return ADAPTERS.filter((adapter) =>
    adapter.markers.some((marker) => existsSync(join(cwd, marker))),
  );
}

/** The adapters `--agent` names, or every one for `all`. */
function selectAgents(names: readonly string[]): AgentAdapter[] {
  const wanted = names.map((name) => name.trim()).filter(Boolean);
  if (wanted.length === 1 && wanted[0] === 'all') return [...ADAPTERS];
  return wanted.map((name) => {
    const adapter = ADAPTERS.find((candidate) => candidate.id === name);
    if (!adapter) {
      const known = ADAPTERS.map((candidate) => candidate.id).join(', ');
      throw new Error(`Unknown agent "${name}". Use one of: ${known}, or all.`);
    }
    return adapter;
  });
}

export interface InitOptions {
  /** Agents to set up even when the project has no sign of them. `all` does every one. */
  agents?: readonly string[];
}

/** Runs every step and returns one line per step saying what it did. */
export function runInit(cwd: string, sources: InitSources, options: InitOptions = {}): string[] {
  const named = options.agents ?? [];
  const chosen = named.length > 0 ? selectAgents(named) : detectAgents(cwd);
  const lines = [
    ensureIgnored(cwd),
    ensureFile(cwd, PORTABLE_SKILL, sources.skill, 'skill for any agent that reads Agent Skills'),
    ensureBlock(cwd, 'AGENTS.md', sources.snippet),
  ];
  for (const adapter of chosen) lines.push(...adapter.install(cwd, sources));
  lines.push(
    chosen.length === 0
      ? 'No agent files found here: AGENTS.md and the portable skill cover every agent.'
      : `Set up for: ${chosen.map((adapter) => adapter.label).join(', ')}`,
  );
  return lines;
}
