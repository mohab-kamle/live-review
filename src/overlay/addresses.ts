// Which public address a page is on, and how a page key names one. The review server puts a
// {name: origin} map on the overlay's own script tag; a page with no map has one unnamed address
// and keeps bare page keys, exactly as it always did.

export interface Addresses {
  /** Every address's name, in the order the server listed them. The first keeps bare page keys. */
  names: string[];
  origins: Record<string, string>;
}

/** The map the review server put on the overlay's script tag, or an empty one. */
export function parseAddresses(raw: string | null | undefined): Addresses {
  if (!raw) return { names: [], origins: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { names: [], origins: {} };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { names: [], origins: {} };
  }
  const names: string[] = [];
  const origins: Record<string, string> = {};
  for (const [name, origin] of Object.entries(parsed)) {
    if (typeof origin !== 'string' || names.includes(name)) continue;
    names.push(name);
    origins[name] = origin;
  }
  return { names, origins };
}

/** The name of the address this page is on, or undefined when it is not one of them. */
export function nameFor(addresses: Addresses, origin: string): string | undefined {
  return addresses.names.find((name) => addresses.origins[name] === origin);
}

/**
 * The page key: the bare path on the first address, so comments already made stay valid, and
 * `name:/path` on every other address, so two addresses' pages never share a key.
 */
export function pageKey(path: string, name: string | undefined, names: readonly string[]): string {
  const bare = path.startsWith('/') ? path : `/${path}`;
  if (names.length < 2 || name === undefined || names[0] === name) return bare;
  return `${name}:${bare}`;
}

/** The address and path a page key belongs to; a key naming an unknown address has none. */
export function placeOf(
  page: string,
  addresses: Addresses,
  here: string,
): { origin: string; path: string } | undefined {
  const colon = page.indexOf(':');
  const prefix = colon > 0 ? page.slice(0, colon) : '';
  if (prefix !== '' && addresses.names.includes(prefix)) {
    const origin = addresses.origins[prefix];
    return origin === undefined ? undefined : { origin, path: page.slice(colon + 1) || '/' };
  }
  const firstName = addresses.names[0];
  const first = firstName === undefined ? undefined : addresses.origins[firstName];
  return { origin: first ?? here, path: page };
}

/** The URL a page key opens, or undefined when it would leave the addresses this page knows. */
export function pageUrl(page: string, addresses: Addresses, here: string): URL | undefined {
  const place = placeOf(page, addresses, here);
  if (!place) return undefined;
  let url: URL;
  try {
    url = new URL(place.path, place.origin);
  } catch {
    return undefined;
  }
  return url.origin === place.origin ? url : undefined;
}

/**
 * Where a host's view sends a follower: on the address the host named, or here when the session
 * has no names. Undefined when the view names an address this page does not know, or points off
 * it: a follower never goes to an origin that is not in the map.
 */
export function viewUrl(
  href: string,
  name: string | undefined,
  addresses: Addresses,
  here: string,
): URL | undefined {
  const origin =
    name === undefined || addresses.names.length === 0 ? here : addresses.origins[name];
  if (origin === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return undefined;
  }
  return url.origin === origin ? url : undefined;
}
