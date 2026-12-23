import {test} from 'node:test';
import assert from 'node:assert/strict';
import {activityDistribution,activityPeriods,cohortMeasure,joinDetails,parseCohortMembers,parsePaymentHistory,parseSenderHistory} from './user-retention.mjs';

test('groups early login stops by code and age with matched aggregate counts only',()=>{
 const day='2026-12-10';
 const range={from:'2026-11-11',to:day};
 const members=[
  {id:'1',code:'yahoo',ageBand:1,registered:'2026-12-01',login:'2026-12-01'},
  {id:'2',code:'yahoo',ageBand:1,registered:'2026-12-01',login:'2026-12-02'},
  {id:'3',code:'yahoo',registered:'2026-12-01',login:'2026-12-02'},
  {id:'4',code:'yahoo',ageBand:2,registered:'2026-12-01',login:'2026-12-10'},
 ];
 const paid=new Map([['1',300],['4',100]]);
 const checked=new Set(['1','3','4']);
 const result=activityDistribution(members,day,null,paid,range,checked);
 assert.deepEqual(result.earlyLoginDetails,[['yahoo',[[1,2,1,1],[6,1,1,0]]]]);
 assert.deepEqual(activityDistribution(members,day,null,null,range,null).earlyLoginDetails,[['yahoo',[[1,2,null,null],[6,1,null,null]]]]);
 assert.ok(!JSON.stringify(result.earlyLoginDetails).includes('"id"'));
});

test('publishes only code-level funnel counts and preserves missing report stages',()=>{
 const day='2026-12-09';
 const range={from:'2026-11-10',to:day};
 const members=[
  {id:'1',code:'yahoo',registered:'2026-12-01',login:day,send:day},
  {id:'2',code:'yahoo',registered:'2026-12-01',login:day,send:null},
  {id:'3',code:'none',registered:'2026-12-02',login:day,send:day},
  {id:'4',code:null,registered:'2026-12-03',login:null,send:null},
  {id:'5',code:'older',registered:'2026-11-09',login:null,send:null},
 ];
 const sent=new Map([['1',3],['3',1]]);
 const verified=new Set(['1','2']);
 const options={includeAcquisitionFunnel:true};
 assert.deepEqual(activityDistribution(members,day,sent,null,range,verified,options).acquisitionFunnel,[
  ['yahoo',2,2,1,1],['none',1,0,1,0],[null,1,0,0,0],
 ]);
 assert.deepEqual(activityDistribution(members,day,null,null,range,verified,options).acquisitionFunnel[0],
  ['yahoo',2,2,null,null]);
 assert.deepEqual(activityDistribution(members,day,sent,null,range,null,options).acquisitionFunnel[0],
  ['yahoo',2,null,1,null]);
 const noCode=members.map(({code,...member})=>member);
 assert.equal(activityDistribution(noCode,day,sent,null,range,verified,options).acquisitionFunnel,undefined);
});

test('matches each detail report to its confirmed registration cohort before combining',()=>{
 const parts=[
  {members:[{id:'1'}],payments:new Map([['1',300],['2',120],['3',200]])},
  {members:[{id:'2'}],payments:new Map([['2',600],['1',40]])},
 ];
 assert.deepEqual([...joinDetails(parts,'payments')],[['1',300],['2',600]]);
 assert.equal(joinDetails([parts[0],{...parts[1],payments:null}],'payments'),null);
});

test('anchors both registration periods on the same observation day across a year boundary',()=>{
 const day='2027-01-02';
 const periods=activityPeriods(day);
 assert.deepEqual(periods,{recent30:{from:'2026-12-04',to:day},calendar:{from:'2026-11-01',to:day}});
 const members=['2026-10-31','2026-11-01','2026-12-03','2026-12-04',day,'2027-01-03'].map((registered,id)=>({registered,id,send:null,login:null}));
 assert.equal(activityDistribution(members,day,new Map(),new Map(),periods.recent30).sendHistory.never,2);
 assert.equal(activityDistribution(members,day,new Map(),new Map(),periods.calendar).sendHistory.never,4);
});

