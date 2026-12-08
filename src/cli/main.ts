// The `live-review` command. With no subcommand it starts a review session in front of a running
// dev server; `comments`, `watch` and `init` are for the AI agent and project setup.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildEnv, parseNames, substitutePort } from '../server/addresses.ts';
import { type DevServer, freePort, startDevServer } from '../server/dev-server.ts';
import { startSession } from '../server/session.ts';
import { COMMON_PORTS, detectTarget, resolveTarget, type Target } from '../server/target.ts';
import { COMMENTS_FILE, HOST_PARAM } from '../shared/protocol.ts';
import {
  COMMENTS_USAGE,
  parseTimeout,
  printable,
  runCommentsCommand,
  waitForGo,
  watchApproved,
} from './comments.ts';
import { runInit } from './init.ts';
import { announceUpdate } from './update-check.ts';

/** The package's root: the nearest folder up from this file that holds package.json. */
function packageRoot(): string {
  let directory = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(directory, 'package.json'))) {
    const parent = dirname(directory);
    if (parent === directory) throw new Error('live-review cannot find its own package.json.');
    directory = parent;
  }
  return directory;
}

const ROOT = packageRoot();
const fromRoot = (...parts: string[]) => resolve(ROOT, ...parts);

export const HELP = `live-review: review a running dev server together, and let an AI agent work the comments.

Start a session in front of your dev server:
  live-review [--target http://localhost:5173] [options]

  --target <url>        The dev server. Default: the first of ports ${COMMON_PORTS.join(', ')} that answers.
  --run "<command>"     Start the dev server yourself, once the addresses are known. {port} in the
                        command becomes the free port it must listen on. Not with --target.
  --tunnels <names>     One public address per name (site,app): a tunnel each, 1 to 4 names.
  --port <n>            Port for the review proxy (default 4747, or any free port if taken).
  --proxy /path=<url>   Also forward /path/* to another local backend, prefix removed. Repeatable.
  --no-tunnel           No public tunnel: serve on this machine and the local network only.
  --host <address>      Address to listen on. Default 127.0.0.1, or 0.0.0.0 with --no-tunnel.
  --max-reviewers <n>   Refuse reviewers beyond n at once. The host always gets in.

For the AI agent (run in the same directory as the session):
  live-review comments list [--status approved] [--json]
  live-review comments wait-go [--timeout 30m]   Blocks until the host sends the approved comments.
  live-review comments working <id>
  live-review comments done <id> "what changed"
  live-review comments skip <id> "why not"
  live-review watch [--once]     One JSON line per comment the host approves.

Set a project up for AI agents (skill, AGENTS.md, .gitignore):
  live-review init [--agent <names>]   Writes the files for the agents this project uses.
                                       --agent claude,gemini adds ones it did not find; all does every one.

Comments are kept in ${COMMENTS_FILE} in the current directory.`;

interface Io {
  out(line: string): void;
  err(line: string): void;
  cwd: string;
}

const defaultIo: Io = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  cwd: process.cwd(),
};

function version(): string {
  const pkg = JSON.parse(readFileSync(fromRoot('package.json'), 'utf8')) as { version: string };
  return pkg.version;
}

function positiveInteger(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new Error(`${flag} must be a whole number.`);
  return number;
}

const DEFAULT_PORT = 4747;

function banner(
  session: Awaited<ReturnType<typeof startSession>>,
  tunnel: boolean,
  target: string,
  names: readonly string[],
  devPort: number | undefined,
) {
  const named = names.length > 0;
  const label = (name: string) => (name === '' ? '' : `  [${name}]`);
  const entries = Object.entries(session.addresses);
  const lines = [
    '',
    `live-review is running in front of ${target}. Ctrl+C stops it${tunnel ? ' and closes the tunnel' : ''}.`,
    '',
    '  HOST (you), keep this to yourself. It lets its holder approve comments:',
    ...entries.map(
      ([name, origin]) => `    ${origin}/?${HOST_PARAM}=${session.hostToken}${label(name)}`,
    ),
    ...(named ? [] : [`    ${session.localHostLink}  (this machine)`]),
    '',
    '  REVIEWERS, share only with them:',
    ...entries.map(([name, origin]) => `    ${origin}/${label(name)}`),
    ...(named
      ? []
      : session.lanLinks.slice(1).map((link) => `    ${link}  (other network address)`)),
    '',
    ...(devPort === undefined
      ? []
      : [`  DEV SERVER: started with --run, listening on port ${devPort}.`, '']),
    `Anyone holding a link can use your dev server${tunnel ? ' from anywhere' : ' from your network'} until you stop this.`,
    `Comments: ${session.commentsFile}`,
    'Agent: live-review watch   (or: live-review comments list --status approved)',
    '',
  ];
  return lines.join('\n');
}

