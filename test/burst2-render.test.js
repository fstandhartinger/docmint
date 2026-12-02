'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { load, logger } = require('./helpers/burst2-load');
const { ApiError } = require('../src/errors');
const { TemplateError } = require('../src/template/errors');
const { FORMATS } = require('../src/config');
const { makeContext } = require('../src/template/resolve');

function fixture(format = 'docx', options = {}) {
  const calls = [];
  const log = logger();
  const template = Buffer.from('synthetic template');
  const output = Buffer.from('synthetic rendered document');
  const render = options.render || (async (...args) => {
    calls.push(args);
    return { buffer: output, stats: { tags: 3, resolved: 2, parts: ['main'] } };
  });
  const renderer = {
    render,
    inspect: options.inspect || (async () => ({ parts: ['main'], tags: [{ name: 'name' }], fields: ['name'] })),
  };
  const dispatcher = load('src/render/index.js', {
    './detect': { detect: () => ({ format, ...(options.detect || {}) }) },
    './fields': { discover: options.discover || (async () => ({ fields: [{ name: 'name', type: 'string' }], sample_data: { name: 'Example' }, passes: 2 })) },
    '../template/resolve': { makeContext },
    '../template/errors': { TemplateError },
    '../errors': { ApiError },
    '../config': { FORMATS },
    '../log': log,
    './docx': renderer, './xlsx': renderer, './pptx': renderer,
  });
  return { dispatcher, template, output, calls, renderer, log };
}

for (const format of ['docx', 'xlsx', 'pptx']) {
  test(`dispatch ${format}: buffer, stats, MIME and extension reach the caller`, async () => {
    const f = fixture(format);
    const data = { name: 'Ada' };
    const out = await f.dispatcher.fill(f.template, data);
    assert.equal(out.buffer, f.output);
    assert.equal(out.format, format);
    assert.equal(out.outputExt, FORMATS[format].ext);
    assert.equal(out.outputMime, FORMATS[format].mime);
    assert.equal(f.calls[0][0], f.template);
    assert.equal(f.calls[0][1], data);
    assert.equal(out.stats.tags, 3);
    assert.ok(out.stats.ms >= 0);
    assert.deepEqual(out.warnings, []);
    const event = f.log.entries.find((e) => e.args[0] === 'fill.ok').args[1];
    assert.equal(event.in_bytes, f.template.length);
    assert.equal(event.out_bytes, f.output.length);
    assert.equal(event.parts, 1);
  });

  test(`dispatch ${format}: macro extension and warning are retained`, async () => {
    const f = fixture(format, { detect: { macroEnabled: true, macroExt: `${format.slice(0, -1)}m`, macroMime: 'synthetic/macro' } });
    const out = await f.dispatcher.fill(f.template, {});
    assert.equal(out.outputExt, `${format.slice(0, -1)}m`);
    assert.equal(out.outputMime, 'synthetic/macro');
    assert.deepEqual(out.warnings.map((w) => w.code), ['macros_not_preserved']);
  });

  test(`inspect ${format}: flat names and typed discovery stay separate`, async () => {
    let replay;
    const f = fixture(format, { discover: async (fn) => {
      replay = await fn({ name: 'Probe' }, { onMissing: 'empty' });
      return { fields: [{ name: 'name', type: 'string' }], sample_data: { name: 'Example' }, passes: 2 };
    } });
    const out = await f.dispatcher.inspect(f.template);
    assert.equal(replay.buffer, f.output);
    assert.deepEqual(f.calls[0][1], { name: 'Probe' });
    assert.deepEqual(f.calls[0][2], { onMissing: 'empty' });
    assert.deepEqual(out, { format, parts: ['main'], tags: [{ name: 'name' }], names: ['name'],
      fields: [{ name: 'name', type: 'string' }], sample_data: { name: 'Example' } });
  });
}

for (const [label, data] of [['null', null], ['undefined', undefined]]) {
  test(`dispatch normalizes ${label} data to an empty object`, async () => {
    const f = fixture();
    await f.dispatcher.fill(f.template, data);
    assert.deepEqual(f.calls[0][1], {});
  });
}

for (const [label, data] of [['array', []], ['string', 'Ada'], ['boolean', false], ['number', 7]]) {
  test(`dispatch refuses ${label} data before rendering`, async () => {
    const f = fixture();
    await assert.rejects(f.dispatcher.fill(f.template, data), (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.code, 'bad_data');
      assert.equal(err.docs, '/docs#data');
      assert.ok(err.hint);
      return true;
    });
    assert.equal(f.calls.length, 0);
  });
}

