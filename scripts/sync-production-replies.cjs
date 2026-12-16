'use strict';

const crypto = require('node:crypto');
const {activeMonthSql, rosterFromSql, parseSnapshot, refreshReason} = require('./sync-validation-replies.cjs');

const productionDigest = 'dd4b418bdb0c4731dc8ab5f331f417a4069027ab343fcbfb39c5560e8af9cfcc';
const reportTab = {id:577667315, title:'自動同報初回返信結果'};
const detailTab = {id:727005200, title:'受信データ'};
const monthHeaders = ['返信数','送信者数','受信割合','返信率'];
const detailHeaders = ['受信月','送信ID','受信ID','受信日時','返信日時'];
const checkpointPrefix = 'validation-reply-import-v2';
const spreadsheetDay = 86400000;

function check(condition, code) {
  if (!condition) throw Object.assign(new Error(), {code});
}

function sheetTime(value) {
  const [seconds, fraction] = value.split('.');
  return 25569 + Date.parse(seconds.replace(' ','T')+'Z') / spreadsheetDay +
    (fraction ? Number('0.' + fraction) / 86400 : 0);
}

function dateFormat(type, pattern) {
  return {numberFormat:{type,pattern}};
}

function cell(value, format) {
  const data = value === '' || value == null ? {} : {
    userEnteredValue:typeof value === 'number' ? {numberValue:value} : {stringValue:String(value)},
  };
  if (format) data.userEnteredFormat = format;
  return data;
}

function updateCells(sheetId, rowIndex, columnIndex, rows, fields = 'userEnteredValue') {
  return {updateCells:{start:{sheetId,rowIndex,columnIndex},rows:rows.map(values=>({values})),fields}};
}

function a1(tab, address) {
  return "'" + tab.title + "'!" + address;
}

function detailKey(row) {
  return row[1] + '/' + row[2];
}

function sameValues(actual, expected, tolerance = 1e-12) {
  return expected.every((value,i)=>{
    const observed = actual?.[i] ?? '';
    return typeof value === 'number' && typeof observed === 'number'
      ? Math.abs(value-observed) <= tolerance : value === observed;
  });
}

function monthColumns(report) {
  const columns = [];
  for (let index=4; sameValues(report[1]?.slice(index,index+4),monthHeaders); index+=4) {
    const marker = report[0]?.[index];
    if (typeof marker !== 'number' && !/^(?:[1-9]|1[0-2])月$/.test(marker ?? '')) break;
    columns.push({index,marker});
  }
  return columns;
}

function activeColumn(report, serial, month) {
  const columns = monthColumns(report);
  check(columns.length, 'PRODUCTION_REPLY_REPORT_HEADERS_CHANGED');
  const matches = columns.filter(({marker})=>marker === serial);
  check(matches.length <= 1, 'PRODUCTION_REPLY_AMBIGUOUS_MONTH');
  const displayedMonth = Number(month.slice(5)) + '月';
  check(matches.length || !columns.some(({marker})=>marker === displayedMonth||marker === Number(month.slice(5))),
    'PRODUCTION_REPLY_AMBIGUOUS_MONTH');
  return matches[0]?.index ?? -1;
}

function preparedQuery(template, report, month, cutoff) {
  const ids = [...new Set(report.slice(2).map(row=>String(row[3] ?? '')).filter(Boolean))];
  check(ids.length && ids.every(id=>/^[1-9][0-9]{0,14}$/.test(id)), 'PRODUCTION_REPLY_INVALID_ROSTER');
  check(typeof template === 'string' && template.includes('SOUSHINN_UID IN (1)'),
    'PRODUCTION_REPLY_QUERY_TEMPLATE_MISSING');
  const selected = template.replace('SOUSHINN_UID IN (1)', 'SOUSHINN_UID IN (' + ids.join(',') + ')');
  const roster = rosterFromSql(selected, [], report);
  return {roster,sql:activeMonthSql(selected,month,cutoff)};
}

