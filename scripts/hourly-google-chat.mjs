import {pathToFileURL} from 'node:url';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const DAY = 24 * HOUR;
const SCHEDULE_MINUTE = 10;
const OBSERVATION_DRIFT_MINUTES = 4;
const SHEET = "'シート8'!";
const SPREADSHEET_ID = '1gsDZpoK1WZ4iZN4F8AqCdRw2EJotpixposi8KgIy4gU';
const metrics = [
  {label: 'グロス売上', unit: '円', column: 102, header: 'グロス売上（スポンサー決済込み）'},
  {label: '入金者数', unit: '人', column: 5, header: '入金者数'},
  {label: 'やり取り送信', unit: '通', column: 1, header: 'UFCBやり取り送信数'},
  {label: 'やり取り受信', unit: '通', column: 2, header: 'UFCBやり取り受信数'},
  {label: '男性新規登録', unit: '人', column: 12, header: '新規登録数'},
  {label: '男性年齢確認', unit: '人', column: 24, header: '年確数'},
];

function jstTimestamp(ms) {
  return new Date(ms + 9 * HOUR).toISOString().slice(0, 19).replace('T', ' ');
}

function parseTimestamp(stamp) {
  if (typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp)) return NaN;
  const ms = Date.parse(stamp.replace(' ', 'T') + '+09:00');
  return Number.isFinite(ms) && stamp === jstTimestamp(ms) ? ms : NaN;
}

export function reportHour(runCreatedAt) {
  const start = Date.parse(runCreatedAt);
  if (!Number.isFinite(start)) throw Error('実行時刻を確認できません。');
  return Math.floor((start - SCHEDULE_MINUTE * MINUTE) / HOUR) * HOUR;
}

export function selectObservations(index, hour, now) {
  const cutoff = Math.min(now, hour + (SCHEDULE_MINUTE + 1) * MINUTE - 1);
  const observations = index.flatMap(([stamp], i) => {
    const at = parseTimestamp(stamp);
    return at <= cutoff ? [{stamp, at, row: i + 2}] : [];
  }).sort((a, b) => b.at - a.at || b.row - a.row);
  const last = observations[0];
  if (!last || last.at < hour) return {last};

  const previousHour = hour - DAY;
  const currentMinute = Math.floor(last.at / MINUTE);
  const previousMinute = currentMinute - DAY / MINUTE;
  // Sheet8 can finish a few minutes apart on two days in the same collection slot.
  const byClock = new Map();
  for (const observation of observations) {
    const minute = Math.floor(observation.at / MINUTE);
    if (!byClock.has(minute)) byClock.set(minute, observation);
  }
  let previous = byClock.get(previousMinute);
  if (!previous && last.at < hour + (OBSERVATION_DRIFT_MINUTES + 1) * MINUTE) {
    const firstMinute = previousHour / MINUTE;
    const slots = Array.from({length: OBSERVATION_DRIFT_MINUTES + 1}, (_, offset) => firstMinute + offset)
      .sort((a, b) => Math.abs(a - previousMinute) - Math.abs(b - previousMinute) || a - b);
    previous = slots.map(minute => byClock.get(minute)).find(Boolean);
  }
  return {current: last, previous};
}

const count = value => Number.isSafeInteger(value) && value >= 0;
const displayTime = stamp => stamp.slice(5, 16).replace('-', '/');
const signed = (value, formatted) => (value > 0 ? '＋' : value < 0 ? '−' : '') + formatted;

export function formatReport(hour, observations, current = [], previous = []) {
  if (!observations.current) {
    const updated = observations.last ? `\n最終取得 ${displayTime(observations.last.stamp)}` : '';
    return `【DC 現状進捗｜${displayTime(jstTimestamp(hour))}枠】\nデータ更新待ち${updated}`;
  }
  const when = displayTime(observations.current.stamp);
  const baseline = observations.previous ? `前日 ${displayTime(observations.previous.stamp)} との比較` : '前日同時刻の比較データなし';
  const lines = metrics.map(({column, label, unit}) => {
    const value = current[column];
    const prior = previous[column];
    if (!count(value)) return `${label}　未取得`;
    const actual = `${label}　${value.toLocaleString('ja-JP')}${unit}`;
    if (!observations.previous) return actual;
    if (!count(prior)) return `${actual}（比較データなし）`;
    const delta = value - prior;
    const amount = signed(delta, Math.abs(delta).toLocaleString('ja-JP')) + unit;
    const rate = prior === 0 ? '—' : signed(delta, (Math.abs(delta) / prior * 100).toFixed(1)) + '%';
    return `${actual}（${amount}／${rate}）`;
  });
  return [`【DC 現状進捗｜${when}時点】`, baseline, '', ...lines].join('\n');
}

