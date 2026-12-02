'use strict';

const assert = require('node:assert/strict');

// Node's `todo` accepts unexpected passes. This tests-only adapter instead
// requires an AssertionError from the desired behavior and fails on XPASS or
// unrelated setup/runtime errors. These harness passes are reported separately
// from passing product-behavior cases in RESULT.md.
async function strictXfail(t, issue, desiredBehavior) {
  let observed;
  try {
    await desiredBehavior();
  } catch (error) {
    if (!(error instanceof assert.AssertionError)) throw error;
    observed = error;
  }
  assert.ok(observed, `XPASS ${issue}: desired behavior now passes; remove the expected-failure wrapper`);
  t.diagnostic(`XFAIL ${issue}: desired-behavior assertion failed as documented in test/burst2-BUGS.md`);
}

module.exports = { strictXfail };
