'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pdfFixture } = require('./helpers/burst2-pdf');

for (const format of ['docx', 'xlsx', 'pptx']) {
  test(`PDF orchestration ${format} uses its own export filter and cleans virtual scratch storage`, async () => {
    const f = pdfFixture();
    const input = Buffer.from('synthetic Office bytes');
    const out = await f.api.toPdf(input, format);
    assert.ok(out.buffer.subarray(0, 5).equals(Buffer.from('%PDF-')));
    assert.equal(out.pages, 1);
    assert.ok(out.ms >= 0);
    assert.ok(out.queuedMs >= 0);
    const spawn = f.calls.find((c) => c[0] === 'spawn');
    assert.equal(spawn[1], 'synthetic-soffice');
    assert.equal(spawn[2][spawn[2].indexOf('--convert-to') + 1], f.api.exportFilter(format));
    assert.equal(spawn[2].at(-1), `/virtual/docmint-1/doc.${format}`);
    assert.equal(spawn[3].shell, undefined);
    assert.equal(spawn[3].env.LANG, 'C.UTF-8');
    assert.equal(spawn[3].env.LC_ALL, 'C.UTF-8');
    assert.equal(f.calls.find((c) => c[0] === 'writeFile')[2], input);
    assert.deepEqual(f.calls.find((c) => c[0] === 'rm'), ['rm', '/virtual/docmint-1', { recursive: true, force: true }]);
    assert.deepEqual(f.api.stats(), { active: 0, queued: 0, limit: 1 });
  });
}

for (const [label, readFile, code] of [
  ['missing output', async () => { throw new Error('synthetic ENOENT'); }, 'pdf_conversion_failed'],
  ['too short output', async () => Buffer.from('%PD'), 'pdf_conversion_failed'],
  ['wrong signature', async () => Buffer.from('not a PDF'), 'pdf_conversion_failed'],
]) {
  test(`PDF orchestration rejects ${label}, releases the slot and cleans scratch storage`, async () => {
    const f = pdfFixture({ readFile });
    await assert.rejects(f.api.toPdf(Buffer.from('fixture'), 'docx'), { status: 502, code });
    assert.equal(f.api.stats().active, 0);
    assert.equal(f.calls.filter((c) => c[0] === 'rm').length, 1);
  });
}

test('PDF orchestration releases the slot after an input write failure', async () => {
  const failure = new Error('synthetic disk error');
  const f = pdfFixture({ writeFile: async () => { throw failure; } });
  await assert.rejects(f.api.toPdf(Buffer.from('fixture'), 'docx'), (err) => err === failure);
  assert.equal(f.api.stats().active, 0);
  assert.equal(f.children.length, 0);
  assert.equal(f.calls.filter((c) => c[0] === 'rm').length, 1);
});

for (const [errorCode, expectedCode, expectedStatus] of [['ENOENT', 'pdf_not_available', 501], ['EACCES', 'EACCES', undefined]]) {
  test(`PDF orchestration handles a ${errorCode} spawn error without retaining its slot`, async () => {
    const f = pdfFixture({ spawn: (child) => process.nextTick(() => child.emit('error', Object.assign(new Error('synthetic spawn error'), { code: errorCode }))) });
    await assert.rejects(f.api.toPdf(Buffer.from('fixture'), 'docx'), { code: expectedCode, ...(expectedStatus ? { status: expectedStatus } : {}) });
    assert.equal(f.api.stats().active, 0);
  });
}

test('PDF orchestration rejects a nonzero converter exit with bounded diagnostics', async () => {
  const f = pdfFixture({ spawn: (child) => process.nextTick(() => {
    child.stdout.emit('data', Buffer.from('out'.repeat(1000)));
    child.stderr.emit('data', Buffer.from('err'.repeat(1000)));
    child.emit('close', 7);
  }) });
  await assert.rejects(f.api.toPdf(Buffer.from('fixture'), 'docx'), (err) => {
    assert.equal(err.status, 502);
    assert.equal(err.code, 'pdf_conversion_failed');
    assert.equal(err.details.stderr.length, 300);
    return true;
  });
  const entry = f.log.entries.find((e) => e.args[0] === 'pdf.soffice_nonzero');
  assert.equal(entry.args[1].stdout.length, 500);
  assert.equal(entry.args[1].stderr.length, 500);
  assert.equal(f.api.stats().active, 0);
});