export function webhookUrl(value, hour) {
  const url = URL.parse(value ?? '');
  if (!url || url.origin !== 'https://chat.googleapis.com' || url.username || url.password || url.hash ||
      !/^\/v1\/spaces\/[\w-]+\/messages$/.test(url.pathname) || !url.searchParams.get('key') || !url.searchParams.get('token')) {
    throw Error('Google Chat の Webhook URL を確認できません。');
  }
  url.searchParams.set('requestId', `dc-hourly-${jstTimestamp(hour).slice(0, 13).replace(' ', '-')}`);
  return url;
}

function ensureSnapshot(row, observation) {
  if (row?.[0] !== observation.stamp) throw Error('集計中にシート8の行が移動しました。');
  return row;
}

async function readSheet(hour, now) {
  const {google} = await import('googleapis');
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const auth = new google.auth.GoogleAuth({credentials, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly']});
  const sheets = google.sheets({version: 'v4', auth}).spreadsheets.values;
  const list = await sheets.get({spreadsheetId: SPREADSHEET_ID, range: SHEET + 'A2:A', valueRenderOption: 'UNFORMATTED_VALUE'});
  const observations = selectObservations(list.data.values ?? [], hour, now);
  if (!observations.current) return {observations};

  const targets = [observations.current, observations.previous].filter(Boolean);
  const ranges = [SHEET + 'A1:CY1', ...targets.map(({row}) => `${SHEET}A${row}:CY${row}`)];
  const readings = await sheets.batchGet({spreadsheetId: SPREADSHEET_ID, ranges, valueRenderOption: 'UNFORMATTED_VALUE'});
  const [headers, current, previous] = readings.data.valueRanges.map(range => range.values?.[0]);
  if (headers?.[0] !== '日時' || metrics.some(({column, header}) => headers[column] !== header)) {
    throw Error('シート8の指標の列を確認できません。');
  }
  return {
    observations,
    current: ensureSnapshot(current, observations.current),
    previous: observations.previous ? ensureSnapshot(previous, observations.previous) : undefined,
  };
}

async function main() {
  const sending = process.env.GITHUB_EVENT_NAME === 'schedule';
  const now = Date.now();
  const hour = reportHour(process.env.DC_HOURLY_RUN_CREATED_AT ?? new Date(now).toISOString());
  const url = webhookUrl(process.env.DC_GOOGLE_CHAT_WEBHOOK_URL, hour);
  if (sending && now >= hour + HOUR + SCHEDULE_MINUTE * MINUTE) throw Error('次の報告時刻を過ぎたため、古い報告は送信しません。');

  const {observations, current, previous} = await readSheet(hour, now).catch(() => { throw Error('シート8の読み取りまたは列の照合に失敗しました。'); });
  const text = formatReport(hour, observations, current, previous);
  console.log(JSON.stringify({mode: sending ? 'scheduled' : 'preview', hour: jstTimestamp(hour),
    observation: observations.current?.stamp ?? null, comparison: observations.previous?.stamp ?? null,
    metricsRead: metrics.filter(({column}) => count(current?.[column])).length,
    metricsCompared: metrics.filter(({column}) => count(current?.[column]) && count(previous?.[column])).length}));
  if (!sending) return;

  // The webhook URL, response body, and report text are intentionally excluded from public Actions logs.
  const result = await fetch(url, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({text})})
    .catch(() => { throw Error('Google Chat への接続に失敗しました。'); });
  if (!result.ok) throw Error(`Google Chat が投稿を受け付けませんでした（HTTP ${result.status}）。`);
  console.log('Google Chat accepted the hourly report.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`::error::${error.message}`); process.exitCode = 1; });
}
