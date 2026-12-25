import assert from 'node:assert/strict';
import test from 'node:test';
import {collectBoxEExport} from './box-e-character-export.mjs';

test('uses the exact 7-day boundary and excludes zero, excessive, and uncertain recipients',async()=>{
 const now='2026-12-25 15:41:43';
 const seven='2026-12-18 15:41:43';
 const ops=async (sql,marker)=>{
  assert.match(sql,/^SELECT /);
  assert.match(sql,/group_name='E'/);
  if(marker==='observed_at')return [[now,'7']];
  assert.match(sql,/send_source='list'/);
  return [['11',seven],['12','2026-12-18 15:41:44'],['13',''],['14',seven],['15',seven],['16',seven],['17',seven]];
 };
 const mail=async(sql,marker)=>{
  assert.equal(marker,'character_id');
  assert.match(sql,/COUNT\(DISTINCT IF/);
  assert.match(sql,/SOUSHINN_DATE>='2026-12-24 15:41:43'/);
  assert.match(sql,/JUSHINN_UID IN \(11,14,15,16,17\)/);
  return [['11','5','0'],['14','6','0'],['15','1','0'],['16','2','1']];
 };
 assert.deepEqual(await collectBoxEExport(ops,mail),{
  observedAt:now,boxCount:7,eligibleCount:5,missingBroadcastCount:1,uncertainCount:1,rows:[['11',seven,5],['15',seven,1]],
 });
});
