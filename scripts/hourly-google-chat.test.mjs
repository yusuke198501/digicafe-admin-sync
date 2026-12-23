import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chatErrorCategory, formatReport, reportHour, reportRun, selectObservations, webhookUrl} from './hourly-google-chat.mjs';

const hour = reportHour('2026-12-23T06:10:03Z');
const now = Date.parse('2026-12-23T06:12:00Z');

test('uses the original schedule hour across midnight in JST', () => {
  assert.equal(hour, Date.parse('2026-12-23T15:00:00+09:00'));
  assert.equal(reportHour('2026-12-23T15:10:09Z'), Date.parse('2026-12-24T00:00:00+09:00'));
});

test('requires an explicit eligible dispatch hour to post or recover a missed slot', () => {
  const env = {GITHUB_EVENT_NAME: 'workflow_dispatch', DC_HOURLY_RUN_CREATED_AT: '2026-12-23T06:10:03Z'};
  assert.deepEqual(reportRun(env, now), {hour, mode: 'preview'});
  assert.deepEqual(reportRun({...env, DC_HOURLY_POST_HOUR: '2026-12-23 13:00'}, now), {
    hour: Date.parse('2026-12-23T13:00:00+09:00'), mode: 'post',
  });
  assert.throws(() => reportRun({...env, DC_HOURLY_POST_HOUR: '2026-12-23 15:00', DC_HOURLY_PREVIEW_HOUR: '2026-12-23 13:00'}, now));
  assert.throws(() => reportRun({...env, DC_HOURLY_POST_HOUR: '2026-12-23 15:00'}, hour + 5 * 60_000));
});

test('compares yesterday at the same minute before using a nearby reading from the same slot', () => {
  const timestamps = [
    ['2026-12-22 14:59:59'], ['2026-12-22 15:01:00'], ['2026-12-22 15:03:12'],
    ['2026-12-23 15:02:13'], ['2026-12-23 15:11:00'],
  ];
  const {current, previous} = selectObservations(timestamps, hour, now);
  assert.deepEqual([current.row, previous.row], [5, 3]);
  timestamps.push(['2026-12-22 15:02:01']);
  assert.equal(selectObservations(timestamps, hour, now).previous.stamp, '2026-12-22 15:02:01');
  const distant = [['2026-12-22 15:08:00'], ['2026-12-23 15:02:00']];
  assert.equal(selectObservations(distant, hour, now).previous, undefined);
});

test('an earlier half-hour is only used to show the last successful observation', () => {
  const status = selectObservations([['2026-12-23 14:30:08']], hour, now);
  assert.equal(formatReport(hour, status), '【DC 現状進捗｜12/23 15:00枠】\nデータ更新待ち\n最終取得 12/23 14:30');
});

test('shows gross sales, actual comparison times, zero, and missing values accurately', () => {
  const observation = selectObservations([['2026-12-22 15:01:04'], ['2026-12-23 15:00:01']], hour, now);
  const current = [], previous = [];
  current[102] = 630000;
  previous[102] = 655000;
  current[6] = 629000;
  current[5] = 0;
  previous[5] = 0;
  current[1] = 1290;
  previous[1] = 1398;
  current[2] = 860;
  previous[2] = 842;
  current[12] = 59;
  const report = formatReport(hour, observation, current, previous);
  assert.match(report, /前日 12\/22 15:01 との比較/);
  assert.match(report, /グロス売上　630,000円（−25,000円／−3.8%）/);
  assert.match(report, /入金者数　0人（0人／—）/);
  assert.match(report, /やり取り受信　860通（＋18通／＋2.1%）/);
  assert.match(report, /男性新規登録　59人（比較データなし）/);
  assert.match(report, /男性年齢確認　未取得/);
});

test('restricts webhook destinations and uses the same request ID for a retried slot', () => {
  const value = 'https://chat.googleapis.com/v1/spaces/sample/messages?key=example&token=example';
  assert.throws(() => webhookUrl(value.replace('chat.googleapis.com', 'example.com'), hour), /Webhook URL/);
  const requestId = at => webhookUrl(value, at).searchParams.get('requestId');
  assert.match(requestId(hour),/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(requestId(hour), requestId(reportHour('2026-12-23T06:11:00Z')));
  assert.notEqual(requestId(hour), requestId(hour + 3_600_000));
});

test('categorizes Chat errors without logging secret or report values', () => {
  assert.equal(chatErrorCategory({error:{message:'Invalid request_id: value',status:'INVALID_ARGUMENT'}}),'request-id');
  assert.equal(chatErrorCategory({error:{message:'requestId is not supported'}}),'request-id-unsupported');
  assert.equal(chatErrorCategory({error:{message:'API key not valid: secret',status:'INVALID_ARGUMENT'}}),'api-key');
  assert.equal(chatErrorCategory({message:'Invalid webhook token: secret'}),'webhook-auth');
  assert.equal(chatErrorCategory({error:{message:'secret'}}),'unknown');
});
