import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registrationHours,requestedRegistrationDays} from './registration-hours.mjs';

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
