// Starting the dev server itself (--run), once the public addresses are known. The command runs
// through the shell with the addresses in its environment, and the port it was given is the target
// only once something answers on it.
import { execFileSync, spawn } from 'node:child_process';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';

/** How long the dev server has to answer before the start is called off. */
export const READY_TIMEOUT_MS = 90_000;
const POLL_MS = 250;

/** A port nothing listens on, for the dev server to take. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** True when http://127.0.0.1:<port> answers with any response at all. */
export function answers(port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const request = get({ host: '127.0.0.1', port, path: '/', timeout: timeoutMs }, (response) => {
      response.resume();
      resolve(true);
    });
    request.on('timeout', () => {
      request.destroy();
      resolve(false);
    });
    request.on('error', () => resolve(false));
  });
}

/** The little of a child process this needs, so a test can stand one in. */
export interface ChildLike {
  pid?: number | undefined;
  kill(): boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface DevServerOptions {
  command: string;
  port: number;
  env: Record<string, string>;
  timeoutMs?: number;
  intervalMs?: number;
  log?: (line: string) => void;
  /** Stand-ins for the parts a test must not really do. */
  spawn?: (
    command: string,
    options: { shell: true; stdio: 'inherit'; env: NodeJS.ProcessEnv },
  ) => ChildLike;
  probe?: (port: number) => Promise<boolean>;
  killTree?: (pid: number) => void;
  platform?: NodeJS.Platform;
}

export interface DevServer {
  /** Stops the dev server, and on Windows the whole process tree it started. */
  stop(): void;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function defaultKillTree(pid: number): void {
  try {
    execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    // It may already be gone; nothing left to stop.
  }
}

/**
 * Starts the command and waits until its port answers. Throws, with the dev server stopped, when
 * the command exits first or nothing answers in time.
 */
export async function startDevServer(options: DevServerOptions): Promise<DevServer> {
  const platform = options.platform ?? process.platform;
  const killTree = options.killTree ?? defaultKillTree;
  const probe = options.probe ?? ((port: number) => answers(port));
  const start =
    options.spawn ??
    ((command: string, spawnOptions: { shell: true; stdio: 'inherit'; env: NodeJS.ProcessEnv }) =>
      spawn(command, spawnOptions) as unknown as ChildLike);
  const timeoutMs = options.timeoutMs ?? READY_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? POLL_MS;
  const origin = `http://127.0.0.1:${options.port}`;

  const child = start(options.command, {
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, ...options.env },
  });

  let gone: string | undefined;
  child.on('exit', (code) => {
    gone = `exited (code ${String(code)})`;
  });
  child.on('error', (error: unknown) => {
    gone = `could not start (${error instanceof Error ? error.message : String(error)})`;
  });

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    process.off('exit', stop);
    const pid = child.pid;
    if (pid === undefined) return;
    if (platform === 'win32') killTree(pid);
    else child.kill();
  };
  process.once('exit', stop);

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (gone) {
      stop();
      throw new Error(`The dev server command ${gone} before ${origin} answered.`);
    }
    if (await probe(options.port)) return { stop };
    if (Date.now() >= deadline) {
      stop();
      throw new Error(
        `Nothing answered at ${origin} within ${Math.round(timeoutMs / 1000)} seconds. The dev server did not start on the port live-review gave it.`,
      );
    }
    await sleep(intervalMs);
  }
}
