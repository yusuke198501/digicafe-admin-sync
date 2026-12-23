import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chatErrorCategory, formatReport, isRegularReport, readBoxStatus, reportHour, reportRun, selectObservations, webhookUrl} from './hourly-google-chat.mjs';

const hour = reportHour('2026-12-23T06:10:03Z');
const now = Date.parse('2026-12-23T06:12:00Z');

test('uses the original schedule hour across midnight in JST', () => {
  assert.equal(hour, Date.parse('2026-12-23T15:00:00+09:00'));
  assert.equal(reportHour('2026-12-23T15:10:09Z'), Date.parse('2026-12-24T00:00:00+09:00'));
});

test('requires an explicit eligible dispatch hour to post or recover a missed slot', () => {
  const env = {GITHUB_EVENT_NAME: 'workflow_dispatch', DC_HOURLY_RUN_CREATED_AT: '2026-12-23T06:10:03Z'};
  assert.deepEqual(reportRun(env, now), {hour, mode: 'preview'});
  assert.deepEqual(reportRun({...env, DC_HOURLY_POST_HOUR: '2026-12-23 12:00'}, now), {
    hour: Date.parse('2026-12-23T12:00:00+09:00'), mode: 'post',
  });
  assert.deepEqual(reportRun({...env, DC_HOURLY_POST_HOUR: '2026-12-23 14:00'}, now), {
    hour: Date.parse('2026-12-23T14:00:00+09:00'), mode: 'post',
  });
  assert.throws(() => reportRun({...env, DC_HOURLY_POST_HOUR: '2026-12-23 06:00'}, now), /対象時刻ではありません/);
  assert.throws(() => reportRun({...env, DC_HOURLY_POST_HOUR: '2026-12-23 15:00', DC_HOURLY_PREVIEW_HOUR: '2026-12-23 12:00'}, now));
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

test('only six regular reports are enabled in JST', () => {
  const first = Date.parse('2026-12-23T00:00:00+09:00');
  const regular = Array.from({length:24},(_,h)=>h).filter(h=>isRegularReport(first+h*3600000));
  assert.deepEqual(regular, [0, 9, 12, 15, 18, 21]);
});

test('midnight uses exact closing results, live closing-hour BOX values, and the 21:00 BOX baseline', () => {
  const midnight = reportHour('2026-12-23T15:10:01Z');
  const timestamps = [
    ['2026-12-22 23:59:59'], ['2026-12-23 21:09:15'],
    ['2026-12-23 23:30:07'], ['2026-12-23 23:59:59'], ['2026-12-24 00:01:16'],
  ];
  const observations = selectObservations(timestamps, midnight, midnight + 10 * 60_000);
  assert.equal(observations.current.stamp, '2026-12-23 23:59:59');
  assert.equal(observations.previous.stamp, '2026-12-22 23:59:59');
  assert.equal(observations.boxCurrent.stamp, '2026-12-23 23:30:07');
  assert.equal(observations.previousReport.stamp, '2026-12-23 21:09:15');
  assert.match(formatReport(midnight, observations), /DC 前日の結果｜12\/23 締め/);
  assert.match(formatReport(midnight, observations), /BOX取得 12\/23 23:30 時点/);
  assert.equal(selectObservations(timestamps.filter(([stamp])=>stamp!=='2026-12-23 23:59:59'), midnight, midnight + 10 * 60_000).current, undefined);
  const morning = Date.parse('2026-12-24T09:00:00+09:00');
  const atMorning = selectObservations([...timestamps,['2026-12-24 09:01:33']], morning, morning+10*60_000);
  assert.equal(atMorning.previousReport.stamp, '2026-12-23 23:30:07');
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
  const timestamps = [['2026-12-22 15:01:04'], ['2026-12-23 12:01:30'], ['2026-12-23 14:01:30'], ['2026-12-23 15:01:10']];
  const observations = selectObservations(timestamps, hour, now);
  const text = formatReport(hour, observations, [], [], [],
    [{name: 'A', unread: 177, aged: 27}, {name: 'B', unread: 115, aged: 4}],
    [{name: 'A', unread: 170, aged: 27}, {name: 'B', unread: 116, aged: null}]);
  assert.match(text, /前日 12\/22 15:01 との比較/);
  assert.match(text, /前回 12\/23 12:01 との比較/);
  assert.match(text, /BOX A　177件（＋7件）／24時間以上 27件（±0件）/);
  assert.match(text, /BOX B　115件（−1件）／24時間以上 4件（比較不可）/);
});

test('the 14:00 and 17:00 checks send an alert only for metrics at or below the threshold', () => {
  for (const clock of ['14','17']) {
    const checkpoint = Date.parse(`2026-12-23T${clock}:00:00+09:00`);
    const stamp = `2026-12-23 ${clock}:01:11`;
    const observations = selectObservations([[stamp]],checkpoint,checkpoint+10*60_000);
    const check = {label:'男性新規登録', unit:'人', actual:80, target:100};
    assert.equal(formatReport(checkpoint, observations, [], [], [{...check, alert:false}]), null);
    const text = formatReport(checkpoint, observations, [], [], [{...check, alert:true}]);
    assert.match(text, /DC 進捗アラート/);
    assert.match(text, /達成率 80\.0% ／ 不足 20人/);
    assert.doesNotMatch(text, /DC 現状進捗|BOX状況/);
  }
});

test('categorizes Chat errors without logging secret or report values', () => {
  assert.equal(chatErrorCategory({error:{message:'Invalid request_id: value',status:'INVALID_ARGUMENT'}}),'request-id');
  assert.equal(chatErrorCategory({error:{message:'requestId is not supported'}}),'request-id-unsupported');
  assert.equal(chatErrorCategory({error:{message:'API key not valid: secret',status:'INVALID_ARGUMENT'}}),'api-key');
  assert.equal(chatErrorCategory({message:'Invalid webhook token: secret'}),'webhook-auth');
  assert.equal(chatErrorCategory({error:{message:'secret'}}),'unknown');
});
