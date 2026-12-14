// Helpers for the tests that start their own copy of the app.
import { createServer } from 'node:net';

// A port the OS says is free right now. Picking at random from a fixed range
// let two test files land on the same one (the second app exits 1), and fetch
// refuses a few ports outright (4190 is one).
export async function freePort() {
  const probe = createServer();
  await new Promise(ok => probe.listen(0, '127.0.0.1', () => ok(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (probe.address());
  await new Promise(ok => probe.close(() => ok(undefined)));
  return port;
}

// fetch on a new connection each time. A test that runs git or dotnet for
// more than 5 s blocks this process while the app closes the idle connection;
// the next fetch then reused the dead one and failed with ECONNRESET
// (The owner's PC, 2026-12-12: stage4's Talk test, 11 of 14 runs).
export function local(url, init = {}) {
  return fetch(url, { ...init, headers: { ...init.headers, Connection: 'close' } });
}
