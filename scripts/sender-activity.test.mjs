import assert from 'node:assert/strict';
import {test} from 'node:test';
import {collectSenderActivity} from './sender-activity.mjs';

const packedRows=rows=>rows.map(row=>[...row,...Array(25).fill('')]);

test('counts distinct male senders and keeps only confirmed MKT waiting pairs',async()=>{
 const at='2026-12-22 10:00:27';
 const fixtures={
  shard:packedRows([
   ['1','1','1','0','0','Y00000001'],
   ['2','1','0','0','0','Y00000002'],
   ['3','1','0','0','0','Y00000003'],
   ['4','1','0','0','0','Y00000004'],
   ['5','1','1','1','1',''],
   ['6','1','1','1','0','N00000006'],
   ['7','1','1','1','0','N00000007'],
  ]),
  peer_uid:[
   ['1','43','2026-12-20 10:00:00','mkt','2026-12-22 09:06:15'],
   ['2','41','2026-12-18 10:00:00','mkt','2026-12-22 07:01:05'],
   ['3','42','2026-12-18 10:00:00','mkt','2026-12-21 11:01:04'],
   ['4','60','2026-12-18 10:00:00','other','2026-12-21 08:50:00'],
   ['6','70','2026-12-21 10:00:00','unclassified','—'],
   ['7','43','2026-12-21 10:00:00','mkt','2026-12-22 09:30:00'],
  ],
  member_uid:[
   ['1','41','2026-12-18 10:00:00'],
   ['1','43','2026-12-20 10:00:00'],
   ['2','41','2026-12-18 10:00:00'],
   ['3','42','2026-12-18 10:00:00'],
  ],
  mail_no:[
   ['1','43','101','2026-12-20 11:00:00'],
   ['2','41','102','2026-12-19 12:00:00'],
   ['3','42','103','2026-12-19 13:00:00'],
   ['2','41','104','2026-12-20 10:00:00'],
   ['2','41','105','2026-12-20 11:00:00'],
   ['7','43','106','2026-12-22 09:00:00'],
  ],
  action_id:[
   ['1','43','501','2026-12-20 11:00:03','list'],
   ['2','41','502','2026-12-19 12:00:04','message'],
   ['2','41','504','2026-12-20 10:00:05','message'],
   ['2','41','505','2026-12-20 10:59:59','list'],
   ['7','43','506','2026-12-22 09:00:00','message'],
  ],
  character_uid:[['41','A']],
 };
 const mail=async(sql,marker)=>{
  assert.match(sql,/^SELECT\b/);
  assert.doesNotMatch(sql,/;/);
  if(marker==='member_uid')assert.match(sql,/u\.frm='uf_mkt'/);
  if(marker==='mail_no'){
   assert.match(sql,/m\.SOUSHINN_UID=p\.character_uid AND m\.JUSHINN_UID=p\.member_uid/);
   assert.match(sql,/SELECT 7 AS member_uid,43 AS character_uid,'2026-12-21 10:00:00'/);
   assert.doesNotMatch(sql,/SELECT [46] AS member_uid/);
  }
  return fixtures[marker];
 };
 const ops=async(sql,marker)=>{
  assert.match(sql,/^SELECT\b/);
  assert.doesNotMatch(sql,/;/);
  return fixtures[marker];
 };
 const report=await collectSenderActivity(mail,ops,at);
 assert.deepEqual(report.counts,[7,4,3,1]);
 assert.equal(report.candidates,4);
 assert.equal(report.pending,1);
 assert.deepEqual(report.rows,[['1','2026-12-18 10:00:00',2,'返信なし','A','41']]);
 assert.equal(report.lastContacts.length,6);
 assert.deepEqual(report.lastContacts.find(row=>row[0]==='2'),['2','2026-12-18 10:00:00','41','A','2026-12-22 07:01:05','2026-12-20 10:00:00']);
 assert.deepEqual(report.lastContacts.find(row=>row[0]==='6'),['6','2026-12-21 10:00:00','70','unclassified','—','判定保留']);
 assert.deepEqual(report.lastContacts.map(row=>[row[0],row[5]]).sort(),[
  ['1','個別返信なし'],['2','2026-12-20 10:00:00'],['3','判定保留'],['4','対象外'],['6','判定保留'],['7','2026-12-22 09:00:00'],
 ]);
 assert.deepEqual(report.unsentBreakdown,{
  sevenDays:{waitingForUser:2,waitingForUs:1,pending:2,outside:1},
  threeDays:{waitingForUser:1,waitingForUs:1,pending:1,outside:0},
  twoDays:{waitingForUser:1,waitingForUs:0,pending:1,outside:0},
 });
});

test('rejects a truncated candidate list',async()=>{
 const mail=async()=>packedRows([['1','2','0','0','0','Y00000001']]);
 const ops=async()=>{throw Error('unexpected_operations_query');};
 await assert.rejects(collectSenderActivity(mail,ops,'2026-12-22 10:00:27'),{message:'sender_cohort_incomplete'});
});
