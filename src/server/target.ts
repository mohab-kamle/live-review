// Which dev server to review: the one named with --target, or the first common dev port that
// answers. "localhost" may mean 127.0.0.1 or ::1 depending on how the dev server bound, so the
// address that actually answers is kept for connecting, while the Host header keeps the name.
import { connect } from 'node:net';

export const COMMON_PORTS = [5173, 3000, 8080, 4321, 4200] as const;

export interface Target {
  /** The dev server's address as the user named it; its host goes in the Host header. */
  url: URL;
  /** The address to open connections to. */
  connectHost: string;
}

const PROBE_TIMEOUT_MS = 600;

/** True when something accepts a TCP connection at host:port. */
export function canConnect(host: string, port: number, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host, port });
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

export function portOf(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === 'https:' ? 443 : 80;
}

/** The address that answers for the URL's host, trying both loopbacks for "localhost". */
export async function reachableHost(url: URL): Promise<string | undefined> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const candidates = host === 'localhost' ? ['127.0.0.1', '::1'] : [host];
  for (const candidate of candidates) {
    if (await canConnect(candidate, portOf(url))) return candidate;
  }
  return undefined;
}

/** The target from --target, checked to answer. Throws with a hint when it does not. */
export async function resolveTarget(raw: string): Promise<Target> {
  const url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`--target must be an http or https address, not ${url.protocol}`);
  }
  const connectHost = await reachableHost(url);
  if (!connectHost) {
    throw new Error(`Nothing answers at ${url.origin}. Start your dev server first.`);
  }
  return { url: new URL(url.origin), connectHost };
}

/** The first common dev port that answers on this machine, or undefined. */
export async function detectTarget(ports: readonly number[] = COMMON_PORTS) {
  for (const port of ports) {
    const url = new URL(`http://localhost:${port}`);
    const connectHost = await reachableHost(url);
    if (connectHost) return { url, connectHost } satisfies Target;
  }
  return undefined;
}
