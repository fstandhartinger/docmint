'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { transport, receipt } = require('./helpers/burst2-transport');

// Address strings are classified locally. No socket or real resolver is used.
for (const address of [
  '0.1.2.3', '10.255.0.1', '127.0.0.1', '169.254.1.1', '172.16.0.1', '172.31.255.254',
  '192.168.10.1', '100.64.0.1', '100.127.255.254', '198.18.0.1', '198.19.255.254',
  '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fc00::1', 'fd12::1',
  '::ffff:10.0.0.1', '::ffff:127.0.0.1', '::ffff:169.254.1.1', 'not-an-address', '',
]) {
  test(`address policy treats ${address || '(empty)'} as private or unknown`, () => {
    assert.equal(transport().isPrivateAddress(address), true);
  });
}
for (const address of [
  '8.8.8.8', '93.184.216.34', '172.15.255.254', '172.32.0.1', '100.63.255.254',
  '100.128.0.1', '198.17.255.254', '198.20.0.1', '223.255.255.254',
  '2001:4860:4860::8888', '2606:4700:4700::1111',
]) {
  test(`address policy accepts public ${address}`, () => {
    assert.equal(transport().isPrivateAddress(address), false);
  });
}

for (const host of ['localhost', 'LOCALHOST', 'localhost.localdomain', 'metadata.google.internal', '127.1', '2130706433', '[::1]']) {
  test(`URL policy rejects local host spelling ${host} before DNS`, async () => {
    const api = transport();
    await assert.rejects(api.assertPublicUrl(`https://${host}/hook`), { code: 'private_address_blocked' });
    assert.equal(api.lookups.length, 0);
  });
}
for (const url of ['garbage', '', 'https://[', 'https://']) {
  test(`URL policy identifies malformed ${JSON.stringify(url)}`, async () => {
    await assert.rejects(transport().assertPublicUrl(url, 'target'), (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.code, 'invalid_url');
      assert.match(err.message, /target/);
      assert.equal(err.docs, '/docs#async');
      return true;
    });
  });
}
for (const scheme of ['ftp', 'file', 'data', 'javascript']) {
  test(`URL policy rejects the ${scheme} scheme even in private-network test mode`, async () => {
    await assert.rejects(transport({ allowPrivateNetwork: true }).assertPublicUrl(`${scheme}://fixture/hook`), { code: 'unsupported_url_scheme' });
  });
}
for (const addresses of [[], ['10.0.0.1'], ['93.184.216.34', '10.0.0.1'], ['2001:4860::1', '::1']]) {
  test(`URL policy refuses empty or mixed DNS answers ${JSON.stringify(addresses)}`, async () => {
    const api = transport({ addresses });
    await assert.rejects(api.assertPublicUrl('https://receiver.example.test/hook'), { code: 'private_address_blocked' });
    assert.deepEqual(api.lookups, [['receiver.example.test', { all: true }]]);
  });
}

test('URL policy accepts all-public dual-stack DNS and preserves path and query', async () => {
  const api = transport({ addresses: ['93.184.216.34', '2001:4860::1'] });
  const out = await api.assertPublicUrl('https://receiver.example.test/hook?q=1');
  assert.ok(out instanceof URL);
  assert.equal(out.href, 'https://receiver.example.test/hook?q=1');
});

test('URL policy translates resolver failure without exposing the resolver message', async () => {
  const api = transport({ lookup: async () => { throw new Error('synthetic resolver detail'); } });
  await assert.rejects(api.assertPublicUrl('https://receiver.example.test'), (err) => {
    assert.equal(err.code, 'dns_failed');
    assert.ok(!err.message.includes('synthetic resolver detail'));
    return true;
  });
});

test('URL policy accepts a public literal without asking DNS', async () => {
  const api = transport();
  assert.equal((await api.assertPublicUrl('https://8.8.8.8/hook')).hostname, '8.8.8.8');
  assert.equal(api.lookups.length, 0);
});

test('private-network test override skips resolution', async () => {
  const api = transport({ allowPrivateNetwork: true });
  assert.equal((await api.assertPublicUrl('http://127.0.0.1/hook')).hostname, '127.0.0.1');
  assert.equal(api.lookups.length, 0);
});