test('PDF orchestration refuses unencrypted output when a synthetic password was requested', async () => {
  const f = pdfFixture();
  await assert.rejects(f.api.toPdf(Buffer.from('fixture'), 'docx', { password: 'synthetic-password' }), { code: 'pdf_encryption_failed' });
  assert.equal(f.api.stats().active, 0);
});

test('PDF orchestration returns encrypted output and logs only encryption status', async () => {
  const f = pdfFixture({ readFile: async () => Buffer.from('%PDF-1.7\n/Encrypt 1 0 R\n/Type /Page\n') });
  await f.api.toPdf(Buffer.from('fixture'), 'docx', { password: 'synthetic-password' });
  const event = f.log.entries.find((e) => e.args[0] === 'pdf.ok');
  assert.equal(event.args[1].encrypted, true);
  assert.ok(!JSON.stringify(f.log.entries).includes('synthetic-password'));
});

test('PDF orchestration removes only stale profile lock entries', async () => {
  const f = pdfFixture({ files: ['.~lock.fixture', '.lock', 'settings.xml', 'registrymodifications.xcu'] });
  await f.api.toPdf(Buffer.from('fixture'), 'docx');
  const removed = f.calls.filter((c) => c[0] === 'rmSync').map((c) => c[1]);
  assert.deepEqual(removed, ['/virtual/tmp/docmint-lo-profile/.~lock.fixture', '/virtual/tmp/docmint-lo-profile/.lock']);
});

test('PDF semaphore transfers its slot in FIFO order and rejects overflow before creating scratch storage', async () => {
  const f = pdfFixture({ spawn: () => {} });
  const first = f.api.toPdf(Buffer.from('first'), 'docx');
  await new Promise(setImmediate);
  const second = f.api.toPdf(Buffer.from('second'), 'xlsx');
  assert.deepEqual(f.api.stats(), { active: 1, queued: 1, limit: 1 });
  await assert.rejects(f.api.toPdf(Buffer.from('third'), 'pptx'), { status: 503, code: 'pdf_queue_full' });
  assert.equal(f.calls.filter((c) => c[0] === 'mkdtemp').length, 1);
  f.children[0].emit('close', 0);
  await first;
  await new Promise(setImmediate);
  assert.equal(f.children.length, 2);
  assert.equal(f.calls.filter((c) => c[0] === 'writeFile')[1][2].toString(), 'second');
  assert.deepEqual(f.api.stats(), { active: 1, queued: 0, limit: 1 });
  f.children[1].emit('close', 0);
  await second;
  assert.deepEqual(f.api.stats(), { active: 0, queued: 0, limit: 1 });
});

test('PDF converter timeout kills the synthetic child, releases its slot and reports 504', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = pdfFixture({ spawn: () => {} });
  const work = f.api.toPdf(Buffer.from('fixture'), 'docx', { timeoutMs: 100 });
  const rejected = assert.rejects(work, { status: 504, code: 'pdf_timeout' });
  await new Promise(setImmediate);
  t.mock.timers.tick(100);
  await rejected;
  assert.equal(f.calls.filter((c) => c[0] === 'kill').length, 1);
  assert.equal(f.api.stats().active, 0);
});

for (const [label, event, expected] of [
  ['successful', (child) => { child.stdout.emit('data', Buffer.from(' LibreOffice synthetic \n')); child.emit('close', 0); }, { available: true, version: 'LibreOffice synthetic' }],
  ['nonzero', (child) => child.emit('close', 1), { available: false, version: null }],
  ['missing', (child) => child.emit('error', new Error('synthetic missing converter')), { available: false, version: null }],
]) {
  test(`PDF probe reports a ${label} local executable`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = pdfFixture({ spawn: (child) => process.nextTick(() => event(child)) });
    assert.deepEqual(await f.api.probe(), expected);
    assert.deepEqual(f.calls[0][2], ['--version']);
    // Resetting the test clock disposes the implementation's pending timer.
  });
}

test('PDF probe returns unavailable on its ten-second deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = pdfFixture({ spawn: () => {} });
  const probing = f.api.probe();
  t.mock.timers.tick(10000);
  assert.deepEqual(await probing, { available: false, version: null });
  assert.equal(f.calls.filter((c) => c[0] === 'kill').length, 1);
});
