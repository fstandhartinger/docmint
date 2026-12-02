'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { load, logger, response } = require('./helpers/burst2-load');

function fixture({ key = 'synthetic-owner', query, visitReport } = {}) {
  const calls = [];
  const visits = [];
  const log = logger();
  const api = load('src/analytics.js', {
    './db': { query: async (...args) => { calls.push(args); return query ? query(...args) : { rows: [] }; } },
    './log': log,
    './visit-stats': { visitReport: async (...args) => {
      visits.push(args);
      return visitReport ? visitReport(...args) : { days: [] };
    } },
  }, { process: { env: { OWNER_ANALYTICS_KEY: key } } });
  return { api, calls, visits, log };
}

function request({ method = 'GET', path = '/docs', accept = 'text/html', ua = 'Mozilla/5.0', owner = '', days } = {}) {
  const headers = { accept, 'user-agent': ua, 'x-owner-key': owner };
  return { method, path, query: { days }, get: (name) => headers[name.toLowerCase()] };
}

for (const kind of ['page_view', 'signup', 'trial_start', 'paid_conversion']) {
  test(`analytics ${kind} increments exactly one UTC aggregate without request data`, async () => {
    const f = fixture();
    await f.api.increment(kind);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0][1], [kind]);
    assert.match(f.calls[0][0], /AT TIME ZONE 'UTC'/);
    assert.match(f.calls[0][0], /ON CONFLICT \(day, kind\) DO UPDATE/);
    assert.equal(f.log.entries.length, 0);
  });
}

for (const kind of ['unknown', '', null]) {
  test(`analytics refuses unsupported kind ${JSON.stringify(kind)} without querying`, async () => {
    const f = fixture();
    await f.api.increment(kind);
    assert.equal(f.calls.length, 0);
    assert.equal(f.log.entries[0].args[0], 'analytics.unknown_kind');
  });
}

test('analytics increment swallows a failed database statement and logs its kind', async () => {
  const failure = new Error('synthetic unavailable DB');
  const f = fixture({ query: async () => { throw failure; } });
  await f.api.increment('page_view');
  assert.equal(f.log.entries[0].args[0], 'analytics.increment_failed');
  assert.equal(f.log.entries[0].args[1].kind, 'page_view');
  assert.equal(f.log.entries[0].args[1].err, failure);
});

for (const [label, opts, expected] of [
  ['GET HTML', {}, true], ['HEAD HTML', { method: 'HEAD' }, true],
  ['POST HTML', { method: 'POST' }, false], ['unlisted path', { path: '/dashboard' }, false],
  ['missing accept', { accept: null }, false],
  ['empty accept', { accept: '' }, false], ['JSON accept', { accept: 'application/json' }, false],
  ['uppercase accept', { accept: 'TEXT/HTML' }, true], ['missing UA', { ua: '' }, true],
  ['agent UA', { ua: 'DocMint-QA/1.0' }, false], ['docs trailing slash', { path: '/docs/' }, false],
]) {
  test(`analytics page-view filter: ${label}`, () => {
    assert.equal(fixture().api.isPageView(request(opts)), expected);
  });
}

test('analytics middleware schedules a count and always invokes next once', async () => {
  const f = fixture();
  let next = 0;
  f.api.countPageView(request(), {}, () => { next++; });
  await Promise.resolve();
  assert.equal(next, 1);
  assert.equal(f.calls.length, 1);
});

test('analytics middleware lets non-page traffic pass without a database call', () => {
  const f = fixture();
  let next = 0;
  f.api.countPageView(request({ path: '/v1/render' }), {}, () => { next++; });
  assert.equal(next, 1);
  assert.equal(f.calls.length, 0);
});

test('analytics middleware catches malformed request metadata and uses the request logger', () => {
  const f = fixture();
  const log = logger();
  let next = 0;
  f.api.countPageView({ method: 'GET', path: '/docs', log, get: () => { throw new Error('synthetic getter failure'); } }, {}, () => { next++; });
  assert.equal(next, 1);
  assert.equal(log.entries[0].args[0], 'analytics.page_view_failed');
  assert.equal(f.log.entries.length, 0);
});

test('analytics middleware also contains metadata failures without a request logger', () => {
  const f = fixture();
  let next = 0;
  f.api.countPageView({ method: 'GET', path: '/docs', get: () => { throw new Error('synthetic failure'); } }, {}, () => { next++; });
  assert.equal(next, 1);
  assert.equal(f.log.entries[0].args[0], 'analytics.page_view_failed');
});

for (const [label, key, supplied] of [
  ['unconfigured', '', ''], ['missing', 'synthetic-owner', ''],
  ['same-length mismatch', 'synthetic-owner', 'synthetic-wrong'],
  ['different length', 'synthetic-owner', 'wrong'], ['case mismatch', 'synthetic-owner', 'SYNTHETIC-OWNER'],
]) {
  test(`owner readout conceals the route for ${label} credentials`, async () => {
    const f = fixture({ key });
    const res = response();
    await f.api.ownerReadout(request({ owner: supplied }), res);
    assert.equal(res.statusCode, 404);
    assert.equal(res.contentType, 'text/plain');
    assert.equal(res.body, 'Not found');
    assert.equal(f.calls.length, 0);
    assert.equal(f.visits.length, 0);
  });
}

test('owner readout combines legacy counters with visit aggregates and forwards the days option', async () => {
  const rows = [{ day: '2026-03-14', kind: 'page_view', n: 4 }];
  const f = fixture({ query: async () => ({ rows }), visitReport: async (query, days) => {
    assert.equal(days, '14');
    await query('SELECT synthetic', [14]);
    return { visitors: 8 };
  } });
  const res = response();
  await f.api.ownerReadout(request({ owner: 'synthetic-owner', days: '14' }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { days: rows, stats: { visitors: 8 } });
  assert.match(f.calls[0][0], /day::text AS day/);
  assert.match(f.calls[0][0], /ORDER BY day DESC, kind ASC/);
  assert.deepEqual(f.calls[1], ['SELECT synthetic', [14]]);
});

test('owner readout compares UTF-8 bytes consistently for a synthetic Unicode credential', async () => {
  const f = fixture({ key: 'synthetic-Ä' });
  const res = response();
  await f.api.ownerReadout(request({ owner: 'synthetic-Ä' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(f.visits.length, 1);
});

for (const failureStage of ['query', 'visitReport']) {
  test(`owner readout reports analytics_unavailable after ${failureStage} failure`, async () => {
    const fail = async () => { throw new Error('synthetic internal details'); };
    const f = fixture({ [failureStage]: fail });
    const res = response();
    await f.api.ownerReadout(request({ owner: 'synthetic-owner' }), res);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: { code: 'analytics_unavailable' } });
    assert.equal(f.log.entries[0].args[0], 'analytics.readout_failed');
  });
}

test('analytics mount registers the counting middleware before the owner route', () => {
  const f = fixture();
  const calls = [];
  f.api.mount({ use: (...args) => calls.push(['use', ...args]), get: (...args) => calls.push(['get', ...args]) });
  assert.deepEqual(calls, [['use', f.api.countPageView], ['get', '/internal/analytics', f.api.ownerReadout]]);
});
