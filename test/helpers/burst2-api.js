'use strict';

const assert = require('node:assert/strict');
const { load, logger, response } = require('./burst2-load');
const { config, FORMATS, PLANS } = require('../../src/config');
const errors = require('../../src/errors');

function apiFixture({ query, jobs = {}, pdf = {}, config: overrides = {}, authenticate } = {}) {
  const routes = new Map();
  const router = {};
  for (const method of ['get', 'post', 'put', 'delete']) {
    router[method] = (path, ...handlers) => routes.set(`${method} ${path}`, handlers.flat(Infinity));
  }
  const account = { id: 41, plan: 'pro', credits_used: 3, credits_limit: 20, period_start: '2026-03-01T00:00:00Z' };
  const calls = [];
  const log = logger();
  const cfg = { ...config, ...overrides };
  const api = load('src/api.js', {
    express: { Router: () => router },
    './config': { config: cfg, FORMATS, PLANS, planPriceId: () => null },
    './errors': errors,
    './db': { query: async (...args) => { calls.push(args); return query ? query(...args) : { rows: [] }; } },
    './auth': { authenticate: authenticate || (async () => account) },
    './ratelimit': { rateLimit: (req, res, next) => next() },
    './capabilities': { formatterNames: () => ['upper'], imageCapabilities: () => ({ supported: ['png'] }), pdfPasswordCapability: () => ({ supported: true }) },
    './templates': {}, './render': {}, './pdf': { probe: async () => ({ available: true }), ...pdf },
    './input': {}, './log': log, './billing': {}, './batch': { BATCH_FIELDS: [] }, './jobs': jobs,
    './net': {}, './usage': { recordUsage: async () => assert.fail('read-only handler must not write usage') },
  });
  async function invoke(method, path, input = {}) {
    const req = { query: {}, params: {}, log, protocol: 'https', get: (name) => name === 'host' ? 'api.example.test' : '', ...input };
    const res = response();
    const handlers = routes.get(`${method} ${path}`);
    assert.ok(handlers, `registered route ${method} ${path}`);
    async function run(index) {
      if (index >= handlers.length) return;
      let nextResult;
      await handlers[index](req, res, (error) => {
        if (error) throw error;
        nextResult = run(index + 1);
      });
      await nextResult;
    }
    await run(0);
    return { req, res };
  }
  return { api, invoke, calls, cfg, account, log };
}

module.exports = { apiFixture };