test('reads the cohort IDs and dates for the in-memory comparison',()=>{
 const from='2026-11-08',to='2026-12-07';
 const form=`<form><input name="sum"><input name="regist_start" value="${from}"><input name="regist_end" value="${to}">
  <input type="radio" name="sex" value="0" checked><input type="radio" name="is_paying" value="0" checked>
  <input type="radio" name="is_confirmed_identity" value="0" checked>
  <input name="login_start"><input name="login_end"><input name="message_sent_start"><input name="message_sent_end"></form>`;
 const header='<tr><th>ユーザID</th><th>登録日時</th><th>ログイン日時</th><th>最終送信</th><th>保持Pt(MON)</th></tr>';
 const row='<tr><td>999</td><td>2026-12-07 19:00:00</td><td>2026-12-08 01:00:00</td><td>—</td><td>10</td></tr>';
 const content=`抽出件数 1件<table>${header}${row}</table>`;
 assert.deepEqual(parseCohortMembers(form+content,from,to),[{id:'999',registered:'2026-12-07',login:'2026-12-08',send:null}]);
 const sorted=content.replace('登録日時</th>','登録日時\n <span>▼</span></th>')
  .replace('ログイン日時</th>','ログイン日時\n <span>▲</span></th>');
 assert.deepEqual(parseCohortMembers(form+sorted,from,to),parseCohortMembers(form+content,from,to));
 const options={includeRegistrationHour:true};
 assert.equal(parseCohortMembers(form+content,from,to,false,to,options)[0].registrationHour,19);
 assert.equal(parseCohortMembers(form+content.replace(' 19:00:00','<br>19:00:00'),from,to,false,to,options)[0].registrationHour,19);
 assert.equal(parseCohortMembers(form+content.replace(' 19:00:00',' (月) 19:00:00'),from,to,false,to,options)[0].registrationHour,19);
 assert.equal(parseCohortMembers(form+content.replace(' 19:00:00',''),from,to,false,to,options)[0].registrationHour,null);
 assert.throws(()=>parseCohortMembers(form+content,from,'2026-12-06'),/集計条件/);
 assert.throws(()=>parseCohortMembers(form+content,from,to,true),/集計条件/);
 assert.equal(parseCohortMembers(form.replace('name="is_confirmed_identity" value="0"','name="is_confirmed_identity" value="1"')+content,from,to,true).length,1);
 assert.throws(()=>parseCohortMembers(form+content.replace('1件','2件'),from,to),/件数/);
});