async function getValues(api, spreadsheetId, range, majorDimension = 'ROWS') {
  const {data} = await api.spreadsheets.values.get({
    spreadsheetId,range,majorDimension,valueRenderOption:'UNFORMATTED_VALUE',
  });
  return data.values ?? [];
}

async function readReport(api, spreadsheetId) {
  const report = await getValues(api,spreadsheetId,"'" + reportTab.title + "'");
  check(sameValues(report[1],['キャラ名','用途','配信時間','キャラID']), 'PRODUCTION_REPLY_ROSTER_HEADERS_CHANGED');
  return report;
}

async function readDetails(api, spreadsheetId, serial) {
  const tagRows = await getValues(api,spreadsheetId,a1(detailTab,'A1:A'),'COLUMNS');
  const markers = tagRows[0] ?? [];
  check(markers[0] === detailHeaders[0], 'PRODUCTION_REPLY_DETAIL_HEADERS_CHANGED');
  const groups = [];
  markers.forEach((value,index)=>{
    if (value !== serial) return;
    const last = groups.at(-1);
    if (last && last.end === index) last.end++;
    else groups.push({start:index,end:index+1});
  });
  const records = [];
  if (groups.length) {
    const {data} = await api.spreadsheets.values.batchGet({
      spreadsheetId,valueRenderOption:'UNFORMATTED_VALUE',
      ranges:groups.map(({start,end})=>a1(detailTab,'A'+(start+1)+':H'+end)),
    });
    for (const [i,{start,end}] of groups.entries()) {
      const rows = data.valueRanges[i].values ?? [];
      check(rows.length === end-start && rows.every(row=>row[0]===serial), 'PRODUCTION_REPLY_DETAIL_RANGES_CHANGED');
      records.push(...rows.map((row,offset)=>[start+offset,row]));
    }
  }
  const historicalMarkers = markers.filter(value=>value!==serial);
  while (historicalMarkers.at(-1) === '') historicalMarkers.pop();
  return {records,historicalMarkers};
}

function detailRequests(before, snapshot, serial) {
  const expected = new Map([...snapshot.details].map(([key,row])=>[key,[
    serial,row[1],row[2],sheetTime(row[3]),row[4]==='NULL' ? 'NULL' : sheetTime(row[4]),...row.slice(5),
  ]]));
  const unseen = new Map(expected);
  const writes = [];
  for (const [index,current] of before.records) {
    const key = detailKey(current);
    const next = unseen.get(key);
    check(next && (current[4]==='NULL' || (typeof next[4]==='number' && next[4]<=current[4]+1e-10)),
      'PRODUCTION_REPLY_SNAPSHOT_WOULD_LOSE_DATA');
    unseen.delete(key);
    if (sameValues(current,next,1e-10)) continue;
    const last = writes.at(-1);
    if (last && last.start+last.rows.length===index) last.rows.push(next.map(value=>cell(value)));
    else writes.push({start:index,rows:[next.map(value=>cell(value))]});
  }
  const requests = writes.map(group=>updateCells(detailTab.id,group.start,0,group.rows));
  if (unseen.size) {
    const monthFormat = dateFormat('DATE','m"月"');
    const timeFormat = dateFormat('DATE_TIME','yyyy/mm/dd hh:mm:ss');
    const rows = [...unseen.values()].map(row=>({values:row.map((value,index)=>
      cell(value,index===0 ? monthFormat : index===3||index===4 ? timeFormat : undefined))}));
    requests.push({appendCells:{sheetId:detailTab.id,rows,fields:'userEnteredValue,userEnteredFormat.numberFormat'}});
  }
  return {expected,requests};
}