for (const status of [200, 202, 204, 299, 400, 404, 429, 500, 503]) {
  test(`transport returns a bounded receipt for HTTP ${status}`, async (t) => {
    let options;
    let cancelled = 0;
    t.mock.method(global, 'fetch', async (url, opts) => {
      assert.equal(url, 'https://receiver.example.test/hook');
      options = opts;
      return receipt(status, null, async () => { cancelled++; });
    });
    const out = await transport().postJson('https://receiver.example.test/hook', { body: '{"test":true}', headers: { 'X-Synthetic': 'yes' } });
    assert.deepEqual(out, { ok: status < 300, status, url: 'https://receiver.example.test/hook', error: status < 300 ? null : `HTTP ${status}` });
    assert.equal(options.method, 'POST');
    assert.equal(options.body, '{"test":true}');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers['X-Synthetic'], 'yes');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(cancelled, 1);
  });
}

for (const status of [301, 302, 303, 307, 308]) {
  test(`transport retains POST body and headers after HTTP ${status}`, async (t) => {
    const calls = [];
    t.mock.method(global, 'fetch', async (url, options) => {
      calls.push({ url, options });
      return calls.length === 1 ? receipt(status, '/final') : receipt(204);
    });
    const api = transport();
    const headers = { 'X-Synthetic-Signature': 'fixture-signature' };
    const result = await api.postJson('https://receiver.example.test/start', { body: 'unchanged', headers });
    assert.equal(result.url, 'https://receiver.example.test/final');
    assert.equal(result.ok, true);
    assert.equal(api.lookups.length, 2);
    assert.equal(calls.length, 2);
    for (const { options } of calls) {
      assert.equal(options.method, 'POST');
      assert.equal(options.body, 'unchanged');
      assert.equal(options.headers, headers);
    }
    assert.equal(calls[0].options.signal, calls[1].options.signal);
  });
}

test('transport revalidates a redirect before making a second fetch', async (t) => {
  let fetched = 0;
  t.mock.method(global, 'fetch', async () => { fetched++; return receipt(302, 'http://127.0.0.1/next'); });
  const result = await transport().postJson('https://receiver.example.test/start');
  assert.equal(result.ok, false);
  assert.equal(result.status, null);
  assert.match(result.error, /private address/);
  assert.equal(fetched, 1);
});

test('transport checks updated DNS answers on the same host after a redirect', async (t) => {
  let lookups = 0;
  let fetched = 0;
  const api = transport({ lookup: async () => [{ address: ++lookups === 1 ? '93.184.216.34' : '10.0.0.1' }] });
  t.mock.method(global, 'fetch', async () => { fetched++; return receipt(307, '/next'); });
  const result = await api.postJson('https://receiver.example.test/start');
  assert.equal(result.ok, false);
  assert.equal(lookups, 2);
  assert.equal(fetched, 1);
});

test('transport stops after the documented three redirects', async (t) => {
  let fetched = 0;
  t.mock.method(global, 'fetch', async () => { fetched++; return receipt(307, '/again'); });
  const api = transport();
  const result = await api.postJson('https://receiver.example.test/start');
  assert.equal(fetched, 4);
  assert.equal(api.MAX_REDIRECTS, 3);
  assert.equal(result.error, 'more than 3 redirects');
  assert.equal(result.status, 307);
});

test('transport returns an error receipt for malformed redirect Location', async (t) => {
  t.mock.method(global, 'fetch', async () => receipt(302, 'https://['));
  const result = await transport().postJson('https://receiver.example.test/start');
  assert.equal(result.ok, false);
  assert.equal(result.error, 'redirect Location is not a usable URL');
});

test('transport handles a redirect without Location as a terminal HTTP response', async (t) => {
  t.mock.method(global, 'fetch', async () => receipt(302));
  const result = await transport().postJson('https://receiver.example.test/start');
  assert.equal(result.error, 'HTTP 302');
});

test('transport bounds fetch failure details to 200 characters', async (t) => {
  t.mock.method(global, 'fetch', async () => { throw new Error('x'.repeat(500)); });
  const result = await transport().postJson('https://receiver.example.test/hook');
  assert.equal(result.ok, false);
  assert.equal(result.status, null);
  assert.equal(result.error, 'x'.repeat(200));
});

test('transport ignores rejected response-body cleanup promises', async (t) => {
  t.mock.method(global, 'fetch', async () => receipt(204, null, async () => { throw new Error('synthetic cleanup failure'); }));
  const result = await transport().postJson('https://receiver.example.test/hook');
  assert.equal(result.ok, true);
  await Promise.resolve();
});

test('transport skips fetch entirely when initial DNS validation fails', async (t) => {
  t.mock.method(global, 'fetch', async () => assert.fail('must not fetch'));
  const result = await transport({ lookup: async () => { throw new Error('synthetic DNS failure'); } }).postJson('https://receiver.example.test/hook');
  assert.equal(result.ok, false);
  assert.match(result.error, /Could not resolve/);
});
