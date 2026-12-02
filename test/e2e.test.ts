// The built command, run the way a person runs it, in front of a plain static server and a real
// Vite dev server: the page gets the overlay, two people share a cursor and a comment, the host
// approves it, the agent's CLI marks it done, and Vite's hot reload still arrives through the proxy.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer as createVite, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { OVERLAY_TAG } from '../src/server/inject.ts';
import { type ReviewComment, SOCKET_PATH } from '../src/shared/protocol.ts';
import { Client, close, startTarget, tempDir } from './helpers.ts';

const CLI = join(import.meta.dirname, '..', 'dist', 'cli.js');

interface Running {
  child: ChildProcess;
  base: string;
  hostToken: string;
  stop(): Promise<void>;
}

/** Starts the built CLI and waits for it to print its local host link. */
function startCli(args: string[], cwd: string): Promise<Running> {
  const child = spawn(process.execPath, [CLI, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let printed = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CLI did not start:\n${printed}`)), 15_000);
    const read = (chunk: Buffer) => {
      printed += chunk.toString();
      const match = /(http:\/\/127\.0\.0\.1:\d+)\/\?live-review-host=([\w-]+)/.exec(printed);
      if (!match?.[1] || !match[2]) return;
      clearTimeout(timer);
      resolve({
        child,
        base: match[1],
        hostToken: match[2],
        stop: () =>
          new Promise((done) => {
            if (child.exitCode !== null) return done();
            child.once('exit', () => done());
            child.kill();
          }),
      });
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.once('exit', (code) => reject(new Error(`CLI exited ${code}:\n${printed}`)));
  });
}

const wsUrl = (base: string, path: string) => `${base.replace(/^http/, 'ws')}${path}`;

describe('against a static server', () => {
  const directory = tempDir();
  let target: Awaited<ReturnType<typeof startTarget>>;
  let cli: Running;

  beforeAll(async () => {
    target = await startTarget((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<!doctype html><html><body><h1 id="title">Welcome</h1></body></html>');
    });
    cli = await startCli(
      ['--target', target.url, '--no-tunnel', '--host', '127.0.0.1', '--port', '0'],
      directory.path,
    );
  });

  afterAll(async () => {
    await cli?.stop();
    await close(target.server);
    directory.remove();
  });

  it('serves the page with the overlay script in it', async () => {
    const page = await (await fetch(`${cli.base}/`)).text();
    expect(page).toContain(`Welcome</h1>${OVERLAY_TAG}`);
    const overlay = await fetch(`${cli.base}/__live-review/overlay.js`);
    expect(overlay.status).toBe(200);
    expect((await overlay.text()).length).toBeGreaterThan(1000);
  });

  it('runs a whole review: cursor, comment, approval and the agent marking it done', async () => {
    const host = await Client.open(wsUrl(cli.base, SOCKET_PATH));
    const reviewer = await Client.open(wsUrl(cli.base, SOCKET_PATH));
    host.send({ type: 'hello', name: 'Hana', token: cli.hostToken });
    reviewer.send({ type: 'hello', name: 'Rae', token: 'a guess' });
    expect((await host.next('welcome')).you.role).toBe('host');
    const rae = (await reviewer.next('welcome')).you;
    expect(rae.role).toBe('reviewer');
    await host.next('presence', (message) => message.people.length === 2);

    const anchor = { page: '/', selector: '[id="title"]', x: 0.5, y: 0.5 };
    reviewer.send({ type: 'cursor', anchor });
    expect(await host.next('cursor', (message) => message.from === rae.id)).toMatchObject({
      anchor,
    });

    reviewer.send({
      type: 'comment-add',
      page: '/',
      selector: '[id="title"]',
      snippet: 'Welcome',
      text: 'Make the heading friendlier',
    });
    const added = await host.next('comments', (message) => message.comments.length === 1);
    const comment = added.comments[0] as ReviewComment;
    expect(comment.status).toBe('new');

    reviewer.send({ type: 'comment-decide', id: comment.id, decision: 'approved' });
    await reviewer.next('refused');

    host.send({ type: 'comment-decide', id: comment.id, decision: 'approved' });
    await reviewer.next('comments', (message) => message.comments[0]?.status === 'approved');

    const listed = execFileSync(
      process.execPath,
      [CLI, 'comments', 'list', '--status', 'approved', '--json'],
      { cwd: directory.path, encoding: 'utf8' },
    );
    expect(JSON.parse(listed)).toMatchObject([{ id: comment.id, text: comment.text }]);

    execFileSync(process.execPath, [CLI, 'comments', 'done', comment.id, 'Reworded it'], {
      cwd: directory.path,
    });
    const done = await reviewer.next(
      'comments',
      (message) => message.comments[0]?.status === 'done',
    );
    expect(done.comments[0]?.note).toBe('Reworded it');

    host.close();
    reviewer.close();
  });
});

describe('against a Vite dev server', () => {
  const directory = tempDir();
  let vite: ViteDevServer;
  let cli: Running;
  let vitePort: number;

  beforeAll(async () => {
    mkdirSync(join(directory.path, 'app'), { recursive: true });
    writeFileSync(
      join(directory.path, 'app', 'index.html'),
      '<!doctype html><html><body><h1 id="msg">loading</h1><script type="module" src="/main.js"></script></body></html>',
    );
    writeFileSync(join(directory.path, 'app', 'main.js'), mainJs('first'));
    vite = await createVite({
      root: join(directory.path, 'app'),
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0 },
    });
    await vite.listen();
    const address = vite.httpServer?.address();
    vitePort = typeof address === 'object' && address ? address.port : 0;
    cli = await startCli(
      [
        '--target',
        `http://localhost:${vitePort}`,
        '--no-tunnel',
        '--host',
        '127.0.0.1',
        '--port',
        '0',
      ],
      directory.path,
    );
  });

  afterAll(async () => {
    await cli?.stop();
    await vite?.close();
    directory.remove();
  });

  it('serves the Vite page with the overlay and the Vite client', async () => {
    const page = await (await fetch(`${cli.base}/`)).text();
    expect(page).toContain('/@vite/client');
    expect(page).toContain(OVERLAY_TAG);
  });

  it("carries Vite's hot-reload socket through the proxy", async () => {
    const client = await (await fetch(`${cli.base}/@vite/client`)).text();
    const token = /wsToken\s*=\s*"([^"]+)"/.exec(client)?.[1];
    expect(token).toBeTruthy();
    const socket = new WebSocket(wsUrl(cli.base, `/?token=${token}`), 'vite-hmr', {
      headers: { origin: cli.base },
    });
    const messages: Array<{ type: string }> = [];
    const updated = new Promise<void>((resolve, reject) => {
      socket.on('message', (data) => {
        const message = JSON.parse(String(data)) as { type: string };
        messages.push(message);
        if (message.type === 'connected') {
          // A module the page has loaded must exist in Vite's graph before it hot-updates it.
          fetch(`${cli.base}/main.js`).then(() =>
            writeFileSync(join(directory.path, 'app', 'main.js'), mainJs('second')),
          );
        }
        if (message.type === 'update' || message.type === 'full-reload') resolve();
      });
      socket.on('error', reject);
    });
    await updated;
    socket.close();
    expect(messages[0]?.type).toBe('connected');
  });

  it('updates the page in a real browser through the proxy (headless Chromium)', async (context) => {
    const chromium = await loadChromium();
    if (!chromium) {
      context.skip('No Chromium for playwright-core on this machine.');
      return;
    }
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(10_000);
      await page.goto(`${cli.base}/?live-review-host=${cli.hostToken}`);
      await page.waitForFunction(() => document.querySelector('#msg')?.textContent !== 'loading');
      await page.waitForSelector('live-review-overlay', { state: 'attached' });
      await page.fill('live-review-overlay >> input', 'Hana');
      await page.click('live-review-overlay >> button[type="submit"]');
      await page.waitForSelector('live-review-overlay >> [role="toolbar"]');
      expect(page.url()).not.toContain('live-review-host');
      writeFileSync(join(directory.path, 'app', 'main.js'), mainJs('third'));
      await page.waitForFunction(() => document.querySelector('#msg')?.textContent === 'third');
      // Hot update, not a reload: the overlay is still there and still the host's.
      await page.waitForSelector('live-review-overlay >> text=Comments 0');
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("hides a reviewer's cursor while they are over the overlay's controls", async (context) => {
    const chromium = await loadChromium();
    if (!chromium) {
      context.skip('No Chromium for playwright-core on this machine.');
      return;
    }
    const browser = await chromium.launch();
    try {
      const join = async (url: string, name: string) => {
        const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
        page.setDefaultTimeout(10_000);
        await page.goto(url);
        await page.waitForSelector('live-review-overlay', { state: 'attached' });
        await page.fill('live-review-overlay >> input', name);
        await page.click('live-review-overlay >> button[type="submit"]');
        await page.waitForSelector('live-review-overlay >> [role="toolbar"]');
        return page;
      };
      const host = await join(`${cli.base}/?live-review-host=${cli.hostToken}`, 'Hana');
      const reviewer = await join(`${cli.base}/`, 'Rami');
      const message = await reviewer.locator('#msg').boundingBox();
      if (!message) throw new Error('no #msg on the page');
      await reviewer.mouse.move(message.x + 5, message.y + 5, { steps: 5 });
      await host.waitForSelector('live-review-overlay >> .cursor >> text=Rami');
      const toolbar = await reviewer
        .locator('live-review-overlay >> [role="toolbar"]')
        .boundingBox();
      if (!toolbar) throw new Error('no toolbar');
      await reviewer.mouse.move(toolbar.x + toolbar.width / 2, toolbar.y + toolbar.height / 2, {
        steps: 5,
      });
      await host.waitForSelector('live-review-overlay >> .cursor', { state: 'detached' });
    } finally {
      await browser.close();
    }
  }, 60_000);
});

function mainJs(text: string): string {
  return `document.querySelector('#msg').textContent = ${JSON.stringify(text)};\nif (import.meta.hot) import.meta.hot.accept();\n`;
}

type Chromium = typeof import('playwright-core').chromium;

/** playwright-core's Chromium when a browser for it is installed, else undefined. */
async function loadChromium(): Promise<Chromium | undefined> {
  try {
    const { chromium } = await import('playwright-core');
    const path = chromium.executablePath();
    const { existsSync } = await import('node:fs');
    return path && existsSync(path) ? chromium : undefined;
  } catch {
    return undefined;
  }
}
