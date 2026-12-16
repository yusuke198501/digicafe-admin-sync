'use strict';

const crypto = require('node:crypto');

const tabs = {
  operation: [1380757090, '操作'],
  ids: [983422, '対象キャラ'],
  details: [983423, '受信データ'],
  report: [983424, '自動同報初回返信結果'],
  monthly: [983427, '月次集計データ'],
};
const idPattern = /^[1-9][0-9]{0,14}$/;
const timePattern = /^20\d\d-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?$/;
const checkpointName = 'validation-reply-import-v2';
const idFilter = /SOUSHINN_UID IN \(([1-9]\d*(?:,[1-9]\d*)*)\)/;
const dateFilter = /AND SOUSHINN_DATE >= '(20\d\d-\d\d-\d\d) 00:00:00'\s+AND SOUSHINN_DATE <\s+'(20\d\d-\d\d-\d\d 00:00:00)'/;
const replyAfterSend = 'AND a.SOUSHINN_DATE > fs.first_send_date';
const approvedQueryHash = '16b067dd6f745e8d020e9895e2bbe4e58bcaa5056d71f2befe73804f40fd877e';

function requireCheck(condition, code) {
  if (!condition) throw Object.assign(new Error(), {code});
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function refreshReason({note, status}, ids, day, force = false) {
  if (force) return 'forced';
  const saved = note.match(/^validation-reply-import-v2:(\d{4}-\d{2}-\d{2}):([\d,]+)$/);
  if (saved) {
    const previousIds = new Set(saved[2].split(','));
    if (ids.some(id => !previousIds.has(id))) return 'added';
    return saved[1] === day ? null : 'daily';
  }
  const legacy = note.match(/^validation-reply-import-v1:([a-f0-9]{64})$/);
  if (legacy) {
    if (legacy[1] !== digest(ids)) return 'changed';
    const lastDay = status?.match(/（(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}:\d{2} JST）$/)?.[1];
    return lastDay === day ? null : 'daily';
  }
  return 'initial';
}

function rosterFromSql(sql, configured, display) {
  const roster = new Map();
  for (const [id, name] of [...configured, ...display.slice(2).map(row => [row[3], row[0]])]) {
    if (id === undefined || id === '') continue;
    requireCheck(idPattern.test(String(id)), 'BAD_CHARACTER_ID');
    if (!roster.has(String(id))) roster.set(String(id), String(name ?? ''));
  }
  const ids = sql.match(idFilter)?.[1]?.split(',') ?? [];
  requireCheck(roster.size && ids.length === roster.size && new Set(ids).size === roster.size &&
    ids.every(id=>roster.has(id)), 'GENERATED_SQL_CHARACTER_ROSTER_MISMATCH');
  const shape = sql.replace(idFilter,'SOUSHINN_UID IN ({character_ids})')
    .replace(dateFilter,'AND SOUSHINN_DATE >= {start} AND SOUSHINN_DATE < {until}')
    .trim().replace(/\s+/g,' ');
  requireCheck(sql.includes(replyAfterSend) &&
    crypto.createHash('sha256').update(shape).digest('hex') === approvedQueryHash,
  'GENERATED_SQL_DOES_NOT_MATCH_APPROVED_QUERY');
  return roster;
}

function activeMonthSql(sql, month, cutoff) {
  return sql.replace(dateFilter,`AND SOUSHINN_DATE >= '${month}-01 00:00:00' AND SOUSHINN_DATE < '${cutoff}'`)
    .replace(replyAfterSend,`${replyAfterSend} AND a.SOUSHINN_DATE < '${cutoff}'`);
}

function readFlag(raw, max) {
  if (raw === null || raw === '') return '';
  requireCheck(/^[0-3]$/.test(raw) && Number(raw) <= max, 'BAD_QUERY_FLAG');
  return Number(raw);
}

function parseSnapshot(result, roster, month, end) {
  const details = new Map();
  const tally = new Map([...roster.keys()].map(id => [id, {sent:0, replies:0}]));
  let replies = 0;
  for (const row of result.rows) {
    const from = row.target_uid;
    const to = row.JUSHINN_UID;
    const send = row.first_send_date;
    const reply = row.first_reply_date;
    requireCheck(tally.has(from) && idPattern.test(to) && timePattern.test(send) &&
      send.startsWith(month + '-') && send < end, 'BAD_QUERY_RECORD');
    requireCheck(reply === null || (timePattern.test(reply) && reply > send && reply < end), 'BAD_QUERY_REPLY');
    const key = from + '/' + to;
    requireCheck(!details.has(key), 'DUPLICATE_QUERY_RECORD');
    details.set(key, [month, Number(from), Number(to), send, reply ?? 'NULL',
      readFlag(row.JUSHINN_OP_FLG, 3), readFlag(row.is_paying, 1), readFlag(row.is_confirmed_identity, 1)]);
    const counts = tally.get(from);
    counts.sent++;
    if (reply !== null) {
      counts.replies++;
      replies++;
    }
  }
  requireCheck(result.rows.length === result.count && details.size === result.count, 'SOURCE_ROW_COUNT_MISMATCH');
  const stats = new Map([...tally].map(([id, v]) => [id, [
    v.replies, v.sent, replies ? v.replies / replies : 0, v.sent ? v.replies / v.sent : 0,
  ]]));
  return {details, stats, replies};
}

function a1(key, range) {
  return "'" + tabs[key][1] + "'!" + range;
}

function sheetSerial(day) {
  return Date.parse(day + 'T00:00:00Z') / 86400000 + 25569;
}

function rowIndexForMonth(raw, marker) {
  return raw.flatMap((row, index) => row[0] === marker ? [index + 1] : []);
}

function blankPadded(row, length) {
  return Array.from({length}, (_, col) => row?.[col] ?? '');
}

function matchesValues(actual, expected) {
  return blankPadded(actual,expected.length).every((value,col)=>
    typeof value === 'number' && typeof expected[col] === 'number'
      ? Math.abs(value-expected[col]) < 1e-12
      : value === expected[col]
  );
}

function valueCell(value) {
  if (value === '') return {};
  return {userEnteredValue: typeof value === 'number' ? {numberValue:value} : {stringValue:String(value)}};
}

function writeRows(tab, startRow, startCol, rows) {
  return {updateCells:{
    start:{sheetId:tabs[tab][0], rowIndex:startRow, columnIndex:startCol},
    rows:rows.map(row => ({values:row.map(valueCell)})),
    fields:'userEnteredValue',
  }};
}

function groupWrites(tab, assignments, column) {
  const groups = [];
  for (const [index, value] of assignments) {
    const last = groups.at(-1);
    if (last && last.start + last.rows.length === index) last.rows.push(value);
    else groups.push({start:index, rows:[value]});
  }
  return groups.map(group => writeRows(tab, group.start, column, group.rows));
}

function formatRange(tab, start, end, col, columns, type, pattern) {
  return {repeatCell:{
    range:{sheetId:tabs[tab][0], startRowIndex:start, endRowIndex:end, startColumnIndex:col, endColumnIndex:col+columns},
    cell:{userEnteredFormat:{numberFormat:{type,pattern}}},fields:'userEnteredFormat.numberFormat',
  }};
}

async function readBook(api, spreadsheetId) {
  const ranges = [
    a1('operation','B6'), a1('operation','A10'), a1('ids','A2:B'),
    a1('details','A2:H'), a1('report','A1:AZ'), a1('monthly','A2:H'),
  ];
  const [{data},{data:metadata},{data:reportDefinitions}] = await Promise.all([
    api.spreadsheets.values.batchGet({spreadsheetId,ranges,valueRenderOption:'UNFORMATTED_VALUE'}),
    api.spreadsheets.get({
      spreadsheetId,
      ranges:[a1('operation','B6')],
      fields:'spreadsheetId,sheets(data(rowData(values(note))))',
    }),
    api.spreadsheets.values.get({spreadsheetId,range:a1('report','A1:AZ'),valueRenderOption:'FORMULA'}),
  ]);
  const [[status], [sql], configured, raw, report, monthly] = data.valueRanges.map(range=>range.values ?? []);
  const note = metadata.sheets[0]?.data?.[0]?.rowData?.[0]?.values?.[0]?.note ?? '';
  return {status:status?.[0],sql:sql?.[0] ?? '',configured,raw,report,monthly,note,reportDefinitions:reportDefinitions.values ?? []};
}

function monthlyReportColumn(report, serial) {
  const column = report[0].findIndex((cell, i) => i >= 4 && (i-4)%4 === 0 && cell === serial);
  if (column < 0) return column;
  const expected = ['返信数','送信者数','受信割合','返信率'];
  requireCheck(expected.every((header,i)=>report[1][column+i] === header), 'VISIBLE_REPORT_HEADERS_CHANGED');
  return column;
}

function planImport(before, limits, roster, snapshot, month, nextNote, asOf) {
  const {details,stats,replies} = snapshot;
  const serial = sheetSerial(month + '-01');
  const reportColumn = monthlyReportColumn(before.report,serial);
  const oldRows = rowIndexForMonth(before.raw,month);
  const oldMonthly = rowIndexForMonth(before.monthly,serial);
  requireCheck(oldMonthly.every(i=>before.monthly[i-1][7] === '取込済み'), 'MONTH_ALREADY_CLOSED');
  const rawWrites = [];
  const remaining = new Map(details);
  for (const index of oldRows) {
    const previous = before.raw[index-1];
    const key = previous[1] + '/' + previous[2];
    const fresh = remaining.get(key);
    requireCheck(fresh && (previous[4] === 'NULL' || (fresh[4] !== 'NULL' && fresh[4] <= previous[4])), 'SNAPSHOT_WOULD_LOSE_EXISTING_DATA');
    rawWrites.push([index,fresh]);
    remaining.delete(key);
  }
  [...remaining.values()].forEach((value,index)=>rawWrites.push([before.raw.length+1+index,value]));

  const monthlyRows = [...stats].sort(([a],[b])=>Number(a)-Number(b)).map(([id,row])=>
    [serial,Number(id),roster.get(id),...row,'取込済み']);
  requireCheck(oldMonthly.length <= monthlyRows.length, 'SNAPSHOT_WOULD_DROP_EXISTING_CHARACTERS');
  const monthlyWrites = monthlyRows.map((row,index)=>[oldMonthly[index] ?? before.monthly.length+1+(index-oldMonthly.length),row]);
  const requests = [];
  for (const [key,list] of [['details',rawWrites],['monthly',monthlyWrites]]) {
    const requiredRows = (list.at(-1)?.[0] ?? 0) + 1;
    if (requiredRows > limits[key]) requests.push({appendDimension:{
      sheetId:tabs[key][0],dimension:'ROWS',length:requiredRows-limits[key],
    }});
  }
  requests.push(...groupWrites('details',rawWrites,0),...groupWrites('monthly',monthlyWrites,0));
  for (const [index] of monthlyWrites.slice(oldMonthly.length)) {
    requests.push(formatRange('monthly',index,index+1,0,1,'DATE','yyyy-mm'));
    requests.push(formatRange('monthly',index,index+1,5,2,'PERCENT','0.00%'));
  }
  const reportWrites = [];
  if (reportColumn >= 0 && before.report.length > 2) {
    before.report.slice(2).forEach((row,i)=>{
      if (row[3]) reportWrites.push([i+2,stats.get(String(row[3]))]);
    });
    requireCheck(reportWrites.every(([,row])=>row), 'VISIBLE_REPORT_CHARACTER_MISMATCH');
    requests.push(...groupWrites('report',reportWrites,reportColumn));
    requests.push(formatRange('report',2,before.report.length,reportColumn+2,2,'PERCENT','0.00%'));
  }
  const status = `${month} 自動取り込み　SQL取得 ${details.size}件／取込 ${details.size}件・返信 ${replies}件（${asOf} JST）`;
  const checkpoint = {
    updateCells:{
      start:{sheetId:tabs.operation[0],rowIndex:5,columnIndex:1},
      rows:[{values:[{userEnteredValue:{stringValue:status},note:nextNote}]}],
      fields:'userEnteredValue,note',
    },
  };
  return {requests, rawWrites, monthlyWrites, status, reportColumn, reportWrites, checkpoint};
}

function verifyImport(before, after, plan, month, count) {
  const serial = sheetSerial(month + '-01');
  const previousMonthsUnchanged = (old, next, marker) =>
    JSON.stringify(old.filter(r=>r[0]!==marker)) === JSON.stringify(next.filter(r=>r[0]!==marker));
  requireCheck(rowIndexForMonth(after.raw,month).length === count &&
    plan.rawWrites.every(([i,r])=>digest(blankPadded(after.raw[i-1],8))===digest(r)),
  'IMPORTED_ROWS_DO_NOT_MATCH_SQL');
  requireCheck(rowIndexForMonth(after.monthly,serial).length === plan.monthlyWrites.length &&
    plan.monthlyWrites.every(([i,row])=>matchesValues(after.monthly[i-1],row)), 'IMPORTED_TOTALS_DO_NOT_MATCH_SQL');
  requireCheck(plan.reportWrites.every(([i,row])=>
    matchesValues(after.report[i]?.slice(plan.reportColumn,plan.reportColumn+4),row)
  ), 'VISIBLE_TOTALS_DO_NOT_MATCH_SQL');
  requireCheck(previousMonthsUnchanged(before.raw,after.raw,month) &&
    previousMonthsUnchanged(before.monthly,after.monthly,serial), 'HISTORICAL_MONTHS_CHANGED');
  const withoutReportMonth = rows => rows.map(row=>{
    const remaining = row.filter((_,i)=>plan.reportColumn<0 || i<plan.reportColumn || i>=plan.reportColumn+4);
    while (remaining.at(-1) === '') remaining.pop();
    return remaining;
  });
  requireCheck(digest(withoutReportMonth(before.reportDefinitions)) === digest(withoutReportMonth(after.reportDefinitions)),
    'HISTORICAL_VISIBLE_REPORT_CHANGED');
}

async function main() {
  const {google} = require('googleapis');
  const {exportPhpMyAdmin} = require('./validation-reply-phpmyadmin.cjs');
  const spreadsheetId = process.env.VALIDATION_REPLY_SPREADSHEET_ID;
  const allowedDestinationDigest = '66bec54aa8086273c239748a63a56f1a1170205066bc52e2e9b5b822d8933ad5';
  requireCheck(spreadsheetId && crypto.createHash('sha256').update(spreadsheetId).digest('hex') === allowedDestinationDigest,
    'VALIDATION_DESTINATION_MISMATCH');
  const credentials = JSON.parse(process.env.REPLY_GOOGLE_SERVICE_ACCOUNT);
  const auth = new google.auth.GoogleAuth({credentials,scopes:['https://www.googleapis.com/auth/spreadsheets']});
  const api = google.sheets({version:'v4',auth});
  const {data:book} = await api.spreadsheets.get({spreadsheetId,fields:'spreadsheetId,sheets(properties(sheetId,title,gridProperties(rowCount)))'});
  const limits = {};
  requireCheck(book.spreadsheetId === spreadsheetId, 'VALIDATION_BOOK_CHANGED');
  for (const [key,[id,title]] of Object.entries(tabs)) {
    const tab = book.sheets.find(s=>s.properties.sheetId===id && s.properties.title===title);
    requireCheck(tab, 'VALIDATION_TAB_CHANGED');
    limits[key] = tab.properties.gridProperties.rowCount;
  }
  const before = await readBook(api,spreadsheetId);
  const roster = rosterFromSql(before.sql,before.configured,before.report);
  const asOf = new Date(Date.now()+9*60*60*1000).toISOString().slice(0,19).replace('T',' ');
  const day = asOf.slice(0,10);
  const month = asOf.slice(0,7);
  const ids = [...roster.keys()].sort();
  const reason = refreshReason(before,ids,day,process.env.VALIDATION_FORCE === 'true');
  if (!reason) {
    console.log('No character IDs added after the daily JST refresh.');
    return;
  }
  const serial = sheetSerial(month+'-01');
  if (before.monthly.some(row=>row[0]===serial && row[7]==='確定済み')) {
    console.log('The target month is already closed.');
    return;
  }
  const sql = activeMonthSql(before.sql,month,asOf);
  // SQL date and reply cutoffs are captured once before the SELECT and CSV export.
  const result = await exportPhpMyAdmin(sql);
  const snapshot = parseSnapshot(result,roster,month,asOf);
  const nextNote = `${checkpointName}:${day}:${ids.join(',')}`;
  const plan = planImport(before,limits,roster,snapshot,month,nextNote,asOf);
  const latest = await readBook(api,spreadsheetId);
  requireCheck(digest(before)===digest(latest), 'VALIDATION_CHANGED_DURING_QUERY');
  await api.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:plan.requests}});
  const after = await readBook(api,spreadsheetId);
  verifyImport(before,after,plan,month,result.count);
  await api.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[plan.checkpoint]}});
  const completed = await readBook(api,spreadsheetId);
  requireCheck(completed.status === plan.status && completed.note === nextNote, 'IMPORT_STATUS_NOT_SAVED');
  console.log(`Refresh reason: ${reason}`);
  console.log('Verified SQL row count, imported details, and unchanged historical periods.');
}

if (require.main === module) main().catch(error=>{
  const code = typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{2,70}$/.test(error.code)
    ? error.code : 'VALIDATION_SYNC_FAILED';
  console.error(code);
  process.exitCode = 1;
});

module.exports = {activeMonthSql,rosterFromSql,parseSnapshot,planImport,verifyImport,refreshReason};
