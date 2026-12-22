import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEED } from '../public/seed.js';

process.env.KV_REST_API_URL = 'https://fake-redis';
process.env.KV_REST_API_TOKEN = 't';
process.env.EDIT_PIN = '1234';

// In-memory stand-in for Upstash: GET and the compare-and-set EVAL.
let stored = null;
globalThis.fetch = async (_url, init) => {
  const [cmd, , , , expected, doc] = JSON.parse(init.body);
  let result = null;
  if (cmd === 'GET') result = stored;
  if (cmd === 'EVAL') {
    const v = stored ? JSON.parse(stored).version : 0;
    result = v === Number(expected) ? ((stored = doc), v + 1) : -1;
  }
  return { ok: true, json: async () => ({ result }) };
};
const { default: handler } = await import('../api/data.js');

function call(method, body) {
  return new Promise((resolve) => {
    const res = {
      code: 200, headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.code = c; return this; },
      json(b) { resolve({ code: this.code, body: b }); },
    };
    handler({ method, body }, res);
  });
}

test('save requires PIN, bumps version and rejects stale writes', async () => {
  assert.deepEqual((await call('GET')).body, { mode: 'shared', pinRequired: true, version: 0, data: null });
  assert.equal((await call('PUT', { version: 0, data: SEED, pin: 'nope' })).code, 401);
  assert.equal((await call('PUT', { version: 0, data: { members: 'x' }, pin: '1234' })).code, 400);

  const ok = await call('PUT', { version: 0, data: SEED, pin: '1234' });
  assert.deepEqual([ok.code, ok.body.version], [200, 1]);

  const stale = await call('PUT', { version: 0, data: SEED, pin: '1234' });
  assert.equal(stale.code, 409);
  assert.equal(stale.body.version, 1);
  assert.equal(stale.body.data.tripName, SEED.tripName);
});
