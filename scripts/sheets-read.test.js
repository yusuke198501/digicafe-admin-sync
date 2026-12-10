import test from 'node:test';
import assert from 'node:assert/strict';
import { sheetsRead } from './sheets-read.js';

test('quota failures wait for a minute refill before retrying the read', async () => {
  for (const error of [
    { code: 429 },
    { response: { status: 429 } },
    { response: { status: 403, data: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } } } },
  ]) {
    let calls = 0;
    const delays = [], logs = [];
    const result = await sheetsRead(async () => { if (++calls < 3) throw error; return 42; }, {
      sleep: async ms => delays.push(ms), random: () => 0, log: msg => logs.push(msg),
    });
    assert.equal(result, 42);
    assert.deepEqual(delays, [65000, 65000]);
    assert.equal(logs.length, 2);
  }
});

test('permanent failures are immediate and quota retries are bounded', async () => {
  for (const error of [{ code: 400 }, { code: 401 }, { code: 403 }, new Error('missing header')]) {
    let calls = 0;
    await assert.rejects(sheetsRead(async () => { calls++; throw error; }), e => e === error);
    assert.equal(calls, 1);
  }
  let calls = 0;
  const error = { code: 429 };
  await assert.rejects(sheetsRead(async () => { calls++; throw error; }, {
    sleep: async () => {}, random: () => 0, log: () => {},
  }), e => e === error);
  assert.equal(calls, 3);
});
