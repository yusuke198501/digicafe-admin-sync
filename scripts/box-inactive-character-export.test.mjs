import assert from 'node:assert/strict';
import test from 'node:test';
import {collectBoxInactiveExport} from './box-inactive-character-export.mjs';

test('includes the exact 14-day cutoff and separates unknown or missing receipts',async()=>{
 const observedAt='2026-12-29 12:00:00';
 const ops=async(sql,marker)=>{
  assert.match(sql,/^SELECT /);
  if(marker==='observed_at'){
   assert.match(sql,/group_name IN \('A','B','E'\)/);
   return [[observedAt,'5']];
  }
  const box=sql.match(/group_name='([ABE])'/)?.[1];
  assert.ok(box);
  return {A:[['11'],['13']],B:[['12']],E:[['14'],['15']]}[box];
 };
 const mail=async(sql,marker)=>{
  assert.equal(marker,'character_id');
  assert.match(sql,/ORDER BY m.SOUSHINN_DATE DESC LIMIT 1/);
  assert.match(sql,/m.SOUSHINN_DATE<='2026-12-29 12:00:00'/);
  assert.match(sql,/COALESCE\(u.frm,''\)<>'uf_mkt'/);
  return [['11','2026-12-15 12:00:00|user'],['12','2026-12-15 12:00:01|user'],
   ['13',''],['14','2026-11-29 12:00:00|user'],['15','2026-12-01 12:00:00|unknown']];
 };
 assert.deepEqual(await collectBoxInactiveExport(ops,mail),{
  observedAt,boxCount:5,missingReceiveCount:1,uncertainCount:1,
  rows:[['11','A','2026-12-15 12:00:00'],['14','E','2026-11-29 12:00:00']],
 });
 await assert.rejects(collectBoxInactiveExport(ops,async()=>[]),/box_inactive_receipts_incomplete/);
});

test('processes more than 3000 characters in bounded pages',async()=>{
 const total=3201;
 const stamp='2026-12-29 12:00:00';
 const ops=async(sql,marker)=>{
  if(marker==='observed_at')return [[stamp,String(total)]];
  if(!sql.includes("group_name='A'"))return [];
  const [,last,limit]=sql.match(/uid>(\d+) ORDER BY uid LIMIT (\d+)/);
  return Array.from({length:Math.min(Number(limit),total-Number(last))},(_,i)=>[String(Number(last)+i+1)]);
 };
 const mail=async sql=>[...sql.matchAll(/SELECT (\d+) AS character_id/g)].map(([,id])=>[id,`${stamp}|user`]);
 assert.deepEqual(await collectBoxInactiveExport(ops,mail),{
  observedAt:stamp,boxCount:total,missingReceiveCount:0,uncertainCount:0,rows:[],
 });
});
