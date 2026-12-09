// Keeps the adapter copies in step with the one skill document and the package version: the plugin
// skill and manifests, the plugin's own npx pins, the Gemini manifest, the lockfile version and the
// `init` example in the README.
// `npm run sync:adapters` writes them; `npm test` runs it with --check and fails when they drift.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INIT_EXAMPLE } from './init-example.mjs';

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

/** A markdown file whose `npx live-review@x.y.z` pins and "pinned to" note follow the version. */
export function withPins(relative) {
  const current = read(relative);
  const wanted = current
    .replaceAll(/npx live-review@\d+\.\d+\.\d+/g, `npx live-review@${version}`)
    .replaceAll(/(pinned to `)\d+\.\d+\.\d+(`)/g, `$1${version}$2`);
  if (wanted === current && !current.includes(`live-review@${version}`)) {
    throw new Error(`${relative} has no version pin to set.`);
  }
  return wanted;
}

/** The lockfile with its root and workspace entry versions kept equal to the package's. */
export function withLockVersion(relative) {
  const lock = JSON.parse(read(relative));
  lock.version = version;
  if (lock.packages?.['']) lock.packages[''].version = version;
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/** The README's copy of what `init` prints, kept equal to INIT_EXAMPLE line for line. */
export function withInitExample(relative) {
  const current = read(relative);
  const wanted = current.replace(
    /(It reads the project, writes the instructions each agent reads, and says what it did:\n\n```\n)[\s\S]*?(\n```)/,
    (_, head, tail) => `${head}${INIT_EXAMPLE.join('\n')}${tail}`,
  );
  if (wanted === current && !current.includes(INIT_EXAMPLE.join('\n'))) {
    throw new Error(`${relative} has no init example block to set.`);
  }
  return wanted;
}

const targets = [
  ['plugins/claude-code/skills/live-review/SKILL.md', pluginSkill],
  [
    'plugins/claude-code/.claude-plugin/plugin.json',
    () => withVersion('plugins/claude-code/.claude-plugin/plugin.json'),
  ],
  ['plugins/claude-code/README.md', () => withPins('plugins/claude-code/README.md')],
  [
    'plugins/claude-code/commands/review.md',
    () => withPins('plugins/claude-code/commands/review.md'),
  ],
  ['gemini-extension.json', () => withVersion('gemini-extension.json')],
  ['package-lock.json', () => withLockVersion('package-lock.json')],
  ['README.md', () => withInitExample('README.md')],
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
