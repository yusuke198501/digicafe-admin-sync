import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { google } from 'googleapis';
import { fetchPaymentSummary } from './payment-points.js';
import {queueCollectedSheet8} from './sheet8-direct-queue.mjs';

const sheetName = 'シート8';
const sheetId = 1467610996;
const paymentMixHeader = '入金明細集計';
const jstNow = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 19).replace('T', ' ');

export function assertPaymentHost(name) {
  if (String(name).toUpperCase() !== 'UF-0049') throw new Error('入金ポイントの取得はUF-0049専用です。');
}
export function paymentTarget(rows, timestamp, today) {
  const stamp = timestamp || [...rows].reverse().find(r => String(r[0]).startsWith(today + ' '))?.[0];
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp || '')) throw new Error('入金ポイントの対象日時がありません。');
  const matches = rows.flatMap((r, i) => r[0] === stamp ? [i] : []);
  if (matches.length !== 1) throw new Error('入金ポイントの対象行を一意に特定できません。');
  return { timestamp: stamp, row: matches[0] + 2, previous: rows[matches[0]][22] };
}
export function paymentWrite(target, points) {
  if (!Number.isSafeInteger(points) || points < 0) throw new Error('入金ポイントが不正です。');
  if (Number.isFinite(target.previous) && target.previous > points) throw new Error('既存値より小さい入金ポイントのため保持しました。');
  return { range: `'${sheetName}'!W${target.row}`, values: [[points]] };
}
export async function main() {
  assertPaymentHost(process.env.COMPUTERNAME);
  const now = jstNow();
  if (process.env.PAYMENT_PROBE_ONLY === 'true') {
    const {points,mix} = await fetchPaymentSummary(now, process.env.ADMIN_DIGICAFE_USERNAME, process.env.ADMIN_DIGICAFE_PASSWORD);
    console.log(JSON.stringify({ paymentProbe: { host: 'UF-0049', timestamp: now, points, hasPaymentMix: mix!==null } }));
    return;
  }
  const spreadsheetId = process.env.SPREADSHEET_ID;
  const sheets = google.sheets({ version: 'v4', auth: new google.auth.GoogleAuth({
    credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON), scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  }) });
  const metadata = (await sheets.spreadsheets.get({ spreadsheetId, fields: 'sheets.properties(sheetId,title,gridProperties(columnCount))' })).data;
  const sheet=metadata.sheets.find(s => s.properties.sheetId === sheetId && s.properties.title === sheetName)?.properties;
  if (!sheet) throw new Error('シート8の更新先が一致しません。');
  const rows = (await sheets.spreadsheets.values.get({ spreadsheetId, range: `'${sheetName}'!A2:A`, valueRenderOption: 'UNFORMATTED_VALUE' })).data.values || [];
  const target = paymentTarget(rows, process.env.PAYMENT_TIMESTAMP, now.slice(0, 10));
  const {points,mix} = await fetchPaymentSummary(target.timestamp, process.env.ADMIN_DIGICAFE_USERNAME, process.env.ADMIN_DIGICAFE_PASSWORD);
  const writes = [];
  if(mix){
    const columns=sheet.gridProperties.columnCount;
    if(columns<90)await sheets.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
      {appendDimension:{sheetId,dimension:'COLUMNS',length:90-columns}},
    ]}});
    const headerRange=`'${sheetName}'!CL1`;
    const header=(await sheets.spreadsheets.values.get({spreadsheetId,range:headerRange})).data.values?.[0]?.[0];
    if(header&&header!==paymentMixHeader)throw new Error('入金明細集計の列見出しが一致しません。');
    if(!header)writes.push({range:headerRange,values:[[paymentMixHeader]]});
    writes.push({range:`'${sheetName}'!CL${target.row}`,values:[[JSON.stringify(mix)]]});
  }
  const current = (await sheets.spreadsheets.values.get({ spreadsheetId, range: `'${sheetName}'!A${target.row}:W${target.row}`, valueRenderOption: 'UNFORMATTED_VALUE' })).data.values?.[0];
  if (current?.[0] !== target.timestamp) throw new Error('取得中に対象行が移動しました。書き込みません。');
  const write=paymentWrite({ ...target, previous: current[22] }, points);
  queueCollectedSheet8('payment',target.timestamp,[[22,points],...(mix?[[89,JSON.stringify(mix)]]:[])]);
  writes.unshift(write);
  const verified=(await sheets.spreadsheets.values.batchUpdate({spreadsheetId,requestBody:{
    data:writes,valueInputOption:'RAW',includeValuesInResponse:true,responseValueRenderOption:'UNFORMATTED_VALUE',
  }})).data.responses;
  if(!writes.every(({values},i)=>verified?.[i]?.updatedData?.values?.[0]?.[0]===values[0][0]))
    throw new Error('入金集計の更新後照合に失敗しました。');
  console.log(JSON.stringify({ paymentUpdated: { host: 'UF-0049', timestamp: target.timestamp, range: write.range, points } }));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `UF-0049: ${target.timestamp} / ${write.range} / ${points} Pt\n`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
