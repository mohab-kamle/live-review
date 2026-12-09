// What `live-review init` prints in a project that has a .claude and a .gemini folder, line for
// line. The README shows it, `sync:adapters` writes it there, and the tests hold it against the
// real output, so the docs cannot drift from the program.
export const INIT_EXAMPLE = [
  '- Created .gitignore with .live-review/ to .gitignore',
  '- Wrote .agents/skills/live-review/SKILL.md (skill for any agent that reads Agent Skills)',
  '- Created AGENTS.md with the live-review instructions',
  '- Wrote .claude/skills/live-review/SKILL.md (Claude Code skill)',
  '- Gemini CLI: reads .agents/skills/live-review/SKILL.md',
  '- Set up for: Claude Code, Gemini CLI',
  'Done. Start a session with: npx live-review',
];
