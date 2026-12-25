import {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const sheet = "'シート8'";
const fields = {
  senders: {start: 3, columns: ['D'], labels: ['男性送信ユーザー数']},
  logins: {start: 4, columns: ['E'], labels: ['男性ログイン数']},
  verified: {start: 24, columns: ['Y'], labels: ['年確数']},
  balance: {start: 87, columns: ['CJ', 'CK'], labels: ['当日ログイン男性保有Pt', '当日ログイン男性のPt保有人数']},
};
const datePattern = /^\d{4}-\d\d-\d\d$/;
const observationPattern = /^\d{4}-\d\d-\d\d 23:59:[0-5]\d$/;
export const closeMetricKeys = Object.keys(fields);

export function closeJournalDirectory(workspace = process.env.RUNNER_WORKSPACE) {
  // RUNNER_WORKSPACE is the parent of the checkout, unlike RUNNER_TEMP.
  if (!workspace) throw Error('締め実績を保存する作業領域がありません。');
  return join(workspace, 'dc-close-metrics');
}

function journalPath(directory, date) {
  if (!datePattern.test(date) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date)
    throw Error('締め実績の日付が不正です。');
  return join(directory, date + '.json');
}

function validObservation(date, key, record) {
  const field = fields[key];
  return !!field && observationPattern.test(record?.observedAt ?? '') && record.observedAt.startsWith(date + ' ')
    && Array.isArray(record.values) && record.values.length === field.columns.length
    && record.values.every(value => Number.isSafeInteger(value) && value >= 0)
    && (record.cohorts === undefined || key === 'senders' && Array.isArray(record.cohorts) && record.cohorts.length === 3
      && record.cohorts.every(value => Number.isSafeInteger(value) && value >= 0)
      && record.cohorts.reduce((sum, value) => sum + value, 0) === record.values[0]);
}

export function loadCloseMetrics(directory, date) {
  const path = journalPath(directory, date);
  if (!existsSync(path)) return null;
  const record = JSON.parse(readFileSync(path, 'utf8'));
  if (record.version !== 1 || record.date !== date || typeof record.applied !== 'boolean'
    || !record.metrics || Array.isArray(record.metrics) || !Object.keys(record.metrics).length
    || Object.entries(record.metrics).some(([key, value]) => !validObservation(date, key, value)))
    throw Error('締めの一時保存データの形式を確認できません。');
  return record;
}

function writeJournal(directory, record) {
  const path = journalPath(directory, record.date);
  mkdirSync(directory, {recursive: true});
  const staged = path + '.' + process.pid + '.tmp';
  writeFileSync(staged, JSON.stringify(record) + '\n', {encoding: 'utf8', flush: true});
  renameSync(staged, path);
}

export function recordCloseMetric(directory, date, key, observation) {
  if (!validObservation(date, key, observation)) throw Error('締め実績の観測値が不正です。');
  const previous = loadCloseMetrics(directory, date);
  if (previous?.metrics[key]?.observedAt >= observation.observedAt) return;
  writeJournal(directory, {version: 1, date, applied: false, metrics: {...previous?.metrics, [key]: observation}});
}

export function markCloseMetricsApplied(directory, record, row) {
  if (row?.[0] !== record.date + ' 23:59:59' || Object.entries(record.metrics).some(([key, {values}]) =>
    values.some((value, index) => row[fields[key].start + index] !== value))) {
    throw Error('締め実績の書き戻し後の照合に失敗しました。');
  }
  writeJournal(directory, {...record, applied: true});
  console.log(JSON.stringify({closeMetricsApplied: {date: record.date, metrics: record.metrics}}));
}

export async function replayCloseMetrics(values, spreadsheetId, timestamps, directory, record) {
  const timestamp = record.date + ' 23:59:59';
  const matches = timestamps.flatMap(([stamp], index) => stamp === timestamp ? [index + 2] : []);
  if (matches.length === 0) return false;
  if (matches.length !== 1) throw Error('締め実績の対象行が重複しています。');
  const rowNumber = matches[0];
  const range = sheet + '!A' + rowNumber + ':CK' + rowNumber;
  const headerAndRow = (await values.batchGet({
    spreadsheetId, ranges: [sheet + '!A1:CK1', range], valueRenderOption: 'UNFORMATTED_VALUE',
  })).data.valueRanges ?? [];
  const header = headerAndRow[0]?.values?.[0] ?? [];
  const row = headerAndRow[1]?.values?.[0] ?? [];
  if (header[0] !== '日時' || row[0] !== timestamp) throw Error('締め実績の書き戻し先を確認できません。');
  const writes = [];
  for (const [key, observation] of Object.entries(record.metrics)) {
    const {start, columns, labels} = fields[key];
    if (labels.some((label, index) => header[start + index] !== label)) throw Error('締め実績の列名が一致しません。');
    const existing = columns.map((_, index) => row[start + index] ?? '');
    if (existing.some((value, index) => value !== '' && value !== observation.values[index]))
      throw Error('保存済み締め実績と観測値が一致しません。');
    if (existing.some(value => value === '')) {
      writes.push({range: sheet + '!' + columns[0] + rowNumber + ':' + columns.at(-1) + rowNumber, values: [observation.values]});
    }
  }
  if (writes.length) {
    await values.batchUpdate({spreadsheetId, requestBody: {valueInputOption: 'RAW', data: writes}});
    const actual = (await values.get({spreadsheetId, range, valueRenderOption: 'UNFORMATTED_VALUE'})).data.values?.[0];
    markCloseMetricsApplied(directory, record, actual);
  } else {
    markCloseMetricsApplied(directory, record, row);
  }
  return true;
}
