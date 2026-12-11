import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import * as undici from 'undici';
import { assertRequestAllowed, BlockedRequestError, createGuardedFetch, isPublicAddress } from '../server/net-guard.mjs';

test('address classification', () => {
  for (const address of ['8.8.8.8', '1.1.1.1', '151.101.1.140', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e']) {
    assert.equal(isPublicAddress(address), true, address);
  }
  for (const address of [
    '0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '192.0.2.1', '198.18.0.1', '203.0.113.5', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '64:ff9b::a00:1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '2001:db8::1',
    'example.com', '', 'not-an-ip',
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test('requests are screened before any connection', () => {
  const blocked = (url) => assert.throws(() => assertRequestAllowed(new URL(url)), BlockedRequestError, url);
  blocked('file:///etc/passwd');
  blocked('ftp://example.com/');
  blocked('http://127.0.0.1/');
  blocked('http://[::1]/');
  blocked('http://169.254.169.254/latest/meta-data/');
  blocked('http://2130706433/');        // decimal form of 127.0.0.1
  blocked('http://0x7f.0.0.1/');        // hex form
  blocked('https://example.com:8443/'); // only 80 and 443
  assert.doesNotThrow(() => assertRequestAllowed(new URL('https://example.com/path')));
  assert.doesNotThrow(() => assertRequestAllowed(new URL('http://example.com:80/')));
  assert.doesNotThrow(() => assertRequestAllowed(new URL('https://8.8.8.8/')));
});

let server;
let port;
before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/to-other-ip') { res.writeHead(302, { location: `http://127.0.0.2:${port}/secret` }); return res.end(); }
    if (req.url === '/to-hostname') { res.writeHead(302, { location: `http://localhost:${port}/secret` }); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url === '/agent' ? { agent: req.headers['user-agent'] ?? null } : { path: req.url }));
  });
  await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
  port = server.address().port;
});
after(() => server.close());

const anyPort = () => true;
const cause = (err) => String(err?.cause?.message ?? err?.message);

test('the default guard refuses loopback, by literal and by name', async () => {
  const guarded = createGuardedFetch({ undici, allowPort: anyPort });
  await assert.rejects(guarded(`http://127.0.0.1:${port}/x`), BlockedRequestError);
  await assert.rejects(guarded(`http://[::1]:${port}/x`), BlockedRequestError);
  await assert.rejects(guarded(`http://localhost:${port}/x`), (err) => /non-public address/.test(cause(err)));
  await assert.rejects(guarded(new Request(`http://127.0.0.1:${port}/x`)), BlockedRequestError);
});

test('an allowed destination works, and a redirect away from it is still checked', async () => {
  // Treat 127.0.0.1 as "the public internet" and everything else as private.
  const guarded = createGuardedFetch({ undici, allowAddress: (address) => address === '127.0.0.1', allowPort: anyPort });
  const ok = await guarded(`http://127.0.0.1:${port}/hello`);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { path: '/hello' });
  await assert.rejects(guarded(`http://127.0.0.1:${port}/to-other-ip`), (err) => /127\.0\.0\.2/.test(cause(err)));
});

test('redirects to a hostname are resolved through the guarded lookup', async () => {
  const guarded = createGuardedFetch({ undici, allowAddress: (address) => address === '127.0.0.1' && false, allowPort: anyPort });
  await assert.rejects(guarded(`http://localhost:${port}/to-hostname`), (err) => /non-public address/.test(cause(err)));
});

test('requests identify themselves the way Node\'s own fetch does, unless the adapter says otherwise', async () => {
  const guarded = createGuardedFetch({ undici, allowAddress: (address) => address === '127.0.0.1', allowPort: anyPort });
  const url = `http://127.0.0.1:${port}/agent`;
  assert.deepEqual(await (await guarded(url)).json(), { agent: 'node' });
  assert.deepEqual(await (await guarded(url, { headers: { accept: 'application/json' } })).json(), { agent: 'node' });
  assert.deepEqual(await (await guarded(url, { headers: { 'User-Agent': 'opencli-test/1.0' } })).json(), { agent: 'opencli-test/1.0' });
  assert.deepEqual(await (await guarded(url, { headers: new Headers({ 'user-agent': 'from-headers/2' }) })).json(), { agent: 'from-headers/2' });
  assert.deepEqual(await (await guarded(new Request(url, { headers: { 'user-agent': 'from-request/3' } }))).json(), { agent: 'from-request/3' });
});
