import {test} from 'node:test';
import assert from 'node:assert/strict';
import {activityDistribution,cohortMeasure,parseCohortMembers,parseSenderHistory} from './user-retention.mjs';

test('reads the cohort IDs and dates for the in-memory comparison',()=>{
 const from='2026-11-08',to='2026-12-07';
 const form=`<form><input name="sum"><input name="regist_start" value="${from}"><input name="regist_end" value="${to}">
  <input type="radio" name="sex" value="0" checked><input type="radio" name="is_paying" value="0" checked>
  <input name="login_start"><input name="login_end"><input name="message_sent_start"><input name="message_sent_end"></form>`;
 const header='<tr><th>ユーザID</th><th>登録日時</th><th>ログイン日時</th><th>最終送信</th><th>保持Pt(MON)</th></tr>';
 const row='<tr><td>999</td><td>2026-12-07 19:00:00</td><td>2026-12-08 01:00:00</td><td>—</td><td>10</td></tr>';
 const content=`抽出件数 1件<table>${header}${row}</table>`;
 assert.deepEqual(parseCohortMembers(form+content,from,to),[{id:'999',registered:'2026-12-07',login:'2026-12-08',send:null}]);
 assert.throws(()=>parseCohortMembers(form+content,from,'2026-12-06'),/集計条件/);
 assert.throws(()=>parseCohortMembers(form+content.replace('1件','2件'),from,to),/件数/);
});

test('joins complete male send details without including user IDs in the aggregate',()=>{
 const from='2026-11-08',to='2026-11-30',day='2026-12-08';
 const form=`<form><input name="mail_start" value="${from}"><input name="mail_end" value="${day}">
  <input name="created_at_start" value="${from}"><input name="created_at_end" value="${to}">
  <input type="radio" name="sex" value="0" checked><input type="checkbox" name="is_create" value="1" checked>
  <input type="radio" name="disp_type" value="" checked></form>`;
 const summary='<table><tr><th colspan="2">全体送信データ</th></tr><tr><th>メール総数</th><th>メール人数</th></tr><tr><td>8通</td><td>2人</td></tr></table>';
 const table='<table><tr><th>ユーザID</th><th>送信数</th><th>登録日</th></tr><tr><td>ID 999</td><td>5</td><td>2026-11-16</td></tr><tr><td>ID 456</td><td>3</td><td>2026-11-20</td></tr></table>';
 const senders=parseSenderHistory(form+summary+table,from,to,day);
 assert.deepEqual([...senders],['999','456']);
 assert.throws(()=>parseSenderHistory(form+summary.replace('8通','7通')+table,from,to,day),/集計数/);
 assert.throws(()=>parseSenderHistory(form+summary+table.replace('ID 456','ID 999'),from,to,day),/"duplicate":1/);
 const members=[
  {id:'999',registered:'2026-11-16',login:day,send:null},
  {id:'456',registered:'2026-11-20',login:day,send:'2026-12-01'},
  {id:'789',registered:'2026-11-25',login:day,send:null},
 ];
 assert.deepEqual(activityDistribution(members,day,senders).sendHistory,{never:1,unknownDate:1});
 assert.equal(activityDistribution(members,day,new Set(['999'])).sendHistory,undefined);
 assert.doesNotMatch(JSON.stringify(activityDistribution(members,day,senders)),/999|456|789/);
});

test('keeps activity age bands, active accounts, and unknowns distinct',()=>{
 const day='2026-12-08';
 const rows=[
  {registered:'2026-12-07',login:day,send:day},
  {registered:'2026-12-01',login:'2026-12-07',send:day},
  {registered:'2026-11-26',login:'2026-11-26',send:'2026-11-29'},
  {registered:'2026-11-26',login:day,send:null},
 ];
 assert.deepEqual(cohortMeasure(rows,day,1,2),['2026-12-07',2,1]);
 assert.deepEqual(cohortMeasure(rows,day,7,1),['2026-12-01',1,0]);
 assert.throws(()=>cohortMeasure(rows,day,1,0),/登録者数/);
 assert.deepEqual(activityDistribution(rows,day),{members:2,from:'2026-11-08',to:'2026-11-30',
  login:{recent:1,unknown:0,bins:[1,0,0,0,0,0]},send:{recent:0,unknown:1,bins:[0,0,1,0,0,0]}});
});
