import { describe, expect, it } from 'vitest';
import { main } from '../src/cli/main.ts';
import { nameFor, pageKey, pageUrl, parseAddresses, viewUrl } from '../src/overlay/addresses.ts';
import {
  buildEnv,
  envName,
  localAddresses,
  parseNames,
  substitutePort,
} from '../src/server/addresses.ts';
import { injectOverlay, OVERLAY_TAG } from '../src/server/inject.ts';

const capture = () => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l), cwd: process.cwd() },
    out,
    err,
  };
};

describe('parseNames', () => {
  it('reads a list of names, trimming the spaces', () => {
    expect(parseNames('site,app')).toEqual(['site', 'app']);
    expect(parseNames(' site , my-app ')).toEqual(['site', 'my-app']);
    expect(parseNames('a')).toEqual(['a']);
  });

  it('reads no names when the flag is not given', () => {
    expect(parseNames(undefined)).toEqual([]);
  });

  it('refuses characters a name may not have', () => {
    for (const bad of ['Site', '1app', 'my_app', 'my.app', 'my app', '', 'a'.repeat(21)]) {
      expect(() => parseNames(bad)).toThrow(/--tunnels name/);
    }
  });

  it('refuses the same name twice', () => {
    expect(() => parseNames('app,app')).toThrow(/different/);
  });

  it('refuses none and more than four', () => {
    expect(() => parseNames('')).toThrow(/--tunnels name/);
    expect(() => parseNames('a,b,c,d,e')).toThrow(/1 to 4/);
  });
});

describe('buildEnv', () => {
  it('names the one unnamed address LIVE_REVIEW_URL', () => {
    const env = buildEnv({ names: [], urls: { '': 'https://one.example' }, port: 5173 });
    expect(env.LIVE_REVIEW_PORT).toBe('5173');
    expect(env.LIVE_REVIEW_URL).toBe('https://one.example');
    expect(JSON.parse(env.LIVE_REVIEW_URLS ?? '')).toEqual({ '': 'https://one.example' });
    expect(env.LIVE_REVIEW_URL_SITE).toBeUndefined();
  });

  it('gives every name its own variable, dashes turned into underscores', () => {
    const env = buildEnv({
      names: ['site', 'my-app'],
      urls: { site: 'https://site.example', 'my-app': 'https://app.example' },
      port: 4321,
    });
    expect(env.LIVE_REVIEW_URL_SITE).toBe('https://site.example');
    expect(env.LIVE_REVIEW_URL_MY_APP).toBe('https://app.example');
    expect(env.LIVE_REVIEW_URL).toBeUndefined();
    expect(JSON.parse(env.LIVE_REVIEW_URLS ?? '')).toEqual({
      site: 'https://site.example',
      'my-app': 'https://app.example',
    });
  });

  it('upper-cases and underscores a name for its variable', () => {
    expect(envName('my-app-2')).toBe('MY_APP_2');
  });
});

describe('substitutePort', () => {
  it('replaces every {port} with the port', () => {
    expect(substitutePort('vite --port {port} --strictPort {port}', 5199)).toBe(
      'vite --port 5199 --strictPort 5199',
    );
  });

  it('leaves a command without {port} alone', () => {
    expect(substitutePort('npm run dev', 5199)).toBe('npm run dev');
  });
});

describe('localAddresses', () => {
  it('gives the first name loopback and the rest a .localhost name', () => {
    expect(localAddresses(['site', 'app'], 4747)).toEqual({
      site: 'http://127.0.0.1:4747',
      app: 'http://app.localhost:4747',
    });
    expect(localAddresses([], 4747)).toEqual({ '': 'http://127.0.0.1:4747' });
  });
});

describe('--run with --target', () => {
  it('is refused before anything starts', async () => {
    const { io, err } = capture();
    expect(await main(['--run', 'npm run dev', '--target', 'http://localhost:5173'], io)).toBe(1);
    expect(err.join('\n')).toContain('--run');
    expect(err.join('\n')).toContain('--target');
  });
});

