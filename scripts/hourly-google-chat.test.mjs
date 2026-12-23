import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chatErrorCategory, formatReport, readBoxStatus, reportHour, reportRun, selectObservations, webhookUrl} from './hourly-google-chat.mjs';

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

test('BOX comparison uses the prior hourly report slot, skips half-hours, and works across midnight', () => {
  const midnight = reportHour('2026-12-23T15:10:01Z');
  const timestamps = [
    ['2026-12-23 23:02:10'], ['2026-12-23 23:09:15'],
    ['2026-12-23 23:30:07'], ['2026-12-23 23:59:59'], ['2026-12-24 00:01:16'],
  ];
  const {previousReport} = selectObservations(timestamps, midnight, midnight + 10 * 60_000);
  assert.equal(previousReport.stamp, '2026-12-23 23:09:15');
  assert.equal(selectObservations(timestamps.slice(2), midnight, midnight + 10 * 60_000).previousReport, undefined);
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

test('restricts webhook destinations and sends only the webhook authentication parameters', () => {
  const value = 'https://chat.googleapis.com/v1/spaces/sample/messages?key=example&token=example&requestId=unsupported';
  assert.throws(() => webhookUrl(value.replace('chat.googleapis.com', 'example.com')), /Webhook URL/);
  assert.deepEqual([...webhookUrl(value).searchParams.keys()], ['key','token']);
});

test('adds current BOX A/B/C/E counts, retaining zero and omitting unverified values', () => {
  const observations = selectObservations([['2026-12-23 15:00:01']], hour, now);
  const current = [], headers = [];
  for (const [index, name] of ['A', 'B', 'C', 'E'].entries()) {
    headers[33 + index] = `BOX ${name} 未読数`;
    headers[69 + index] = `BOX ${name} 24時間以上の未読数`;
  }
  [current[33], current[34], current[35], current[36]] = [177, 115, 19, 267];
  [current[69], current[70], current[71], current[72]] = [27, 4, 0, ''];
  headers[34] = '別の指標';
  const text = formatReport(hour, observations, current, [], [], readBoxStatus(current, headers));
  assert.match(text, /前回の報告枠に比較データなし/);
  assert.match(text, /BOX A　177件／24時間以上 27件/);
  assert.match(text, /BOX B　未取得／24時間以上 4件/);
  assert.match(text, /BOX C　19件／24時間以上 0件/);
  assert.match(text, /BOX E　267件／24時間以上 未取得$/);
  assert.doesNotMatch(text, /BOX [HIJMQ]/);
});

test('reports both BOX differences against the previous report without changing the KPI comparison', () => {
  const timestamps = [['2026-12-22 15:01:04'], ['2026-12-23 14:01:30'], ['2026-12-23 15:01:10']];
  const observations = selectObservations(timestamps, hour, now);
  const text = formatReport(hour, observations, [], [], [],
    [{name: 'A', unread: 177, aged: 27}, {name: 'B', unread: 115, aged: 4}],
    [{name: 'A', unread: 170, aged: 27}, {name: 'B', unread: 116, aged: null}]);
  assert.match(text, /前日 12\/22 15:01 との比較/);
  assert.match(text, /前回 12\/23 14:01 との比較/);
  assert.match(text, /BOX A　177件（＋7件）／24時間以上 27件（±0件）/);
  assert.match(text, /BOX B　115件（−1件）／24時間以上 4件（比較不可）/);
});

test('categorizes Chat errors without logging secret or report values', () => {
  assert.equal(chatErrorCategory({error:{message:'Invalid request_id: value',status:'INVALID_ARGUMENT'}}),'request-id');
  assert.equal(chatErrorCategory({error:{message:'requestId is not supported'}}),'request-id-unsupported');
  assert.equal(chatErrorCategory({error:{message:'API key not valid: secret',status:'INVALID_ARGUMENT'}}),'api-key');
  assert.equal(chatErrorCategory({message:'Invalid webhook token: secret'}),'webhook-auth');
  assert.equal(chatErrorCategory({error:{message:'secret'}}),'unknown');
});
