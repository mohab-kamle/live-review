// One live review: the proxy in front of the dev server, the room on its review socket, the
// comment file watched for the agent's changes, and (unless asked not to) a public tunnel.
import { randomBytes } from 'node:crypto';
import { type StatWatcher, unwatchFile, watchFile } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { COMMENTS_FILE, HOST_PARAM, type ServerMessage } from '../shared/protocol.ts';
import { localAddresses } from './addresses.ts';
import { createReviewServer, parseRouteSpec, type Route } from './proxy.ts';
import { Room } from './room.ts';
import { readStore, writeStore } from './store.ts';
import { reachableHost, type Target } from './target.ts';
import { downloadCloudflared, findCloudflared, startTunnel, type Tunnel } from './tunnel.ts';

export interface SessionOptions {
  /** The dev server. Left out when --run starts it, and set afterwards with setTarget. */
  target?: Target;
  overlayScript: string | Buffer;
  /** `/path=http://host:port` specs for extra local backends. */
  proxies?: readonly string[];
  /** The port to listen on; 0 picks a free one. */
  port?: number;
  tunnel?: boolean;
  /** One public address per name; one unnamed address when there are none. */
  names?: readonly string[];
  /** Opens one tunnel to the proxy's port. A stand-in for tests. */
  openTunnel?: (port: number, log: (line: string) => void) => Promise<Tunnel>;
  /** The address to listen on. Default 127.0.0.1 with a tunnel, 0.0.0.0 without. */
  bindHost?: string;
  maxReviewers?: number;
  /** The directory whose .live-review/comments.json holds the comments. */
  cwd?: string;
  /** A fixed host token, for tests. A random one is made otherwise. */
  hostToken?: string;
  log?: (line: string) => void;
}

export interface Session {
  port: number;
  hostToken: string;
  commentsFile: string;
  /** The address reviewers open (the tunnel's, or this machine's when there is no tunnel). */
  publicUrl: string;
  hostLink: string;
  reviewerLink: string;
  localHostLink: string;
  lanLinks: string[];
  /** Every address of this session by name; the one unnamed address is under ''. */
  addresses: Record<string, string>;
  /** Points the proxy at the dev server, once it is known. */
  setTarget(target: Target): void;
  close(): Promise<void>;
}

const HEARTBEAT_MS = 25_000;
const MAX_MESSAGE_BYTES = 16 * 1024;
const FILE_POLL_MS = 250;

async function resolveRoutes(specs: readonly string[]): Promise<Route[]> {
  const routes: Route[] = [];
  for (const spec of specs) {
    const { prefix, url } = parseRouteSpec(spec);
    const connectHost = (await reachableHost(url)) ?? url.hostname.replace(/^\[|\]$/g, '');
    routes.push({ prefix, target: { url, connectHost } });
  }
  return routes;
}

function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .flatMap((address) =>
      address && address.family === 'IPv4' && !address.internal ? [address.address] : [],
    );
}

function listen(server: ReturnType<typeof createReviewServer>, port: number, host: string) {
  return new Promise<number>((done, fail) => {
    const onError = (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' && port !== 0) {
        server.listen(0, host);
        return;
      }
      fail(error);
    };
    server.on('error', onError);
    server.once('listening', () => {
      server.off('error', onError);
      done((server.address() as AddressInfo).port);
    });
    server.listen(port, host);
  });
}

function openRoom(options: SessionOptions, hostToken: string, commentsFile: string) {
  const log = options.log ?? (() => {});
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  const broadcast = (message: ServerMessage) => {
    const data = JSON.stringify(message);
    for (const client of sockets.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(data);
    }
  };
  const room = new Room({
    hostToken,
    maxReviewers: options.maxReviewers,
    file: {
      read: () => readStore(commentsFile),
      write: (store) => writeStore(commentsFile, store),
    },
    broadcast,
  });
  const guarded = (what: string, action: () => void) => {
    try {
      action();
    } catch (error) {
      log(`[live-review] ${what} failed: ${error instanceof Error ? error.message : error}`);
    }
  };

  const alive = new WeakSet<WebSocket>();
  sockets.on('connection', (socket) => {
    alive.add(socket);
    room.join(socket, {
      send: (message) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
      },
    });
    socket.on('pong', () => alive.add(socket));
    socket.on('message', (data) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(data));
      } catch {
        return;
      }
      guarded('a message', () => room.receive(socket, parsed));
    });
    socket.on('close', () => guarded('leaving', () => room.leave(socket)));
    socket.on('error', () => socket.terminate());
  });

  // Phones that sleep drop off without a close; a missed ping clears their seat.
  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!alive.has(socket)) {
        socket.terminate();
        continue;
      }
      alive.delete(socket);
      socket.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const onFileChange = () => guarded('reloading comments', () => room.reloadComments());
  const watcher: StatWatcher = watchFile(commentsFile, { interval: FILE_POLL_MS }, onFileChange);
  watcher.unref?.();

  const close = () => {
    clearInterval(heartbeat);
    unwatchFile(commentsFile, onFileChange);
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
  };
  return { sockets, close };
}

