// A Cloudflare quick tunnel to a local port: a random https://*.trycloudflare.com address that
// lives as long as the cloudflared process. No account and no settings are needed. cloudflared is
// taken from CLOUDFLARED, then the PATH, then this tool's cache, and downloaded from Cloudflare's
// official GitHub releases into that cache when it is nowhere.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const TUNNEL_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/g;
/** cloudflared may name the service it asks for a tunnel; that address is not the tunnel. */
const SERVICE_URL = 'https://api.trycloudflare.com';
const START_TIMEOUT_MS = 60_000;
const RELEASES = 'https://github.com/cloudflare/cloudflared/releases/latest/download';

type Env = Record<string, string | undefined>;

/** The tunnel's address in a piece of cloudflared's output, or undefined. */
export function tunnelUrlIn(text: string): string | undefined {
  return text.match(TUNNEL_URL)?.find((url) => url !== SERVICE_URL);
}

const executableName = (platform: NodeJS.Platform) =>
  platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';

/** Where this tool keeps the cloudflared it downloaded. */
export function cacheDir(env: Env = process.env, platform = process.platform): string {
  if (platform === 'win32') {
    return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'live-review');
  }
  if (platform === 'darwin') return join(homedir(), 'Library', 'Caches', 'live-review');
  return join(env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'live-review');
}

/** The release asset for this machine, or undefined when Cloudflare publishes none. */
export function releaseAsset(platform: NodeJS.Platform, arch: string): string | undefined {
  if (platform === 'win32')
    return arch === 'ia32' ? 'cloudflared-windows-386.exe' : 'cloudflared-windows-amd64.exe';
  if (platform === 'darwin')
    return arch === 'arm64' ? 'cloudflared-darwin-arm64.tgz' : 'cloudflared-darwin-amd64.tgz';
  if (platform === 'linux') {
    const names: Record<string, string> = {
      x64: 'cloudflared-linux-amd64',
      arm64: 'cloudflared-linux-arm64',
      arm: 'cloudflared-linux-arm',
      ia32: 'cloudflared-linux-386',
    };
    return names[arch];
  }
  return undefined;
}

/** CLOUDFLARED when set, then cloudflared on the PATH, then the cached copy; else undefined. */
export function findCloudflared(
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  if (env.CLOUDFLARED) return env.CLOUDFLARED;
  const name = executableName(platform);
  const path = env.PATH ?? env.Path ?? '';
  const separator = platform === 'win32' ? ';' : delimiter;
  for (const directory of path.split(separator).filter(Boolean)) {
    const candidate = join(directory, name);
    if (exists(candidate)) return candidate;
  }
  const cached = join(cacheDir(env, platform), name);
  return exists(cached) ? cached : undefined;
}

/** Downloads cloudflared for this machine into the cache and returns its path. */
export async function downloadCloudflared(log: (line: string) => void): Promise<string> {
  const asset = releaseAsset(process.platform, process.arch);
  if (!asset) {
    throw new Error(
      `No cloudflared build for ${process.platform}/${process.arch}. Install it yourself, or use --no-tunnel.`,
    );
  }
  const directory = cacheDir();
  const binary = join(directory, executableName(process.platform));
  mkdirSync(directory, { recursive: true });
  const url = `${RELEASES}/${asset}`;
  log(
    `cloudflared was not found. Downloading Cloudflare's official build once:\n  ${url}\n  -> ${binary}`,
  );
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Downloading cloudflared failed: HTTP ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const partial = join(directory, `${asset}.partial`);
  writeFileSync(partial, bytes);
  if (asset.endsWith('.tgz')) {
    execFileSync('tar', ['-xzf', partial, '-C', directory]);
    rmSync(partial, { force: true });
  } else {
    renameSync(partial, binary);
  }
  if (process.platform !== 'win32') chmodSync(binary, 0o755);
  return binary;
}

export interface Tunnel {
  url: string;
  stop(): void;
}

/** Starts a quick tunnel to the local port and resolves once cloudflared prints its address. */
export function startTunnel(binary: string, port: number): Promise<Tunnel> {
  const child: ChildProcess = spawn(
    binary,
    ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  const stop = () => {
    if (child.exitCode === null && !child.killed) child.kill();
  };
  process.once('exit', stop);
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      stop();
      reject(new Error('cloudflared printed no tunnel address within a minute.'));
    }, START_TIMEOUT_MS);
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const url = tunnelUrlIn(output);
      if (!url) return;
      clearTimeout(timer);
      child.stdout?.off('data', read);
      child.stderr?.off('data', read);
      // Keep draining the pipes, or cloudflared blocks once they fill.
      child.stdout?.resume();
      child.stderr?.resume();
      resolve({ url, stop });
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(
        new Error(`cloudflared did not start (${error.message}). Set CLOUDFLARED to its path.`),
      );
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      const tail = output.trim().split('\n').slice(-5).join('\n');
      reject(new Error(`cloudflared exited (${code}) before printing a tunnel address.\n${tail}`));
    });
  });
}
