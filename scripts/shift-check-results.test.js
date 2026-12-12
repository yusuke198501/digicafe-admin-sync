import test from 'node:test';
import assert from 'node:assert/strict';
import { STAFF, previousReportDay, parseBroadcastCharacters, locateShiftCheck, buildShiftCheckResult } from './shift-check-results.js';
import { updateShiftCheck } from './sync-shift-check.js';

const day = previousReportDay('2026-11-26');
const metrics = ['やり取り送信','やり取り受信','個別送信','個別受信','同報配信キャラ数','同報配信','同報受信'];
function report({ missing = false, blank = false, date = day.display } = {}) {
  const accounts = ['全体', ...STAFF.map(([, id]) => id), 'a_kakiuchi', 'someone_else'];
  if (missing) accounts.splice(accounts.indexOf('a_igarashi'), 1);
  return `<h3>UF_MKT系データ(ログインアカウント別/日毎)</h3><div><table>
    <tr><th rowspan="2"></th>${accounts.map(id => `<th colspan="7">${id}</th>`).join('')}</tr>
    <tr>${accounts.flatMap(() => metrics.map(m => `<th>${m}</th>`)).join('')}</tr>
    <tr><td>${date}</td>${accounts.flatMap(id => [12,13,2,1,blank && id === 'y_uekubo' ? '' : id === '全体' || id === 'a_kakiuchi' || id === 'someone_else' ? 900 : 2,50000,3].map(v => `<td>${v}</td>`)).join('')}</tr>
    </table></div>`;
}
function block() {
  const rows = [[],[],[...metrics],[]];
  rows[2] = ['送信合計','送信','個アプ','同報','受信合計','受信','個別受信','同報受信'];
  for (const name of ['上窪優也','佐藤由加里','垣内亜希','その他']) {
    const row = Array(57).fill('');
    [row[0], row[4], row[8], row[56]] = [10,20,name,1.5];
    rows.push(row);
  }
  return rows;
}
test('morning uses the prior calendar day in Japan, including year rollover', () => {
  assert.equal(day.iso, '2026-11-25'); assert.equal(day.serial, 46351);
  assert.equal(previousReportDay('', new Date('2026-12-31T23:00:00Z')).iso, '2026-12-31');
  assert.equal(previousReportDay('2027-01-01').iso, '2026-12-31');
  assert.throws(() => previousReportDay('2026-02-30'), /Invalid/);
  assert.throws(() => previousReportDay('2026-11-25'), /開始日/);
});
test('sums character counts for exactly 18 accounts, not mail volume or other staff', () => {
  const result = parseBroadcastCharacters(report(), day);
  assert.equal(result.total, 36); assert.equal(result.people.length, 18);
  assert.equal(result.people.find(p => p.id === 'a_kakiuchi_zaitaku').count, 2);
});
test('unavailable account, date or character metric fails rather than writing zero', () => {
  assert.throws(() => parseBroadcastCharacters(report({missing:true}), day), /五十嵐葵/);
  assert.throws(() => parseBroadcastCharacters(report({blank:true}), day), /未集計/);
  assert.throws(() => parseBroadcastCharacters(report({date:'2026/11/24'}), day), /対象日/);
  assert.throws(() => parseBroadcastCharacters(report().replaceAll('同報配信キャラ数','同報配信'), day), /見出し/);
});
test('locates dates and DC boundary independently of fixed row numbers and feliz data', () => {
  assert.deepEqual(locateShiftCheck([[],[day.serial,'DC'],[],[],[],[],[day.serial,'feliz']], [['日付'],[],[day.serial]], day), {row:3,blockRow:2,start:6,end:6});
  assert.throws(() => locateShiftCheck([[day.serial,'DC']], [['日付'],[day.serial],[day.serial]], day), /重複/);
});
test('J-L retain source formulas and M uses characters; includes Sato but excludes other staff', () => {
  const result = buildShiftCheckResult(block(), {row:2,start:5,end:8}, 36);
  assert.deepEqual(result.expected, [3,20,40,36]);
  assert.equal(result.range, "'シフトチェック'!J2:M2");
  assert.match(result.values[0][0], /DB\$5:DB\$8/);
  assert.match(result.values[0][1], /AX\$5:AX\$8/);
  assert.match(result.values[0][2], /BB\$5:BB\$8/);
  const incomplete = block(); incomplete[4][0] = '';
  assert.throws(() => buildShiftCheckResult(incomplete, {row:2,start:5,end:8},36), /送信合計/);
});
function fakeSheets({ validation = false, mismatch = false, dcPrefix = false } = {}) {
  const writes = [];
  let read = 0;
  const destination = [['日付', ...Array(7).fill(''),'結果時間','結果送信数','結果受信数','結果同報配信キャラ数'],[day.serial]];
  if (dcPrefix) destination[0] = destination[0].map((v,i) => i>=8 ? `DC${v}` : v);
  const spreadsheets = {
    get: async p => p.ranges ? {data:{sheets:[{data:[{rowData:[{values:[validation ? {dataValidation:{}} : {}]}]}]}]}}
      : {data:{sheets:['目標＆振分','シフトチェック'].map(title=>({properties:{title,gridProperties:{rowCount:100,columnCount:106}}}))}},
    values: {
      batchGet: async()=>({data:{valueRanges:[{values:[[day.serial,'DC'],[],[],[],[],[],[],[],[day.serial,'feliz']]},{values:destination}]}}),
      get: async()=>({data:{values:read++ === 0 ? block() : [[3,20,40,mismatch ? 999 : 36]]}}),
      batchUpdate: async p=>{writes.push(p);return {};},
    },
  };
  return {sheets:{spreadsheets},writes};
}
test('updates only the matched J-M row and M header, then verifies readback', async () => {
  const {sheets,writes} = fakeSheets();
  const result = await updateShiftCheck({sheets,spreadsheetId:'book',day,fetchHtml:async()=>report()});
  assert.equal(result.written,true);assert.equal(writes.length,1);
  assert.deepEqual(writes[0].requestBody.data.map(d=>d.range),["'シフトチェック'!M1","'シフトチェック'!J2:M2"]);
});
test('current DC-prefixed headers remain intact during the morning update', async () => {
  const fake = fakeSheets({dcPrefix:true});
  await updateShiftCheck({...fake,spreadsheetId:'book',day,fetchHtml:async()=>report()});
  assert.equal(fake.writes[0].requestBody.data[0].values[0][0],'DC結果同報配信キャラ数');
});
test('validation/source failure and dry run do not write; a failed verification never replays writes', async () => {
  let fake = fakeSheets({validation:true});
  await assert.rejects(updateShiftCheck({...fake,spreadsheetId:'book',day,fetchHtml:async()=>report()}),/入力規則/);
  assert.equal(fake.writes.length,0);
  fake = fakeSheets();
  await assert.rejects(updateShiftCheck({...fake,spreadsheetId:'book',day,fetchHtml:async()=>report({missing:true})}),/五十嵐葵/);
  assert.equal(fake.writes.length,0);
  fake = fakeSheets();
  const result = await updateShiftCheck({...fake,spreadsheetId:'book',day,fetchHtml:async()=>report(),dryRun:true});
  assert.equal(result.written,false);assert.equal(fake.writes.length,0);
  fake = fakeSheets({mismatch:true});
  await assert.rejects(updateShiftCheck({...fake,spreadsheetId:'book',day,fetchHtml:async()=>report()}),/照合/);
  assert.equal(fake.writes.length,1);
});
