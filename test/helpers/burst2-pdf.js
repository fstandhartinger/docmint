'use strict';

const { EventEmitter } = require('node:events');
const { load, logger } = require('./burst2-load');
const { ApiError } = require('../../src/errors');

function pdfFixture({ mkdtemp, writeFile, readFile, spawn, maxConcurrentPdf = 1, pdfQueueLimit = 1, files = [] } = {}) {
  const calls = [];
  const children = [];
  const log = logger();
  let serial = 0;
  const spawnDouble = (bin, argv, options) => {
    calls.push(['spawn', bin, argv, options]);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => { calls.push(['kill']); return true; };
    children.push(child);
    if (spawn) spawn(child, argv);
    else process.nextTick(() => child.emit('close', 0));
    return child;
  };
  const api = load('src/pdf.js', {
    'node:child_process': { spawn: spawnDouble },
    'node:fs/promises': {
      mkdtemp: async (...args) => { calls.push(['mkdtemp', ...args]); return mkdtemp ? mkdtemp(...args) : `/virtual/docmint-${++serial}`; },
      writeFile: async (...args) => { calls.push(['writeFile', ...args]); if (writeFile) return writeFile(...args); },
      readFile: async (...args) => { calls.push(['readFile', ...args]); return readFile ? readFile(...args) : Buffer.from('%PDF-1.7\n/Type /Page\n'); },
      rm: async (...args) => { calls.push(['rm', ...args]); },
    },
    'node:fs': { readdirSync: () => files, rmSync: (...args) => { calls.push(['rmSync', ...args]); } },
    'node:os': { tmpdir: () => '/virtual/tmp' },
    './config': { config: { maxConcurrentPdf, pdfQueueLimit, sofficeBin: 'synthetic-soffice', pdfTimeoutMs: 2000 } },
    './errors': { ApiError }, './log': log,
  });
  return { api, calls, children, log };
}

module.exports = { pdfFixture };
