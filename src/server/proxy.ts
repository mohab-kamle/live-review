// The review server: a reverse proxy in front of the dev server. It forwards every request and
// WebSocket upgrade (so the dev server's hot reload keeps working), puts the overlay's <script> into
// HTML pages, and keeps the paths under /__live-review/ for the overlay's file and its own socket.
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Duplex } from 'node:stream';
import { OVERLAY_SCRIPT_PATH, RESERVED_PREFIX, SOCKET_PATH } from '../shared/protocol.ts';
import { decodeBody, injectOverlay, isHtml, wantsDocument } from './inject.ts';
import { portOf, type Target } from './target.ts';

/** An extra local backend reached under a path prefix, such as /api -> http://127.0.0.1:54321. */
export interface Route {
  prefix: string;
  target: Target;
}

export interface ReviewServerOptions {
  /** The dev server, or a function for it when it is only known once the server has started. */
  target: Target | (() => Target | undefined);
  routes?: readonly Route[];
  /** The {name: origin} map put on the overlay's script tag, for sessions with named addresses. */
  addresses?: Record<string, string>;
  /** The overlay bundle the page loads. */
  overlayScript: string | Buffer;
  /** A WebSocket upgrade on the review socket's path. */
  onReviewUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  onError?(message: string): void;
}

/** Headers that describe one hop, never the request itself (RFC 9110 section 7.6.1). */
const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

const pathOf = (url: string) => url.split('?')[0] ?? url;

/** Parses `/path=http://host:port` into a route prefix and backend address. Throws otherwise. */
export function parseRouteSpec(spec: string): { prefix: string; url: URL } {
  const split = spec.indexOf('=');
  if (split <= 0) throw new Error(`--proxy wants /path=http://host:port, got "${spec}".`);
  const prefix = spec.slice(0, split).replace(/\/+$/, '');
  if (!prefix.startsWith('/') || prefix.length < 2) {
    throw new Error(`--proxy path must start with / and name something, got "${spec}".`);
  }
  if (`${prefix}/`.startsWith(RESERVED_PREFIX)) {
    throw new Error(`--proxy cannot use ${RESERVED_PREFIX}, which live-review keeps for itself.`);
  }
  let url: URL;
  try {
    url = new URL(spec.slice(split + 1));
  } catch {
    throw new Error(`--proxy target is not an address, got "${spec}".`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`--proxy target must be http or https, got "${spec}".`);
  }
  return { prefix, url };
}

/** The route whose prefix the URL is under, longest prefix first. */
export function matchRoute(routes: readonly Route[], url: string): Route | undefined {
  const path = pathOf(url);
  return [...routes]
    .sort((a, b) => b.prefix.length - a.prefix.length)
    .find((route) => path === route.prefix || path.startsWith(`${route.prefix}/`));
}

/** The path to ask a route's backend for: the prefix taken off, the backend's own path put on. */
export function routedPath(route: Route, url: string): string {
  const rest = url.slice(route.prefix.length);
  const base = route.target.url.pathname.replace(/\/+$/, '');
  const joined = `${base}${rest}`;
  if (joined === '' || joined.startsWith('?')) return `/${joined}`;
  return joined.startsWith('/') ? joined : `/${joined}`;
}

function forwardedHeaders(
  incoming: IncomingHttpHeaders,
  target: URL,
  socketEncrypted: boolean,
  isUpgrade: boolean,
): OutgoingHttpHeaders {
  const headers: OutgoingHttpHeaders = { ...incoming };
  if (!isUpgrade) for (const name of HOP_BY_HOP) delete headers[name];
  headers.host = target.host;
  if (typeof incoming.origin === 'string' && incoming.origin !== 'null') {
    headers.origin = target.origin;
  }
  if (typeof incoming.referer === 'string') {
    try {
      const referer = new URL(incoming.referer);
      headers.referer = `${target.origin}${referer.pathname}${referer.search}`;
    } catch {
      delete headers.referer;
    }
  }
  headers['x-forwarded-host'] = incoming['x-forwarded-host'] ?? incoming.host;
  headers['x-forwarded-proto'] =
    incoming['x-forwarded-proto'] ?? (socketEncrypted ? 'https' : 'http');
  return headers;
}

/** Response headers as the browser should see them through the proxy. */
function returnedHeaders(headers: IncomingHttpHeaders, target: URL): OutgoingHttpHeaders {
  const result: OutgoingHttpHeaders = { ...headers };
  delete result.connection;
  delete result['keep-alive'];
  const location = headers.location;
  if (typeof location === 'string' && location.startsWith(target.origin)) {
    result.location = location.slice(target.origin.length) || '/';
  }
  const cookies = headers['set-cookie'];
  if (cookies) {
    // A cookie pinned to the dev server's host name would never be sent to the public address.
    result['set-cookie'] = cookies.map((cookie) => cookie.replace(/;\s*domain=[^;]*/i, ''));
  }
  return result;
}

function openUpstream(target: Target, path: string, method: string, headers: OutgoingHttpHeaders) {
  const secure = target.url.protocol === 'https:';
  const options = {
    host: target.connectHost,
    port: portOf(target.url),
    method,
    path,
    headers,
    // Dev servers on https usually carry a self-signed certificate.
    ...(secure ? { rejectUnauthorized: false, servername: target.url.hostname } : {}),
  };
  return secure ? httpsRequest(options) : httpRequest(options);
}

function isEncrypted(request: IncomingMessage): boolean {
  return Boolean((request.socket as { encrypted?: boolean }).encrypted);
}

function badGateway(response: ServerResponse, target: Target, error: Error): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
  response.end(
    `live-review could not reach ${target.url.origin} (${error.message}). Is the dev server running?\n`,
  );
}

