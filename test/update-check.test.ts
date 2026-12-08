import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { announceUpdate, isNewer, shouldCheck, updateLine } from '../src/cli/update-check.ts';

const stampIn = () => join(mkdtempSync(join(tmpdir(), 'lr-update-')), 'stamp.json');

describe('isNewer', () => {
  it('sees a higher patch, minor or major', () => {
    expect(isNewer('0.2.1', '0.2.0')).toBe(true);
    expect(isNewer('0.3.0', '0.2.9')).toBe(true);
    expect(isNewer('1.0.0', '0.9.9')).toBe(true);
  });
  it('ignores the same, older and pre-release versions', () => {
    expect(isNewer('0.2.0', '0.2.0')).toBe(false);
    expect(isNewer('0.1.9', '0.2.0')).toBe(false);
    expect(isNewer('0.3.0-beta.1', '0.2.0')).toBe(false);
    expect(isNewer('garbage', '0.2.0')).toBe(false);
  });
});

describe('shouldCheck', () => {
  it('checks by default', () => expect(shouldCheck({})).toBe(true));
  it('never checks in CI', () => expect(shouldCheck({ CI: 'true' })).toBe(false));
  it('respects the opt-out', () => {
    expect(shouldCheck({ LIVE_REVIEW_NO_UPDATE_CHECK: '1' })).toBe(false);
    expect(shouldCheck({ LIVE_REVIEW_NO_UPDATE_CHECK: '0' })).toBe(true);
  });
});

describe('updateLine', () => {
  it('names both versions and the command', () => {
    expect(updateLine('0.3.0', '0.2.0')).toContain('live-review 0.3.0 is out (you have 0.2.0)');
  });
  it('says nothing when up to date', () => expect(updateLine('0.2.0', '0.2.0')).toBeUndefined());
});

describe('announceUpdate', () => {
  it('logs once when a newer version exists, then waits a day', async () => {
    const lines: string[] = [];
    const stampFile = stampIn();
    const deps = {
      current: '0.2.0',
      env: {},
      log: (line: string) => lines.push(line),
      now: () => 1_000_000,
      fetchLatest: async () => '0.2.1',
      stampFile,
    };
    await announceUpdate(deps);
    await announceUpdate({ ...deps, now: () => 1_000_000 + 60_000 });
    expect(lines).toHaveLength(1);
  });
  it('checks again after a day', async () => {
    const lines: string[] = [];
    const stampFile = stampIn();
    writeFileSync(stampFile, JSON.stringify({ checkedAt: 0 }));
    await announceUpdate({
      current: '0.2.0',
      env: {},
      log: (line) => lines.push(line),
      now: () => 24 * 60 * 60 * 1000 + 1,
      fetchLatest: async () => '0.2.1',
      stampFile,
    });
    expect(lines).toHaveLength(1);
  });
  it('stays quiet when offline', async () => {
    const lines: string[] = [];
    await announceUpdate({
      current: '0.2.0',
      env: {},
      log: (line) => lines.push(line),
      fetchLatest: async () => {
        throw new Error('offline');
      },
      stampFile: stampIn(),
    });
    expect(lines).toEqual([]);
  });
  it('does not ask npm in CI', async () => {
    let asked = false;
    await announceUpdate({
      current: '0.2.0',
      env: { CI: '1' },
      log: () => {},
      fetchLatest: async () => {
        asked = true;
        return '9.9.9';
      },
      stampFile: stampIn(),
    });
    expect(asked).toBe(false);
  });
});
