// The addresses a session is reachable on, and what a dev server started by --run is told about
// them. A session with no --tunnels has one unnamed address; with --tunnels it has one per name.
export const MAX_NAMES = 4;

/** A name is 1 to 20 characters: a lowercase letter, then lowercase letters, digits or dashes. */
const NAME_SHAPE = /^[a-z][a-z0-9-]{0,19}$/;

/** The names from --tunnels: 1 to 4 different, well-formed names; none when the flag is absent. */
export function parseNames(value: string | undefined): string[] {
  if (value === undefined) return [];
  const names = value.split(',').map((name) => name.trim());
  if (names.length < 1 || names.length > MAX_NAMES) {
    throw new Error(`--tunnels takes 1 to ${MAX_NAMES} names, got ${names.length}.`);
  }
  for (const name of names) {
    if (!NAME_SHAPE.test(name)) {
      throw new Error(
        `--tunnels name "${name}" must be 1 to 20 characters: a lowercase letter, then lowercase letters, digits or dashes.`,
      );
    }
  }
  if (new Set(names).size !== names.length) {
    throw new Error('--tunnels names must each be different.');
  }
  return names;
}

/** The environment variable a name's address goes in: SITE and my-app become SITE and MY_APP. */
export function envName(name: string): string {
  return name.toUpperCase().replaceAll('-', '_');
}

/** Where each named address is without a tunnel: loopback for the first, <name>.localhost for the rest. */
export function localAddresses(names: readonly string[], port: number): Record<string, string> {
  if (names.length === 0) return { '': `http://127.0.0.1:${port}` };
  return Object.fromEntries(
    names.map((name, index) => [
      name,
      index === 0 ? `http://127.0.0.1:${port}` : `http://${name}.localhost:${port}`,
    ]),
  );
}

/**
 * What the dev server started by --run is told: the port it must listen on, every address by name
 * (LIVE_REVIEW_URL for the one unnamed address), and all of them as JSON in LIVE_REVIEW_URLS.
 */
export function buildEnv(input: {
  names: readonly string[];
  urls: Record<string, string>;
  port: number;
}): Record<string, string> {
  const urls: Record<string, string> = {};
  const env: Record<string, string> = { LIVE_REVIEW_PORT: String(input.port) };
  if (input.names.length === 0) {
    const url = input.urls[''] ?? Object.values(input.urls)[0] ?? '';
    urls[''] = url;
    env.LIVE_REVIEW_URL = url;
  } else {
    for (const name of input.names) {
      const url = input.urls[name] ?? '';
      urls[name] = url;
      env[`LIVE_REVIEW_URL_${envName(name)}`] = url;
    }
  }
  env.LIVE_REVIEW_URLS = JSON.stringify(urls);
  return env;
}

/** The command with every literal {port} replaced by the port the dev server must listen on. */
export function substitutePort(command: string, port: number): string {
  return command.replaceAll('{port}', String(port));
}
