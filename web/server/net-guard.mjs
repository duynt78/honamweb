/**
 * Outbound network guard for the honamweb serverless function.
 *
 * Adapters take user input (ids, names, sometimes URLs) and turn it into HTTP
 * requests. On a public server that is a server-side request forgery risk, so
 * every outbound connection is checked at connect time:
 *
 *   - only http/https, only ports 80 and 443
 *   - the destination must resolve to public internet addresses; loopback,
 *     private, link-local (cloud metadata), CGNAT, multicast and reserved
 *     ranges are refused
 *
 * The check lives in the connector, so it also covers redirects and DNS answers
 * that change between lookups.
 */
import dns from 'node:dns';
import net from 'node:net';

const NON_PUBLIC = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8],        // "this" network
  ['10.0.0.0', 8],       // private
  ['100.64.0.0', 10],    // carrier-grade NAT
  ['127.0.0.0', 8],      // loopback
  ['169.254.0.0', 16],   // link-local, cloud metadata
  ['172.16.0.0', 12],    // private
  ['192.0.0.0', 24],     // IETF protocol assignments
  ['192.0.2.0', 24],     // documentation
  ['192.88.99.0', 24],   // 6to4 relay anycast
  ['192.168.0.0', 16],   // private
  ['198.18.0.0', 15],    // benchmarking
  ['198.51.100.0', 24],  // documentation
  ['203.0.113.0', 24],   // documentation
  ['224.0.0.0', 4],      // multicast
  ['240.0.0.0', 4],      // reserved, broadcast
]) NON_PUBLIC.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of [
  ['::', 96],            // unspecified, loopback, IPv4-compatible
  ['64:ff9b::', 96],     // NAT64
  ['100::', 64],         // discard-only
  ['2001:db8::', 32],    // documentation
  ['2002::', 16],        // 6to4
  ['fc00::', 7],         // unique local
  ['fe80::', 10],        // link-local
  ['fec0::', 10],        // site-local (deprecated)
  ['ff00::', 8],         // multicast
]) NON_PUBLIC.addSubnet(addr, prefix, 'ipv6');

const ALLOWED_PORTS = new Set(['', '80', '443']);

/** What Node's own fetch sends when a caller sets no User-Agent. */
export const DEFAULT_USER_AGENT = 'node';

/**
 * @param {string} address an IPv4 or IPv6 literal
 * @returns {boolean} true only for addresses on the public internet
 */
export function isPublicAddress(address) {
  const host = String(address).replace(/^\[|\]$/g, '');
  const family = net.isIP(host);
  if (family === 0) return false;
  // BlockList also matches IPv4-mapped IPv6 (::ffff:a.b.c.d) against the IPv4 rules.
  return !NON_PUBLIC.check(host, family === 6 ? 'ipv6' : 'ipv4');
}

export class BlockedRequestError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'BlockedRequestError';
    this.code = 'NET_BLOCKED';
  }
}

/**
 * dns.lookup replacement that refuses hostnames resolving to non-public addresses.
 * @param {(address: string) => boolean} allowAddress
 */
export function createGuardedLookup(allowAddress = isPublicAddress) {
  return function guardedLookup(hostname, options, callback) {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' || options == null
      ? {}
      : typeof options === 'number' ? { family: options } : options;
    dns.lookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return cb(err);
      const list = Array.isArray(addresses) ? addresses : [];
      if (list.length === 0) return cb(new BlockedRequestError(`No address found for ${hostname}`));
      const refused = list.find((entry) => !allowAddress(entry.address));
      if (refused) {
        return cb(new BlockedRequestError(`Refusing to connect to ${hostname}: it resolves to a non-public address`));
      }
      if (opts.all) return cb(null, list);
      return cb(null, list[0].address, list[0].family);
    });
  };
}

/**
 * Check a request URL before any connection is attempted.
 * @param {URL} url
 * @param {{ allowAddress?: (address: string) => boolean, allowPort?: (port: string) => boolean }} [rules]
 */
export function assertRequestAllowed(url, rules = {}) {
  const allowAddress = rules.allowAddress ?? isPublicAddress;
  const allowPort = rules.allowPort ?? ((port) => ALLOWED_PORTS.has(port));
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new BlockedRequestError(`Refusing ${url.protocol} request: only http and https are allowed`);
  }
  if (!allowPort(url.port)) {
    throw new BlockedRequestError(`Refusing request to port ${url.port}: only ports 80 and 443 are allowed`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) !== 0 && !allowAddress(host)) {
    throw new BlockedRequestError(`Refusing to connect to ${url.hostname}: not a public address`);
  }
}

/**
 * Build a fetch() that only reaches the public internet.
 *
 * @param {{ undici: typeof import('undici'), allowAddress?: (address: string) => boolean,
 *           allowPort?: (port: string) => boolean }} deps
 * @returns {typeof globalThis.fetch}
 */
export function createGuardedFetch({ undici, allowAddress = isPublicAddress, allowPort }) {
  const portAllowed = allowPort ?? ((port) => ALLOWED_PORTS.has(port));
  const baseConnect = undici.buildConnector({
    lookup: createGuardedLookup(allowAddress),
    timeout: 10_000,
  });
  const dispatcher = new undici.Agent({
    // Runs for every new connection, including the ones opened to follow a redirect.
    connect(options, callback) {
      const host = String(options.hostname ?? '').replace(/^\[|\]$/g, '');
      const port = String(options.port ?? '');
      const defaultPort = options.protocol === 'https:' ? '443' : '80';
      if (!portAllowed(port === defaultPort ? '' : port)) {
        callback(new BlockedRequestError(`Refusing connection to port ${port}`), null);
        return;
      }
      if (net.isIP(host) !== 0 && !allowAddress(host)) {
        callback(new BlockedRequestError(`Refusing to connect to ${host}: not a public address`), null);
        return;
      }
      baseConnect(options, callback);
    },
    headersTimeout: 20_000,
    bodyTimeout: 20_000,
    keepAliveTimeout: 4_000,
  });

  return async function guardedFetch(input, init) {
    let target = input;
    let options = init ?? {};
    // A Request built with the runtime's own class is not one undici's fetch knows; unpack it.
    if (input && typeof input === 'object' && !(input instanceof URL) && typeof input.url === 'string') {
      target = input.url;
      options = {
        method: input.method,
        headers: input.headers,
        signal: input.signal,
        redirect: input.redirect,
        ...(input.body ? { body: input.body, duplex: 'half' } : {}),
        ...options,
      };
    }
    const url = new URL(String(target));
    assertRequestAllowed(url, { allowAddress, allowPort: portAllowed });
    // Node's built-in fetch calls itself "node"; the undici package would say "undici".
    // Adapters were written and tested against the former, and some public APIs tell them apart.
    const headers = new undici.Headers(options.headers ?? undefined);
    if (!headers.has('user-agent')) headers.set('user-agent', DEFAULT_USER_AGENT);
    return undici.fetch(url, { ...options, headers, dispatcher });
  };
}

/**
 * Replace the global fetch with the guarded one. Call this before any OpenCLI
 * module is imported: OpenCLI captures `globalThis.fetch` at import time.
 */
export async function installNetGuard() {
  const undici = await import('undici');
  const guarded = createGuardedFetch({ undici });
  globalThis.fetch = guarded;
  return guarded;
}
