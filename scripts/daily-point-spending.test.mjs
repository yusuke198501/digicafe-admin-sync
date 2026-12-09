import test from 'node:test';
import assert from 'node:assert/strict';
import {collectDailyPoints,pointHistoryDates,pointReportUrl} from './daily-point-spending.mjs';

test('checks the monthly report against its boundary days and falls back to exact dated records',async()=>{
 const days=['2026-11-01','2026-11-02','2026-11-03'];
 const parse=(rows,day)=>{
  const row=rows.find(item=>item[0]===day);
  if(!row)throw Error('missing');
  return row;
 };
 const expected=days.map((day,i)=>[day,i,100*i]);
 const fetchReport=async(from,to)=>to?expected:expected.filter(row=>row[0]===from);
 assert.deepEqual(await collectDailyPoints(days,fetchReport,parse),expected);
 const mismatch=async(from,to)=>to?[[from,30,10],...expected.slice(1)]:expected.filter(row=>row[0]===from);
 assert.deepEqual(await collectDailyPoints(days,mismatch,parse),expected);
});

test('accepts only real dates, up to 366 completed days',()=>{
 assert.equal(pointHistoryDates('2024-01-01:2024-12-31','2025-01-01').length,366);
 assert.throws(()=>pointHistoryDates('2026-02-30:2026-03-01','2026-03-02'));
 assert.throws(()=>pointHistoryDates('2024-01-01:2025-01-01','2025-01-02'));
 const url=new URL(pointReportUrl('https://example.com/partner/','2026-11-01','2026-11-30'));
 assert.equal(url.searchParams.get('action_end'),'2026-11-30');
});
