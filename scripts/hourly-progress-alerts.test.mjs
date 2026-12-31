import assert from 'node:assert/strict';
import {test} from 'node:test';
import {formatGoalProgress, goalHistoryRows, goalsForDay, isGoalCheckpoint, progressChecks} from './hourly-progress-alerts.mjs';

const observation = ({sales, kpi, registrations}) => Object.assign([], {102: sales, 26: kpi, 12: registrations});
const day = '2026-12-23';

test('uses up to eight preceding same weekdays with both the checkpoint and closing record', () => {
  const rows = [
    ['2026-11-25 09:01:40'], ['2026-11-25 23:59:59'],
    ['2026-12-09 08:30:50'], ['2026-12-09 09:01:05'], ['2026-12-09 09:10:11'],
    ['2026-12-09 09:11:59'], ['2026-12-09 23:59:59'],
    ['2026-12-16 09:01:00'], ['2026-12-22 09:01:03'], ['2026-12-22 23:59:59'],
  ];
  const references = goalHistoryRows(rows, `${day} 09:00:00`);
  assert.deepEqual(references.map(({checkpoint, final}) => [checkpoint.row, final.row]), [[6, 8], [2, 3]]);
  assert.deepEqual(['07:00', '09:00', '10:00', '13:00', '14:00', '17:00', '20:00', '21:00'].map(isGoalCheckpoint),
    [true, false, true, true, false, true, true, false]);
});

test('reads daily goals from paired headings even when columns move', () => {
  const sales = 'サイト売上', kpi = 'KPI(男性メッセージ送信数)', registrations = '男性登録';
  const headings = Object.assign([], {0: '26年12月', 6: sales, 7: kpi, 33: '認証登録率', 34: registrations, 35: registrations});
  const headers = Object.assign([], {6: '目標', 7: '目標', 33: '目標', 34: '結果', 35: '目標'});
  const goal = Object.assign([], {0: 46379, 6: 1166000, 7: 3560, 33: 0.6, 34: 88, 35: 110});
  const grid = [headings, headers, [], [], goal];
  const expected = new Map([[sales, 1166000], [kpi, 3560], [registrations, 110]]);
  assert.deepEqual(goalsForDay(grid, day), expected);
  assert.equal(goalsForDay(grid, '2027-01-01'), null);
  assert.equal(goalsForDay(grid, '2026-12-24'), null);
  headings[7] = 'UF KPI(メッセージ受信数)';
  expected.delete(kpi);
  assert.deepEqual(goalsForDay(grid, day), expected);
  headers[34] = '目標';
  expected.delete(registrations);
  assert.deepEqual(goalsForDay(grid, day), expected);
});

test('scales daily goals and marks exactly 80% and exactly 100% at the correct boundaries', () => {
  const goals = new Map([['サイト売上', 1000], ['KPI(男性メッセージ送信数)', 400], ['男性登録', 100]]);
  const history = [
    [observation({sales: 240, kpi: 300, registrations: 7}), observation({sales: 600, kpi: 600, registrations: 20})],
    [observation({sales: 600, kpi: 100}), observation({sales: 1000, kpi: 200, registrations: 40})],
    [observation({sales: 100, kpi: 10, registrations: 0}), observation({sales: 100, kpi: 20, registrations: 0})],
  ];
  const current = observation({sales: 480, kpi: 161, registrations: 35});
  const checks = progressChecks(current, goals, history);
  assert.deepEqual(checks.map(({target, days, mark}) => [target, days, mark]), [[600, 3, '✕'], [200, 3, '△'], [35, 1, '◯']]);
  assert.deepEqual(formatGoalProgress(current, checks), [
    '✕ グロス売上　480円 ／ 目標600円（80.0%） ／ 不足120円',
    '△ KPI（男性メッセージ送信数）　161通 ／ 目標200通（80.5%）',
    '◯ 男性新規登録　35人 ／ 目標35人（100.0%）',
  ]);
  assert.deepEqual(progressChecks(observation({}), goals, history), []);
  assert.match(formatGoalProgress(current, [])[0], /— グロス売上　480円 ／ 目標未取得/);
  const nearBounds = [{column:102, actual:8001, target:10000, mark:'△'}, {column:26, actual:9999, target:10000, mark:'△'}];
  assert.match(formatGoalProgress(current, nearBounds)[0], /△ .*（80%超）/);
  assert.match(formatGoalProgress(current, nearBounds)[1], /△ .*（100%未満）/);
});
