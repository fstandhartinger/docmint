'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { strictXfail } = require('./helpers/burst2-xfail');
const { transport } = require('./helpers/burst2-transport');
const { pdfFixture } = require('./helpers/burst2-pdf');

test('D2-1: the full IPv6 link-local prefix is classified as private', () => {
  const api = transport();
  assert.deepEqual(['fe80::1', 'fe81::1', 'fea0::1', 'febf::1'].map(api.isPrivateAddress), [true, true, true, true]);
  assert.deepEqual(['fec0::1', 'ff02::1', '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::', '::7f00:1', '::ffff:a9fe:a9fe'].map(api.isPrivateAddress), [true, true, true, true, true, true]);
  assert.deepEqual(['2606:4700::6810:84e5', '::ffff:808:808'].map(api.isPrivateAddress), [false, false]);
});

test('D2-2: a scratch-directory creation failure releases the acquired PDF slot', async () => {
  const failure = new Error('synthetic ENOSPC');
  const f = pdfFixture({ mkdtemp: async () => { throw failure; } });
  await assert.rejects(f.api.toPdf(Buffer.from('fixture'), 'docx'), (error) => error === failure);
  assert.equal(f.api.stats().active, 0);
});

test('D2-3: a completed PDF probe disposes its pending timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = pdfFixture();
  assert.deepEqual(await f.api.probe(), { available: true, version: null });
  t.mock.timers.tick(10000);
  assert.equal(f.calls.filter((call) => call[0] === 'kill').length, 0);
});

test('strict expected-failure adapter rejects an unexpected pass', async () => {
  await assert.rejects(strictXfail({ diagnostic() {} }, 'synthetic harness self-check', async () => {}),
    (error) => error instanceof assert.AssertionError && error.message.startsWith('XPASS'));
});

test('strict expected-failure adapter propagates unrelated runtime failures', async () => {
  const failure = new TypeError('synthetic harness self-check');
  await assert.rejects(strictXfail({ diagnostic() {} }, 'synthetic harness self-check', async () => { throw failure; }),
    (error) => error === failure);
});
