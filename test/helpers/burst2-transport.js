'use strict';

const { load } = require('./burst2-load');
const { bad } = require('../../src/errors');

function transport({ addresses = ['93.184.216.34'], lookup, allowPrivateNetwork = false } = {}) {
  const lookups = [];
  const api = load('src/net.js', {
    'node:dns': { promises: { lookup: async (...args) => {
      lookups.push(args);
      return lookup ? lookup(...args) : addresses.map((address) => ({ address }));
    } } },
    './config': { config: { allowPrivateNetwork } },
    './errors': { bad },
  });
  return { ...api, lookups };
}

function receipt(status, location, cancel = async () => {}) {
  return { ok: status >= 200 && status < 300, status, body: { cancel },
    headers: { get: (name) => name === 'location' ? location : null } };
}

module.exports = { transport, receipt };
