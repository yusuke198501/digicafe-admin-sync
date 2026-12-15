import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseDepartureRegistrations,registrationHours,requestedRegistrationDays} from './registration-hours.mjs';

test('bins actual hours, retains zero buckets and stores no individual fields',()=>{
 const days=['2026-11-01','2026-11-02'];
 const rows=registrationHours(days,[
  {id:'101',registered:days[0],registrationHour:0},
  {id:'102',registered:days[0],registrationHour:23},
  {id:'103',registered:days[0],registrationHour:null},
 ],new Map([[days[0],4],[days[1],0]]));
 assert.deepEqual(rows[0],{day:days[0],total:4,members:3,unknown:1,hours:[1,...Array(22).fill(0),1]});
 assert.deepEqual(rows[1].hours,Array(24).fill(0));
 assert.ok(rows.every(row=>!('id' in row)));
 assert.throws(()=>registrationHours(days,[{registered:'2026-11-03'}],new Map()),/期間外/);
});

test('accepts complete historic dates from November onward and rejects overflowing dates',()=>{
 assert.equal(requestedRegistrationDays('2026-11-01:2026-12-14','2026-12-15').length,44);
 assert.deepEqual(requestedRegistrationDays('', '2026-12-15'),['2026-12-12','2026-12-13','2026-12-14']);
 assert.throws(()=>requestedRegistrationDays('2026-11-31:2026-12-01','2026-12-15'),/集計期間/);
 assert.throws(()=>requestedRegistrationDays('2026-12-15:2026-12-15','2026-12-15'),/集計期間/);
});

test('uses the registration clock from departure details and deduplicates accounts across reports',()=>{
 const day='2026-11-01',left='2026-12-14';
 const html=`<form><input name="start" value="${left}"><input name="end" value="${left}">
  <input type="radio" name="sex" value="0" checked></form>
  <table><tr><td>総数</td><td>男性</td><td>女性</td><td>年認済</td><td>課金者(男性のみ)</td></tr>
  <tr><td>3人</td><td>3人</td><td>0人</td><td>0人</td><td>0人</td></tr></table>
  <table><tr><td>ユーザID</td><td>登録日</td><td>退会日</td><td>性別</td><td>退会理由</td></tr>
  <tr><td>10</td><td>${day} 23:40:30</td><td>${left} 01:00:00</td><td>男</td><td></td></tr>
  <tr><td>11</td><td>${day} 04:00:00</td><td>${left} 01:20:00</td><td>男</td><td></td></tr>
  <tr><td>12</td><td>2026-10-31 05:00:00</td><td>${left} 06:00:00</td><td>男</td><td></td></tr></table>`;
 const departed=parseDepartureRegistrations(html,left,left,new Set([day]));
 const [row]=registrationHours([day],[{id:'10',registered:day,registrationHour:23},...departed],new Map([[day,2]]));
 assert.equal(row.members,2);
 assert.equal(row.hours[23],1);
 assert.equal(row.hours[4],1);
 assert.equal(row.hours[1],0);
 assert.throws(()=>parseDepartureRegistrations(html.replace('3人','4人'),left,left,new Set([day])));
});
