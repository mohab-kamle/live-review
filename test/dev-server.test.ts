import { describe, expect, it, vi } from 'vitest';
import { type ChildLike, startDevServer } from '../src/server/dev-server.ts';

/** A child process that never really runs: the test tells it when it exits. */
function fakeChild() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const killed: string[] = [];
  const child: ChildLike & { exit(code: number | null): void; killed: string[] } = {
    pid: 4242,
    killed,
    kill() {
      killed.push('kill');
      return true;
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return child;
    },
    exit(code: number | null) {
      for (const listener of listeners.get('exit') ?? []) listener(code);
    },
  };
  return child;
}

describe('startDevServer', () => {
  it('resolves once the port answers, and passes the environment through', async () => {
    const child = fakeChild();
    const calls: Array<[string, { shell: true; stdio: 'inherit'; env: NodeJS.ProcessEnv }]> = [];
    const server = await startDevServer({
      command: 'vite --port 5199',
      port: 5199,
      env: { LIVE_REVIEW_PORT: '5199' },
      spawn: (command, options) => {
        calls.push([command, options]);
        return child;
      },
      probe: async () => true,
    });
    expect(calls).toHaveLength(1);
    const [command, options] = calls[0] ?? ['', { shell: true, stdio: 'inherit', env: {} }];
    expect(command).toBe('vite --port 5199');
    expect(options).toMatchObject({ shell: true, stdio: 'inherit' });
    expect(options.env.LIVE_REVIEW_PORT).toBe('5199');
    server.stop();
  });

  it('gives up with a clear error when nothing answers in time, and stops the child', async () => {
    const child = fakeChild();
    const killTree = vi.fn();
    await expect(
      startDevServer({
        command: 'vite',
        port: 5199,
        env: {},
        spawn: () => child,
        probe: async () => false,
        intervalMs: 5,
        timeoutMs: 40,
        platform: 'win32',
        killTree,
      }),
    ).rejects.toThrow(/Nothing answered at http:\/\/127\.0\.0\.1:5199/);
    expect(killTree).toHaveBeenCalledWith(4242);
  });

  it('stops the whole process tree on Windows', async () => {
    const child = fakeChild();
    const killTree = vi.fn();
    const server = await startDevServer({
      command: 'vite',
      port: 5199,
      env: {},
      spawn: () => child,
      probe: async () => true,
      platform: 'win32',
      killTree,
    });
    server.stop();
    expect(killTree).toHaveBeenCalledWith(4242);
    expect(child.killed).toEqual([]);
  });

  it('stops the child itself everywhere else', async () => {
    const child = fakeChild();
    const server = await startDevServer({
      command: 'vite',
      port: 5199,
      env: {},
      spawn: () => child,
      probe: async () => true,
      platform: 'linux',
    });
    server.stop();
    expect(child.killed).toEqual(['kill']);
  });

  it('fails at once when the command exits before the port answers', async () => {
    const child = fakeChild();
    const started = startDevServer({
      command: 'vite',
      port: 5199,
      env: {},
      spawn: () => child,
      probe: async () => false,
      intervalMs: 5,
      timeoutMs: 5000,
      platform: 'linux',
    });
    child.exit(1);
    await expect(started).rejects.toThrow(/exited \(code 1\) before http:\/\/127\.0\.0\.1:5199/);
    expect(child.killed).toEqual(['kill']);
  });
});
