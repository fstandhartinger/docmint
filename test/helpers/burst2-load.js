'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const vm = require('node:vm');

// Compile the original filename for native V8 coverage, without altering the
// global require cache. Every non-built-in dependency must be an explicit double.
function load(source, doubles = {}, globals = {}) {
  const filename = path.resolve(__dirname, '../..', source);
  const isolated = new Module(filename, module);
  isolated.filename = filename;
  isolated.paths = Module._nodeModulePaths(path.dirname(filename));
  isolated.require = (name) => {
    if (Object.hasOwn(doubles, name)) return doubles[name];
    if (name.startsWith('node:')) return require(name);
    throw new Error(`Unmocked dependency ${name} in ${source}`);
  };
  const code = fs.readFileSync(filename, 'utf8');
  if (Object.keys(globals).length) {
    // Same realm, explicit lexical globals: synthetic credentials never enter
    // process.env, and filenames/line numbers still refer to production source.
    vm.compileFunction(code, ['exports', 'require', 'module', '__filename', '__dirname', ...Object.keys(globals)], { filename })(
      isolated.exports, isolated.require, isolated, filename, path.dirname(filename), ...Object.values(globals),
    );
  } else {
    isolated._compile(code, filename);
  }
  return isolated.exports;
}

function logger() {
  const entries = [];
  const log = { entries };
  for (const level of ['debug', 'info', 'warn', 'error']) {
    log[level] = (...args) => entries.push({ level, args });
  }
  log.child = () => log;
  return log;
}

function response() {
  return {
    statusCode: 200, headers: {},
    status(code) { this.statusCode = code; return this; },
    type(type) { this.contentType = type; return this; },
    set(key, value) {
      Object.assign(this.headers, typeof key === 'object' ? key : { [key]: value });
      return this;
    },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; },
  };
}

module.exports = { load, logger, response };
