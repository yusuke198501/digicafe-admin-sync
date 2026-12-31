const HISTORY_WEEKS = 8;
const DAY_MS = 86_400_000;
export const REPORT_HOURS = [7, 10, 13, 17, 20];
const CHECKPOINTS = REPORT_HOURS.map(hour => String(hour).padStart(2, '0') + ':00');

export const GOAL_SUMMARY_ID = '1ZRmMQTiTcYR8aWsbF_ZnPccnILKhjEXW9zgqPgHgzik';
const metrics = [
  {label: 'グロス売上', unit: '円', actual: 102, header: 'サイト売上'},
  {label: 'KPI（男性メッセージ送信数）', unit: '通', actual: 26, header: 'KPI(男性メッセージ送信数)'},
  {label: '男性新規登録', unit: '人', actual: 12, header: '男性登録'},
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
  const daySerial = (Date.parse(day + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / DAY_MS;
  const daily = grid.slice(4).find(row => row[0] === daySerial);
  if (!daily) return null;
  return new Map(metrics.flatMap(({header}) => {
    const columns = grid[0].flatMap((value, column) =>
      String(value ?? '').trim() === header && String(grid[1]?.[column] ?? '').trim() === '目標' ? [column] : []);
    return columns.length === 1 ? [[header, daily[columns[0]]]] : [];
  }));
}

export function progressChecks(current, goals, history) {
  if (!goals) return [];
  return metrics.flatMap(({label, unit, actual: column, header}) => {
    const actual = current[column];
    const dailyGoal = goals.get(header);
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
    const mark = actual >= target ? '◯' : actual * 5 <= target * 4 ? '✕' : '△';
    return [{column, label, unit, actual, target, days: ratios.length, mark}];
  });
}

function displayedRate({actual, target, mark}) {
  const rounded = (actual / target * 100).toFixed(1);
  if (mark === '△' && rounded === '80.0') return '80%超';
  if (mark === '△' && rounded === '100.0') return '100%未満';
  return rounded + '%';
}

export function formatGoalProgress(current, checks) {
  const quantity = (value, unit) => value.toLocaleString('ja-JP') + unit;
  const byColumn = new Map(checks.map(check => [check.column, check]));
  return metrics.map(({label, unit, actual: column}) => {
    const value = current[column];
    const check = byColumn.get(column);
    if (!check) {
      return `— ${label}　${count(value) ? quantity(value, unit) + ' ／ 目標未取得' : '実績未取得'}`;
    }
    const shortage = check.mark === '✕' ? ` ／ 不足${quantity(check.target - check.actual, unit)}` : '';
    return `${check.mark} ${label}　${quantity(check.actual, unit)} ／ 目標${quantity(check.target, unit)}（${displayedRate(check)}）${shortage}`;
  });
}
