'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { strictXfail } = require('./helpers/burst2-xfail');
const { transport } = require('./helpers/burst2-transport');
const { pdfFixture } = require('./helpers/burst2-pdf');

test('XFAIL D2-1: the full IPv6 link-local prefix should be classified as private', async (t) => {
  await strictXfail(t, 'D2-1', () => {
    const api = transport();
    assert.deepEqual(['fe81::1', 'fea0::1', 'febf::1'].map(api.isPrivateAddress), [true, true, true]);
  });
});

test('XFAIL D2-2: a scratch-directory creation failure should release the acquired PDF slot', async (t) => {
  const failure = new Error('synthetic ENOSPC');
  const f = pdfFixture({ mkdtemp: async () => { throw failure; } });
  await assert.rejects(f.api.toPdf(Buffer.from('fixture'), 'docx'), (error) => error === failure);
  await strictXfail(t, 'D2-2', () => assert.equal(f.api.stats().active, 0));
});

test('XFAIL D2-3: a completed PDF probe should dispose its pending timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = pdfFixture();
  assert.deepEqual(await f.api.probe(), { available: true, version: null });
  t.mock.timers.tick(10000);
  await strictXfail(t, 'D2-3', () => assert.equal(f.calls.filter((call) => call[0] === 'kill').length, 0));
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
