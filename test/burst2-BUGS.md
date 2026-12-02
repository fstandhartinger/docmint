# Second-round tests-only findings

Base commit: `76b472bdb5ba01631ddd8eff9e47944fa883054b`.
All reproductions use synthetic inputs, dependency doubles and local computation.
No production changes, real DNS lookups, remote HTTP calls, database access or
live-service checks were made by the new tests.

`test/burst2-known-bugs.test.js` contains three **strict expected-failure**
checks. Node has no strict xfail flag: the helper requires the desired assertion
to fail with `AssertionError`, fails on unexpected success, and propagates
unrelated runtime errors. Node labels these wrappers as passes; they are not
reported as passing desired behavior. Two self-checks verify the adapter.

## D2-1 — IPv6 link-local classification covers only part of its prefix

In `src/net.js`, `isPrivateIpv6` checks `startsWith('fe80')`. The documented
private-address policy therefore classifies `fe80::1` as private but classifies
`fe81::1`, `fea0::1` and `febf::1` as public. These are valid IPv6 address strings
within the link-local `fe80::/10` prefix. The same predicate is used by
`assertPublicUrl` when inspecting literals and mocked DNS answers.

Minimal local reproduction (does not resolve or contact any address):

```sh
node -e "const n=require('./src/net'); console.log(['fe80::1','fe81::1','fea0::1','febf::1'].map(n.isPrivateAddress))"
```

Observed: `[ true, false, false, false ]`.
Desired assertion: all four values are `true`.

This is a classification finding for independent review by the lead. It does
not establish reachability or effects in a running deployment, and none were
attempted. The new tests perform no scanning or live destination requests.

## D2-2 — failing scratch-directory creation retains a PDF concurrency slot

`src/pdf.js:toPdf` acquires its semaphore, then awaits `fs.mkdtemp` before
entering the `try/finally` that calls `release()`. A rejected directory creation
propagates its error but leaves `stats().active` at `1` for the default limit of
one. Later work can queue behind a slot with no conversion using it.

The fixture doubles every filesystem and child-process operation:

```sh
node -e "const {pdfFixture}=require('./test/helpers/burst2-pdf'); const f=pdfFixture({mkdtemp:async()=>{throw Error('synthetic ENOSPC')}}); f.api.toPdf(Buffer.from('fixture'),'docx').catch(()=>console.log(f.api.stats()))"
```

Observed: `{ active: 1, queued: 0, limit: 1 }`.
Desired assertion after rejection: `active === 0`.

This reproduction does not exhaust a real disk or start another conversion.

## D2-3 — a completed local PDF probe retains its ten-second timeout

`src/pdf.js:probe` resolves on a successful child exit, but its timeout is not
cleared. Advancing a mocked clock by ten seconds then calls `kill` on the
already-completed synthetic child. With a real clock, the pending timer also
keeps that Node process alive until it fires.

Reproduce the deterministic check:

```sh
node --test --test-name-pattern='XFAIL D2-3' test/burst2-known-bugs.test.js
```

Observed: one synthetic child `kill` call after successful resolution.
Desired assertion: zero calls after resolution and deadline advancement.

No real child was killed. The fixture's `kill` method only records a call.

## Existing environment prerequisites

The unchanged baseline has nine XLSX failures requiring the repository's
sudo/Docker LibreOffice probe, and five cancelled quota-timezone cases whose
unconditional setup requires a real database. The offline wrapper refuses all
real database operations. Other existing live-service/DB/LibreOffice checks
retain their own explicit skips. These are not new regressions.