test('joins complete male send details without including user IDs in the aggregate',()=>{
 const from='2026-11-08',to='2026-11-30',day='2026-12-08';
 const form=`<form><input name="mail_start" value="${from}"><input name="mail_end" value="2026-12-09">
  <input name="created_at_start" value="${from}"><input name="created_at_end" value="${to}">
  <input type="radio" name="sex" value="0" checked><input type="checkbox" name="is_create" value="1" checked>
  <input type="radio" name="type" value="1" checked></form>`;
 const summary='<table><tr><th>メール総数</th><th>人数</th></tr><tr><td>8通</td><td>2 人</td></tr></table>';
 const table='<table><tr><th>ユーザID</th><th>メール数</th><th>登録日</th></tr><tr><td>ID 999</td><td>5</td><td></td></tr><tr><td>ID 456</td><td>3</td><td>2026-11-20</td></tr></table>';
 const senders=parseSenderHistory(form+summary+table,from,to,day);
 assert.deepEqual([...senders],[['999',5],['456',3]]);
 assert.throws(()=>parseSenderHistory(form+summary.replace('2 人','3 人')+table,from,to,day),/集計人数/);
 assert.throws(()=>parseSenderHistory(form+summary+table.replace('ID 456','ID 999'),from,to,day),/ID/);
 const members=[
  {id:'999',registered:'2026-11-16',login:day,send:null},
  {id:'456',registered:'2026-11-20',login:day,send:'2026-12-01'},
  {id:'789',registered:'2026-11-25',login:day,send:null},
 ];
 const daySales=`<form><input name="start" value="${from}"><input name="end" value="${day}">
  <input name="reg_start" value="${from}"><input name="reg_end" value="${to}">
  <input type="radio" name="sex" value="0" checked><input type="checkbox" name="reg_flg" value="1" checked></form>
  <table><tr><th>区切り</th><th>小計</th><th>合計</th></tr><tr><th>人</th><td>2</td><td>2</td></tr><tr><th>￥</th><td>7,200</td><td>7,200</td></tr></table>
  <table><tr><th>ユーザID</th><th>課金額</th></tr><tr><td>789</td><td>3,600</td></tr><tr><td>999</td><td>3,600</td></tr></table>`;
 const payments=parsePaymentHistory(daySales,from,to,day);
 assert.throws(()=>parsePaymentHistory(daySales.replace('<td>3,600</td>','<td>3,000</td>'),from,to,day),/一致/);
 const result=activityDistribution(members,day,senders,payments,{from,to});
 assert.deepEqual(result.sendHistory,{never:1,unknownDate:1});
 assert.deepEqual(result.sendActivity.never,{mailCount:0,payers:1,amount:3600});
 assert.deepEqual(result.sendActivity.unknownDate,{mailCount:5,payers:1,amount:3600});
 const partial=activityDistribution(members,day,new Map([['999',5]]),payments,{from,to});
 assert.equal(partial.sendHistory,undefined);
 assert.deepEqual(partial.sendActivity[7],{mailCount:null,payers:2,amount:7200});
 assert.doesNotMatch(JSON.stringify(result),/999|456|789/);
 const withAge=activityDistribution(members,day,senders,payments,{from,to},new Set(['456','789','outside']));
 assert.equal(withAge.sendActivity.never.ageVerified,1);
 assert.equal(withAge.sendActivity.unknownDate.ageVerified,0);
 assert.equal(Object.values(withAge.sendActivity).reduce((total,group)=>total+group.ageVerified,0),2);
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
 assert.deepEqual(activityDistribution(rows,day,null,null,{from:'2026-10-09',to:'2026-11-30'}),{members:2,from:'2026-10-09',to:'2026-11-30',
  login:{recent:1,unknown:0,bins:[1,0,0,0,0,0]},send:{recent:0,unknown:1,bins:[0,0,1,0,0,0]}});
});

test('cross-tabulates login and age verification only for members confirmed to have never sent',()=>{
 const day='2026-12-08',range={from:'2026-11-09',to:day};
 const members=[
  {id:'recent',registered:'2026-11-20',login:'2026-12-02',send:null},
  {id:'earlier',registered:'2026-11-20',login:'2026-12-01',send:null},
  {id:'unknown',registered:'2026-11-20',login:null,send:null},
  {id:'sent',registered:'2026-11-20',login:day,send:null},
 ];
 const senders=new Map([['sent',1]]);
 const result=activityDistribution(members,day,senders,null,range,new Set(['recent','sent']));
 assert.deepEqual(result.neverSentLogin,{
  recent:{members:1,ageVerified:1},earlier:{members:1,ageVerified:0},unknown:{members:1,ageVerified:0},
 });
 assert.equal(activityDistribution(members,day,senders,null,range).neverSentLogin.recent.ageVerified,null);
 assert.equal(activityDistribution(members,day,null,null,range).neverSentLogin,undefined);
});

test('groups last login on day zero or one by code after allowing for the observation window',()=>{
 const day='2026-12-08',range={from:'2026-11-09',to:day};
 const members=[
  {code:'yahoo',registered:'2026-11-30',login:'2026-11-30'},
  {code:'yahoo',registered:'2026-11-30',login:'2026-12-01'},
  {code:'yahoo',registered:'2026-12-01',login:'2026-12-01'},
  {code:'yahoo',registered:'2026-11-30',login:'2026-12-02'},
  {code:null,registered:'2026-11-28',login:null},
 ];
 const result=activityDistribution(members,day,null,null,range);
 assert.deepEqual(result.earlyLogin,[['yahoo',3,1,1,0],[null,1,0,0,1]]);
});
