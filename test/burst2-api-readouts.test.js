'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { apiFixture } = require('./helpers/burst2-api');
const { ApiError } = require('../src/errors');

for (const [plan, name, price] of [['free', 'Free', 0], ['starter', 'Starter', 9], ['pro', 'Pro', 29], ['scale', 'Scale', 99]]) {
  test(`usage readout reports the ${plan} plan and account-specific counters`, async () => {
    const rows = [{ kind: 'render', format: 'docx', output: 'document', ok: true, n: 2, credits: 2, avg_ms: 10 }];
    const f = apiFixture({ query: async () => ({ rows }) });
    f.account.plan = plan;
    const { res } = await f.invoke('get', '/usage');
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { plan: { id: plan, name, price_usd: price }, credits: { used: 3, limit: 20, remaining: 17 },
      period_start: '2026-03-01T00:00:00Z', breakdown: rows });
    assert.deepEqual(f.calls[0][1], [41]);
    assert.match(f.calls[0][0], /WHERE account_id = \$1/);
    assert.match(f.calls[0][0], /date_trunc\('month', now\(\) AT TIME ZONE 'UTC'\) AT TIME ZONE 'UTC'/);
  });
}

test('usage readout accepts an empty monthly aggregate', async () => {
  const f = apiFixture();
  f.account.credits_used = 20;
  const { res } = await f.invoke('get', '/usage');
  assert.deepEqual(res.body.breakdown, []);
  assert.equal(res.body.credits.remaining, 0);
});

test('usage readout uses the dashboard account without bearer authentication', async () => {
  const f = apiFixture({ authenticate: async () => assert.fail('dashboard identity should be reused') });
  const dashboardAccount = { ...f.account, id: 72 };
  const { req } = await f.invoke('get', '/usage', { dashboardAccount });
  assert.equal(req.account, dashboardAccount);
  assert.deepEqual(f.calls[0][1], [72]);
});

test('usage readout rejects missing authentication before touching the database', async () => {
  const failure = new ApiError(401, 'missing_api_key', 'Synthetic missing credential');
  const f = apiFixture({ authenticate: async () => { throw failure; } });
  await assert.rejects(f.invoke('get', '/usage'), (err) => err === failure);
  assert.equal(f.calls.length, 0);
});

test('usage readout propagates database errors to the router error boundary', async () => {
  const failure = new Error('synthetic aggregate unavailable');
  const f = apiFixture({ query: async () => { throw failure; } });
  await assert.rejects(f.invoke('get', '/usage'), (err) => err === failure);
});

for (const available of [true, false]) {
  test(`capabilities readout publishes the current PDF availability ${available}`, async () => {
    const f = apiFixture({ pdf: { probe: async () => ({ available }) }, authenticate: async () => assert.fail('capabilities is public') });
    const { res } = await f.invoke('get', '/capabilities');
    assert.equal(res.body.pdf.available, available);
    assert.equal(res.body.pdf.engine, available ? 'libreoffice' : null);
    assert.deepEqual(res.body.formatters, ['upper']);
    assert.deepEqual(res.body.images, { supported: ['png'] });
    assert.deepEqual(res.body.pdf.password_protection, { supported: true });
    assert.deepEqual(res.body.formats.map((f) => f.id), ['docx', 'xlsx', 'pptx']);
    assert.equal(f.calls.length, 0);
  });
}

test('capabilities readout reflects configured limits and worker settings', async () => {
  const f = apiFixture({ config: { maxBatchItems: 7, maxStoredFileBytes: 123, jobsWorker: false,
    allowPrivateNetwork: true, jobWebhookAttempts: 8, maxConcurrentPdf: 2 } });
  const { res } = await f.invoke('get', '/capabilities');
  assert.equal(res.body.limits.max_batch_items, 7);
  assert.equal(res.body.limits.max_stored_file_bytes, 123);
  assert.equal(res.body.async.worker, false);
  assert.equal(res.body.async.webhook_requires_public_url, false);
  assert.equal(res.body.async.webhook_attempts, 8);
  assert.equal(res.body.pdf.concurrency, 2);
});

test('capabilities readout forwards a failed local PDF probe', async () => {
  const failure = new Error('synthetic probe failed');
  const f = apiFixture({ pdf: { probe: async () => { throw failure; } } });
  await assert.rejects(f.invoke('get', '/capabilities'), (err) => err === failure);
});

test('job listing expands stored paths using configured public URL and strips internal path fields', async () => {
  const files = Object.freeze([Object.freeze({ path: '/f/synthetic', filename: 'report.docx' })]);
  const job = Object.freeze({ id: 'job-synthetic', result: Object.freeze({ files, items: 1 }) });
  const f = apiFixture({ jobs: { list: async (accountId, limit) => {
    assert.equal(accountId, 41);
    assert.equal(limit, '5');
    return [job];
  } }, config: { publicUrl: 'https://public.example.test' } });
  const { res } = await f.invoke('get', '/jobs', { query: { limit: '5' } });
  assert.deepEqual(res.body.jobs, [{ id: 'job-synthetic', result: { files: [{ filename: 'report.docx', url: 'https://public.example.test/f/synthetic' }], items: 1 } }]);
  assert.equal(job.result.files[0].path, '/f/synthetic');
});

for (const [label, job] of [['pending', { id: 'x', result: null }], ['legacy result', { id: 'x', result: { summary: 1 } }]]) {
  test(`job readout preserves a ${label} job without files`, async () => {
    const f = apiFixture({ jobs: { get: async (accountId, id) => {
      assert.equal(accountId, 41);
      assert.equal(id, '7');
      return job;
    } } });
    const { res } = await f.invoke('get', '/jobs/:id', { params: { id: 7 } });
    assert.equal(res.body, job);
  });
}

for (const [label, headers, protocol, expected] of [
  ['request host', { host: 'api.example.test' }, 'http', 'http://api.example.test/f/x'],
  ['proxy host', { 'x-forwarded-host': 'proxy.example.test', 'x-forwarded-proto': 'https', host: 'internal.test' }, 'http', 'https://proxy.example.test/f/x'],
  ['default scheme', { host: 'api.example.test' }, undefined, 'https://api.example.test/f/x'],
  ['no host', {}, 'https', '/f/x'],
]) {
  test(`stored URL expansion uses ${label}`, () => {
    const f = apiFixture({ config: { publicUrl: '' } });
    assert.equal(f.api.absoluteUrl({ protocol, get: (name) => headers[name] }, '/f/x'), expected);
  });
}

test('job readout forwards an account-scoped not-found error', async () => {
  const failure = new ApiError(404, 'job_not_found', 'Synthetic job absent');
  const f = apiFixture({ jobs: { get: async () => { throw failure; } } });
  await assert.rejects(f.invoke('get', '/jobs/:id', { params: { id: 'missing' } }), (err) => err === failure);
});