async function openTunnel(port: number, log: (line: string) => void): Promise<Tunnel> {
  const binary = findCloudflared() ?? (await downloadCloudflared(log));
  log('Opening a Cloudflare quick tunnel…');
  return startTunnel(binary, port);
}

export async function startSession(options: SessionOptions): Promise<Session> {
  const log = options.log ?? (() => {});
  const hostToken = options.hostToken ?? randomBytes(18).toString('base64url');
  const commentsFile = resolve(options.cwd ?? process.cwd(), COMMENTS_FILE);
  readStore(commentsFile); // A broken file stops the start here, with its own message.
  const routes = await resolveRoutes(options.proxies ?? []);
  const room = openRoom(options, hostToken, commentsFile);
  const names = [...(options.names ?? [])];
  let target = options.target;
  // Filled in once the tunnels are open; the proxy holds this same object and reads it per page.
  const addresses: Record<string, string> = {};
  // Only a session with names tells the page its addresses; one unnamed address injects as before.
  const tagged = names.length > 0 ? addresses : {};
  const server = createReviewServer({
    target: () => target,
    routes,
    addresses: tagged,
    overlayScript: options.overlayScript,
    onReviewUpgrade: (request, socket, head) =>
      room.sockets.handleUpgrade(request, socket, head, (ws) =>
        room.sockets.emit('connection', ws, request),
      ),
    onError: (message) => log(`[live-review] ${message}`),
  });
  const useTunnel = options.tunnel ?? true;
  // Without a tunnel the point is other devices on the network, so listen on every interface.
  const bindHost = options.bindHost ?? (useTunnel ? '127.0.0.1' : '0.0.0.0');
  const port = await listen(server, options.port ?? 0, bindHost);

  const tunnels: Tunnel[] = [];
  const close = async () => {
    for (const tunnel of tunnels) tunnel.stop();
    room.close();
    server.closeAllConnections?.();
    await new Promise<void>((done) => server.close(() => done()));
  };

  try {
    if (useTunnel) {
      const open = options.openTunnel ?? openTunnel;
      // One tunnel per address, all in front of the same proxy port, opened together.
      const wanted = names.length > 0 ? names.length : 1;
      tunnels.push(...(await Promise.all(Array.from({ length: wanted }, () => open(port, log)))));
    }
  } catch (error) {
    await close();
    throw error;
  }

  const everywhere = bindHost === '0.0.0.0' || bindHost === '::';
  const localHost = everywhere ? '127.0.0.1' : bindHost.includes(':') ? `[${bindHost}]` : bindHost;
  const local = `http://${localHost}:${port}`;
  const lanLinks =
    useTunnel || !everywhere ? [] : lanAddresses().map((ip) => `http://${ip}:${port}/`);
  const publicUrl = tunnels[0]?.url ?? lanLinks[0]?.replace(/\/$/, '') ?? local;
  if (names.length === 0) {
    addresses[''] = publicUrl;
  } else if (useTunnel) {
    names.forEach((name, index) => {
      addresses[name] = tunnels[index]?.url ?? local;
    });
  } else {
    Object.assign(addresses, localAddresses(names, port));
  }
  const withToken = (origin: string) => `${origin}/?${HOST_PARAM}=${hostToken}`;
  return {
    port,
    hostToken,
    commentsFile,
    publicUrl,
    hostLink: withToken(publicUrl),
    reviewerLink: `${publicUrl}/`,
    localHostLink: withToken(local),
    lanLinks,
    addresses,
    setTarget: (next: Target) => {
      target = next;
    },
    close,
  };
}