function reportRequests(report, snapshot, column, serial) {
  const requests = [];
  const index = column >= 0 ? column : 4;
  if (column < 0) {
    const range = (startColumnIndex,endColumnIndex)=>({
      sheetId:reportTab.id,startRowIndex:0,endRowIndex:report.length,startColumnIndex,endColumnIndex,
    });
    requests.push({
      insertDimension:{range:{sheetId:reportTab.id,dimension:'COLUMNS',startIndex:4,endIndex:8},inheritFromBefore:false},
    },{copyPaste:{source:range(8,12),destination:range(4,8),pasteType:'PASTE_FORMAT'}},{
      mergeCells:{range:{...range(4,8),endRowIndex:1},mergeType:'MERGE_ALL'},
    },updateCells(reportTab.id,0,index,[[cell(serial,dateFormat('DATE','m"月"'))]],'userEnteredValue,userEnteredFormat.numberFormat'),
    updateCells(reportTab.id,1,index,[monthHeaders.map(label=>cell(label))]));
  }
  for (const [i,row] of report.entries()) {
    if (i<2||!row[3]) continue;
    const stats = snapshot.stats.get(String(row[3]));
    check(stats,'PRODUCTION_REPLY_VISIBLE_ROSTER_CHANGED');
    const cells = stats.map((value,i)=>cell(value,i<2 ? dateFormat('NUMBER','0') : dateFormat('PERCENT','0.00%')));
    requests.push(updateCells(reportTab.id,i,index,[cells],'userEnteredValue,userEnteredFormat.numberFormat'));
  }
  return {index,requests};
}

function verifyResult(beforeReport, afterReport, reportIndex, beforeDetails, afterDetails, expected, stats) {
  check(JSON.stringify(beforeReport.map(row=>row.slice(0,4)))===JSON.stringify(afterReport.map(row=>row.slice(0,4))),
    'PRODUCTION_REPLY_ROSTER_CHANGED');
  const monthBlocks = monthColumns(beforeReport);
  const current = monthColumns(afterReport);
  const previousSame = monthBlocks.every(({marker,index})=>{
    const afterIndex = current.find(item=>item.marker===marker)?.index;
    return afterIndex!==undefined && (afterIndex===reportIndex||beforeReport.every((row,i)=>
      sameValues(afterReport[i]?.slice(afterIndex,afterIndex+4),row.slice(index,index+4))));
  });
  check(previousSame, 'PRODUCTION_REPLY_HISTORICAL_REPORT_CHANGED');
  check(afterReport.slice(2).every(row=>!row[3] || (stats.has(String(row[3])) &&
    sameValues(row.slice(reportIndex,reportIndex+4),stats.get(String(row[3]))))), 'PRODUCTION_REPLY_REPORT_READBACK_MISMATCH');
  const actual = new Map(afterDetails.records.map(([,row])=>[detailKey(row),row]));
  check(actual.size===expected.size && afterDetails.records.length===expected.size &&
    [...expected].every(([key,row])=>sameValues(actual.get(key),row,1e-10)), 'PRODUCTION_REPLY_DETAILS_READBACK_MISMATCH');
  check(JSON.stringify(beforeDetails.historicalMarkers)===JSON.stringify(afterDetails.historicalMarkers),
    'PRODUCTION_REPLY_HISTORICAL_DETAILS_CHANGED');
}

