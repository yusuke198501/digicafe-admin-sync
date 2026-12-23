import assert from 'node:assert/strict';
import {test} from 'node:test';
import {formatProgressAlerts, goalHistoryRows, goalsForDay, isGoalCheckpoint, progressChecks} from './hourly-progress-alerts.mjs';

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
  assert.deepEqual(['09:00', '12:00', '14:00', '17:00', '21:00'].map(isGoalCheckpoint), [true, false, true, true, false]);
});

test('reads the date-specific goals, and detects a wrong month or moved target header', () => {
  const headings = Object.assign([], {0: '26年12月', 1: 'サイト売上', 7: 'KPI(男性メッセージ送信数)', 33: '男性登録'});
  const headers = Object.assign([], {1: '目標', 7: '目標', 33: '目標'});
  const goal = Object.assign([], {0: 46379, 1: 1166000, 7: 3560, 33: 110});
  const grid = [headings, headers, [], [], goal];
  assert.equal(goalsForDay(grid, day), goal);
  assert.equal(goalsForDay(grid, '2027-01-01'), null);
  headings[7] = 'UF KPI(メッセージ受信数)';
  assert.throws(() => goalsForDay(grid, day), /目標列/);
});

test('scales each daily goal by its median, and alerts only at or below 80 percent', () => {
  const goals = Object.assign([], {1: 1000, 7: 400, 33: 100});
  const history = [
    [observation({sales: 240, kpi: 300, registrations: 7}), observation({sales: 600, kpi: 600, registrations: 20})],
    [observation({sales: 600, kpi: 100}), observation({sales: 1000, kpi: 200, registrations: 40})],
    [observation({sales: 100, kpi: 10, registrations: 0}), observation({sales: 100, kpi: 20, registrations: 0})],
  ];
  const current = observation({sales: 480, kpi: 161, registrations: 20});
  const checks = progressChecks(current, goals, history);
  assert.deepEqual(checks.map(({target, days, alert}) => [target, days, alert]), [[600, 3, true], [200, 3, false], [35, 1, true]]);
  assert.deepEqual(formatProgressAlerts('09:00', checks).slice(1), [
    '売上（グロス）　実績 480円 ／ 目標 600円　達成率 80.0% ／ 不足 120円',
    '男性新規登録　実績 20人 ／ 目標 35人　達成率 57.1% ／ 不足 15人', '',
  ]);
  assert.deepEqual(progressChecks(observation({}), goals, history), []);
  assert.deepEqual(formatProgressAlerts('09:00', checks.filter(check => !check.alert)), []);
});
