import type { Server } from 'node:http';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { injectOverlay, OVERLAY_TAG } from '../src/server/inject.ts';
import {
  createReviewServer,
  matchRoute,
  parseRouteSpec,
  type Route,
  routedPath,
} from '../src/server/proxy.ts';
import { OVERLAY_SCRIPT_PATH } from '../src/shared/protocol.ts';
import { close, listen, startTarget } from './helpers.ts';

const PAGE = '<!doctype html><html><head><title>t</title></head><body><h1>Hi</h1></body></html>';
const OVERLAY = '/* overlay */';

describe('injectOverlay', () => {
  it('puts the tag just before </body>', () => {
    expect(injectOverlay(PAGE)).toContain(`<h1>Hi</h1>${OVERLAY_TAG}</body>`);
  });

  it('uses the last </body> when the page mentions one earlier', () => {
    const html = '<html><body><pre>&lt;/body&gt; </body></pre></body></html>';
    const result = injectOverlay(html);
    expect(result.lastIndexOf(OVERLAY_TAG)).toBe(
      result.lastIndexOf('</body>') - OVERLAY_TAG.length,
    );
  });

  it('appends to a document without </body>', () => {
    expect(injectOverlay('<!doctype html><p>x')).toBe(`<!doctype html><p>x${OVERLAY_TAG}`);
  });

  it('leaves an HTML fragment alone', () => {
    expect(injectOverlay('<li>one</li>')).toBe('<li>one</li>');
  });

  it('injects once only', () => {
    expect(injectOverlay(injectOverlay(PAGE))).toBe(injectOverlay(PAGE));
  });
});

describe('routes', () => {
  const route = (prefix: string, url: string): Route => ({
    prefix,
    target: { url: new URL(url), connectHost: '127.0.0.1' },
  });

  it('parses a route spec', () => {
    expect(parseRouteSpec('/api/=http://127.0.0.1:54321')).toMatchObject({ prefix: '/api' });
  });

  it('refuses the reserved prefix', () => {
    expect(() => parseRouteSpec('/__live-review=http://127.0.0.1:1')).toThrow();
  });

  it('refuses a spec without a path', () => {
    expect(() => parseRouteSpec('http://127.0.0.1:1')).toThrow();
  });

  it('matches a path under the prefix, not one that merely starts the same', () => {
    const routes = [route('/api', 'http://127.0.0.1:1')];
    expect(matchRoute(routes, '/api/x?y=1')).toBeDefined();
    expect(matchRoute(routes, '/api')).toBeDefined();
    expect(matchRoute(routes, '/apix')).toBeUndefined();
  });

  it('prefers the longest prefix', () => {
    const routes = [route('/a', 'http://127.0.0.1:1'), route('/a/b', 'http://127.0.0.1:2')];
    expect(matchRoute(routes, '/a/b/c')?.prefix).toBe('/a/b');
  });

  it('removes the prefix and keeps the search', () => {
    expect(routedPath(route('/api', 'http://h:1'), '/api/rest/v1?x=1')).toBe('/rest/v1?x=1');
  });

  it('maps the bare prefix to the root', () => {
    expect(routedPath(route('/api', 'http://h:1'), '/api')).toBe('/');
    expect(routedPath(route('/api', 'http://h:1'), '/api?x=1')).toBe('/?x=1');
  });

  it("puts the backend's own path in front", () => {
    expect(routedPath(route('/api', 'http://h:1/base/'), '/api/x')).toBe('/base/x');
  });
});