async function start(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      target: { type: 'string' },
      run: { type: 'string' },
      tunnels: { type: 'string' },
      port: { type: 'string' },
      proxy: { type: 'string', multiple: true },
      'no-tunnel': { type: 'boolean' },
      host: { type: 'string' },
      'max-reviewers': { type: 'string' },
    },
  });
  const run = values.run;
  if (run !== undefined && values.target !== undefined) {
    io.err(
      '--run starts the dev server itself, so it cannot be used with --target. Use one of them.',
    );
    return 1;
  }
  const names = parseNames(values.tunnels);
  let target: Target | undefined;
  if (run === undefined) {
    target = values.target ? await resolveTarget(values.target) : await detectTarget();
    if (!target) {
      io.err(
        `No dev server answers on ports ${COMMON_PORTS.join(', ')}. Start it, or pass --target http://localhost:<port>.`,
      );
      return 1;
    }
  }
  const tunnel = !values['no-tunnel'];
  const overlayScript = readFileSync(fromRoot('dist', 'overlay.js'));
  const session = await startSession({
    ...(target && { target }),
    overlayScript,
    proxies: values.proxy ?? [],
    port: positiveInteger(values.port, '--port') ?? DEFAULT_PORT,
    tunnel,
    names,
    bindHost: values.host,
    maxReviewers: positiveInteger(values['max-reviewers'], '--max-reviewers'),
    cwd: io.cwd,
    log: io.err,
  });

  // With --run the addresses come first: the dev server only starts once it knows them.
  let devServer: DevServer | undefined;
  let devPort: number | undefined;
  if (run !== undefined) {
    try {
      devPort = await freePort();
      const env = buildEnv({ names, urls: session.addresses, port: devPort });
      devServer = await startDevServer({
        command: substitutePort(run, devPort),
        port: devPort,
        env,
        log: io.err,
      });
      session.setTarget({ url: new URL(`http://127.0.0.1:${devPort}`), connectHost: '127.0.0.1' });
    } catch (error) {
      await session.close();
      throw error;
    }
  }
  io.out(
    banner(session, tunnel, target?.url.origin ?? `http://127.0.0.1:${devPort}`, names, devPort),
  );
  void announceUpdate({ current: version(), env: process.env, log: io.err });
  for (const spec of values.proxy ?? []) {
    io.out(`Forwarding ${spec.split('=')[0]}/* -> ${spec.slice(spec.indexOf('=') + 1)}`);
  }

  await new Promise<void>((done) => {
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      io.err('Stopping live-review…');
      devServer?.stop();
      session.close().finally(done);
    };
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) {
      process.once(signal, stop);
    }
  });
  return 0;
}

async function watch(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { once: { type: 'boolean' }, interval: { type: 'string' } },
  });
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  await watchApproved({
    file: resolve(io.cwd, COMMENTS_FILE),
    once: values.once,
    intervalMs: positiveInteger(values.interval, '--interval'),
    write: io.out,
    warn: io.err,
    signal: controller.signal,
  });
  return 0;
}

/** Blocks until the host presses Go, then prints the comments it sent. Exit 2 on a timeout. */
async function waitGo(args: string[], io: Io): Promise<number> {
  const { values } = parseArgs({ args, options: { timeout: { type: 'string' } } });
  const timeoutMs = parseTimeout(values.timeout);
  if (values.timeout !== undefined && timeoutMs === undefined) {
    io.err('--timeout must look like 30m, 90s or 2h.');
    return 1;
  }
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  const result = await waitForGo({
    file: resolve(io.cwd, COMMENTS_FILE),
    ...(timeoutMs !== undefined && { timeoutMs }),
    signal: controller.signal,
  });
  if (result.output) io.out(result.output);
  if (result.error) io.err(printable(result.error));
  return result.code;
}

function init(args: string[], io: Io): number {
  const { values } = parseArgs({ args, options: { agent: { type: 'string' } } });
  const skill = readFileSync(fromRoot('skills', 'live-review', 'SKILL.md'), 'utf8');
  const snippet = readFileSync(fromRoot('agents', 'AGENTS.snippet.md'), 'utf8');
  const agents = values.agent === undefined ? [] : values.agent.split(',');
  for (const line of runInit(io.cwd, { skill, snippet }, { agents })) io.out(`- ${line}`);
  io.out('Done. Start a session with: npx live-review');
  return 0;
}

/** Runs the command line and returns the exit code. */
export async function main(argv: string[], io: Io = defaultIo): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case '-h':
      case '--help':
      case 'help':
        io.out(HELP);
        return 0;
      case '-v':
      case '--version':
        io.out(version());
        return 0;
      case 'comments': {
        if (rest.length === 0) {
          io.err(COMMENTS_USAGE);
          return 1;
        }
        if (rest[0] === 'wait-go') return await waitGo(rest.slice(1), io);
        const result = runCommentsCommand(rest, resolve(io.cwd, COMMENTS_FILE));
        if (result.output) io.out(result.output);
        if (result.error) io.err(printable(result.error));
        return result.code;
      }
      case 'watch':
        return await watch(rest, io);
      case 'init':
        return init(rest, io);
      case 'start':
        return await start(rest, io);
      default:
        if (command === undefined || command.startsWith('-')) return await start(argv, io);
        io.err(`Unknown command "${command}".\n\n${HELP}`);
        return 1;
    }
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
