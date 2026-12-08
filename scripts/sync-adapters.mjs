// Keeps the adapter copies in step with the one skill document and the package version.
// `npm run sync:adapters` writes them; `npm test` runs it with --check and fails when they drift.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(join(root, relative), 'utf8');
const write = (relative, text) => writeFileSync(join(root, relative), text);

const version = JSON.parse(read('package.json')).version;

/** The skill as a plugin ships it: the package pinned, because a plugin may not launch a moving target. */
export function pluginSkill() {
  return read('skills/live-review/SKILL.md').replaceAll(
    'npx live-review',
    `npx live-review@${version}`,
  );
}

/** A manifest with its version kept equal to the package's, and every other byte as it was. */
export function withVersion(relative) {
  const current = read(relative);
  const wanted = current.replace(/("version":\s*")[^"]*(")/, `$1${version}$2`);
  if (wanted === current && !current.includes(`"version": "${version}"`)) {
    throw new Error(`${relative} has no version to set.`);
  }
  return wanted;
}

const targets = [
  ['plugins/claude-code/skills/live-review/SKILL.md', pluginSkill],
  [
    'plugins/claude-code/.claude-plugin/plugin.json',
    () => withVersion('plugins/claude-code/.claude-plugin/plugin.json'),
  ],
  ['gemini-extension.json', () => withVersion('gemini-extension.json')],
];

const check = process.argv.includes('--check');
const stale = [];
for (const [relative, expected] of targets) {
  let current = '';
  try {
    current = read(relative);
  } catch {
    current = '';
  }
  const wanted = expected();
  if (current === wanted) continue;
  stale.push(relative);
  if (!check) write(relative, wanted);
}

if (stale.length === 0) {
  console.log('Adapters are in sync.');
  process.exit(0);
}
if (check) {
  console.error(`Out of date: ${stale.join(', ')}\nRun: npm run sync:adapters`);
  process.exit(1);
}
console.log(`Updated: ${stale.join(', ')}`);