for (const code of ['missing_field', 'formatter_type', 'section_unclosed']) {
  test(`dispatch translates ${code} TemplateError to 422 without losing field context`, async () => {
    const original = new TemplateError(code, 'Synthetic template problem', {
      field: 'customer.name', location: 'main.xml:12', available: ['customer.title'], hint: 'Supply name',
    });
    const f = fixture('xlsx', { render: async () => { throw original; } });
    await assert.rejects(f.dispatcher.fill(f.template, {}), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 422);
      assert.equal(err.code, code);
      assert.equal(err.message, original.message);
      assert.equal(err.hint, 'Supply name');
      assert.equal(err.docs, '/docs#errors');
      assert.deepEqual(err.details, { field: 'customer.name', location: 'main.xml:12', available: ['customer.title'], format: 'xlsx' });
      return true;
    });
  });
}

test('dispatch forwards rendering options and constructs a fresh context per request', async () => {
  const f = fixture();
  const log = logger();
  const opts = { locale: 'de-DE', timezone: 'Europe/Berlin', currency: 'EUR', onMissing: 'keep', strictScope: true,
    images: { logo: { base64: 'Zg==' } }, now: '2026-01-02T03:04:05Z', log };
  await f.dispatcher.fill(f.template, {}, opts);
  await f.dispatcher.fill(f.template, {}, opts);
  for (const [key, value] of Object.entries(opts)) assert.equal(f.calls[0][2][key], value);
  assert.notEqual(f.calls[0][2].ctx, f.calls[1][2].ctx);
  assert.equal(f.calls[0][2].ctx.locale, 'de-DE');
  assert.equal(f.calls[0][2].ctx.onMissing, 'keep');
  assert.equal(f.calls[0][2].ctx.strictScope, true);
  assert.equal(log.entries.filter((e) => e.args[0] === 'fill.ok').length, 2);
  assert.equal(f.log.entries.length, 0);
  assert.equal(Object.hasOwn(opts, 'ctx'), false);
});

test('dispatch merges context and renderer warnings without mutating either array', async () => {
  const first = { code: 'missing_value' };
  const second = { code: 'layout_notice' };
  const rendererWarnings = Object.freeze([second]);
  let contextWarnings;
  const f = fixture('docx', { render: async (buffer, data, { ctx }) => {
    contextWarnings = ctx.warnings.list;
    contextWarnings.push(first);
    return { buffer, warnings: rendererWarnings };
  } });
  const out = await f.dispatcher.fill(f.template, {});
  assert.deepEqual(out.warnings, [first, second]);
  assert.deepEqual(contextWarnings, [first]);
  assert.deepEqual(rendererWarnings, [second]);
});

test('dispatch preserves an intentional ApiError by identity', async () => {
  const original = new ApiError(413, 'synthetic_limit', 'Over synthetic limit');
  const f = fixture('docx', { render: async () => { throw original; } });
  await assert.rejects(f.dispatcher.fill(f.template, {}), (err) => err === original);
  assert.equal(f.log.entries.length, 0);
});

test('dispatch maps unexpected renderer exceptions to render_failed with one error log', async () => {
  const failure = new Error('synthetic failure');
  const f = fixture('pptx', { render: async () => { throw failure; } });
  await assert.rejects(f.dispatcher.fill(f.template, {}), { status: 500, code: 'render_failed' });
  assert.equal(f.log.entries.length, 1);
  assert.equal(f.log.entries[0].args[1].err, failure);
});

test('unsupported detected formats receive the format_unsupported error', async () => {
  const f = fixture('odt');
  await assert.rejects(f.dispatcher.fill(f.template, {}), { status: 415, code: 'format_unsupported' });
});

test('missing renderer dependency receives format_not_available and a deployment hint', () => {
  const log = logger();
  const dispatcher = load('src/render/index.js', {
    './detect': {}, './fields': {}, '../template/resolve': {}, '../template/errors': { TemplateError },
    '../errors': { ApiError }, '../config': { FORMATS }, '../log': log,
  });
  assert.throws(() => dispatcher.rendererFor('docx'), { status: 501, code: 'format_not_available' });
  assert.equal(log.entries[0].args[0], 'render.renderer_missing');
});

test('inspect degrades discovery failure to an empty typed result and logs once', async () => {
  const f = fixture('docx', { discover: async () => { throw new Error('synthetic discovery fault'); } });
  const out = await f.dispatcher.inspect(f.template);
  assert.deepEqual(out.names, ['name']);
  assert.deepEqual(out.fields, []);
  assert.deepEqual(out.sample_data, {});
  assert.equal(f.log.entries[0].args[0], 'inspect.discover_failed');
});

test('inspect forwards a renderer inspection failure without hiding it', async () => {
  const failure = new Error('synthetic malformed package');
  const f = fixture('docx', { inspect: async () => { throw failure; } });
  await assert.rejects(f.dispatcher.inspect(f.template), (err) => err === failure);
  assert.equal(f.log.entries.length, 0);
});