async function main() {
  const spreadsheetId = process.env.PRODUCTION_REPLY_SPREADSHEET_ID;
  check(spreadsheetId&&crypto.createHash('sha256').update(spreadsheetId).digest('hex')===productionDigest,
    'PRODUCTION_REPLY_DESTINATION_MISMATCH');
  const {google} = require('googleapis');
  const {exportPhpMyAdmin} = require('./validation-reply-phpmyadmin.cjs');
  const credentials = JSON.parse(process.env.REPLY_GOOGLE_SERVICE_ACCOUNT);
  const auth = new google.auth.GoogleAuth({credentials,scopes:['https://www.googleapis.com/auth/spreadsheets']});
  const api = google.sheets({version:'v4',auth});
  const {data:meta} = await api.spreadsheets.get({spreadsheetId,fields:'spreadsheetId,sheets(properties(sheetId,title))'});
  check(meta.spreadsheetId===spreadsheetId&&[reportTab,detailTab].every(tab=>
    meta.sheets?.some(s=>s.properties.sheetId===tab.id&&s.properties.title===tab.title)), 'PRODUCTION_REPLY_TAB_CHANGED');
  const asOf = new Date(Date.now()+9*60*60*1000).toISOString().slice(0,19).replace('T',' ');
  const day = asOf.slice(0,10);
  const month = day.slice(0,7);
  const serial = sheetTime(month+'-01 00:00:00');
  const beforeReport = await readReport(api,spreadsheetId);
  const {roster,sql} = preparedQuery(process.env.PRODUCTION_REPLY_SQL_TEMPLATE,beforeReport,month,asOf);
  const ids = [...roster.keys()].sort();
  const column = activeColumn(beforeReport,serial,month);
  let note = '';
  if (column >= 0) {
    const {data} = await api.spreadsheets.get({
      spreadsheetId,ranges:[a1(reportTab,'1:1')],fields:'sheets(data(rowData(values(note))))',
    });
    note = data.sheets[0]?.data?.[0]?.rowData?.[0]?.values?.[column]?.note ?? '';
  }
  const reason = refreshReason({note:note.split('\n')[1]??''},ids,day,process.env.VALIDATION_FORCE==='true');
  if (!reason) {
    console.log('No character IDs added after the daily JST refresh.');
    return;
  }
  const [beforeDetails,headers] = await Promise.all([
    readDetails(api,spreadsheetId,serial),getValues(api,spreadsheetId,a1(detailTab,'A1:E1')),
  ]);
  check(sameValues(headers[0],detailHeaders),'PRODUCTION_REPLY_DETAIL_HEADERS_CHANGED');
  const result = await exportPhpMyAdmin(sql);
  const snapshot = parseSnapshot(result,roster,month,asOf);
  const detailPlan = detailRequests(beforeDetails,snapshot,serial);
  const reportPlan = reportRequests(beforeReport,snapshot,column,serial);
  const [lastReport,lastDetails] = await Promise.all([readReport(api,spreadsheetId),readDetails(api,spreadsheetId,serial)]);
  check(JSON.stringify(lastReport)===JSON.stringify(beforeReport)&&JSON.stringify(lastDetails)===JSON.stringify(beforeDetails),
    'PRODUCTION_REPLY_SHEET_CHANGED_DURING_QUERY');
  await api.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[...detailPlan.requests,...reportPlan.requests]}});
  const [afterReport,afterDetails] = await Promise.all([readReport(api,spreadsheetId),readDetails(api,spreadsheetId,serial)]);
  verifyResult(beforeReport,afterReport,reportPlan.index,beforeDetails,afterDetails,detailPlan.expected,snapshot.stats);
  const status = `${month} 自動取り込み　SQL取得 ${result.count}件／取込 ${afterDetails.records.length}件・返信 ${snapshot.replies}件（${asOf} JST）`;
  const nextNote = status+'\n'+checkpointPrefix+':'+day+':'+ids.join(',');
  await api.spreadsheets.batchUpdate({spreadsheetId,requestBody:{requests:[
    updateCells(reportTab.id,0,reportPlan.index,[[{note:nextNote}]],'note'),
  ]}});
  const {data} = await api.spreadsheets.get({
    spreadsheetId,ranges:[a1(reportTab,'1:1')],fields:'sheets(data(rowData(values(note))))',
  });
  check(data.sheets[0]?.data?.[0]?.rowData?.[0]?.values?.[reportPlan.index]?.note===nextNote,
    'PRODUCTION_REPLY_CHECKPOINT_NOT_SAVED');
  console.log(`Refresh reason: ${reason}`);
  console.log('Verified SQL row count, imported details, and historical monthly values in the production workbook.');
}

if (require.main === module) main().catch(error=>{
  const code = typeof error.code==='string' && /^[A-Z][A-Z0-9_]{2,70}$/.test(error.code)
    ? error.code : 'PRODUCTION_REPLY_SYNC_FAILED';
  console.error(code);
  process.exitCode=1;
});

module.exports = {sheetTime,monthColumns,activeColumn,preparedQuery,detailRequests,reportRequests,verifyResult};
