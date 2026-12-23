const HISTORY_WEEKS = 8;
const DAY_MS = 86_400_000;
const CHECKPOINTS = ['09:00', '14:00', '17:00'];

export const GOAL_SUMMARY_ID = '1ZRmMQTiTcYR8aWsbF_ZnPccnILKhjEXW9zgqPgHgzik';
const metrics = [
  {label: '売上（グロス）', unit: '円', actual: 102, goal: 1, header: 'サイト売上'},
  {label: 'KPI（男性メッセージ送信数）', unit: '通', actual: 26, goal: 7, header: 'KPI(男性メッセージ送信数)'},
  {label: '男性新規登録', unit: '人', actual: 12, goal: 33, header: '男性登録'},
];

const count = value => Number.isSafeInteger(value) && value >= 0;
export const isGoalCheckpoint = clock => CHECKPOINTS.includes(clock);

export function goalHistoryRows(index, hourStamp) {
  const [day, time] = hourStamp.split(' ');
  const clock = time.slice(0, 5);
  const days = new Map(Array.from({length: HISTORY_WEEKS}, (_, week) => {
    const previous = new Date(Date.parse(day + 'T00:00:00Z') - (week + 1) * 7 * DAY_MS).toISOString().slice(0, 10);
    return [previous, {}];
  }));
  const cutoff = clock.slice(0, 2) + ':10:59';
  for (const [i, [stamp]] of index.entries()) {
    if (typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp)) continue;
    const [date, at] = stamp.split(' ');
    const pair = days.get(date);
    if (!pair) continue;
    if (at === '23:59:59') pair.final = {stamp, row: i + 2};
    if (at >= clock + ':00' && at <= cutoff && (!pair.checkpoint || stamp >= pair.checkpoint.stamp)) {
      pair.checkpoint = {stamp, row: i + 2};
    }
  }
  return [...days.values()].filter(({checkpoint, final}) => checkpoint && final);
}

export function goalsForDay(grid, day) {
  const [year, month] = day.split('-').map(Number);
  const monthLabel = String(grid[0]?.[0] ?? '').match(/^(\d{2}|\d{4})年\s*(\d{1,2})月$/);
  if (!monthLabel || Number(monthLabel[1]) % 100 !== year % 100 || Number(monthLabel[2]) !== month) return null;
  if (metrics.some(({goal, header}) => grid[0][goal] !== header || grid[1]?.[goal] !== '目標')) {
    throw Error('DC集計「総合」の目標列を確認できません。');
  }
  const daySerial = (Date.parse(day + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / DAY_MS;
  return grid.slice(4).find(row => row[0] === daySerial) ?? null;
}

export function progressChecks(current, goals, history) {
  if (!goals) return [];
  return metrics.flatMap(({label, unit, actual: column, goal: goalColumn}) => {
    const actual = current[column];
    const dailyGoal = goals[goalColumn];
    if (!count(actual) || !count(dailyGoal) || dailyGoal === 0) return [];
    const ratios = history.flatMap(([checkpoint, final]) => {
      const start = checkpoint[column];
      const end = final[column];
      return count(start) && count(end) && end > 0 && start <= end ? [start / end] : [];
    }).sort((a, b) => a - b);
    if (!ratios.length) return [];
    const mid = Math.floor(ratios.length / 2);
    const fraction = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
    const target = Math.round(dailyGoal * fraction);
    if (target <= 0) return [];
    return [{label, unit, actual, target, days: ratios.length, alert: actual * 5 <= target * 4}];
  });
}

export function formatProgressAlerts(clock, checks) {
  const due = checks.filter(check => check.alert);
  if (!due.length) return [];
  const quantity = (value, unit) => value.toLocaleString('ja-JP') + unit;
  return [`⚠ ${clock} 進捗アラート（達成率80％以下）`, ...due.map(({label, unit, actual, target}) =>
    `${label}　実績 ${quantity(actual, unit)} ／ 目標 ${quantity(target, unit)}　達成率 ${(actual / target * 100).toFixed(1)}% ／ 不足 ${quantity(target - actual, unit)}`), ''];
}