async function sendInjected(
  upstream: IncomingMessage,
  response: ServerResponse,
  headers: OutgoingHttpHeaders,
  addresses: Record<string, string>,
): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of upstream) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks);
  const decoded = await decodeBody(raw, upstream.headers['content-encoding']).catch(
    () => undefined,
  );
  if (!decoded) {
    response.writeHead(upstream.statusCode ?? 502, headers);
    response.end(raw);
    return;
  }
  const body = Buffer.from(injectOverlay(decoded.toString('utf8'), addresses), 'utf8');
  const result = { ...headers };
  delete result['content-encoding'];
  delete result['transfer-encoding'];
  delete result.etag;
  result['content-length'] = String(body.length);
  response.writeHead(upstream.statusCode ?? 200, result);
  response.end(body);
}

function canInject(request: IncomingMessage, upstream: IncomingMessage): boolean {
  const status = upstream.statusCode ?? 0;
  return (
    request.method !== 'HEAD' &&
    status >= 200 &&
    status !== 204 &&
    status !== 304 &&
    isHtml(upstream.headers['content-type']) &&
    wantsDocument(request.headers)
  );
}

interface Hop {
  target: Target;
  path: string;
}

function forward(
  request: IncomingMessage,
  response: ServerResponse,
  hop: Hop & {
    inject: boolean;
    onError?: (message: string) => void;
    addresses?: Record<string, string>;
  },
): void {
  const headers = forwardedHeaders(request.headers, hop.target.url, isEncrypted(request), false);
  const upstreamRequest = openUpstream(hop.target, hop.path, request.method ?? 'GET', headers);
  upstreamRequest.on('response', (upstream) => {
    const returned = returnedHeaders(upstream.headers, hop.target.url);
    if (hop.inject && canInject(request, upstream)) {
      sendInjected(upstream, response, returned, hop.addresses ?? {}).catch((error: Error) => {
        hop.onError?.(`injecting the overlay failed: ${error.message}`);
        response.destroy();
      });
      return;
    }
    response.writeHead(upstream.statusCode ?? 502, upstream.statusMessage, returned);
    upstream.pipe(response);
  });
  upstreamRequest.on('error', (error) => badGateway(response, hop.target, error));
  response.on('close', () => {
    if (!response.writableFinished) upstreamRequest.destroy();
  });
  request.pipe(upstreamRequest);
}

function rawHeaderLines(rawHeaders: readonly string[]): string {
  let lines = '';
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    lines += `${rawHeaders[index]}: ${rawHeaders[index + 1]}\r\n`;
  }
  return lines;
}

function statusLine(upstream: IncomingMessage): string {
  return `HTTP/1.1 ${upstream.statusCode ?? 502} ${upstream.statusMessage ?? ''}\r\n`;
}

/** Pipes a WebSocket (or any other) upgrade through to the target, both ways, untouched. */
function forwardUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, hop: Hop): void {
  const headers = forwardedHeaders(request.headers, hop.target.url, isEncrypted(request), true);
  const upstreamRequest = openUpstream(hop.target, hop.path, request.method ?? 'GET', headers);
  upstreamRequest.on('upgrade', (upstream, upstreamSocket, upstreamHead) => {
    upstreamSocket.on('error', () => socket.destroy());
    socket.on('error', () => upstreamSocket.destroy());
    socket.on('close', () => upstreamSocket.destroy());
    upstreamSocket.on('close', () => socket.destroy());
    socket.write(`${statusLine(upstream)}${rawHeaderLines(upstream.rawHeaders)}\r\n`);
    if (upstreamHead.length > 0) socket.write(upstreamHead);
    if (head.length > 0) upstreamSocket.write(head);
    upstreamSocket.pipe(socket).pipe(upstreamSocket);
  });
  upstreamRequest.on('response', (upstream) => {
    // The target refused the upgrade: pass its answer back and close.
    socket.write(`${statusLine(upstream)}${rawHeaderLines(upstream.rawHeaders)}\r\n`);
    upstream.pipe(socket);
  });
  upstreamRequest.on('error', () => socket.destroy());
  upstreamRequest.end();
}

function serveOverlay(request: IncomingMessage, response: ServerResponse, script: string | Buffer) {
  response.writeHead(200, {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(request.method === 'HEAD' ? undefined : script);
}

export function createReviewServer(options: ReviewServerOptions): Server {
  const routes = options.routes ?? [];
  const addresses = options.addresses ?? {};
  const targetOf = (): Target | undefined =>
    typeof options.target === 'function' ? options.target() : options.target;
  const hopFor = (url: string, target: Target): Hop & { inject: boolean } => {
    const route = matchRoute(routes, url);
    return route
      ? { target: route.target, path: routedPath(route, url), inject: false }
      : { target, path: url, inject: true };
  };

  const server = createServer((request, response) => {
    const url = request.url ?? '/';
    const path = pathOf(url);
    if (path === OVERLAY_SCRIPT_PATH) {
      serveOverlay(request, response, options.overlayScript);
      return;
    }
    if (path.startsWith(RESERVED_PREFIX)) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found\n');
      return;
    }
    const target = targetOf();
    if (!target) {
      response.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('live-review is waiting for the dev server to start.\n');
      return;
    }
    forward(request, response, { ...hopFor(url, target), onError: options.onError, addresses });
  });

  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const url = request.url ?? '/';
    const path = pathOf(url);
    if (path === SOCKET_PATH) {
      options.onReviewUpgrade(request, socket, head);
      return;
    }
    if (path.startsWith(RESERVED_PREFIX)) {
      socket.destroy();
      return;
    }
    const target = targetOf();
    if (!target) {
      socket.destroy();
      return;
    }
    forwardUpgrade(request, socket, head, hopFor(url, target));
  });

  return server;
}
