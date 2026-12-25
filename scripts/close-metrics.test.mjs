import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {loadCloseMetrics, recordCloseMetric, replayCloseMetrics} from './close-metrics.mjs';

const date = '2026-12-25';
const at = date + ' 23:59:57';
const stamp = date + ' 23:59:59';

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'close-metrics-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const record = (key, values, observedAt = at) => recordCloseMetric(directory, date, key, {values, observedAt});
  const load = () => loadCloseMetrics(directory, date);
  return {directory, record, load};
}

test('partial captures survive a reload, keep actual zero and reject another day or an older capture', t => {
  const {record, load} = fixture(t);
  assert.equal(load(), null);
  record('logins', [0]);
  record('logins', [4721], date + ' 23:59:25');
  assert.throws(() => record('senders', [941], '2026-12-26 00:00:00'), /観測値/);
  assert.throws(() => record('senders', [941], date + ' 23:58:59'), /観測値/);
  assert.throws(() => record('balance', [1748917]), /観測値/);
  record('verified', [37]);
  assert.deepEqual(load(), {version: 1, date, applied: false, metrics: {
    logins: {values: [0], observedAt: at}, verified: {values: [37], observedAt: at},
  }});
});

test('quota failure and lost acknowledgement leave the capture pending; retry verifies the same row', async t => {
  const {directory, record, load} = fixture(t);
  record('senders', [941]);
  record('logins', [4732]);
  record('verified', [37]);
  record('balance', [1748917, 6094]);
  const header = Array(89).fill('');
  const row = Array(89).fill('');
  header[0] = '日時';
  header[3] = '男性送信ユーザー数';
  header[4] = '男性ログイン数';
  header[24] = '年確数';
  header[87] = '当日ログイン男性保有Pt';
  header[88] = '当日ログイン男性のPt保有人数';
  row[0] = stamp;
  row[6] = 1109300;
  const index = [[date + ' 23:30:00'], [stamp]];
  let attempts = 0;
  const sheets = {
    batchGet: async () => ({data: {valueRanges: [{values: [header]}, {values: [row]}]}}),
    batchUpdate: async ({requestBody}) => {
      attempts++;
      if (attempts === 1) throw Object.assign(Error('quota'), {response: {status: 429}});
      assert.deepEqual(requestBody.data.map(write => write.range), [
        "'シート8'!D3:D3", "'シート8'!E3:E3", "'シート8'!Y3:Y3", "'シート8'!CJ3:CK3",
      ]);
      row[3] = 941;
      row[4] = 4732;
      row[24] = 37;
      row[87] = 1748917;
      row[88] = 6094;
      throw Error('response lost after commit');
    },
  };
  const replay = () => replayCloseMetrics(sheets, 'book', index, directory, load());
  await assert.rejects(replay, /quota/);
  assert.equal(load().applied, false);
  await assert.rejects(replay, /response lost/);
  assert.equal(load().applied, false);
  assert.equal(await replay(), true);
  assert.equal(load().applied, true);
  assert.equal(attempts, 2);
  assert.equal(row[6], 1109300);
});

test('replay waits for the close row and refuses duplicate rows and conflicting values', async t => {
  const {directory, record, load} = fixture(t);
  record('senders', [941]);
  const header = ['日時', '', '', '男性送信ユーザー数'];
  const row = [stamp, '', '', 950];
  const sheets = {
    batchGet: async () => ({data: {valueRanges: [{values: [header]}, {values: [row]}]}}),
    batchUpdate: async () => assert.fail('an unverified row must never be written'),
  };
  assert.equal(await replayCloseMetrics(sheets, 'book', [], directory, load()), false);
  await assert.rejects(replayCloseMetrics(sheets, 'book', [[stamp], [stamp]], directory, load()), /重複/);
  await assert.rejects(replayCloseMetrics(sheets, 'book', [[stamp]], directory, load()), /一致/);
  assert.equal(load().applied, false);
});
