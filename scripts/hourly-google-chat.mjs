import {pathToFileURL} from 'node:url';
import {sheet8MirrorClient} from './site-sheet8-mirror.mjs';
import {GOAL_SUMMARY_ID, REPORT_HOURS, formatGoalProgress, goalHistoryRows, goalsForDay, progressChecks} from './hourly-progress-alerts.mjs';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const DAY = 24 * HOUR;
const SCHEDULE_MINUTE = 10;
const COLLECTION_SLOT_MINUTES = 30;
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
const boxColumns = [
  ['A', 33, 69],
  ['B', 34, 70],
  ['C', 35, 71],
  ['E', 36, 72],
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

const jstHour = hour => Number(jstTimestamp(hour).slice(11, 13));
export const isRegularReport = hour => REPORT_HOURS.includes(jstHour(hour));

function previousRegularHour(hour) {
  const clock = jstHour(hour);
  const previous = REPORT_HOURS.findLast(value => value < clock) ?? REPORT_HOURS.at(-1) - 24;
  return hour - (clock - previous) * HOUR;
}

function boxObservation(observations, hour) {
  // The day-end KPI row has no BOX stock. Use the last live reading from the closing hour.
  if (jstHour(hour) === 0) return observations.find(({at}) => at >= hour - HOUR && at < hour - 1_000);
  const end = hour + (SCHEDULE_MINUTE + 1) * MINUTE;
  return observations.find(({at}) => at >= hour && at < end);
}

export function selectObservations(index, hour, now) {
  const cutoff = Math.min(now, hour + (SCHEDULE_MINUTE + 1) * MINUTE - 1);
  const observations = index.flatMap(([stamp], i) => {
    const at = parseTimestamp(stamp);
    return at <= cutoff ? [{stamp, at, row: i + 2}] : [];
  }).sort((a, b) => b.at - a.at || b.row - a.row);
  const previousReport = boxObservation(observations, previousRegularHour(hour));
  if (jstHour(hour) === 0) {
    const current = observations.find(({at}) => at === hour - 1_000);
    const previous = observations.find(({at}) => at === hour - DAY - 1_000);
    return {current, previous, last: observations.find(({at}) => at < hour),
      boxCurrent: boxObservation(observations, hour), previousReport};
  }
  const last = observations[0];
  if (!last || last.at < hour) return {last};

  const currentMinute = Math.floor(last.at / MINUTE);
  const previousMinute = currentMinute - DAY / MINUTE;
  // Sheet8 can finish a few minutes apart on two days in the same collection slot.
  const byClock = new Map();
  for (const observation of observations) {
    const minute = Math.floor(observation.at / MINUTE);
    if (!byClock.has(minute)) byClock.set(minute, observation);
  }
  const firstMinute = Math.floor(previousMinute / COLLECTION_SLOT_MINUTES) * COLLECTION_SLOT_MINUTES;
  const slotMinutes = Array.from({length: COLLECTION_SLOT_MINUTES}, (_, offset) => firstMinute + offset)
    .sort((a, b) => Math.abs(a - previousMinute) - Math.abs(b - previousMinute) || a - b);
  const previous = slotMinutes.map(minute => byClock.get(minute)).find(Boolean);
  return {current: last, previous, boxCurrent: last, previousReport};
}

const count = value => Number.isSafeInteger(value) && value >= 0;
const displayTime = stamp => stamp.slice(5, 16).replace('-', '/');
const signed = (value, formatted) => (value > 0 ? '＋' : value < 0 ? '−' : '') + formatted;
const boxCount = value => count(value) ? value.toLocaleString('ja-JP') + '件' : '未取得';

function boxCountWithDifference(value, prior, compare) {
  const actual = boxCount(value);
  if (!count(value) || !compare) return actual;
  if (!count(prior)) return actual + '（比較不可）';
  const delta = value - prior;
  return actual + (delta === 0 ? '（±0件）' : `（${signed(delta, boxCount(Math.abs(delta)))}）`);
}

export function readBoxStatus(row, headers) {
  const read = (column, header) => headers[column] === header && count(row[column]) ? row[column] : null;
  return boxColumns.map(([name, unread, aged]) => ({
    name,
    unread: read(unread, `BOX ${name} 未読数`),
    aged: read(aged, `BOX ${name} 24時間以上の未読数`),
  }));
}

export function formatReport(hour, observations, current = [], previous = [], checks = [], boxes = readBoxStatus([], []), previousBoxes = []) {
  const closing = jstHour(hour) === 0;
  if (!observations.current) {
    const updated = observations.last ? `\n最終取得 ${displayTime(observations.last.stamp)}` : '';
    if (closing) return '【DC 前日の結果】\n締めデータ更新待ち' + updated;
    return `【DC 現状進捗｜${displayTime(jstTimestamp(hour))}枠】\nデータ更新待ち${updated}`;
  }
  const when = displayTime(observations.current.stamp);
  const title = closing ? `【DC 前日の結果｜${when.slice(0, 5)} 締め】` : `【DC 現状進捗｜${when}時点】`;
  const baseline = closing
    ? observations.previous ? `${displayTime(observations.previous.stamp).slice(0, 5)} 締めとの比較` : '比較する日の締めデータなし'
    : observations.previous ? `前日 ${displayTime(observations.previous.stamp)} との比較` : '前日データ欠損（同じ30分枠に記録なし）';
  const lines = metrics.map(({column, label, unit}) => {
    const value = current[column];
    const prior = previous[column];
    if (!count(value)) return `${label}　未取得（当日データ欠損）`;
    const actual = `${label}　${value.toLocaleString('ja-JP')}${unit}`;
    if (!observations.previous || !count(prior)) return `${actual}（前日データ欠損）`;
    const delta = value - prior;
    const amount = signed(delta, Math.abs(delta).toLocaleString('ja-JP')) + unit;
    const rate = prior === 0 ? '—' : signed(delta, (Math.abs(delta) / prior * 100).toFixed(1)) + '%';
    return `${actual}（${amount}／${rate}）`;
  });
  const boxWhen = observations.boxCurrent && observations.boxCurrent.at !== observations.current.at
    ? [`BOX取得 ${displayTime(observations.boxCurrent.stamp)} 時点`] : [];
  const boxComparison = observations.previousReport
    ? `前回 ${displayTime(observations.previousReport.stamp)} との比較`
    : '前回の報告枠に比較データなし';
  const priorBoxes = new Map(previousBoxes.map(box => [box.name, box]));
  const compare = Boolean(observations.previousReport);
  const boxLines = boxes.map(({name, unread, aged}) => {
    const prior = priorBoxes.get(name);
    return `BOX ${name}　${boxCountWithDifference(unread, prior?.unread, compare)}／24時間以上 ${boxCountWithDifference(aged, prior?.aged, compare)}`;
  });
  const progress = isRegularReport(hour) ? [...formatGoalProgress(current, checks), ''] : [];
  return [title, ...progress, baseline, '', ...lines,
    '', '【BOX状況｜未返信の目安（管理画面の未読）】', ...boxWhen, boxComparison, ...boxLines].join('\n');
}

export function webhookUrl(value) {
  const url = URL.parse(value ?? '');
  const key = url?.searchParams.get('key');
  const token = url?.searchParams.get('token');
  if (!url || url.origin !== 'https://chat.googleapis.com' || url.username || url.password || url.hash ||
      !/^\/v1\/spaces\/[\w-]+\/messages$/.test(url.pathname) || !key || !token) {
    throw Error('Google Chat の Webhook URL を確認できません。');
  }
  url.search = new URLSearchParams({key, token}).toString();
  return url;
}

export function chatErrorCategory(payload) {
  const error = payload?.error ?? payload;
  const message = typeof error?.message === 'string' ? error.message : '';
  const details = Array.isArray(error?.details) ? error.details : [];
  const fields = details.flatMap(detail => Array.isArray(detail?.fieldViolations) ? detail.fieldViolations.map(item => item?.field) : []);
  if (/request[_ .-]*id|idempoten|uuid/i.test(message) || fields.some(field => /request[_ .-]*id/i.test(String(field)))) {
    return /not (?:supported|allowed)|unsupported|unknown (?:query parameter|name)/i.test(message) ? 'request-id-unsupported' : 'request-id';
  }
  if (/api key/i.test(message) || details.some(detail => /^API_KEY_/.test(detail?.reason ?? ''))) return 'api-key';
  if (/token|credential|authenticat/i.test(message)) return 'webhook-auth';
  if (/webhook|space/i.test(message)) return 'webhook-space';
  if (/json|payload|message text/i.test(message)) return 'request-body';
  if (['INVALID_ARGUMENT','PERMISSION_DENIED','NOT_FOUND','RESOURCE_EXHAUSTED','FAILED_PRECONDITION','UNAVAILABLE'].includes(error?.status)) return error.status;
  return 'unknown';
}

function ensureSnapshot(row, observation) {
  if (row?.[0] !== observation.stamp) throw Error('集計中にシート8の行が移動しました。');
  return row;
}

async function readGoalAlerts(sheets, index, hourStamp, current) {
  const daily = await sheets.get({spreadsheetId: GOAL_SUMMARY_ID, range: "'総合'!1:40", valueRenderOption: 'UNFORMATTED_VALUE'});
  const goals = goalsForDay(daily.data.values ?? [], hourStamp.slice(0, 10));
  const pairs = goalHistoryRows(index, hourStamp);
  if (!goals?.size || !pairs.length) return [];
  const observations = pairs.flatMap(({checkpoint, final}) => [checkpoint, final]);
  const ranges = observations.map(({row}) => `${SHEET}A${row}:CY${row}`);
  const values = await sheets.batchGet({spreadsheetId: SPREADSHEET_ID, ranges, valueRenderOption: 'UNFORMATTED_VALUE'});
  const rows = observations.map((observation, i) => ensureSnapshot(values.data.valueRanges?.[i]?.values?.[0], observation));
  const history = pairs.map((_, i) => rows.slice(2 * i, 2 * i + 2));
  return progressChecks(current, goals, history);
}

async function googleValues() {
  const {google} = await import('googleapis');
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const auth = new google.auth.GoogleAuth({credentials, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly']});
  return google.sheets({version: 'v4', auth}).spreadsheets.values;
}

async function readSheet(sheets, hour, now, strictGoals) {
  const list = await sheets.get({spreadsheetId: SPREADSHEET_ID, range: SHEET + 'A2:A', valueRenderOption: 'UNFORMATTED_VALUE'});
  const index = list.data.values ?? [];
  const observations = selectObservations(index, hour, now);
  if (!observations.current) return {observations};

  const targets = [...new Set([observations.current, observations.previous, observations.boxCurrent, observations.previousReport].filter(Boolean))];
  const ranges = [SHEET + 'A1:CY1', ...targets.map(({row}) => `${SHEET}A${row}:CY${row}`)];
  const readings = await sheets.batchGet({spreadsheetId: SPREADSHEET_ID, ranges, valueRenderOption: 'UNFORMATTED_VALUE'});
  const [headers, ...snapshots] = readings.data.valueRanges.map(range => range.values?.[0]);
  const byRow = new Map(targets.map(({row}, i) => [row, snapshots[i]]));
  const current = byRow.get(observations.current.row);
  const previous = byRow.get(observations.previous?.row);
  const boxCurrent = byRow.get(observations.boxCurrent?.row);
  const previousReport = byRow.get(observations.previousReport?.row);
  if (headers?.[0] !== '日時' || metrics.some(({column, header}) => headers[column] !== header)) {
    throw Error('シート8の指標の列を確認できません。');
  }
  const data = {
    observations,
    current: ensureSnapshot(current, observations.current),
    previous: observations.previous ? ensureSnapshot(previous, observations.previous) : undefined,
    boxes: boxCurrent && boxCurrent[0] === observations.boxCurrent?.stamp ? readBoxStatus(boxCurrent, headers) : readBoxStatus([], []),
    previousBoxes: previousReport && previousReport[0] === observations.previousReport?.stamp
      ? readBoxStatus(previousReport, headers) : [],
  };
  const hourStamp = jstTimestamp(hour);
  if (!isRegularReport(hour)) return data;
  if (headers[26] !== '全体受信数') throw Error('シート8のKPI列を確認できません。');
  try {
    return {...data, checks: await readGoalAlerts(sheets, index, hourStamp, data.current)};
  } catch {
    if (strictGoals) throw Error('時点目標の読み取りまたは照合に失敗しました。');
    console.warn('::warning::時点目標を読み取れなかったため、通常の進捗のみ投稿します。');
    return data;
  }
}

export function reportRun(env, now) {
  const scheduled = env.GITHUB_EVENT_NAME === 'schedule';
  const dispatch = env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  const postHour = dispatch ? (env.DC_HOURLY_POST_HOUR ?? '').trim() : '';
  const previewHour = !scheduled ? (env.DC_HOURLY_PREVIEW_HOUR ?? '').trim() : '';
  if (postHour && previewHour) throw Error('投稿枠とプレビュー枠はどちらか一方を指定してください。');
  const requested = postHour || previewHour;
  const hour = requested ? parseTimestamp(requested + ':00') : reportHour(env.DC_HOURLY_RUN_CREATED_AT ?? new Date(now).toISOString());
  if (!Number.isFinite(hour) || hour % HOUR !== 0 || hour > now) throw Error('確認する時刻に過去の正時を指定してください。');
  if ((scheduled || postHour) && !isRegularReport(hour)) {
    throw Error('定時報告の対象時刻ではありません。');
  }
  if (postHour && now < hour + SCHEDULE_MINUTE * MINUTE) throw Error('報告枠の毎時10分より前には投稿できません。');
  if (scheduled && now >= hour + HOUR + SCHEDULE_MINUTE * MINUTE) throw Error('次の報告時刻を過ぎたため、古い報告は送信しません。');
  return {hour,mode:scheduled?'scheduled':postHour?'post':'preview'};
}

async function main() {
  const now = Date.now();
  const {hour, mode} = reportRun(process.env, now);
  const sending = mode !== 'preview';

  const google = await googleValues();
  const original = await readSheet(google,hour,now,!sending)
    .catch(() => { throw Error('シート8またはDC集計「総合」の読み取りと照合に失敗しました。'); });

  let selected=original;
  if(process.env.ACTIONS_ID_TOKEN_REQUEST_URL){
    try{
      const mirror=await sheet8MirrorClient(google);
      const candidate=await readSheet(mirror,hour,now,!sending);
      const render=result=>formatReport(hour,result.observations,result.current,result.previous,result.checks,result.boxes,result.previousBoxes);
      if(!original.observations.current||!candidate.observations.current||
        JSON.stringify(candidate.observations)!==JSON.stringify(original.observations)||render(candidate)!==render(original)){
        console.warn('::warning::Sheet8 DB comparison did not match. Using the Sheets result.');
      }else{
        selected=candidate;
        console.log('Sheet8 DB comparison matched the report values and posting text.');
        if(mirror.directStamps.has(candidate.observations.current.stamp))console.log('Report current observation verified from the direct DB write.');
      }
    }catch{
      console.warn('::warning::Sheet8 DB comparison unavailable. Using the Sheets result.');
    }
  }
  const {observations,current,previous,checks=[],boxes=[],previousBoxes=[]}=selected;
  const text = formatReport(hour, observations, current, previous, checks, boxes, previousBoxes);
  const priorBoxes = new Map(previousBoxes.map(box => [box.name, box]));
  console.log(JSON.stringify({mode, hour: jstTimestamp(hour),
    observation: observations.current?.stamp ?? null, comparison: observations.previous?.stamp ?? null,
    metricsRead: metrics.filter(({column}) => count(current?.[column])).length,
    metricsCompared: metrics.filter(({column}) => count(current?.[column]) && count(previous?.[column])).length,
    boxUnreadRead: boxes.filter(({unread}) => count(unread)).length,
    boxAgedUnreadRead: boxes.filter(({aged}) => count(aged)).length,
    boxObservation: observations.boxCurrent?.stamp ?? null,
    boxComparison: observations.previousReport?.stamp ?? null,
    boxUnreadCompared: boxes.filter(({name, unread}) => count(unread) && count(priorBoxes.get(name)?.unread)).length,
    boxAgedUnreadCompared: boxes.filter(({name, aged}) => count(aged) && count(priorBoxes.get(name)?.aged)).length,
    goalsChecked: checks.length, goalMarks: checks.map(check => check.mark),
    historyDays: checks.map(check => check.days)}));
  if (!sending) return;
  if (!observations.current) throw Error('定時報告に使う時刻の実績がそろっていません。');
  const url = webhookUrl(process.env.DC_GOOGLE_CHAT_WEBHOOK_URL);

  // The webhook URL, response body, and report text are intentionally excluded from public Actions logs.
  const result = await fetch(url, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({text})})
    .catch(() => null);
  // An unconfirmed delivery can already be visible in Chat. Complete the run with a warning so the same slot isn't retried automatically.
  if (!result || result.status === 408 || result.status >= 500) {
    console.warn('::warning::Google Chatの受理を確認できません。重複を避けるため、自動再送は保留します。');
    return;
  }
  if (!result.ok) {
    const category = chatErrorCategory(await result.json().catch(() => null));
    throw Error(`Google Chat が投稿を受け付けませんでした（HTTP ${result.status}, ${category}）。`);
  }
  console.log('Google Chat accepted the hourly report.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`::error::${error.message}`); process.exitCode = 1; });
}