describe('the review server', () => {
  let target: Awaited<ReturnType<typeof startTarget>>;
  let backend: Awaited<ReturnType<typeof startTarget>>;
  let targetSockets: WebSocketServer;
  let proxy: Server;
  let base: string;
  const seenHeaders: Record<string, string | undefined>[] = [];
  const reviewUpgrades: string[] = [];

  beforeAll(async () => {
    target = await startTarget((request, response) => {
      seenHeaders.push({
        url: request.url,
        host: request.headers.host,
        origin: request.headers.origin,
        'x-forwarded-host': request.headers['x-forwarded-host'] as string | undefined,
      });
      const url = request.url ?? '/';
      if (url === '/gzip') {
        response.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        response.end(gzipSync(PAGE));
      } else if (url === '/br') {
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-encoding': 'br',
        });
        response.end(brotliCompressSync(PAGE));
      } else if (url === '/deflate') {
        response.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'deflate' });
        response.end(deflateSync(PAGE));
      } else if (url === '/chunked') {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.write('<!doctype html><html><body>');
        setTimeout(() => response.end('<p>later</p></body></html>'), 20);
      } else if (url === '/app.js') {
        response.writeHead(200, { 'content-type': 'text/javascript', 'content-encoding': 'gzip' });
        response.end(gzipSync('console.log("</body>")'));
      } else if (url === '/redirect') {
        response.writeHead(302, { location: `http://localhost:${target.port}/landing` });
        response.end();
      } else if (url === '/cookie') {
        response.writeHead(200, { 'set-cookie': ['a=1; Domain=127.0.0.1; Path=/', 'b=2'] });
        response.end('ok');
      } else if (url === '/echo' && request.method === 'POST') {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(Buffer.concat(chunks));
        });
      } else {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(PAGE);
      }
    });
    targetSockets = new WebSocketServer({ server: target.server, path: '/hmr' });
    targetSockets.on('connection', (socket, request) => {
      socket.send(`hello ${request.headers.host} ${request.headers.origin ?? ''}`);
      socket.on('message', (data) => socket.send(`echo ${String(data)}`));
    });
    backend = await startTarget((request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<html><body>backend ${request.url}</body></html>`);
    });
    proxy = createReviewServer({
      target: { url: new URL(`http://localhost:${target.port}`), connectHost: '127.0.0.1' },
      routes: [
        {
          prefix: '/api',
          target: { url: new URL(backend.url), connectHost: '127.0.0.1' },
        },
      ],
      overlayScript: OVERLAY,
      onReviewUpgrade: (request, socket) => {
        reviewUpgrades.push(request.url ?? '');
        socket.destroy();
      },
    });
    base = `http://127.0.0.1:${await listen(proxy)}`;
  });

  afterAll(async () => {
    targetSockets.close();
    await Promise.all([close(proxy), close(target.server), close(backend.server)]);
  });

  it('injects the overlay into a plain HTML page', async () => {
    const response = await fetch(`${base}/`);
    const body = await response.text();
    expect(body).toContain(OVERLAY_TAG);
    expect(Number(response.headers.get('content-length'))).toBe(Buffer.byteLength(body));
  });

  it.each(['gzip', 'br', 'deflate'])('injects into a %s-compressed page', async (encoding) => {
    const response = await fetch(`${base}/${encoding}`);
    expect(response.headers.get('content-encoding')).toBeNull();
    expect(await response.text()).toContain(OVERLAY_TAG);
  });

  it('injects into a page sent in chunks', async () => {
    const body = await (await fetch(`${base}/chunked`)).text();
    expect(body).toContain(`<p>later</p>${OVERLAY_TAG}</body>`);
  });

  it('passes non-HTML through untouched, still compressed', async () => {
    const response = await fetch(`${base}/app.js`, { headers: { 'accept-encoding': 'gzip' } });
    expect(response.headers.get('content-type')).toBe('text/javascript');
    expect(await response.text()).toBe('console.log("</body>")');
  });

  it('does not inject into an HTML fetch the page makes itself', async () => {
    const body = await (await fetch(`${base}/`, { headers: { 'sec-fetch-dest': 'empty' } })).text();
    expect(body).not.toContain(OVERLAY_TAG);
  });

  it('serves the overlay script on its reserved path', async () => {
    const response = await fetch(`${base}${OVERLAY_SCRIPT_PATH}`);
    expect(response.headers.get('content-type')).toContain('javascript');
    expect(await response.text()).toBe(OVERLAY);
  });

  it('answers 404 for other reserved paths and never asks the target', async () => {
    const before = seenHeaders.length;
    expect((await fetch(`${base}/__live-review/secret`)).status).toBe(404);
    expect(seenHeaders.length).toBe(before);
  });

  it("rewrites Host and Origin to the target's, and says where the request came from", async () => {
    await fetch(`${base}/headers`, { headers: { origin: 'https://abc.trycloudflare.com' } });
    const seen = seenHeaders.find((each) => each.url === '/headers');
    expect(seen).toMatchObject({
      host: `localhost:${target.port}`,
      origin: `http://localhost:${target.port}`,
      'x-forwarded-host': new URL(base).host,
    });
  });

  it("turns a redirect to the target's own address into a relative one", async () => {
    const response = await fetch(`${base}/redirect`, { redirect: 'manual' });
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/landing');
  });

  it('drops a cookie Domain so the cookie works on the public address', async () => {
    const response = await fetch(`${base}/cookie`);
    expect(response.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2']);
  });

  it('forwards a request body', async () => {
    const response = await fetch(`${base}/echo`, { method: 'POST', body: '{"a":1}' });
    expect(await response.json()).toEqual({ a: 1 });
  });

  it('sends a --proxy path to its backend with the prefix removed, without injection', async () => {
    const body = await (await fetch(`${base}/api/rest/v1?x=1`)).text();
    expect(body).toBe('<html><body>backend /rest/v1?x=1</body></html>');
  });

  it("passes the app's own WebSocket through, both ways", async () => {
    const socket = new WebSocket(`${base.replace('http', 'ws')}/hmr?token=abc`, {
      headers: { origin: base },
    });
    const received: string[] = [];
    await new Promise<void>((resolve, reject) => {
      socket.on('message', (data) => {
        received.push(String(data));
        if (received.length === 1) socket.send('ping');
        if (received.length === 2) resolve();
      });
      socket.on('error', reject);
    });
    socket.close();
    expect(received[0]).toBe(`hello localhost:${target.port} http://localhost:${target.port}`);
    expect(received[1]).toBe('echo ping');
  });

  it('hands the review socket path to the review room, not the target', async () => {
    const socket = new WebSocket(`${base.replace('http', 'ws')}/__live-review/ws`);
    await new Promise((resolve) => socket.on('error', resolve).on('close', resolve));
    expect(reviewUpgrades).toContain('/__live-review/ws');
  });

  it('answers 502 with a hint when the target is down', async () => {
    const down = createReviewServer({
      target: { url: new URL('http://127.0.0.1:9'), connectHost: '127.0.0.1' },
      overlayScript: OVERLAY,
      onReviewUpgrade: () => {},
    });
    const port = await listen(down);
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(response.status).toBe(502);
    expect(await response.text()).toContain('Is the dev server running?');
    await close(down);
  });
});
