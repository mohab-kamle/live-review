// Tells the person running live-review when a newer version is on npm. npm never tells anyone
// that a package they installed has an update, so the tool says it, once a day at most. It never
// runs in CI, never delays the session, sends nothing but the request for the latest version, and
// LIVE_REVIEW_NO_UPDATE_CHECK=1 turns it off.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const OPT_OUT_VARIABLE = 'LIVE_REVIEW_NO_UPDATE_CHECK';
const LATEST_URL = 'https://registry.npmjs.org/live-review/latest';
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 2000;

/** The parts of a version that decide which is newer: major, minor, patch. */
function parts(version: string): [number, number, number] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** True when `latest` is a plain release newer than `current`. Pre-releases never count. */
export function isNewer(latest: string, current: string): boolean {
  const next = parts(latest);
  const now = parts(current);
  if (!next || !now) return false;
  for (let index = 0; index < 3; index += 1) {
    const difference = (next[index] ?? 0) - (now[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/** False in CI and when the person turned the check off. */
export function shouldCheck(env: Record<string, string | undefined>): boolean {
  if (env[OPT_OUT_VARIABLE] && env[OPT_OUT_VARIABLE] !== '0') return false;
  return !env.CI;
}

/** The line to print, or nothing when the running version is the latest. */
export function updateLine(latest: string, current: string): string | undefined {
  if (!isNewer(latest, current)) return undefined;
  return `live-review ${latest} is out (you have ${current}): npm i -D live-review@latest   (${OPT_OUT_VARIABLE}=1 hides this)`;
}

export interface UpdateCheckDeps {
  current: string;
  env: Record<string, string | undefined>;
  log(line: string): void;
  now?: () => number;
  fetchLatest?: () => Promise<string | undefined>;
  stampFile?: string;
}

async function fetchLatestFromNpm(): Promise<string | undefined> {
  const response = await fetch(LATEST_URL, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) return undefined;
  const body: unknown = await response.json();
  if (typeof body !== 'object' || body === null || !('version' in body)) return undefined;
  return typeof body.version === 'string' ? body.version : undefined;
}

function lastCheckedAt(file: string): number {
  try {
    const stamp: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof stamp === 'object' && stamp !== null && 'checkedAt' in stamp) {
      return typeof stamp.checkedAt === 'number' ? stamp.checkedAt : Number.NEGATIVE_INFINITY;
    }
  } catch {
    // No stamp yet, or an unreadable one: check now.
  }
  return Number.NEGATIVE_INFINITY;
}

function stamp(file: string, checkedAt: number): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ checkedAt })}\n`);
  } catch {
    // A read-only home only means checking again next time.
  }
}

/** Checks npm at most once a day and logs one line when there is a newer version. Never throws. */
export async function announceUpdate(deps: UpdateCheckDeps): Promise<void> {
  if (!shouldCheck(deps.env)) return;
  const now = (deps.now ?? Date.now)();
  const file = deps.stampFile ?? join(homedir(), '.live-review', 'update-check.json');
  if (now - lastCheckedAt(file) < ONE_DAY_MS) return;
  stamp(file, now);
  try {
    const latest = await (deps.fetchLatest ?? fetchLatestFromNpm)();
    const line = latest ? updateLine(latest, deps.current) : undefined;
    if (line) deps.log(line);
  } catch {
    // Offline or the registry is slow: say nothing.
  }
}