describe('the overlay script tag', () => {
  const page = '<!doctype html><html><body><h1>Hi</h1></body></html>';

  it('is unchanged for a session without names', () => {
    expect(injectOverlay(page)).toContain(OVERLAY_TAG);
  });

  it('carries the {name: origin} map when the session has names', () => {
    const html = injectOverlay(page, { site: 'https://site.example', app: 'https://app.example' });
    const tag = html.match(/<script src="\/__live-review\/overlay\.js"[^>]*>/)?.[0] ?? '';
    const map = tag.match(/data-addresses="([^"]*)"/)?.[1] ?? '';
    expect(JSON.parse(map.replaceAll('&quot;', '"'))).toEqual({
      site: 'https://site.example',
      app: 'https://app.example',
    });
    expect(injectOverlay(html, { site: 'https://site.example' })).toBe(html);
  });
});

describe('page keys', () => {
  const addresses = parseAddresses('{"site":"https://site.example","app":"https://app.example"}');

  it('reads the map off the script tag, in order', () => {
    expect(addresses.names).toEqual(['site', 'app']);
    expect(addresses.origins.app).toBe('https://app.example');
    expect(parseAddresses(null).names).toEqual([]);
    expect(parseAddresses('not json').names).toEqual([]);
    expect(parseAddresses('[1]').names).toEqual([]);
  });

  it('keeps the bare path on the first address', () => {
    expect(pageKey('/pricing', 'site', addresses.names)).toBe('/pricing');
  });

  it('prefixes the name on every other address', () => {
    expect(pageKey('/dashboard', 'app', addresses.names)).toBe('app:/dashboard');
  });

  it('keeps bare paths for one address and for a page off the map', () => {
    expect(pageKey('/pricing', undefined, [])).toBe('/pricing');
    expect(pageKey('/pricing', undefined, ['site'])).toBe('/pricing');
  });

  it('knows which address a page is on', () => {
    expect(nameFor(addresses, 'https://app.example')).toBe('app');
    expect(nameFor(addresses, 'https://elsewhere.example')).toBeUndefined();
  });
});

describe('opening a page of another address', () => {
  const addresses = parseAddresses('{"site":"https://site.example","app":"https://app.example"}');

  it('opens a named key on that address', () => {
    expect(pageUrl('app:/dashboard', addresses, 'https://site.example')?.href).toBe(
      'https://app.example/dashboard',
    );
  });

  it('opens a bare key on the first address', () => {
    expect(pageUrl('/pricing', addresses, 'https://app.example')?.href).toBe(
      'https://site.example/pricing',
    );
  });

  it('refuses a key naming an address it does not know', () => {
    expect(pageUrl('evil:/dashboard', addresses, 'https://site.example')).toBeUndefined();
  });
});

describe('following a view across addresses', () => {
  const addresses = parseAddresses('{"site":"https://site.example","app":"https://app.example"}');

  it('sends a follower on another address to that address', () => {
    expect(viewUrl('/x', 'app', addresses, 'https://site.example')?.href).toBe(
      'https://app.example/x',
    );
    expect(viewUrl('/x', 'site', addresses, 'https://site.example')?.href).toBe(
      'https://site.example/x',
    );
  });

  it('stays on this origin for a session without names', () => {
    expect(viewUrl('/x', undefined, { names: [], origins: {} }, 'https://one.example')?.href).toBe(
      'https://one.example/x',
    );
  });

  it('refuses an address that is not in the map, and an href that leaves it', () => {
    expect(viewUrl('/x', 'evil', addresses, 'https://site.example')).toBeUndefined();
    expect(
      viewUrl('https://evil.example/x', 'app', addresses, 'https://site.example'),
    ).toBeUndefined();
    expect(
      viewUrl(
        'https://evil.example/x',
        undefined,
        { names: [], origins: {} },
        'https://one.example',
      ),
    ).toBeUndefined();
  });
});
