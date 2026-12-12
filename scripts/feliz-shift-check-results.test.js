import test from 'node:test';
import assert from 'node:assert/strict';
import { previousReportDay } from './shift-check-results.js';
import { FELIZ_STAFF, FELIZ_HEADERS, locateFelizShiftCheck, buildFelizShiftCheckResult } from './feliz-shift-check-results.js';
import { updateFelizShiftCheck } from './sync-feliz-shift-check.js';
const day = previousReportDay('2026-12-12');
const layout = {row:18,blockRow:20,start:24,end:35};
function block() {
  const rows = Array.from({length:16},()=>[]);
  rows[2][50]='送信'; rows[2][51]='MSG付いいね'; rows[2][52]='いいね'; rows[2][57]='実本数';
  rows[4][2]='グロス'; rows[5][0]='時間/合計'; rows[5][2]=350;
  for (const [i,name] of [...FELIZ_STAFF,'山本真也'].entries()) {
    const r=rows[i+4];r[57]=name;r[105]=i===11?999:1.5;r[50]=i===11?9999:10;
    r[51]=900;r[52]=800;
  }
  return rows;
}
test('Feliz date boundary excludes DC and survives shifted rows',()=>{
  assert.deepEqual(locateFelizShiftCheck([[day.serial,'DC'],[],[day.serial,'feliz'],[],[],[],[],[day.serial+1,'DC']], [['日付'],[day.serial]],day), {row:2,blockRow:3,start:7,end:7});
  assert.throws(()=>locateFelizShiftCheck([[day.serial,'DC']], [['日付'],[day.serial]],day),/feliz/);
});
test('only eleven exact Feliz names; O is hours, P plain sends, Q C gross total once',()=>{
  const r=buildFelizShiftCheckResult(block(),layout);
  assert.deepEqual(r.expected,[16.5,110,350]);
  assert.match(r.values[0][0],/DB\$24:DB\$35/);
  assert.match(r.values[0][1],/AY\$24:AY\$35/);
  assert.equal(r.values[0][2],"='目標＆振分'!C25");
  assert.equal(r.range,"'シフトチェック'!O18:Q18");
  assert.equal(r.people.length,11);
});
test('absent staff/blank historical sends count like SUMIF; invalid gross or duplicate fails',()=>{
  const rows=block(); rows[4][50]='';rows[4][105]=''; rows[5][57]='not selected';
  assert.deepEqual(buildFelizShiftCheckResult(rows,layout).expected,[13.5,90,350]);
  rows[5][2]='';assert.throws(()=>buildFelizShiftCheckResult(rows,layout),/グロス/);
  const duplicate=block();duplicate[15][57]=FELIZ_STAFF[0];assert.throws(()=>buildFelizShiftCheckResult(duplicate,layout),/重複/);
  const wrong=block();wrong[2][50]='受信';assert.throws(()=>buildFelizShiftCheckResult(wrong,layout),/列構成/);
});
function fake({validation=false,mismatch=false}={}) {
  const writes=[];let read=0;
  const dates=Array.from({length:36},()=>[]); dates[19]=[day.serial,'feliz'];dates[35]=[day.serial+1,'DC'];
  const destination=Array.from({length:18},()=>[]); destination[0][13]=FELIZ_HEADERS[0];destination[0][14]=FELIZ_HEADERS[1];destination[0][15]='Feliz結果受信数'; destination[17]=[day.serial];
  const spreadsheets={get:async p=>p.ranges?{data:{sheets:[{data:[{rowData:[{values:[validation?{dataValidation:{}}:{}]}]}]}]}}:{data:{sheets:['目標＆振分','シフトチェック'].map(title=>({properties:{title,gridProperties:{rowCount:100,columnCount:106}}}))}},values:{
    batchGet:async()=>({data:{valueRanges:[{values:dates},{values:destination}]}}),
    get:async()=>({data:{values:read++===0?block():[[16.5,110,mismatch?999:350]]}}),
    batchUpdate:async p=>{writes.push(p);return {};},
  }};
  return {sheets:{spreadsheets},writes,spreadsheetId:'book',day};
}
test('writes only O-Q and header, verifies; dry run and validation never write',async()=>{
  let f=fake();await updateFelizShiftCheck(f);assert.deepEqual(f.writes[0].requestBody.data.map(d=>d.range),["'シフトチェック'!O1:Q1","'シフトチェック'!O18:Q18"]);
  f=fake();assert.equal((await updateFelizShiftCheck({...f,dryRun:true})).written,false);assert.equal(f.writes.length,0);
  f=fake({validation:true});await assert.rejects(updateFelizShiftCheck(f),/入力規則/);assert.equal(f.writes.length,0);
  f=fake({mismatch:true});await assert.rejects(updateFelizShiftCheck(f),/照合/);assert.equal(f.writes.length,1);
});
